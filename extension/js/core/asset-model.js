(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Paths = OpenImport.Paths;

  var COPY_SUFFIX_RE = /\s*(?:\(\d+\)|\[\d+\]|-\s*copy(?:\s*\(\d+\))?|\s+copy(?:\s+\d+)?)$/i;

  /**
   * Strips OS duplicate download/copy suffixes (e.g. " (1)", " - Copy")
   * from an asset stem so duplicate comparison can identify renamed copies.
   */
  function normalizeDuplicateStem(name) {
    var s = String(name || "").trim();
    var prev;
    do {
      prev = s;
      s = s.replace(COPY_SUFFIX_RE, "").trim();
    } while (s !== prev);
    return s.toLowerCase();
  }

  function hasCopySuffix(name) {
    return COPY_SUFFIX_RE.test(String(name || "").trim());
  }

  /**
   * Normalized media asset descriptor (audio, video, or image) used across providers,
   * store, playback/preview engines, and UI.
   */
  function createSfxAsset(input) {
    var src = input && typeof input === "object" ? input : {};
    var pathStr = Paths.normalizeSlashes(src.path || "");
    var key = Paths.normalizePathKey(pathStr || src.id || src.name || "");
    var ext = (src.ext || Paths.getExtension(pathStr || src.name || "")).toLowerCase();
    var fileName = src.fileName || Paths.getBasename(pathStr || src.name || "Untitled");
    var title = src.name || Paths.getStem(fileName) || fileName;
    var mediaType =
      src.mediaType === "image" || src.mediaType === "video" || src.mediaType === "audio" || src.mediaType === "mogrt"
        ? src.mediaType
        : Paths.getMediaKind(pathStr || fileName || (ext ? "file." + ext : ""));
    var rawWidth = typeof src.videoWidth === "number" ? src.videoWidth : src.width;
    var rawHeight = typeof src.videoHeight === "number" ? src.videoHeight : src.height;

    return {
      id: src.id || "sfx_" + Paths.hashString(key),
      pathKey: key,
      path: pathStr,
      fileName: fileName,
      name: title,
      ext: ext,
      mediaType: mediaType,
      folder: src.folder || Paths.getFolderLabel(pathStr),
      sourceId: src.sourceId || "src_manual_files",
      binId: src.binId ? String(src.binId) : null,
      sizeBytes: typeof src.sizeBytes === "number" ? src.sizeBytes : null,
      modifiedMs: typeof src.modifiedMs === "number" ? src.modifiedMs : null,
      contentHash: typeof src.contentHash === "string" ? src.contentHash : "",
      durationSec: typeof src.durationSec === "number" ? src.durationSec : null,
      videoWidth:
        typeof rawWidth === "number" && isFinite(rawWidth) && rawWidth > 0
          ? Math.round(rawWidth)
          : null,
      videoHeight:
        typeof rawHeight === "number" && isFinite(rawHeight) && rawHeight > 0
          ? Math.round(rawHeight)
          : null,
      peaks: Array.isArray(src.peaks) ? src.peaks : null,
      inRatio: typeof src.inRatio === "number" ? Math.max(0, Math.min(1, src.inRatio)) : null,
      outRatio: typeof src.outRatio === "number" ? Math.max(0, Math.min(1, src.outRatio)) : null,
      trimmedSlicePath: typeof src.trimmedSlicePath === "string" ? src.trimmedSlicePath : "",
      gainDb:
        typeof src.gainDb === "number" && isFinite(src.gainDb)
          ? Math.max(-48, Math.min(15, Math.round(src.gainDb * 10) / 10))
          : null,
      favorite: Boolean(src.favorite),
      hasCustomName: Boolean(src.hasCustomName),
      lastUsedAt: typeof src.lastUsedAt === "number" && isFinite(src.lastUsedAt) ? src.lastUsedAt : 0,
      status: src.status || "available", // "available" | "missing"
      addedAt: typeof src.addedAt === "number" ? src.addedAt : Date.now(),
      // Ephemeral runtime-only fields (stripped in serializeAssetRecord)
      previewUrl: src.previewUrl || "",
      thumbnailUrl: src.thumbnailUrl || "",
      audioUnsupported: Boolean(src.audioUnsupported)
    };
  }

  /**
   * Normalized hierarchical Bin / Folder node descriptor.
   */
  function createBinNode(input) {
    var src = input && typeof input === "object" ? input : {};
    var name = String(src.name || "Untitled Bin").trim() || "Untitled Bin";
    var parentId = src.parentId ? String(src.parentId) : null;
    var sourceId = src.sourceId ? String(src.sourceId) : "";
    var rootPath = Paths.normalizeSlashes(src.rootPath || "");
    var relPath = Paths.normalizeSlashes(src.relPath || "").replace(/^\/+|\/+$/g, "");
    var seed = [
      parentId || "root",
      sourceId || "virtual",
      relPath || name.toLowerCase(),
      rootPath ? Paths.normalizePathKey(rootPath) : ""
    ].join("|");

    return {
      id: src.id ? String(src.id) : "bin_" + Paths.hashString(seed),
      name: name,
      parentId: parentId,
      sourceId: sourceId,
      rootPath: rootPath,
      relPath: relPath,
      isVirtual: Boolean(src.isVirtual),
      color: typeof src.color === "string" ? src.color.trim() : "",
      sortOrder: typeof src.sortOrder === "number" && isFinite(src.sortOrder) ? src.sortOrder : 0,
      createdAt: typeof src.createdAt === "number" && isFinite(src.createdAt) ? src.createdAt : Date.now()
    };
  }

  /**
   * Normalized source descriptor (manual files, watched folder, or future PC repo).
   */
  function createAssetSource(input) {
    var src = input && typeof input === "object" ? input : {};
    var rootPath = Paths.normalizeSlashes(src.rootPath || "");
    var kind = src.kind || "manual"; // "manual" | "folder" | "repository"
    var id =
      src.id ||
      (rootPath ? "src_" + Paths.hashString(kind + ":" + Paths.normalizePathKey(rootPath)) : "src_manual_files");

    return {
      id: id,
      kind: kind,
      providerId: src.providerId || kind,
      label: src.label || (rootPath ? Paths.getBasename(rootPath) : "Imported Files"),
      rootPath: rootPath,
      watch: Boolean(src.watch),
      autoDetected: Boolean(src.autoDetected),
      assetCount: typeof src.assetCount === "number" ? src.assetCount : 0,
      lastSyncedAt: typeof src.lastSyncedAt === "number" ? src.lastSyncedAt : Date.now(),
      lastError: src.lastError || ""
    };
  }

  OpenImport.Model = {
    createSfxAsset: createSfxAsset,
    createMediaAsset: createSfxAsset,
    createAssetSource: createAssetSource,
    createBinNode: createBinNode,
    normalizeDuplicateStem: normalizeDuplicateStem,
    hasCopySuffix: hasCopySuffix
  };
})(window);
