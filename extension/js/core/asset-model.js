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
   * Normalized SFX asset descriptor used across providers, store, audio engine, and UI.
   */
  function createSfxAsset(input) {
    var pathStr = Paths.normalizeSlashes(input.path || "");
    var key = Paths.normalizePathKey(pathStr || input.id || input.name || "");
    var ext = (input.ext || Paths.getExtension(pathStr || input.name || "")).toLowerCase();
    var fileName = input.fileName || Paths.getBasename(pathStr || input.name || "Untitled");
    var title = input.name || Paths.getStem(fileName) || fileName;

    return {
      id: input.id || "sfx_" + Paths.hashString(key),
      pathKey: key,
      path: pathStr,
      fileName: fileName,
      name: title,
      ext: ext,
      folder: input.folder || Paths.getFolderLabel(pathStr),
      sourceId: input.sourceId || "manual-files",
      sizeBytes: typeof input.sizeBytes === "number" ? input.sizeBytes : null,
      modifiedMs: typeof input.modifiedMs === "number" ? input.modifiedMs : null,
      contentHash: typeof input.contentHash === "string" ? input.contentHash : "",
      durationSec: typeof input.durationSec === "number" ? input.durationSec : null,
      peaks: Array.isArray(input.peaks) ? input.peaks : null,
      inRatio: typeof input.inRatio === "number" ? Math.max(0, Math.min(1, input.inRatio)) : null,
      outRatio: typeof input.outRatio === "number" ? Math.max(0, Math.min(1, input.outRatio)) : null,
      trimmedSlicePath: typeof input.trimmedSlicePath === "string" ? input.trimmedSlicePath : "",
      gainDb: typeof input.gainDb === "number" && isFinite(input.gainDb) ? Math.max(-48, Math.min(15, Math.round(input.gainDb * 10) / 10)) : null,
      favorite: Boolean(input.favorite),
      lastUsedAt: typeof input.lastUsedAt === "number" && isFinite(input.lastUsedAt) ? input.lastUsedAt : 0,
      status: input.status || "available", // "available" | "missing"
      addedAt: typeof input.addedAt === "number" ? input.addedAt : Date.now(),
      // Optional runtime-only Blob URL when dropped in standalone browser preview mode
      previewUrl: input.previewUrl || ""
    };
  }

  /**
   * Normalized source descriptor (manual files, watched folder, or future PC repo).
   */
  function createAssetSource(input) {
    var rootPath = Paths.normalizeSlashes(input.rootPath || "");
    var kind = input.kind || "manual"; // "manual" | "folder" | "repository"
    var id =
      input.id ||
      (rootPath ? "src_" + Paths.hashString(kind + ":" + Paths.normalizePathKey(rootPath)) : "src_manual_files");

    return {
      id: id,
      kind: kind,
      providerId: input.providerId || kind,
      label: input.label || (rootPath ? Paths.getBasename(rootPath) : "Imported Files"),
      rootPath: rootPath,
      watch: Boolean(input.watch),
      autoDetected: Boolean(input.autoDetected),
      assetCount: typeof input.assetCount === "number" ? input.assetCount : 0,
      lastSyncedAt: typeof input.lastSyncedAt === "number" ? input.lastSyncedAt : Date.now(),
      lastError: input.lastError || ""
    };
  }

  OpenImport.Model = {
    createSfxAsset: createSfxAsset,
    createAssetSource: createAssetSource,
    normalizeDuplicateStem: normalizeDuplicateStem,
    hasCopySuffix: hasCopySuffix
  };
})(window);
