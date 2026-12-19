(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Config = OpenImport.Config;
  var Env = OpenImport.Env;
  var Paths = OpenImport.Paths;

  /**
   * Bridge between the openImport HTML panel and Adobe Premiere Pro CEP / ExtendScript.
   * Falls back safely when previewed outside Premiere Pro in a standard browser.
   */
  function createPremiereBridge() {
    var csInterface = typeof global.CSInterface === "function" ? new global.CSInterface() : null;
    var hostLoaded = false;

    function isAvailable() {
      return Boolean(Env.getCepRuntime() || csInterface);
    }

    function escapeScriptString(value) {
      var json = JSON.stringify(String(value === undefined || value === null ? "" : value));
      var out = "";
      for (var i = 0; i < json.length; i++) {
        var code = json.charCodeAt(i);
        out += code > 126 ? "\\u" + ("0000" + code.toString(16)).slice(-4) : json.charAt(i);
      }
      return out;
    }

    function evalRaw(script) {
      return new Promise(function (resolve, reject) {
        var cep = Env.getCepRuntime();
        if (csInterface && typeof csInterface.evalScript === "function") {
          csInterface.evalScript(script, resolve);
          return;
        }
        if (cep && typeof cep.evalScript === "function") {
          cep.evalScript(script, resolve);
          return;
        }
        reject(new Error("Premiere Pro CEP runtime is not connected."));
      });
    }

    function getExtensionRoot() {
      var cep = Env.getCepRuntime();
      var p = "";
      if (csInterface && typeof global.SystemPath !== "undefined") {
        try {
          p = csInterface.getSystemPath(global.SystemPath.EXTENSION) || "";
        } catch (e) {}
      }
      if (!p && cep && typeof cep.getSystemPath === "function") {
        try {
          p = String(cep.getSystemPath("extension") || "");
        } catch (e2) {}
      }
      if (p) {
        try { p = decodeURI(p); } catch (eDec) {}
        p = p.replace(/^file:\/\/\/(?=[A-Za-z]:)/i, "").replace(/^file:/i, "");
      }
      return Paths.normalizeSlashes(p).replace(/\/+$/, "");
    }

    function ensureHostLoaded() {
      if (hostLoaded || !isAvailable()) {
        return Promise.resolve();
      }
      var root = getExtensionRoot();
      if (!root) {
        hostLoaded = true;
        return Promise.resolve();
      }
      var jsxPath = root + "/jsx/host.jsx";
      var loader =
        "(function(){if(typeof $.global.openImportHost==='undefined'){$.evalFile(" +
        escapeScriptString(jsxPath) +
        ");}return 'ok';})()";

      return evalRaw(loader).then(function () {
        hostLoaded = true;
      });
    }

    function callHost(methodName, args) {
      if (!isAvailable()) {
        return Promise.resolve({
          ok: false,
          code: "BROWSER_PREVIEW",
          message: "Running in standalone preview mode outside Premiere Pro."
        });
      }
      var argList = (args || []).map(function (arg) {
        return escapeScriptString(typeof arg === "string" ? arg : JSON.stringify(arg));
      });
      var script = "$.global.openImportHost." + methodName + "(" + argList.join(",") + ")";
      return ensureHostLoaded()
        .then(function () {
          return evalRaw(script);
        })
        .then(function (raw) {
          if (!raw || raw === "EvalScript error.") {
            return {
              ok: false,
              code: "EVALSCRIPT_ERROR",
              message: "Premiere Pro ExtendScript returned an evaluation error."
            };
          }
          try {
            return JSON.parse(raw);
          } catch (e) {
            return { ok: false, code: "BAD_RESPONSE", message: String(raw) };
          }
        })
        .catch(function (err) {
          return {
            ok: false,
            code: "BRIDGE_ERROR",
            message: err && err.message ? err.message : "Could not communicate with Premiere Pro."
          };
        });
    }

    function ping() {
      return callHost("ping", []);
    }

    function buildHostOptions(overrideOptions) {
      var extra = overrideOptions || {};
      var opts = Object.assign({}, Config.premiere, extra);
      if (Array.isArray(extra.binPath)) {
        opts.binPath = extra.binPath.slice();
      }
      if (typeof extra.mediaType === "string") {
        opts.mediaType = extra.mediaType;
      }
      if (extra.streamMode === "video" || extra.streamMode === "audio" || extra.streamMode === "both") {
        opts.streamMode = extra.streamMode;
      } else if (!opts.streamMode) {
        opts.streamMode = "both";
      }
      if (typeof extra.inSeconds === "number" && isFinite(extra.inSeconds)) {
        opts.inSeconds = extra.inSeconds;
      }
      if (typeof extra.outSeconds === "number" && isFinite(extra.outSeconds)) {
        opts.outSeconds = extra.outSeconds;
      }
      if (typeof extra.gainDb === "number" && isFinite(extra.gainDb)) {
        opts.gainDb = extra.gainDb;
      }
      if (typeof extra.imageDurationSec === "number" && isFinite(extra.imageDurationSec) && extra.imageDurationSec > 0) {
        opts.imageDurationSec = extra.imageDurationSec;
      }
      if (typeof extra.assetDurationSec === "number" && isFinite(extra.assetDurationSec) && extra.assetDurationSec > 0) {
        opts.assetDurationSec = extra.assetDurationSec;
      }
      if (typeof extra.hasBaseline === "boolean") {
        opts.hasBaseline = extra.hasBaseline;
      }
      if (extra.knownClipCounts && typeof extra.knownClipCounts === "object") {
        opts.knownClipCounts = extra.knownClipCounts;
      }
      return opts;
    }

    function placeMediaOnEmptyTrack(filePath, overrideOptions) {
      var opts = buildHostOptions(overrideOptions);
      return callHost("placeMediaOnEmptyTrack", [Paths.normalizeSlashes(filePath), JSON.stringify(opts)]);
    }

    function placeAudioOnEmptyTrack(filePath, overrideOptions) {
      var opts = buildHostOptions(overrideOptions);
      return callHost("placeAudioOnEmptyTrack", [Paths.normalizeSlashes(filePath), JSON.stringify(opts)]);
    }

    function upgradeDroppedSliceToFullHandles(slicePath, originalPath, overrideOptions) {
      var opts = buildHostOptions(overrideOptions);
      return callHost("upgradeDroppedSliceToFullHandles", [
        Paths.normalizeSlashes(slicePath),
        Paths.normalizeSlashes(originalPath),
        JSON.stringify(opts)
      ]);
    }

    function upgradeDroppedMogrtToTimeline(slicePath, mogrtPath, overrideOptions) {
      var opts = buildHostOptions(overrideOptions);
      return callHost("upgradeDroppedMogrtToTimeline", [
        Paths.normalizeSlashes(slicePath),
        Paths.normalizeSlashes(mogrtPath),
        JSON.stringify(opts)
      ]);
    }

    function snapshotSequenceClips(filePath) {
      return callHost("snapshotSequenceClips", [Paths.normalizeSlashes(filePath || "")]);
    }

    function applyDroppedMediaOptions(filePath, overrideOptions) {
      var opts = buildHostOptions(overrideOptions);
      return callHost("applyGainToDroppedClip", [Paths.normalizeSlashes(filePath), JSON.stringify(opts)]);
    }

    function applyGainToDroppedClip(filePath, overrideOptions) {
      return applyDroppedMediaOptions(filePath, overrideOptions);
    }

    function importAudioFiles(filePaths, overrideOptions) {
      var opts = buildHostOptions(overrideOptions);
      var normalized = filePaths.map(Paths.normalizeSlashes);
      return callHost("importAudioFiles", [JSON.stringify(normalized), JSON.stringify(opts)]);
    }

    function prepareImageDragDuration(filePath, durationSec) {
      if (!isAvailable()) {
        return Promise.resolve({ prepared: false });
      }
      return callHost("prepareImageDragDuration", [
        Paths.normalizeSlashes(filePath || ""),
        String(Number(durationSec) || 0)
      ]);
    }

    function restoreImageDragDuration() {
      if (!isAvailable()) {
        return Promise.resolve({ restored: false });
      }
      return callHost("restoreImageDragDuration", []);
    }

    /**
     * Populates HTML5 DataTransfer for CEP drag-and-drop into Premiere Pro
     * Timeline or Project panel using `com.adobe.cep.dnd.file.0`.
     * Uses pre-rendered trimmed / stream-isolated slice files for audio and video
     * whenever available on disk so Premiere shows and drops the exact duration.
     */
    function prepareTimelineDrag(dataTransfer, asset, streamMode, slicePathOverride) {
      if (!dataTransfer || !asset) {
        return { ok: false, usedSlice: false, slicePath: "", originalPath: "" };
      }
      var fsMod = Env.getNodeModule("fs");
      var mode = streamMode || "both";
      var hasAudioRangeTrim =
        asset.mediaType === "audio" &&
        typeof asset.inRatio === "number" &&
        typeof asset.outRatio === "number" &&
        asset.outRatio > asset.inRatio;
      var hasVideoRangeTrim =
        asset.mediaType === "video" &&
        typeof asset.inRatio === "number" &&
        typeof asset.outRatio === "number" &&
        asset.outRatio > asset.inRatio;
      var wantsStreamSplit = asset.mediaType === "video" && (mode === "video" || mode === "audio");
      var hasMogrtProxy = asset.mediaType === "mogrt" && Boolean(slicePathOverride);

      var candidateSlice = "";
      if (hasMogrtProxy || (slicePathOverride && (hasAudioRangeTrim || hasVideoRangeTrim || wantsStreamSplit))) {
        candidateSlice = slicePathOverride;
      } else if (hasAudioRangeTrim && asset.trimmedSlicePath && mode === "audio") {
        candidateSlice = asset.trimmedSlicePath;
      } else if (hasAudioRangeTrim && asset.trimmedSlicePath && asset.mediaType === "audio") {
        candidateSlice = asset.trimmedSlicePath;
      }

      if (candidateSlice && fsMod) {
        try {
          if (!fsMod.existsSync(Paths.toOsNativePath(candidateSlice))) {
            candidateSlice = "";
          }
        } catch (eExist) {
          candidateSlice = "";
        }
      }

      var usedSlice = Boolean(candidateSlice);
      var dragSourcePath = usedSlice ? candidateSlice : asset.path;
      if (!dragSourcePath || /^browser:\/\//i.test(dragSourcePath)) {
        return { ok: false, usedSlice: false, slicePath: "", originalPath: "" };
      }
      var nativePath = Paths.toOsNativePath(dragSourcePath);
      try {
        dataTransfer.effectAllowed = "copy";
        dataTransfer.setData("com.adobe.cep.dnd.file.0", nativePath);
        dataTransfer.setData("text/uri-list", Paths.toFileUrl(dragSourcePath));
        dataTransfer.setData("text/plain", nativePath);
        return {
          ok: true,
          usedSlice: usedSlice,
          slicePath: usedSlice ? candidateSlice : "",
          originalPath: asset.path
        };
      } catch (e) {
        return { ok: false, usedSlice: false, slicePath: "", originalPath: "" };
      }
    }

    function openNativeFileDialog(extsOverride) {
      if (global.cep && global.cep.fs && typeof global.cep.fs.showOpenDialogEx === "function") {
        var exts = Array.isArray(extsOverride) && extsOverride.length ? extsOverride : Config.supportedExtensions;
        var res = global.cep.fs.showOpenDialogEx(
          true,
          false,
          "Import Media Files",
          "",
          exts,
          "Media Files",
          "Import"
        );
        if (res && res.err === 0 && Array.isArray(res.data)) {
          return { supported: true, paths: res.data };
        }
        return { supported: true, paths: [] };
      }
      return { supported: false, paths: [] };
    }

    function openNativeFolderDialog() {
      if (global.cep && global.cep.fs && typeof global.cep.fs.showOpenDialogEx === "function") {
        var res = global.cep.fs.showOpenDialogEx(
          true,
          true,
          "Import Folder",
          "",
          null,
          "",
          "Select Folder"
        );
        if (res && res.err === 0 && Array.isArray(res.data)) {
          return { supported: true, paths: res.data };
        }
        return { supported: true, paths: [] };
      }
      return { supported: false, paths: [] };
    }

    function openSaveBackupDialog(defaultName) {
      var targetName = String(defaultName || "openImport-backup.json");
      var cepFs = global.cep && global.cep.fs ? global.cep.fs : null;
      if (cepFs && typeof cepFs.showSaveDialogEx === "function") {
        try {
          var res = cepFs.showSaveDialogEx(
            "Export openImport Backup",
            "",
            ["json"],
            targetName,
            "JSON (*.json)"
          );
          if (res && res.err === 0) {
            return Promise.resolve({
              supported: true,
              cancelled: !res.data,
              path: res.data ? String(res.data) : ""
            });
          }
        } catch (eCepSave) {}
      }
      if (isAvailable()) {
        return callHost("pickBackupSavePath", [targetName]).then(function (hostRes) {
          if (hostRes && hostRes.ok) {
            return {
              supported: true,
              cancelled: Boolean(hostRes.cancelled || !hostRes.path),
              path: hostRes.path ? String(hostRes.path) : ""
            };
          }
          return { supported: Boolean(cepFs), cancelled: true, path: "" };
        });
      }
      return Promise.resolve({ supported: false, cancelled: false, path: "" });
    }

    function openImportBackupDialog() {
      var cepFs = global.cep && global.cep.fs ? global.cep.fs : null;
      if (cepFs && typeof cepFs.showOpenDialogEx === "function") {
        try {
          var res = cepFs.showOpenDialogEx(
            false,
            false,
            "Import openImport Backup",
            "",
            ["json"],
            "JSON (*.json)",
            "Import"
          );
          if (res && res.err === 0) {
            var picked = Array.isArray(res.data) ? res.data[0] : res.data;
            return Promise.resolve({
              supported: true,
              cancelled: !picked,
              path: picked ? String(picked) : ""
            });
          }
        } catch (eCepOpen) {}
      }
      if (isAvailable()) {
        return callHost("pickBackupOpenPath", []).then(function (hostRes) {
          if (hostRes && hostRes.ok) {
            return {
              supported: true,
              cancelled: Boolean(hostRes.cancelled || !hostRes.path),
              path: hostRes.path ? String(hostRes.path) : ""
            };
          }
          return { supported: Boolean(cepFs), cancelled: true, path: "" };
        });
      }
      return Promise.resolve({ supported: false, cancelled: false, path: "" });
    }

    function disableContextMenu() {
      var cep = Env.getCepRuntime();
      try {
        if (csInterface && typeof csInterface.setContextMenuByJSON === "function") {
          csInterface.setContextMenuByJSON('{"menu":[]}', function () {});
        }
        if (csInterface && typeof csInterface.setContextMenu === "function") {
          csInterface.setContextMenu("<Menu></Menu>", function () {});
        } else if (cep && typeof cep.invokeAsync === "function") {
          cep.invokeAsync("setContextMenu", "<Menu></Menu>", function () {});
        }
      } catch (e) {}
    }

    function openExternalUrl(url) {
      if (!url) {
        return;
      }
      try {
        if (csInterface && typeof csInterface.openURLInDefaultBrowser === "function") {
          csInterface.openURLInDefaultBrowser(String(url));
          return;
        }
        var cep = Env.getCepRuntime();
        if (cep && typeof cep.util !== "undefined" && typeof cep.util.openURLInDefaultBrowser === "function") {
          cep.util.openURLInDefaultBrowser(String(url));
          return;
        }
      } catch (e) {}
      if (typeof global.open === "function") {
        global.open(String(url), "_blank", "noopener,noreferrer");
      }
    }

    return {
      isAvailable: isAvailable,
      disableContextMenu: disableContextMenu,
      openExternalUrl: openExternalUrl,
      ping: ping,
      projectUsage: function () { return callHost("projectUsage", []); },
      placeMediaOnEmptyTrack: placeMediaOnEmptyTrack,
      placeAudioOnEmptyTrack: placeAudioOnEmptyTrack,
      upgradeDroppedSliceToFullHandles: upgradeDroppedSliceToFullHandles,
      upgradeDroppedMogrtToTimeline: upgradeDroppedMogrtToTimeline,
      snapshotSequenceClips: snapshotSequenceClips,
      prepareImageDragDuration: prepareImageDragDuration,
      restoreImageDragDuration: restoreImageDragDuration,
      applyDroppedMediaOptions: applyDroppedMediaOptions,
      applyGainToDroppedClip: applyGainToDroppedClip,
      importMediaFiles: importAudioFiles,
      importAudioFiles: importAudioFiles,
      prepareTimelineDrag: prepareTimelineDrag,
      openNativeFileDialog: openNativeFileDialog,
      openNativeFolderDialog: openNativeFolderDialog,
      openSaveBackupDialog: openSaveBackupDialog,
      openImportBackupDialog: openImportBackupDialog
    };
  }

  OpenImport.createPremiereBridge = createPremiereBridge;
})(window);
