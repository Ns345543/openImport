(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Config = OpenImport.Config;
  var Env = OpenImport.Env;
  var Paths = OpenImport.Paths;

  /**
   * Manual import provider:
   * - Imports individual audio files chosen from OS dialog or HTML file input
   * - Imports files/folders dropped directly into the openImport panel
   */
  function createManualProvider(options) {
    var store = options.store;
    var folderWatcher = options.folderWatcher;
    var bus = options.bus;
    var customTrashRunner = options && typeof options.trashRunner === "function" ? options.trashRunner : null;
    var TRASH_BATCH_SIZE = 40;

    function getActiveSupportedExtensions() {
      if (Config && typeof Config.getActiveSupportedExtensions === "function" && store && typeof store.getPrefs === "function") {
        return Config.getActiveSupportedExtensions(store.getPrefs().enabledAudioFormats);
      }
      return (Config && Config.supportedExtensions) || [];
    }

    function getManualSource() {
      return {
        id: "src_manual_files",
        kind: "manual",
        providerId: "manual",
        label: "Selected Files",
        watch: false
      };
    }

    function getPlatform() {
      if (typeof process !== "undefined" && process && process.platform) {
        return process.platform;
      }
      var osMod = Env.getNodeModule("os");
      return osMod && typeof osMod.platform === "function" ? osMod.platform() : "";
    }

    function getBufferCtor() {
      if (typeof global.Buffer === "function") {
        return global.Buffer;
      }
      var bufMod = Env.getNodeModule("buffer");
      return bufMod && typeof bufMod.Buffer === "function" ? bufMod.Buffer : null;
    }

    function statFileAsync(fsMod, filePath) {
      var nativePath = Paths.toOsNativePath(filePath);
      if (!fsMod) {
        return Promise.resolve({ sizeBytes: null, modifiedMs: null });
      }
      if (typeof fsMod.stat === "function") {
        return new Promise(function (resolve) {
          fsMod.stat(nativePath, function (err, st) {
            if (err || !st) {
              resolve({ sizeBytes: null, modifiedMs: null });
              return;
            }
            resolve({
              sizeBytes: st.size,
              modifiedMs: Math.round(st.mtimeMs || Date.now())
            });
          });
        });
      }
      try {
        var st = fsMod.statSync(nativePath);
        return Promise.resolve({
          sizeBytes: st.size,
          modifiedMs: Math.round(st.mtimeMs || Date.now())
        });
      } catch (e) {
        return Promise.resolve({ sizeBytes: null, modifiedMs: null });
      }
    }

    function yieldFrame() {
      return new Promise(function (resolve) {
        setTimeout(resolve, 0);
      });
    }

    function importFilePaths(paths, opts) {
      var o = opts || {};
      var targetBinId = o.targetBinId || null;
      var inputPaths = Array.isArray(paths) ? paths : [];
      var fsMod = Env.getNodeModule("fs");
      var candidatePaths = [];
      var skipped = 0;

      var allowedExts = getActiveSupportedExtensions();
      for (var i = 0; i < inputPaths.length; i++) {
        var p = inputPaths[i];
        if (!Paths.isSupportedMediaPath(p, allowedExts)) {
          skipped++;
          continue;
        }
        candidatePaths.push(p);
      }

      if (!candidatePaths.length) {
        return Promise.resolve({ added: 0, updated: 0, duplicates: 0, skipped: skipped });
      }

      var supported = new Array(candidatePaths.length);
      var statBatchSize = 16;
      var cursor = 0;
      var lastEmitMs = Date.now();

      function statNextBatch() {
        if (cursor >= candidatePaths.length) {
          return Promise.resolve();
        }
        var batchEnd = Math.min(candidatePaths.length, cursor + statBatchSize);
        var sliceStart = Date.now();
        var batchPromises = [];
        for (var j = cursor; j < batchEnd; j++) {
          (function (idx, rawPath) {
            batchPromises.push(
              statFileAsync(fsMod, rawPath).then(function (meta) {
                supported[idx] = {
                  path: Paths.normalizeSlashes(rawPath),
                  mediaType: Paths.getMediaKind(rawPath),
                  sizeBytes: meta.sizeBytes,
                  modifiedMs: meta.modifiedMs,
                  status: "available"
                };
              })
            );
          })(j, candidatePaths[j]);
        }
        cursor = batchEnd;
        return Promise.all(batchPromises).then(function () {
          var now = Date.now();
          if (bus && (now - lastEmitMs >= 90 || cursor >= candidatePaths.length)) {
            lastEmitMs = now;
            bus.emit("import:progress", {
              count: cursor,
              total: candidatePaths.length,
              folder: ""
            });
          }
          if (cursor < candidatePaths.length && (now - sliceStart >= 12 || candidatePaths.length > 200)) {
            return yieldFrame().then(statNextBatch);
          }
          return statNextBatch();
        });
      }

      return statNextBatch().then(function () {
        // For huge batches (e.g. 10,000 files), import immediately and let
        // computeSizeCollisionHashes refine duplicate hashes smoothly in the background.
        var preparePromise =
          supported.length <= 200
            ? store.attachCollisionHashes(supported)
            : Promise.resolve(supported);
        return preparePromise.then(function (prepared) {
          var res = store.upsertAssets(prepared, getManualSource(), {
            targetBinId: targetBinId
          });

          bus.emit("provider:imported", {
            providerId: "manual",
            added: res.added,
            updated: res.updated,
            duplicates: res.duplicates,
            skipped: skipped,
            targetBinId: targetBinId
          });

          return {
            added: res.added,
            updated: res.updated,
            duplicates: res.duplicates,
            skipped: skipped
          };
        });
      });
    }

    function importBrowserFileObjects(fileList, opts) {
      var o = opts || {};
      var targetBinId = o.targetBinId || null;
      var files = fileList || [];
      var items = [];
      var skipped = 0;

      var allowedExts = getActiveSupportedExtensions();
      for (var i = 0; i < files.length; i++) {
        var file = files[i];
        // In CEP with Node.js, File.path gives the true absolute disk path
        var localPath = file.path ? Paths.normalizeSlashes(file.path) : "";
        var nameOrPath = localPath || file.name;
        if (!Paths.isSupportedMediaPath(nameOrPath, allowedExts)) {
          skipped++;
          continue;
        }
        items.push({
          path: localPath || "browser://" + file.name,
          fileName: file.name,
          mediaType: Paths.getMediaKind(nameOrPath),
          sizeBytes: typeof file.size === "number" ? file.size : null,
          modifiedMs: typeof file.lastModified === "number" ? file.lastModified : null,
          previewUrl: localPath ? "" : global.URL.createObjectURL(file),
          status: "available"
        });
      }

      if (!items.length) {
        return { added: 0, updated: 0, duplicates: 0, skipped: skipped };
      }

      var res = store.upsertAssets(items, getManualSource(), {
        targetBinId: targetBinId
      });
      return {
        added: res.added,
        updated: res.updated,
        duplicates: res.duplicates,
        skipped: skipped
      };
    }

    function readAllDirectoryEntries(dirReader) {
      return new Promise(function (resolve) {
        var collected = [];
        function step() {
          dirReader.readEntries(function (batch) {
            if (!batch || !batch.length) {
              resolve(collected);
            } else {
              for (var i = 0; i < batch.length; i++) {
                collected.push(batch[i]);
              }
              step();
            }
          }, function () {
            resolve(collected);
          });
        }
        step();
      });
    }

    function walkWebEntry(entry, outFiles) {
      if (!entry) {
        return Promise.resolve();
      }
      if (entry.isFile) {
        return new Promise(function (resolve) {
          entry.file(function (file) {
            outFiles.push(file);
            resolve();
          }, function () {
            resolve();
          });
        });
      }
      if (entry.isDirectory) {
        var reader = entry.createReader();
        return readAllDirectoryEntries(reader).then(function (children) {
          return children.reduce(function (chain, child) {
            return chain.then(function () {
              return walkWebEntry(child, outFiles);
            });
          }, Promise.resolve());
        });
      }
      return Promise.resolve();
    }

    /**
     * Handles drops from OS Explorer/Finder directly onto the openImport panel.
     * Supports mixing individual audio/video files and whole media folders.
     */
    function handleDataTransferDrop(dataTransfer, opts) {
      if (!dataTransfer) {
        return Promise.resolve({ added: 0, updated: 0, duplicates: 0, skipped: 0, foldersAdded: 0 });
      }

      var o = opts || {};
      var targetBinId = o.targetBinId || null;
      var fsMod = Env.getNodeModule("fs");
      var droppedFiles = Array.prototype.slice.call(dataTransfer.files || []);
      var folderPaths = [];
      var filePaths = [];
      var hasDiskPaths =
        fsMod &&
        droppedFiles.some(function (f) {
          return Boolean(f && f.path);
        });

      if (hasDiskPaths) {
        for (var i = 0; i < droppedFiles.length; i++) {
          var p = droppedFiles[i] && droppedFiles[i].path;
          if (!p) {
            continue;
          }
          try {
            if (fsMod.statSync(p).isDirectory()) {
              folderPaths.push(p);
            } else {
              filePaths.push(p);
            }
          } catch (e) {
            filePaths.push(p);
          }
        }

        var totalFolders = folderPaths.length;
        return importFilePaths(filePaths, { targetBinId: targetBinId }).then(function (fileRes) {
          var folderResults = [];
          return folderPaths
            .reduce(function (chain, dir) {
              return chain.then(function () {
                if (!folderWatcher || typeof folderWatcher.addFolderSource !== "function") {
                  return;
                }
                return folderWatcher
                  .addFolderSource(dir, {
                    watch: Config.sources.watchAddedFolders,
                    parentBinId: targetBinId
                  })
                  .then(function (res) {
                    folderResults.push(res);
                  });
              });
            }, Promise.resolve())
            .then(function () {
              var added = fileRes.added || 0;
              var updated = fileRes.updated || 0;
              var duplicates = fileRes.duplicates || 0;
              for (var k = 0; k < folderResults.length; k++) {
                added += folderResults[k].added || 0;
                updated += folderResults[k].updated || 0;
                duplicates += folderResults[k].duplicates || 0;
              }
              return {
                added: added,
                updated: updated,
                duplicates: duplicates,
                skipped: fileRes.skipped || 0,
                foldersAdded: totalFolders
              };
            });
        });
      }

      // Browser fallback (including directory drops via webkitGetAsEntry)
      var items = Array.prototype.slice.call(dataTransfer.items || []);
      var entries = items
        .map(function (it) {
          return typeof it.webkitGetAsEntry === "function" ? it.webkitGetAsEntry() : null;
        })
        .filter(Boolean);

      if (entries.length) {
        var collected = [];
        return entries
          .reduce(function (chain, entry) {
            return chain.then(function () {
              return walkWebEntry(entry, collected);
            });
          }, Promise.resolve())
          .then(function () {
            var res = importBrowserFileObjects(collected, { targetBinId: targetBinId });
            return Object.assign(res, { foldersAdded: 0 });
          });
      }

      var browserRes = importBrowserFileObjects(droppedFiles, { targetBinId: targetBinId });
      return Promise.resolve(Object.assign(browserRes, { foldersAdded: 0 }));
    }

    function runWindowsRecycleBinBatch(batch, childProc, BufferCtor) {
      var payload = batch.map(function (item) {
        return { path: item.path, isDir: Boolean(item.isDir) };
      });
      var payloadB64 = BufferCtor.from(JSON.stringify(payload), "utf8").toString("base64");
      var psScript = [
        "$ErrorActionPreference = 'Stop'",
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
        "Add-Type -AssemblyName Microsoft.VisualBasic",
        "$items = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('" + payloadB64 + "')) | ConvertFrom-Json",
        "$results = @()",
        "foreach ($item in $items) {",
        "  $p = [string]$item.path",
        "  try {",
        "    if ($item.isDir) {",
        "      if (Test-Path -LiteralPath $p -PathType Container) {",
        "        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)",
        "      }",
        "    } else {",
        "      if (Test-Path -LiteralPath $p -PathType Leaf) {",
        "        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)",
        "      }",
        "    }",
        "    $results += [PSCustomObject]@{ path = $p; ok = $true; error = '' }",
        "  } catch {",
        "    $results += [PSCustomObject]@{ path = $p; ok = $false; error = $_.Exception.Message }",
        "  }",
        "}",
        "ConvertTo-Json -InputObject $results -Compress"
      ].join("\n");
      var cmdB64 = BufferCtor.from(psScript, "utf16le").toString("base64");

      return new Promise(function (resolve) {
        childProc.execFile(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", cmdB64],
          { windowsHide: true, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
          function (err, stdout, stderr) {
            var cleanOut = String(stdout || "").replace(/^\uFEFF/, "").trim();
            var parsed = null;
            if (cleanOut) {
              try {
                parsed = JSON.parse(cleanOut);
              } catch (eJson) {
                var arrIdx = cleanOut.indexOf("[");
                var objIdx = cleanOut.indexOf("{");
                var cutIdx = arrIdx !== -1 && (objIdx === -1 || arrIdx < objIdx) ? arrIdx : objIdx;
                if (cutIdx !== -1) {
                  try {
                    parsed = JSON.parse(cleanOut.slice(cutIdx));
                  } catch (eJson2) {}
                }
              }
            }
            if (parsed) {
              var arr = Array.isArray(parsed) ? parsed : [parsed];
              resolve(arr);
              return;
            }
            var errText = (err && err.message) || String(stderr || "").trim() || "PowerShell Recycle Bin deletion failed.";
            resolve(
              batch.map(function (entry) {
                return { path: entry.path, ok: false, error: errText };
              })
            );
          }
        );
      });
    }

    function runDarwinTrashBatch(batch, childProc) {
      var script = [
        "on run argv",
        '  set outLines to ""',
        "  repeat with p in argv",
        "    try",
        "      tell application \"Finder\" to delete (POSIX file (contents of p) as alias)",
        '      set outLines to outLines & "OK" & linefeed',
        "    on error errMsg",
        '      set outLines to outLines & "ERR:" & errMsg & linefeed',
        "    end try",
        "  end repeat",
        "  return outLines",
        "end run"
      ].join("\n");
      var args = ["-e", script].concat(
        batch.map(function (entry) {
          return entry.path;
        })
      );

      return new Promise(function (resolve) {
        childProc.execFile("osascript", args, { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 }, function (err, stdout, stderr) {
          var lines = String(stdout || "")
            .replace(/\r\n/g, "\n")
            .split("\n");
          if (err && !String(stdout || "").trim()) {
            var errMsg = err.message || String(stderr || "").trim() || "macOS Trash deletion failed.";
            resolve(
              batch.map(function (entry) {
                return { path: entry.path, ok: false, error: errMsg };
              })
            );
            return;
          }
          resolve(
            batch.map(function (entry, idx) {
              var line = String(lines[idx] || "").trim();
              if (line === "OK") {
                return { path: entry.path, ok: true, error: "" };
              }
              var detail = line.indexOf("ERR:") === 0 ? line.slice(4).trim() : line || (err && err.message) || "Failed to move item to Trash.";
              return { path: entry.path, ok: false, error: detail };
            })
          );
        });
      });
    }

    function runOsTrash(targets) {
      var childProc = Env.getNodeModule("child_process");
      var platform = getPlatform();
      if (!childProc || typeof childProc.execFile !== "function") {
        return Promise.resolve({
          ok: false,
          error: "Disk deletion requires CEP Node.js child_process runtime."
        });
      }

      var batches = [];
      for (var i = 0; i < targets.length; i += TRASH_BATCH_SIZE) {
        batches.push(targets.slice(i, i + TRASH_BATCH_SIZE));
      }

      if (platform === "win32") {
        var BufferCtor = getBufferCtor();
        if (!BufferCtor) {
          return Promise.resolve({
            ok: false,
            error: "PowerShell Recycle Bin execution requires Buffer support."
          });
        }
        var winResults = [];
        return batches
          .reduce(function (chain, batch) {
            return chain.then(function () {
              return runWindowsRecycleBinBatch(batch, childProc, BufferCtor).then(function (resList) {
                winResults = winResults.concat(resList);
              });
            });
          }, Promise.resolve())
          .then(function () {
            return { ok: true, results: winResults };
          });
      }

      if (platform === "darwin") {
        var macResults = [];
        return batches
          .reduce(function (chain, batch) {
            return chain.then(function () {
              return runDarwinTrashBatch(batch, childProc).then(function (resList) {
                macResults = macResults.concat(resList);
              });
            });
          }, Promise.resolve())
          .then(function () {
            return { ok: true, results: macResults };
          });
      }

      return Promise.resolve({
        ok: false,
        error: "OS Recycle Bin / Trash deletion is only supported on Windows and macOS."
      });
    }

    function collectDiskDeletionCandidates(paths, fsMod, pathMod) {
      var rawList = Array.isArray(paths) ? paths : [];
      var seen = Object.create(null);
      var existing = [];
      var missing = [];

      for (var i = 0; i < rawList.length; i++) {
        var raw = typeof rawList[i] === "string" ? rawList[i].trim() : "";
        if (!raw || /^browser:\/\//i.test(raw)) {
          continue;
        }
        var normalized = Paths.normalizeSlashes(raw);
        var pathKey = Paths.normalizePathKey(normalized);
        if (!pathKey || seen[pathKey]) {
          continue;
        }
        seen[pathKey] = true;

        var nativePath = Paths.toOsNativePath(raw);
        if (pathMod && typeof pathMod.normalize === "function") {
          nativePath = pathMod.normalize(nativePath);
        }

        var stat = null;
        try {
          stat = typeof fsMod.lstatSync === "function" ? fsMod.lstatSync(nativePath) : fsMod.statSync(nativePath);
        } catch (eStat) {
          missing.push(normalized);
          continue;
        }

        var isDir = Boolean(stat && stat.isDirectory());
        if (stat && typeof stat.isSymbolicLink === "function" && stat.isSymbolicLink()) {
          try {
            isDir = fsMod.statSync(nativePath).isDirectory();
          } catch (eSym) {
            isDir = false;
          }
        }
        existing.push({
          path: nativePath,
          normalizedPath: normalized,
          pathKey: pathKey,
          isDir: isDir
        });
      }

      existing.sort(function (a, b) {
        if (a.isDir !== b.isDir) {
          return a.isDir ? -1 : 1;
        }
        return a.pathKey.length - b.pathKey.length;
      });

      var dirRoots = [];
      var targets = [];
      var coveredByDirKey = Object.create(null);

      for (var j = 0; j < existing.length; j++) {
        var entry = existing[j];
        var enclosing = null;
        for (var d = 0; d < dirRoots.length; d++) {
          if (Paths.getRelativePath(dirRoots[d].normalizedPath, entry.normalizedPath) !== null) {
            enclosing = dirRoots[d];
            break;
          }
        }
        if (enclosing) {
          if (!coveredByDirKey[enclosing.pathKey]) {
            coveredByDirKey[enclosing.pathKey] = [];
          }
          coveredByDirKey[enclosing.pathKey].push(entry);
        } else {
          targets.push(entry);
          if (entry.isDir) {
            dirRoots.push(entry);
          }
        }
      }

      return {
        targets: targets,
        missing: missing,
        coveredByDirKey: coveredByDirKey
      };
    }

    function deletePathsFromDisk(paths, opts) {
      var prefs = store && typeof store.getPrefs === "function" ? store.getPrefs() : null;
      if (!Boolean(prefs && prefs.deleteFromDisk)) {
        return Promise.resolve({
          ok: false,
          deleted: [],
          missing: [],
          failed: [],
          error: "Disk deletion is disabled in Settings (deleteFromDisk is false)."
        });
      }
      if (!Boolean(opts && opts.confirmed)) {
        return Promise.resolve({
          ok: false,
          deleted: [],
          missing: [],
          failed: [],
          error: "Disk deletion requires explicit confirmation."
        });
      }

      var fsMod = Env.getNodeModule("fs");
      var pathMod = Env.getNodeModule("path");
      if (!fsMod) {
        return Promise.resolve({
          ok: false,
          deleted: [],
          missing: [],
          failed: [],
          error: "Disk deletion requires CEP Node.js runtime."
        });
      }

      var plan = collectDiskDeletionCandidates(paths, fsMod, pathMod);
      if (!plan.targets.length) {
        return Promise.resolve({
          ok: true,
          deleted: [],
          missing: plan.missing,
          failed: [],
          error: ""
        });
      }

      var runner = customTrashRunner || runOsTrash;
      return Promise.resolve()
        .then(function () {
          return runner(plan.targets, { platform: getPlatform() });
        })
        .then(
          function (runRes) {
            var deleted = [];
            var failed = [];
            var topError = "";

            function markDeleted(target) {
              deleted.push(target.normalizedPath);
              var covered = plan.coveredByDirKey[target.pathKey] || [];
              for (var c = 0; c < covered.length; c++) {
                deleted.push(covered[c].normalizedPath);
              }
            }

            function markFailed(target, message) {
              failed.push({
                path: target.normalizedPath,
                error: message || "Failed to move item to Trash."
              });
            }

            var itemResults = Array.isArray(runRes)
              ? runRes
              : runRes && Array.isArray(runRes.results)
              ? runRes.results
              : null;

            if (itemResults) {
              var resultByKey = Object.create(null);
              for (var r = 0; r < itemResults.length; r++) {
                var itemRes = itemResults[r];
                if (itemRes && itemRes.path) {
                  resultByKey[Paths.normalizePathKey(itemRes.path)] = itemRes;
                }
              }
              for (var t = 0; t < plan.targets.length; t++) {
                var target = plan.targets[t];
                var match = resultByKey[target.pathKey];
                if (!match && itemResults.length === plan.targets.length && itemResults[t] && !itemResults[t].path) {
                  match = itemResults[t];
                }
                if (match && match.ok) {
                  markDeleted(target);
                } else {
                  markFailed(target, (match && match.error) || (runRes && runRes.error));
                }
              }
            } else if (runRes && runRes.ok === false) {
              topError = runRes.error || "Failed to move items to Trash.";
              for (var f = 0; f < plan.targets.length; f++) {
                markFailed(plan.targets[f], topError);
              }
            } else if (runRes && Array.isArray(runRes.deleted)) {
              var deletedKeys = Object.create(null);
              for (var dk = 0; dk < runRes.deleted.length; dk++) {
                deletedKeys[Paths.normalizePathKey(runRes.deleted[dk])] = true;
              }
              var failedByKey = Object.create(null);
              if (Array.isArray(runRes.failed)) {
                for (var fk = 0; fk < runRes.failed.length; fk++) {
                  var fItem = runRes.failed[fk];
                  if (fItem && fItem.path) {
                    failedByKey[Paths.normalizePathKey(fItem.path)] = fItem.error || "Failed to move item to Trash.";
                  }
                }
              }
              for (var ti = 0; ti < plan.targets.length; ti++) {
                var targ = plan.targets[ti];
                if (deletedKeys[targ.pathKey]) {
                  markDeleted(targ);
                } else {
                  markFailed(targ, failedByKey[targ.pathKey] || runRes.error);
                }
              }
            } else {
              for (var okIdx = 0; okIdx < plan.targets.length; okIdx++) {
                markDeleted(plan.targets[okIdx]);
              }
            }

            if (deleted.length > 0) {
              bus.emit("provider:deleted-from-disk", {
                deleted: deleted,
                missing: plan.missing,
                failed: failed
              });
            }

            var finalOk = failed.length === 0 && !topError;
            return {
              ok: finalOk,
              deleted: deleted,
              missing: plan.missing,
              failed: failed,
              error: finalOk ? "" : topError || (failed[0] && failed[0].error) || "Failed to move one or more items to Trash."
            };
          },
          function (err) {
            var message = (err && err.message) || String(err || "Trash operation failed.");
            return {
              ok: false,
              deleted: [],
              missing: plan.missing,
              failed: plan.targets.map(function (t) {
                return { path: t.normalizedPath, error: message };
              }),
              error: message
            };
          }
        );
    }

    return {
      id: "manual",
      label: "Manual Files",
      importFilePaths: importFilePaths,
      importBrowserFileObjects: importBrowserFileObjects,
      handleDataTransferDrop: handleDataTransferDrop,
      deletePathsFromDisk: deletePathsFromDisk
    };
  }

  OpenImport.createManualProvider = createManualProvider;
})(window);
