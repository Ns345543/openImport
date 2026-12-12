(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});

  function normalizeSlashes(input) {
    return String(input || "").replace(/\\/g, "/");
  }

  function trimTrailingSlashKeepRoot(input) {
    var s = normalizeSlashes(input);
    if (s === "/") {
      return "/";
    }
    return s.replace(/\/+$/, "");
  }

  function normalizePathKey(input) {
    var s = trimTrailingSlashKeepRoot(input);
    // Windows drive letters and UNC paths are case-insensitive
    if (/^[A-Za-z]:(?:\/|$)/.test(s) || /^\/\/[^/]/.test(s)) {
      return s.toLowerCase();
    }
    return s;
  }

  function toOsNativePath(input) {
    var s = String(input || "");
    if (/^[A-Za-z]:[\\/]/.test(s) || /^\\\\/.test(s) || /^\/\/[^/]/.test(s)) {
      return s.replace(/\//g, "\\");
    }
    return s;
  }

  function toFileUrl(localPath) {
    var normalized = normalizeSlashes(localPath);
    if (!normalized) {
      return "";
    }
    if (/^file:\/\//i.test(normalized) || /^blob:/i.test(normalized)) {
      return normalized;
    }
    if (/^\/\/[^/]/.test(normalized)) {
      return "file:" + encodeURI(normalized).replace(/#/g, "%23").replace(/\?/g, "%3F");
    }
    if (!normalized.startsWith("/")) {
      normalized = "/" + normalized;
    }
    return "file://" + encodeURI(normalized).replace(/#/g, "%23").replace(/\?/g, "%3F");
  }

  function getExtension(filePath) {
    var base = getBasename(filePath);
    var dot = base.lastIndexOf(".");
    if (dot <= 0 || dot === base.length - 1) {
      return "";
    }
    return base.slice(dot + 1).toLowerCase();
  }

  function getBasename(filePath) {
    var clean = normalizeSlashes(filePath).replace(/\/+$/, "");
    var idx = clean.lastIndexOf("/");
    return idx >= 0 ? clean.slice(idx + 1) : clean;
  }

  function getStem(filePath) {
    var base = getBasename(filePath);
    var dot = base.lastIndexOf(".");
    return dot > 0 ? base.slice(0, dot) : base;
  }

  function getDirname(filePath) {
    var clean = normalizeSlashes(filePath).replace(/\/+$/, "");
    var idx = clean.lastIndexOf("/");
    return idx > 0 ? clean.slice(0, idx) : "";
  }

  function getFolderLabel(filePath) {
    var dir = getDirname(filePath);
    if (!dir) {
      return "Imported Files";
    }
    var parts = dir.split("/").filter(Boolean);
    return parts.length ? parts[parts.length - 1] : dir;
  }

  function getMediaKind(filePath, videoExtensions, imageExtensions, mogrtExtensions) {
    var ext = getExtension(filePath);
    if (!ext) {
      return "audio";
    }
    var mogrtList =
      mogrtExtensions ||
      (OpenImport.Config && Array.isArray(OpenImport.Config.mogrtExtensions)
        ? OpenImport.Config.mogrtExtensions
        : ["mogrt"]);
    if (mogrtList.indexOf(ext) !== -1) {
      return "mogrt";
    }
    var imageList =
      imageExtensions ||
      (OpenImport.Config && Array.isArray(OpenImport.Config.imageExtensions)
        ? OpenImport.Config.imageExtensions
        : []);
    if (imageList.indexOf(ext) !== -1) {
      return "image";
    }
    var videoList =
      videoExtensions ||
      (OpenImport.Config && Array.isArray(OpenImport.Config.videoExtensions)
        ? OpenImport.Config.videoExtensions
        : []);
    return videoList.indexOf(ext) !== -1 ? "video" : "audio";
  }

  function isSupportedMediaPath(filePath, supportedList) {
    var ext = getExtension(filePath);
    if (!ext) {
      return false;
    }
    var list = supportedList || (OpenImport.Config && OpenImport.Config.supportedExtensions) || [];
    return list.indexOf(ext) !== -1;
  }

  function getRelativePath(rootDir, targetDir) {
    if (!rootDir || !targetDir) {
      return null;
    }
    var cleanRoot = trimTrailingSlashKeepRoot(rootDir);
    var cleanTarget = trimTrailingSlashKeepRoot(targetDir);
    var rootKey = normalizePathKey(cleanRoot);
    var targetKey = normalizePathKey(cleanTarget);
    if (!rootKey || !targetKey) {
      return null;
    }
    if (targetKey === rootKey) {
      return "";
    }
    if (rootKey === "/") {
      if (targetKey.charAt(0) !== "/") {
        return null;
      }
      return cleanTarget.replace(/^\/+/, "");
    }
    if (targetKey.indexOf(rootKey + "/") !== 0) {
      return null;
    }
    var rootSegCount = cleanRoot.split("/").length;
    return cleanTarget.split("/").slice(rootSegCount).join("/");
  }

  function formatDuration(seconds) {
    if (typeof seconds !== "number" || !isFinite(seconds) || seconds < 0) {
      return "--:--";
    }
    if (seconds < 60) {
      return "0:" + (seconds < 10 ? "0" : "") + seconds.toFixed(1);
    }
    var mins = Math.floor(seconds / 60);
    var rem = seconds - mins * 60;
    var wholeSec = Math.floor(rem);
    var tenths = Math.floor((rem - wholeSec) * 10);
    return (
      mins +
      ":" +
      (wholeSec < 10 ? "0" : "") +
      wholeSec +
      "." +
      tenths
    );
  }

  function formatBytes(bytes) {
    if (typeof bytes !== "number" || !isFinite(bytes) || bytes < 0) {
      return "";
    }
    if (bytes < 1024) {
      return bytes + " B";
    }
    if (bytes < 1024 * 1024) {
      return (bytes / 1024).toFixed(0) + " KB";
    }
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }

  function hashString(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  OpenImport.Paths = {
    normalizeSlashes: normalizeSlashes,
    normalizePathKey: normalizePathKey,
    toOsNativePath: toOsNativePath,
    toFileUrl: toFileUrl,
    getExtension: getExtension,
    getBasename: getBasename,
    getStem: getStem,
    getDirname: getDirname,
    getFolderLabel: getFolderLabel,
    getMediaKind: getMediaKind,
    isSupportedMediaPath: isSupportedMediaPath,
    isSupportedAudioPath: isSupportedMediaPath,
    getRelativePath: getRelativePath,
    formatDuration: formatDuration,
    formatBytes: formatBytes,
    hashString: hashString
  };
})(window);
