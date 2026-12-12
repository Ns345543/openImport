(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Config = OpenImport.Config;
  var Env = OpenImport.Env;
  var Paths = OpenImport.Paths;

  /**
   * Watched Folder & Extensible PC Repository Provider
   *
   * 1) Scans local folders recursively for supported audio formats.
   * 2) Watches folders with Node `fs.watch` and reconciles added/updated/deleted SFX.
   * 3) Exposes `RepositoryDetector` hooks (`scanForRepositories`, `syncDetectedRepositories`)
   *    designed specifically so you can later add automatic PC folder/repository
   *    detection and asset syncing without changing UI or Premiere integration code.
   */
  function createFolderWatcherProvider(options) {
    var store = options.store;
    var bus = options.bus;
    var watchersBySourceId = Object.create(null);
    var debounceTimers = Object.create(null);
    var pollTimer = null;
    var bootSyncTimer = null;
    var sourceOpQueue = Promise.resolve();
    var IGNORED_WATCH_EXT_RE = /\.(pek|cfa|tmp|asd|reapeaks)$/i;

    function getActiveSupportedExtensions() {
      if (Config && typeof Config.getActiveSupportedExtensions === "function" && store && typeof store.getPrefs === "function") {
        return Config.getActiveSupportedExtensions(store.getPrefs().enabledAudioFormats);
      }
      return (Config && Config.supportedExtensions) || [];
    }

    function isIgnoredDir(name) {
      var list = Config.sources.ignoredDirectories || [];
      return list.indexOf(name) !== -1 || name.charAt(0) === ".";
    }

    function isIgnoredWatchFile(filename) {
      if (!filename) {
        return false;
      }
      return IGNORED_WATCH_EXT_RE.test(String(filename));
    }

    function resolveRealDirKey(fsMod, dirPath) {
      var target = dirPath;
      if (fsMod && typeof fsMod.realpathSync === "function") {
        try {
          target = fsMod.realpathSync(dirPath);
        } catch (eReal) {}
      }
      return Paths.normalizePathKey(target);
    }

    function enqueueSourceOp(fn) {
      var run = sourceOpQueue.then(fn, fn);
      sourceOpQueue = run.then(
        function () {},
        function () {}
      );
      return run;
    }

    function recordRelativeDir(nativeRoot, fullPath, pathMod, directories, seenRelDirs) {
      var relSubDir = Paths.normalizeSlashes(pathMod.relative(nativeRoot, fullPath)).replace(/^\/+|\/+$/g, "");
      if (relSubDir && relSubDir !== "." && !seenRelDirs[relSubDir]) {
        seenRelDirs[relSubDir] = true;
        directories.push(relSubDir);
      }
    }

    function buildScannedAssetRecord(nativeRoot, currentDir, fullPath, fileName, sourceId, st, pathMod) {
      var relParent = pathMod.relative(nativeRoot, currentDir);
      var folderLabel =
        relParent && relParent !== "."
          ? Paths.getBasename(nativeRoot) + "/" + Paths.normalizeSlashes(relParent)
          : Paths.getBasename(nativeRoot);
      return {
        path: Paths.normalizeSlashes(fullPath),
        fileName: fileName,
        mediaType: Paths.getMediaKind(fullPath),
        folder: folderLabel,
        sourceId: sourceId,
        sizeBytes: st ? st.size : null,
        modifiedMs: st ? Math.round(st.mtimeMs || Date.now()) : null,
        status: "available"
      };
    }

    function scanDirectoryRecursive(rootDir, sourceId) {
      var fsMod = Env.getNodeModule("fs");
      var pathMod = Env.getNodeModule("path");
      if (!fsMod || !pathMod) {
        return { ok: false, error: "Folder scanning requires CEP Node.js runtime.", assets: [], directories: [] };
      }

      var nativeRoot = Paths.toOsNativePath(rootDir);
      if (!fsMod.existsSync(nativeRoot)) {
        return { ok: false, error: "Folder does not exist on disk: " + rootDir, assets: [], directories: [] };
      }

      var assets = [];
      var directories = [];
      var seenRelDirs = Object.create(null);
      var stack = [nativeRoot];
      var visitedDirs = Object.create(null);
      visitedDirs[resolveRealDirKey(fsMod, nativeRoot)] = true;

      while (stack.length > 0) {
        var currentDir = stack.pop();
        var entries;
        try {
          entries = fsMod.readdirSync(currentDir, { withFileTypes: true });
        } catch (eRead) {
          continue;
        }

        for (var i = 0; i < entries.length; i++) {
          var entry = entries[i];
          var fullPath = pathMod.join(currentDir, entry.name);
          var isDir = entry.isDirectory();
          var isFile = entry.isFile();
          var linkStat = null;
          if ((!isDir && !isFile) || (typeof entry.isSymbolicLink === "function" && entry.isSymbolicLink())) {
            try {
              linkStat = fsMod.statSync(fullPath);
              isDir = linkStat.isDirectory();
              isFile = linkStat.isFile();
            } catch (eLinkStat) {
              continue;
            }
          }

          if (isDir) {
            if (!isIgnoredDir(entry.name)) {
              var dirKey = resolveRealDirKey(fsMod, fullPath);
              if (!visitedDirs[dirKey]) {
                visitedDirs[dirKey] = true;
                recordRelativeDir(nativeRoot, fullPath, pathMod, directories, seenRelDirs);
                stack.push(fullPath);
              }
            }
          } else if (isFile) {
            if (!Paths.isSupportedMediaPath(fullPath, getActiveSupportedExtensions())) {
              continue;
            }
            var st = linkStat;
            if (!st) {
              try {
                st = fsMod.statSync(fullPath);
              } catch (eStat) {}
            }
            assets.push(
              buildScannedAssetRecord(nativeRoot, currentDir, fullPath, entry.name, sourceId, st, pathMod)
            );
          }
        }
      }

      directories.sort();
      return { ok: true, error: "", assets: assets, directories: directories };
    }

    function readDirAsync(fsMod, dir) {
      return new Promise(function (resolve) {
        try {
          fsMod.readdir(dir, { withFileTypes: true }, function (err, entries) {
            resolve(err ? [] : entries || []);
          });
        } catch (e) {
          resolve([]);
        }
      });
    }

    function statAsync(fsMod, filePath) {
      return new Promise(function (resolve) {
        try {
          fsMod.stat(filePath, function (err, st) {
            resolve(err ? null : st);
          });
        } catch (e) {
          resolve(null);
        }
      });
    }

    function yieldToUi() {
      return new Promise(function (resolve) {
        setTimeout(resolve, 0);
      });
    }

    /**
     * Non-blocking folder scan. The old synchronous scanner could freeze the
     * panel for seconds on large SFX libraries or slow HDDs; this version
     * yields to the UI every few dozen files while walking the tree.
     */
    function scanDirectoryRecursiveAsync(rootDir, sourceId) {
      var fsMod = Env.getNodeModule("fs");
      var pathMod = Env.getNodeModule("path");
      if (!fsMod || !pathMod) {
        return Promise.resolve({ ok: false, error: "Folder scanning requires CEP Node.js runtime.", assets: [], directories: [] });
      }

      var nativeRoot = Paths.toOsNativePath(rootDir);
      var assets = [];
      var directories = [];
      var seenRelDirs = Object.create(null);
      var stack = [];
      var visitedDirs = Object.create(null);
      var lastProgressMs = Date.now();
      var sliceStartMs = Date.now();
      var ENTRY_CHUNK_SIZE = 16;

      function resolveEntryKind(entry, fullPath) {
        var isSymLink = typeof entry.isSymbolicLink === "function" && entry.isSymbolicLink();
        if (!isSymLink && entry.isDirectory()) {
          return Promise.resolve({ isDir: true, isFile: false, isSymLink: false, stat: null });
        }
        if (!isSymLink && entry.isFile()) {
          return Promise.resolve({ isDir: false, isFile: true, isSymLink: false, stat: null });
        }
        return statAsync(fsMod, fullPath).then(function (st) {
          if (!st) {
            return { isDir: false, isFile: false, isSymLink: isSymLink, stat: null };
          }
          return { isDir: st.isDirectory(), isFile: st.isFile(), isSymLink: isSymLink, stat: st };
        });
      }

      function processEntry(currentDir, entry) {
        var fullPath = pathMod.join(currentDir, entry.name);
        return resolveEntryKind(entry, fullPath).then(function (kind) {
          if (kind.isDir) {
            if (!isIgnoredDir(entry.name)) {
              var dirKey = kind.isSymLink
                ? resolveRealDirKey(fsMod, fullPath)
                : Paths.normalizePathKey(fullPath);
              if (!visitedDirs[dirKey]) {
                visitedDirs[dirKey] = true;
                recordRelativeDir(nativeRoot, fullPath, pathMod, directories, seenRelDirs);
                stack.push(fullPath);
              }
            }
            return;
          }
          if (!kind.isFile || !Paths.isSupportedMediaPath(fullPath, getActiveSupportedExtensions())) {
            return;
          }

          var statPromise = kind.stat ? Promise.resolve(kind.stat) : statAsync(fsMod, fullPath);
          return statPromise.then(function (st) {
            assets.push(
              buildScannedAssetRecord(nativeRoot, currentDir, fullPath, entry.name, sourceId, st, pathMod)
            );
          });
        });
      }

      function processDirectory(currentDir) {
        return readDirAsync(fsMod, currentDir).then(function (entries) {
          var idx = 0;

          function processNextChunk() {
            if (idx >= entries.length) {
              return Promise.resolve();
            }
            var end = Math.min(entries.length, idx + ENTRY_CHUNK_SIZE);
            var tasks = [];
            for (var c = idx; c < end; c++) {
              tasks.push(processEntry(currentDir, entries[c]));
            }
            idx = end;
            return Promise.all(tasks).then(function () {
              var now = Date.now();
              if (now - lastProgressMs >= 90) {
                lastProgressMs = now;
                bus.emit("import:progress", { count: assets.length, folder: Paths.getBasename(nativeRoot) });
              }
              if (now - sliceStartMs >= 12) {
                sliceStartMs = now;
                return yieldToUi().then(processNextChunk);
              }
              return processNextChunk();
            });
          }

          return processNextChunk();
        }).then(function () {
          if (!stack.length) {
            bus.emit("import:progress", { count: assets.length, folder: Paths.getBasename(nativeRoot) });
            directories.sort();
            return { ok: true, error: "", assets: assets, directories: directories };
          }
          return processDirectory(stack.pop());
        });
      }

      return new Promise(function (resolve) {
        if (typeof fsMod.access === "function") {
          fsMod.access(nativeRoot, function (err) {
            if (err) {
              resolve({ ok: false, error: "Folder does not exist on disk: " + rootDir, assets: [], directories: [] });
              return;
            }
            visitedDirs[resolveRealDirKey(fsMod, nativeRoot)] = true;
            resolve(processDirectory(nativeRoot));
          });
        } else if (!fsMod.existsSync(nativeRoot)) {
          resolve({ ok: false, error: "Folder does not exist on disk: " + rootDir, assets: [], directories: [] });
        } else {
          visitedDirs[resolveRealDirKey(fsMod, nativeRoot)] = true;
          resolve(processDirectory(nativeRoot));
        }
      });
    }

    function scheduleRescan(sourceId) {
      if (debounceTimers[sourceId]) {
        clearTimeout(debounceTimers[sourceId]);
      }
      debounceTimers[sourceId] = setTimeout(function () {
        delete debounceTimers[sourceId];
        syncSource(sourceId);
      }, Config.sources.watchDebounceMs || 450);
    }

    function attachWatcher(source) {
      if (!source || !source.watch || !source.rootPath) {
        return;
      }
      if (watchersBySourceId[source.id]) {
        return;
      }
      var fsMod = Env.getNodeModule("fs");
      if (!fsMod) {
        return;
      }
      var nativeRoot = Paths.toOsNativePath(source.rootPath);
      if (!fsMod.existsSync(nativeRoot)) {
        return;
      }
      try {
        var watcher = fsMod.watch(nativeRoot, { recursive: true }, function (eventType, filename) {
          if (isIgnoredWatchFile(filename)) {
            return;
          }
          scheduleRescan(source.id);
        });
        watcher.on("error", function () {
          detachWatcher(source.id);
        });
        watchersBySourceId[source.id] = watcher;
      } catch (e) {
        // Recursive fs.watch can fail on certain OS/network mounts; manual/poll sync still works
      }
    }

    function detachWatcher(sourceId) {
      if (watchersBySourceId[sourceId]) {
        try {
          watchersBySourceId[sourceId].close();
        } catch (e) {}
        delete watchersBySourceId[sourceId];
      }
      if (debounceTimers[sourceId]) {
        clearTimeout(debounceTimers[sourceId]);
        delete debounceTimers[sourceId];
      }
    }

    function addFolderSource(folderPath, opts) {
      var o = opts || {};
      var normalizedRoot = Paths.normalizeSlashes(folderPath).replace(/\/+$/, "");
      var source = store.ensureSource({
        kind: o.kind || "folder",
        providerId: "folder-watcher",
        label: o.label || Paths.getBasename(normalizedRoot),
        rootPath: normalizedRoot,
        watch: o.watch !== undefined ? Boolean(o.watch) : Boolean(Config.sources.watchAddedFolders),
        autoDetected: Boolean(o.autoDetected)
      });

      return enqueueSourceOp(function () {
        return scanDirectoryRecursiveAsync(normalizedRoot, source.id).then(function (scan) {
          if (!scan.ok) {
            store.setSourceError(source.id, scan.error);
            return {
              source: source,
              added: 0,
              updated: 0,
              removed: 0,
              duplicates: 0,
              error: scan.error
            };
          }

          var hadRootBinBefore = Boolean(store.getSourceRootBin(source.id));
          store.ensureFolderHierarchy(source, scan.directories || [], {
            parentBinId: o.parentBinId,
            silent: true
          });

          var nonExcludedAssets = [];
          for (var sIdx = 0; sIdx < scan.assets.length; sIdx++) {
            var scannedItem = scan.assets[sIdx];
            var scannedKey = Paths.normalizePathKey(scannedItem.path || "");
            if (scannedKey && store.isPathExcluded(source.id, scannedKey)) {
              continue;
            }
            nonExcludedAssets.push(scannedItem);
          }

          var prepPromise =
            nonExcludedAssets.length <= 200
              ? store.attachCollisionHashes(nonExcludedAssets)
              : Promise.resolve(nonExcludedAssets);

          return prepPromise.then(function (hashedAssets) {
            var diff = store.reconcileSource(source, hashedAssets, {
              parentBinId: o.parentBinId
            });
            if (
              !hadRootBinBefore &&
              !(scan.directories && scan.directories.length) &&
              !hashedAssets.length
            ) {
              var createdRootBin = store.getSourceRootBin(source.id);
              if (createdRootBin) {
                bus.emit("bins:changed", { action: "create", bin: createdRootBin });
              }
            }
            attachWatcher(source);
            return Object.assign({ source: source, error: "" }, diff, {
              added: typeof diff.uniqueAdded === "number" ? diff.uniqueAdded : diff.added,
              duplicates: typeof diff.duplicates === "number" ? diff.duplicates : 0
            });
          });
        });
      });
    }

    function syncSource(sourceId) {
      return enqueueSourceOp(function () {
        var source = store.getSource(sourceId);
        if (!source || !source.rootPath) {
          return Promise.resolve({ added: 0, updated: 0, removed: 0 });
        }
        return scanDirectoryRecursiveAsync(source.rootPath, source.id).then(function (scan) {
          if (!scan.ok) {
            store.setSourceError(source.id, scan.error);
            return { added: 0, updated: 0, removed: 0, error: scan.error };
          }
          store.ensureFolderHierarchy(source, scan.directories || [], { pruneMissing: true, silent: true });
          var diff = store.reconcileSource(source, scan.assets);
          attachWatcher(source);
          return diff;
        });
      });
    }

    function syncAll() {
      var sources = store.getSources().filter(function (s) {
        return s.providerId === "folder-watcher" || s.kind === "folder" || s.kind === "repository";
      });
      return sources.reduce(function (chain, src) {
        return chain.then(function () {
          return syncSource(src.id);
        });
      }, Promise.resolve());
    }

    /**
     * Extensible PC Repository / Folder Auto-Detector.
     * Override or extend `discoverCandidateDirectories` to automatically locate
     * sound repositories (e.g., folders containing `.git`, `openimport.json`,
     * or custom manifest rules) on the user's machine and keep assets synced.
     */
    function discoverCandidateDirectories() {
      var detectorCfg = Config.sources.repositoryDetector || {};
      if (!detectorCfg.enabled || !Array.isArray(detectorCfg.searchRoots) || !detectorCfg.searchRoots.length) {
        return [];
      }
      var fsMod = Env.getNodeModule("fs");
      var pathMod = Env.getNodeModule("path");
      if (!fsMod || !pathMod) {
        return [];
      }

      var markers = detectorCfg.markerFiles || [".git", "openimport.json"];
      var maxDepth = typeof detectorCfg.maxScanDepth === "number" ? detectorCfg.maxScanDepth : 3;
      var discovered = [];

      function walk(dir, depth) {
        if (depth > maxDepth || !fsMod.existsSync(dir)) {
          return;
        }
        var hasMarker = markers.some(function (marker) {
          return fsMod.existsSync(pathMod.join(dir, marker));
        });
        if (hasMarker) {
          discovered.push(Paths.normalizeSlashes(dir));
          return;
        }
        var entries;
        try {
          entries = fsMod.readdirSync(dir, { withFileTypes: true });
        } catch (e) {
          return;
        }
        for (var i = 0; i < entries.length; i++) {
          if (entries[i].isDirectory() && !isIgnoredDir(entries[i].name)) {
            walk(pathMod.join(dir, entries[i].name), depth + 1);
          }
        }
      }

      for (var r = 0; r < detectorCfg.searchRoots.length; r++) {
        walk(Paths.toOsNativePath(detectorCfg.searchRoots[r]), 0);
      }
      return discovered;
    }

    function runRepositoryDetection() {
      var foundDirs = discoverCandidateDirectories();
      if (!foundDirs.length) {
        return Promise.resolve([]);
      }
      var results = [];
      return foundDirs
        .reduce(function (chain, dir) {
          return chain.then(function () {
            return addFolderSource(dir, {
              kind: "repository",
              watch: true,
              autoDetected: true
            }).then(function (res) {
              results.push(res);
            });
          });
        }, Promise.resolve())
        .then(function () {
          bus.emit("repositories:detected", { directories: foundDirs, results: results });
          return results;
        });
    }

    function init() {
      var sources = store.getSources();
      for (var i = 0; i < sources.length; i++) {
        if (sources[i].watch && sources[i].rootPath) {
          attachWatcher(sources[i]);
        }
      }
      // Defer startup disk scan so UI paints immediately on slower HDD/CPUs
      bootSyncTimer = setTimeout(function () {
        bootSyncTimer = null;
        syncAll();
        runRepositoryDetection();
      }, 180);

      var interval = Number(Config.sources.pollIntervalMs || 0);
      if (interval > 0) {
        pollTimer = setInterval(function () {
          syncAll();
        }, interval);
      }
    }

    function dispose() {
      var ids = Object.keys(watchersBySourceId);
      for (var i = 0; i < ids.length; i++) {
        detachWatcher(ids[i]);
      }
      if (bootSyncTimer) {
        clearTimeout(bootSyncTimer);
        bootSyncTimer = null;
      }
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    return {
      id: "folder-watcher",
      label: "Watched Folders & Repositories",
      init: init,
      scanDirectoryRecursive: scanDirectoryRecursive,
      scanDirectoryRecursiveAsync: scanDirectoryRecursiveAsync,
      addFolderSource: addFolderSource,
      syncSource: syncSource,
      syncAll: syncAll,
      detachWatcher: detachWatcher,
      discoverCandidateDirectories: discoverCandidateDirectories,
      runRepositoryDetection: runRepositoryDetection,
      dispose: dispose
    };
  }

  OpenImport.createFolderWatcherProvider = createFolderWatcherProvider;
})(window);
