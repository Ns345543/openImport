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

    function statLocalFile(filePath) {
      var fsMod = Env.getNodeModule("fs");
      var nativePath = Paths.toOsNativePath(filePath);
      if (!fsMod) {
        return { sizeBytes: null, modifiedMs: null };
      }
      try {
        var st = fsMod.statSync(nativePath);
        return {
          sizeBytes: st.size,
          modifiedMs: Math.round(st.mtimeMs || Date.now())
        };
      } catch (e) {
        return { sizeBytes: null, modifiedMs: null };
      }
    }

    function importFilePaths(paths) {
      var supported = [];
      var skipped = 0;

      for (var i = 0; i < paths.length; i++) {
        var p = paths[i];
        if (!Paths.isSupportedAudioPath(p, Config.supportedExtensions)) {
          skipped++;
          continue;
        }
        var meta = statLocalFile(p);
        supported.push({
          path: Paths.normalizeSlashes(p),
          sizeBytes: meta.sizeBytes,
          modifiedMs: meta.modifiedMs,
          status: "available"
        });
      }

      if (!supported.length) {
        return Promise.resolve({ added: 0, updated: 0, duplicates: 0, skipped: skipped });
      }

      return store.attachCollisionHashes(supported).then(function (hashed) {
        var res = store.upsertAssets(hashed, {
          id: "src_manual_files",
          kind: "manual",
          providerId: "manual",
          label: "Selected Files",
          watch: false
        });

        bus.emit("provider:imported", {
          providerId: "manual",
          added: res.added,
          updated: res.updated,
          duplicates: res.duplicates,
          skipped: skipped
        });

        return {
          added: res.added,
          updated: res.updated,
          duplicates: res.duplicates,
          skipped: skipped
        };
      });
    }

    function importBrowserFileObjects(fileList) {
      var items = [];
      var skipped = 0;

      for (var i = 0; i < fileList.length; i++) {
        var file = fileList[i];
        // In CEP with Node.js, File.path gives the true absolute disk path
        var localPath = file.path ? Paths.normalizeSlashes(file.path) : "";
        var nameOrPath = localPath || file.name;
        if (!Paths.isSupportedAudioPath(nameOrPath, Config.supportedExtensions)) {
          skipped++;
          continue;
        }
        items.push({
          path: localPath || "browser://" + file.name,
          fileName: file.name,
          sizeBytes: typeof file.size === "number" ? file.size : null,
          modifiedMs: typeof file.lastModified === "number" ? file.lastModified : null,
          previewUrl: localPath ? "" : global.URL.createObjectURL(file),
          status: "available"
        });
      }

      if (!items.length) {
        return { added: 0, updated: 0, duplicates: 0, skipped: skipped };
      }

      var res = store.upsertAssets(items, {
        id: "src_manual_files",
        kind: "manual",
        providerId: "manual",
        label: "Selected Files",
        watch: false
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
     * Supports mixing individual audio files and whole SFX folders.
     */
    function handleDataTransferDrop(dataTransfer) {
      if (!dataTransfer) {
        return Promise.resolve({ added: 0, updated: 0, duplicates: 0, skipped: 0, foldersAdded: 0 });
      }

      var fsMod = Env.getNodeModule("fs");
      var droppedFiles = Array.prototype.slice.call(dataTransfer.files || []);
      var folderPaths = [];
      var filePaths = [];

      if (fsMod && droppedFiles.length && droppedFiles[0].path) {
        for (var i = 0; i < droppedFiles.length; i++) {
          var p = droppedFiles[i].path;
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
        return importFilePaths(filePaths).then(function (fileRes) {
          var folderResults = [];
          return folderPaths
            .reduce(function (chain, dir) {
              return chain.then(function () {
                return folderWatcher.addFolderSource(dir, { watch: Config.sources.watchAddedFolders }).then(function (res) {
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
            var res = importBrowserFileObjects(collected);
            return Object.assign(res, { foldersAdded: 0 });
          });
      }

      var browserRes = importBrowserFileObjects(droppedFiles);
      return Promise.resolve(Object.assign(browserRes, { foldersAdded: 0 }));
    }

    return {
      id: "manual",
      label: "Manual Files",
      importFilePaths: importFilePaths,
      importBrowserFileObjects: importBrowserFileObjects,
      handleDataTransferDrop: handleDataTransferDrop
    };
  }

  OpenImport.createManualProvider = createManualProvider;
})(window);
