(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Config = OpenImport.Config;
  var Env = OpenImport.Env;
  var Paths = OpenImport.Paths;
  var Model = OpenImport.Model;

  /**
   * Persistent SFX library & source store.
   * Uses Node JSON storage in %APPDATA%/openImport/library.json when inside CEP
   * (so large SFX libraries do not hit localStorage size caps) and falls back
   * to localStorage in standalone browser mode.
   */
  function createLibraryStore(bus) {
    var assetsById = Object.create(null);
    var assetsByPathKey = Object.create(null);
    var sourcesById = Object.create(null);
    var binsById = Object.create(null);
    var excludedPathsBySource = Object.create(null);
    var binSeq = 0;
    var prefs = {
      volume: Config.ui.defaultVolume,
      layoutMode: Config.ui.layoutMode || "list",
      waveformStyle: "bars",
      sortBy: (Config.ui && Config.ui.sortBy) || "name-asc",
      accentColor: (Config.ui && Config.ui.defaultAccentColor) || "#e58e26",
      themePreset: "premiere",
      uiDensity: "normal",
      uiRadius: "rounded",
      liquidGlass: true,
      onboardingSeen: false,
      showCategoryBar: false,
      showMediaFilterBar: false,
      showTagsFeature: false,
      showFavoritesFeature: true,
      defaultGainDb: 0,
      uiScale: 1,
      showToasts: true,
      muted: false,
      deleteFromDisk: false,
      renameFilesOnDisk: false,
      imagePreviewEnabled: true,
      imagePreviewScale: 1,
      skippedUpdateVersion: "",
      imageDurationSec:
        Config.premiere && typeof Config.premiere.imageDurationSec === "number" && isFinite(Config.premiere.imageDurationSec) && Config.premiere.imageDurationSec >= 0
          ? Config.premiere.imageDurationSec
          : 0,
      defaultVideoImportMode:
        Config.premiere && (Config.premiere.defaultVideoImportMode === "video" || Config.premiere.defaultVideoImportMode === "audio")
          ? Config.premiere.defaultVideoImportMode
          : "both",
      enabledAudioFormats: null,
      categoryOrder:
        OpenImport.Categories && typeof OpenImport.Categories.getDefaultOrder === "function"
          ? OpenImport.Categories.getDefaultOrder()
          : null
    };
    var prefsStorageKey = Config.storage.prefsStorageKey || "openimport.prefs.v1";
    var saveTimer = null;
    var saveTimerDelay = 0;
    var hasUnsavedChanges = false;
    var isWritingAsync = false;
    var rerunAsyncWrite = false;
    var hashJobPromise = null;
    var hashJobQueued = false;
    var statsCache = null;
    var binStatsCache = Object.create(null);
    var assetsByBinCache = null;
    var directSubfolderCountCache = null;
    var childBinsByParentCache = null;
    var allAssetsCache = null;
    var masterAscCache = null;
    var masterDescCache = null;
    var queryEpoch = 0;
    var lastQueryCache = null;
    var nameCollator =
      typeof Intl !== "undefined" && Intl.Collator
        ? new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
        : null;

    function invalidateStats() {
      statsCache = null;
      binStatsCache = Object.create(null);
      assetsByBinCache = null;
      directSubfolderCountCache = null;
      childBinsByParentCache = null;
      allAssetsCache = null;
      masterAscCache = null;
      masterDescCache = null;
      lastQueryCache = null;
      queryEpoch++;
    }

    function compareNames(a, b) {
      if (nameCollator) {
        return nameCollator.compare(a.name, b.name);
      }
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    }

    function normalizeCategoryOrder(rawOrder) {
      if (OpenImport.Categories && typeof OpenImport.Categories.normalizeOrder === "function") {
        return OpenImport.Categories.normalizeOrder(rawOrder);
      }
      if (!Array.isArray(rawOrder)) {
        return null;
      }
      var seen = Object.create(null);
      var cleaned = [];
      for (var i = 0; i < rawOrder.length; i++) {
        if (typeof rawOrder[i] !== "string") {
          continue;
        }
        var id = rawOrder[i].trim().toLowerCase();
        if (id && id !== "all" && !seen[id]) {
          seen[id] = true;
          cleaned.push(id);
        }
      }
      return cleaned.length ? cleaned : null;
    }

    function applyPrefs(rawPrefs) {
      if (!rawPrefs || typeof rawPrefs !== "object") {
        return;
      }
      if (typeof rawPrefs.volume === "number") {
        prefs.volume = Math.max(0, Math.min(1, rawPrefs.volume));
      }
      if (rawPrefs.layoutMode === "list" || rawPrefs.layoutMode === "waves") {
        prefs.layoutMode = rawPrefs.layoutMode;
      }
      if (
        rawPrefs.waveformStyle === "bars" ||
        rawPrefs.waveformStyle === "envelope" ||
        rawPrefs.waveformStyle === "line" ||
        rawPrefs.waveformStyle === "blocks" ||
        rawPrefs.waveformStyle === "peaks"
      ) {
        prefs.waveformStyle = rawPrefs.waveformStyle;
      }
      if (typeof rawPrefs.showMediaFilterBar === "boolean") {
        prefs.showMediaFilterBar = rawPrefs.showMediaFilterBar;
      }
      if (typeof rawPrefs.showTagsFeature === "boolean") {
        prefs.showTagsFeature = rawPrefs.showTagsFeature;
      }
      if (typeof rawPrefs.showFavoritesFeature === "boolean") {
        prefs.showFavoritesFeature = rawPrefs.showFavoritesFeature;
      }
      if (typeof rawPrefs.sortBy === "string") {
        prefs.sortBy = rawPrefs.sortBy === "name" ? "name-asc" : rawPrefs.sortBy;
      }
      if (typeof rawPrefs.accentColor === "string") {
        prefs.accentColor =
          OpenImport.Theme && typeof OpenImport.Theme.normalizeHex === "function"
            ? OpenImport.Theme.normalizeHex(rawPrefs.accentColor)
            : rawPrefs.accentColor;
      }
      if (rawPrefs.themePreset === "premiere" || rawPrefs.themePreset === "material" || rawPrefs.themePreset === "oled") {
        prefs.themePreset = rawPrefs.themePreset;
      }
      if (rawPrefs.uiDensity === "compact" || rawPrefs.uiDensity === "normal" || rawPrefs.uiDensity === "spacious") {
        prefs.uiDensity = rawPrefs.uiDensity;
      }
      if (rawPrefs.uiRadius === "sharp" || rawPrefs.uiRadius === "rounded" || rawPrefs.uiRadius === "pill") {
        prefs.uiRadius = rawPrefs.uiRadius;
      }
      if (typeof rawPrefs.liquidGlass === "boolean") {
        prefs.liquidGlass = rawPrefs.liquidGlass;
      }
      if (typeof rawPrefs.onboardingSeen === "boolean") {
        prefs.onboardingSeen = rawPrefs.onboardingSeen;
      }
      if (typeof rawPrefs.showCategoryBar === "boolean") {
        prefs.showCategoryBar = rawPrefs.showCategoryBar;
      }
      if (typeof rawPrefs.defaultGainDb === "number" && isFinite(rawPrefs.defaultGainDb)) {
        prefs.defaultGainDb = Math.max(-48, Math.min(15, Math.round(rawPrefs.defaultGainDb * 10) / 10));
      }
      if (typeof rawPrefs.uiScale === "number" && isFinite(rawPrefs.uiScale)) {
        prefs.uiScale = Math.max(0.75, Math.min(1.15, Math.round(rawPrefs.uiScale * 100) / 100));
      }
      if (typeof rawPrefs.showToasts === "boolean") {
        prefs.showToasts = rawPrefs.showToasts;
      }
      if (typeof rawPrefs.muted === "boolean") {
        prefs.muted = rawPrefs.muted;
      }
      if (typeof rawPrefs.deleteFromDisk === "boolean") {
        prefs.deleteFromDisk = rawPrefs.deleteFromDisk;
      }
      if (typeof rawPrefs.renameFilesOnDisk === "boolean") {
        prefs.renameFilesOnDisk = rawPrefs.renameFilesOnDisk;
      }
      if (Object.prototype.hasOwnProperty.call(rawPrefs, "enabledAudioFormats")) {
        prefs.enabledAudioFormats = null;
      }
      if (typeof rawPrefs.imagePreviewEnabled === "boolean") {
        prefs.imagePreviewEnabled = rawPrefs.imagePreviewEnabled;
      }
      if (typeof rawPrefs.imagePreviewScale === "number" && isFinite(rawPrefs.imagePreviewScale)) {
        prefs.imagePreviewScale = Math.max(0.6, Math.min(1.6, Math.round(rawPrefs.imagePreviewScale * 100) / 100));
      }
      if (typeof rawPrefs.imageDurationSec === "number" && isFinite(rawPrefs.imageDurationSec) && rawPrefs.imageDurationSec >= 0) {
        prefs.imageDurationSec = Math.min(3600, Math.round(rawPrefs.imageDurationSec * 100) / 100);
      }
      if (rawPrefs.defaultVideoImportMode === "both" || rawPrefs.defaultVideoImportMode === "video" || rawPrefs.defaultVideoImportMode === "audio") {
        prefs.defaultVideoImportMode = rawPrefs.defaultVideoImportMode;
      }
      if (Object.prototype.hasOwnProperty.call(rawPrefs, "categoryOrder")) {
        prefs.categoryOrder = normalizeCategoryOrder(rawPrefs.categoryOrder);
      }
      if (typeof rawPrefs.skippedUpdateVersion === "string") {
        prefs.skippedUpdateVersion = rawPrefs.skippedUpdateVersion.trim();
      }
    }

    function readLocalPrefs() {
      if (!global.localStorage) {
        return null;
      }
      try {
        var raw = global.localStorage.getItem(prefsStorageKey);
        return raw ? JSON.parse(raw) : null;
      } catch (e) {
        return null;
      }
    }

    function saveLocalPrefs() {
      if (!global.localStorage) {
        return;
      }
      try {
        global.localStorage.setItem(prefsStorageKey, JSON.stringify(prefs));
      } catch (e) {
        // Ignore quota errors in the standalone browser preview.
      }
    }

    function getStorageFilePath() {
      var dir = Env.getUserDataDir();
      var pathMod = Env.getNodeModule("path");
      if (!dir || !pathMod) {
        return "";
      }
      return pathMod.join(dir, Config.storage.libraryFileName);
    }

    function serializeAssetRecord(a) {
      // Never persist ephemeral runtime blob URLs, thumbnails, or transient cache fields
      return {
        id: a.id,
        path: a.path,
        fileName: a.fileName,
        name: a.name,
        ext: a.ext,
        mediaType: a.mediaType || Paths.getMediaKind(a.path || a.fileName),
        folder: a.folder,
        sourceId: a.sourceId,
        binId: a.binId || null,
        sizeBytes: a.sizeBytes,
        modifiedMs: a.modifiedMs,
        contentHash: a.contentHash || "",
        durationSec: a.durationSec,
        videoWidth: typeof a.videoWidth === "number" && a.videoWidth > 0 ? a.videoWidth : null,
        videoHeight: typeof a.videoHeight === "number" && a.videoHeight > 0 ? a.videoHeight : null,
        peaks: Config.storage.persistWaveformPeaks ? a.peaks : undefined,
        inRatio: typeof a.inRatio === "number" ? a.inRatio : null,
        outRatio: typeof a.outRatio === "number" ? a.outRatio : null,
        trimmedSlicePath: a.trimmedSlicePath || "",
        gainDb: typeof a.gainDb === "number" && isFinite(a.gainDb) ? a.gainDb : null,
        favorite: Boolean(a.favorite),
        hasCustomName: Boolean(a.hasCustomName),
        lastUsedAt: typeof a.lastUsedAt === "number" && isFinite(a.lastUsedAt) ? a.lastUsedAt : 0,
        status: a.status,
        addedAt: a.addedAt
      };
    }

    function serializeExcludedPaths() {
      var out = {};
      var sourceIds = Object.keys(excludedPathsBySource).sort();
      for (var i = 0; i < sourceIds.length; i++) {
        var sid = sourceIds[i];
        var keys = Object.keys(excludedPathsBySource[sid] || {}).sort();
        if (keys.length) {
          out[sid] = keys;
        }
      }
      return out;
    }

    function serializeState() {
      var assets = [];
      var ids = Object.keys(assetsById);
      for (var i = 0; i < ids.length; i++) {
        assets.push(serializeAssetRecord(assetsById[ids[i]]));
      }

      var sources = Object.keys(sourcesById).map(function (id) {
        return sourcesById[id];
      });

      var bins = getAllBins();

      return {
        version: 2,
        updatedAt: Date.now(),
        prefs: getPrefs(),
        sources: sources,
        bins: bins,
        excludedPaths: serializeExcludedPaths(),
        assets: assets
      };
    }

    function buildSerializedJson() {
      return JSON.stringify(serializeState());
    }

    function writeSyncNow() {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      saveTimerDelay = 0;
      saveLocalPrefs();
      if (!hasUnsavedChanges) {
        return;
      }
      hasUnsavedChanges = false;
      var json = buildSerializedJson();
      var fsMod = Env.getNodeModule("fs");
      var filePath = getStorageFilePath();
      if (fsMod && filePath) {
        try {
          fsMod.writeFileSync(filePath, json, "utf8");
          return;
        } catch (err) {
          if (global.console) {
            global.console.error("openImport failed writing library file:", err);
          }
        }
      }
      try {
        global.localStorage.setItem(Config.storage.localStorageKey, json);
      } catch (eStorage) {
        // Ignore quota error in preview fallback
      }
    }

    function writeAsyncNow() {
      var fsMod = Env.getNodeModule("fs");
      var filePath = getStorageFilePath();
      if (!fsMod || !filePath || typeof fsMod.writeFile !== "function") {
        writeSyncNow();
        return;
      }
      if (isWritingAsync) {
        rerunAsyncWrite = true;
        return;
      }
      if (!hasUnsavedChanges) {
        return;
      }
      hasUnsavedChanges = false;
      isWritingAsync = true;
      var json = buildSerializedJson();
      fsMod.writeFile(filePath, json, "utf8", function (err) {
        isWritingAsync = false;
        if (err && global.console) {
          global.console.error("openImport failed async writing library file:", err);
        }
        if (rerunAsyncWrite || hasUnsavedChanges) {
          rerunAsyncWrite = false;
          writeAsyncNow();
        }
      });
    }

    function scheduleSave(delayMs) {
      var assetCountHint = allAssetsCache ? allAssetsCache.length : 0;
      var defaultDelay = assetCountHint > 2500 ? 1200 : 420;
      var delay = typeof delayMs === "number" && isFinite(delayMs) && delayMs >= 0 ? delayMs : defaultDelay;
      hasUnsavedChanges = true;
      if (saveTimer) {
        if (delay > defaultDelay && saveTimerDelay > 0 && saveTimerDelay <= defaultDelay) {
          return;
        }
        clearTimeout(saveTimer);
      }
      saveTimerDelay = delay;
      saveTimer = setTimeout(function () {
        saveTimer = null;
        saveTimerDelay = 0;
        writeAsyncNow();
      }, delay);
    }

    function isPathWithinRoot(candidatePathKey, rootPath) {
      return Boolean(candidatePathKey && rootPath && Paths.getRelativePath(rootPath, candidatePathKey) !== null);
    }

    function normalizeRelPath(relPath) {
      var cleaned = Paths.normalizeSlashes(relPath || "").replace(/^\/+|\/+$/g, "");
      return cleaned === "." ? "" : cleaned;
    }

    function joinSlashes(basePath, relPath) {
      var cleanBase = Paths.normalizeSlashes(basePath || "").replace(/\/+$/, "");
      var cleanRel = normalizeRelPath(relPath);
      if (!cleanBase) {
        return cleanRel;
      }
      if (!cleanRel) {
        return cleanBase;
      }
      return cleanBase + "/" + cleanRel;
    }

    function sortBinList(list) {
      list.sort(function (a, b) {
        var orderDiff = (a.sortOrder || 0) - (b.sortOrder || 0);
        if (orderDiff !== 0) {
          return orderDiff;
        }
        var nameDiff = compareNames(a, b);
        if (nameDiff !== 0) {
          return nameDiff;
        }
        return (a.createdAt || 0) - (b.createdAt || 0);
      });
      return list;
    }

    function getAllBins() {
      var ids = Object.keys(binsById);
      var out = new Array(ids.length);
      for (var i = 0; i < ids.length; i++) {
        out[i] = binsById[ids[i]];
      }
      return sortBinList(out);
    }

    function nextSortOrderForParent(parentId) {
      var targetParent = parentId ? String(parentId) : null;
      var maxOrder = -1;
      var ids = Object.keys(binsById);
      for (var i = 0; i < ids.length; i++) {
        var b = binsById[ids[i]];
        if ((b.parentId || null) === targetParent && typeof b.sortOrder === "number" && b.sortOrder > maxOrder) {
          maxOrder = b.sortOrder;
        }
      }
      return maxOrder + 1;
    }

    function isManualSourceId(sourceId) {
      if (!sourceId || sourceId === "src_manual_files" || sourceId === "manual-files") {
        return true;
      }
      var src = sourcesById[sourceId];
      return Boolean(src && src.kind === "manual");
    }

    function findSourceRootBin(sourceId) {
      if (!sourceId) {
        return null;
      }
      var ids = Object.keys(binsById);
      for (var i = 0; i < ids.length; i++) {
        var b = binsById[ids[i]];
        if (b.sourceId === sourceId && !normalizeRelPath(b.relPath)) {
          return b;
        }
      }
      return null;
    }

    function findBinBySourceRelPath(sourceId, relPath) {
      var targetRel = normalizeRelPath(relPath);
      if (!targetRel) {
        return findSourceRootBin(sourceId);
      }
      var src = sourcesById[sourceId];
      var targetFullKey =
        src && src.rootPath ? Paths.normalizePathKey(joinSlashes(src.rootPath, targetRel)) : "";
      var targetLower = targetRel.toLowerCase();
      var ids = Object.keys(binsById);
      for (var i = 0; i < ids.length; i++) {
        var b = binsById[ids[i]];
        if (b.sourceId !== sourceId) {
          continue;
        }
        var bRel = normalizeRelPath(b.relPath);
        if (!bRel) {
          continue;
        }
        if (targetFullKey && b.rootPath) {
          if (Paths.normalizePathKey(b.rootPath) === targetFullKey) {
            return b;
          }
        } else if (bRel.toLowerCase() === targetLower) {
          return b;
        }
      }
      return null;
    }

    function ensureManualRootBin() {
      var existing = binsById["bin_manual_imported_files"] || findSourceRootBin("src_manual_files") || findSourceRootBin("manual-files");
      if (existing) {
        return existing;
      }
      var bin = Model.createBinNode({
        id: "bin_manual_imported_files",
        name: "Imported Files",
        parentId: null,
        sourceId: "src_manual_files",
        rootPath: "",
        relPath: "",
        isVirtual: true,
        sortOrder: nextSortOrderForParent(null)
      });
      binsById[bin.id] = bin;
      return bin;
    }

    function ensureSourceRootBin(source, parentBinId) {
      if (!source || isManualSourceId(source.id)) {
        return ensureManualRootBin();
      }
      var existing = findSourceRootBin(source.id);
      if (existing) {
        return existing;
      }
      var targetParent = parentBinId && binsById[parentBinId] ? String(parentBinId) : null;
      var binId = "bin_src_" + Paths.hashString(source.id);
      if (binsById[binId]) {
        binId = binId + "_" + (++binSeq);
      }
      var bin = Model.createBinNode({
        id: binId,
        name: source.label || (source.rootPath ? Paths.getBasename(source.rootPath) : "Folder"),
        parentId: targetParent,
        sourceId: source.id,
        rootPath: source.rootPath || "",
        relPath: "",
        isVirtual: !source.rootPath,
        sortOrder: nextSortOrderForParent(targetParent)
      });
      binsById[bin.id] = bin;
      return bin;
    }

    function findIndependentSourceAtPath(dirPathKey, ownerSourceId) {
      if (!dirPathKey) {
        return null;
      }
      var sourceIds = Object.keys(sourcesById);
      for (var i = 0; i < sourceIds.length; i++) {
        var sid = sourceIds[i];
        if (sid === ownerSourceId) {
          continue;
        }
        var src = sourcesById[sid];
        if (
          src &&
          (src.kind === "folder" || src.kind === "repository") &&
          src.rootPath &&
          Paths.normalizePathKey(src.rootPath) === dirPathKey
        ) {
          return src;
        }
      }
      return null;
    }

    function findVirtualChildByName(parentId, segName) {
      var targetParent = parentId ? String(parentId) : null;
      var lowerName = String(segName || "").toLowerCase();
      var ids = Object.keys(binsById);
      for (var i = 0; i < ids.length; i++) {
        var b = binsById[ids[i]];
        if ((b.parentId || null) === targetParent && b.isVirtual && !b.sourceId && b.name.toLowerCase() === lowerName) {
          return b;
        }
      }
      return null;
    }

    function addExcludedPath(sourceId, pathOrKey) {
      if (!sourceId || !pathOrKey) {
        return;
      }
      var key = Paths.normalizePathKey(pathOrKey);
      if (!key || /^browser:\/\//i.test(key)) {
        return;
      }
      if (!excludedPathsBySource[sourceId]) {
        excludedPathsBySource[sourceId] = Object.create(null);
      }
      excludedPathsBySource[sourceId][key] = true;
    }

    function removeExcludedPath(sourceId, pathOrKey) {
      if (!sourceId || !pathOrKey || !excludedPathsBySource[sourceId]) {
        return;
      }
      var key = Paths.normalizePathKey(pathOrKey);
      delete excludedPathsBySource[sourceId][key];
      if (!Object.keys(excludedPathsBySource[sourceId]).length) {
        delete excludedPathsBySource[sourceId];
      }
    }

    function matchesExcludedMap(map, normKey) {
      if (!map || !normKey) {
        return false;
      }
      var cur = normKey;
      while (cur) {
        if (map[cur]) {
          return true;
        }
        var slash = cur.lastIndexOf("/");
        if (slash <= 0) {
          break;
        }
        cur = cur.slice(0, slash);
        if (/^[A-Za-z]:$/.test(cur)) {
          if (map[cur]) {
            return true;
          }
          break;
        }
      }
      return false;
    }

    function isPathExcluded(sourceId, pathKey) {
      var key = Paths.normalizePathKey(pathKey);
      if (!key) {
        return false;
      }
      if (sourceId) {
        return Boolean(excludedPathsBySource[sourceId] && matchesExcludedMap(excludedPathsBySource[sourceId], key));
      }
      var sourceIds = Object.keys(excludedPathsBySource);
      for (var i = 0; i < sourceIds.length; i++) {
        if (matchesExcludedMap(excludedPathsBySource[sourceIds[i]], key)) {
          return true;
        }
      }
      return false;
    }

    function restoreExcludedPaths(sourceId) {
      var cleared = 0;
      if (sourceId) {
        if (excludedPathsBySource[sourceId]) {
          cleared = Object.keys(excludedPathsBySource[sourceId]).length;
          delete excludedPathsBySource[sourceId];
        }
      } else {
        var sourceIds = Object.keys(excludedPathsBySource);
        for (var i = 0; i < sourceIds.length; i++) {
          cleared += Object.keys(excludedPathsBySource[sourceIds[i]] || {}).length;
        }
        excludedPathsBySource = Object.create(null);
      }
      if (cleared > 0) {
        scheduleSave();
        bus.emit("sources:changed", { sourceId: sourceId || "" });
      }
      return cleared;
    }

    function getExcludedPathsCount(sourceId) {
      if (sourceId) {
        return excludedPathsBySource[sourceId] ? Object.keys(excludedPathsBySource[sourceId]).length : 0;
      }
      var total = 0;
      var sourceIds = Object.keys(excludedPathsBySource);
      for (var i = 0; i < sourceIds.length; i++) {
        total += Object.keys(excludedPathsBySource[sourceIds[i]] || {}).length;
      }
      return total;
    }

    function buildSourceBinLookup(sourceId) {
      var byRel = Object.create(null);
      var byFullKey = Object.create(null);
      var byParentAndName = Object.create(null);
      var ids = Object.keys(binsById);
      for (var i = 0; i < ids.length; i++) {
        var b = binsById[ids[i]];
        if (!b) {
          continue;
        }
        var pKey = (b.parentId || "root") + "\x00" + String(b.name || "").trim().toLowerCase();
        if (!byParentAndName[pKey]) {
          byParentAndName[pKey] = b;
        }
        if (b.sourceId !== sourceId) {
          continue;
        }
        var bRel = normalizeRelPath(b.relPath);
        if (!bRel) {
          continue;
        }
        byRel[bRel.toLowerCase()] = b;
        if (b.rootPath) {
          byFullKey[Paths.normalizePathKey(b.rootPath)] = b;
        }
      }
      return { byRel: byRel, byFullKey: byFullKey, byParentAndName: byParentAndName };
    }

    function ensureFolderPath(source, relDir, opts) {
      var options = opts || {};
      var rootBin = options.rootBin || ensureSourceRootBin(source, options.parentBinId);
      var normRel = normalizeRelPath(relDir);
      if (!normRel) {
        return rootBin;
      }
      var lookup = options.binLookup || null;
      if (lookup && !options.respectExclusions && !options.skipIndependentSources) {
        var directFullKey = source.rootPath ? Paths.normalizePathKey(joinSlashes(source.rootPath, normRel)) : "";
        var cachedDirect =
          (directFullKey && lookup.byFullKey[directFullKey]) ||
          lookup.byRel[normRel.toLowerCase()];
        if (cachedDirect) {
          return cachedDirect;
        }
      }

      var parts = normRel.split("/").filter(Boolean);
      var curBin = rootBin;
      var cumRel = "";

      for (var i = 0; i < parts.length; i++) {
        var seg = parts[i];
        cumRel = cumRel ? cumRel + "/" + seg : seg;
        var dirFullPath = source.rootPath ? joinSlashes(source.rootPath, cumRel) : "";
        var dirPathKey = dirFullPath ? Paths.normalizePathKey(dirFullPath) : "";

        if (options.respectExclusions !== false && dirPathKey && isPathExcluded(source.id, dirPathKey)) {
          return null;
        }
        if (options.skipIndependentSources && dirPathKey && findIndependentSourceAtPath(dirPathKey, source.id)) {
          return null;
        }

        var existing = null;
        if (lookup) {
          var vKey = (curBin.id || "root") + "\x00" + seg.toLowerCase();
          existing =
            (dirPathKey && lookup.byFullKey[dirPathKey]) ||
            lookup.byRel[cumRel.toLowerCase()] ||
            lookup.byParentAndName[vKey] ||
            null;
        } else {
          existing = findBinBySourceRelPath(source.id, cumRel) || findVirtualChildByName(curBin.id, seg);
        }
        if (existing) {
          curBin = existing;
          continue;
        }

        var childId = "bin_dir_" + Paths.hashString(source.id + "|" + (dirPathKey || cumRel.toLowerCase()));
        if (binsById[childId]) {
          childId = childId + "_" + (++binSeq);
        }
        var child = Model.createBinNode({
          id: childId,
          name: seg,
          parentId: curBin.id,
          sourceId: source.id,
          rootPath: dirFullPath,
          relPath: cumRel,
          isVirtual: !source.rootPath,
          sortOrder: nextSortOrderForParent(curBin.id)
        });
        binsById[child.id] = child;
        if (lookup) {
          lookup.byRel[cumRel.toLowerCase()] = child;
          if (dirPathKey) {
            lookup.byFullKey[dirPathKey] = child;
          }
          lookup.byParentAndName[(curBin.id || "root") + "\x00" + seg.toLowerCase()] = child;
        }
        curBin = child;
      }
      return curBin;
    }

    function extractRelDirFromFolderString(folderStr, rootLabel) {
      var cleanFolder = normalizeRelPath(folderStr);
      if (!cleanFolder) {
        return "";
      }
      var slashIdx = cleanFolder.indexOf("/");
      if (slashIdx <= 0) {
        return "";
      }
      var firstSeg = cleanFolder.slice(0, slashIdx);
      if (rootLabel && firstSeg.toLowerCase() === String(rootLabel).trim().toLowerCase()) {
        return normalizeRelPath(cleanFolder.slice(slashIdx + 1));
      }
      return "";
    }

    function resolveBinIdForSourceAsset(source, asset, rootBin, binLookup) {
      if (!source || isManualSourceId(source.id)) {
        return ensureManualRootBin().id;
      }
      var relDir = "";
      if (source.rootPath && asset.path) {
        var dir = Paths.getDirname(asset.path);
        var relFromPath = dir ? Paths.getRelativePath(source.rootPath, dir) : null;
        if (relFromPath !== null) {
          relDir = relFromPath;
        }
      }
      if (!relDir && asset.folder) {
        relDir = extractRelDirFromFolderString(asset.folder, source.label);
      }
      if (!relDir) {
        return (rootBin || ensureSourceRootBin(source)).id;
      }
      var targetBin = ensureFolderPath(source, relDir, {
        rootBin: rootBin,
        binLookup: binLookup,
        respectExclusions: false,
        skipIndependentSources: false
      });
      return (targetBin || rootBin || ensureSourceRootBin(source)).id;
    }

    function ensureVirtualFolderChain(parts) {
      if (!parts || !parts.length) {
        return ensureManualRootBin();
      }
      var parentId = null;
      var curBin = null;
      for (var i = 0; i < parts.length; i++) {
        var name = String(parts[i] || "").trim();
        if (!name) {
          continue;
        }
        var found = null;
        var ids = Object.keys(binsById);
        for (var j = 0; j < ids.length; j++) {
          var b = binsById[ids[j]];
          if ((b.parentId || null) === parentId && b.name.toLowerCase() === name.toLowerCase()) {
            found = b;
            break;
          }
        }
        if (!found) {
          var bid = "bin_v_" + Paths.hashString((parentId || "root") + "|" + name.toLowerCase());
          if (binsById[bid]) {
            bid = bid + "_" + (++binSeq);
          }
          found = Model.createBinNode({
            id: bid,
            name: name,
            parentId: parentId,
            sourceId: "",
            rootPath: "",
            relPath: "",
            isVirtual: true,
            sortOrder: nextSortOrderForParent(parentId)
          });
          binsById[found.id] = found;
        }
        curBin = found;
        parentId = found.id;
      }
      return curBin || ensureManualRootBin();
    }

    function migrateV1ToV2() {
      var sourceIds = Object.keys(sourcesById);
      for (var s = 0; s < sourceIds.length; s++) {
        var src = sourcesById[sourceIds[s]];
        if (src && (src.kind === "folder" || src.kind === "repository")) {
          ensureSourceRootBin(src);
        }
      }

      var ids = Object.keys(assetsById);
      for (var i = 0; i < ids.length; i++) {
        var asset = assetsById[ids[i]];
        if (asset.binId && binsById[asset.binId]) {
          continue;
        }
        var owner = sourcesById[asset.sourceId];
        if (owner && (owner.kind === "folder" || owner.kind === "repository")) {
          asset.binId = resolveBinIdForSourceAsset(owner, asset, findSourceRootBin(owner.id));
        } else if (isManualSourceId(asset.sourceId)) {
          asset.binId = ensureManualRootBin().id;
        } else if (asset.folder && asset.folder.indexOf("/") !== -1) {
          var parts = normalizeRelPath(asset.folder).split("/").filter(Boolean);
          asset.binId = ensureVirtualFolderChain(parts).id;
        } else {
          asset.binId = ensureManualRootBin().id;
        }
      }
    }

    function hydrateExcludedPaths(rawExcluded) {
      excludedPathsBySource = Object.create(null);
      if (!rawExcluded || typeof rawExcluded !== "object") {
        return;
      }
      var sourceIds = Object.keys(rawExcluded);
      for (var i = 0; i < sourceIds.length; i++) {
        var sid = sourceIds[i];
        var entry = rawExcluded[sid];
        if (Array.isArray(entry)) {
          for (var j = 0; j < entry.length; j++) {
            addExcludedPath(sid, entry[j]);
          }
        } else if (entry && typeof entry === "object") {
          var keys = Object.keys(entry);
          for (var k = 0; k < keys.length; k++) {
            if (entry[keys[k]]) {
              addExcludedPath(sid, keys[k]);
            }
          }
        }
      }
    }

    function hydrate(raw) {
      assetsById = Object.create(null);
      assetsByPathKey = Object.create(null);
      sourcesById = Object.create(null);
      binsById = Object.create(null);
      excludedPathsBySource = Object.create(null);
      invalidateStats();

      if (!raw || typeof raw !== "object") {
        return false;
      }
      applyPrefs(raw.prefs);

      if (Array.isArray(raw.sources)) {
        for (var s = 0; s < raw.sources.length; s++) {
          var src = Model.createAssetSource(raw.sources[s]);
          sourcesById[src.id] = src;
        }
      }

      var isV2Payload =
        (Number(raw.version || 0) >= 2 || Number(raw.formatVersion || 0) >= 2) &&
        Array.isArray(raw.bins);

      if (isV2Payload) {
        for (var b = 0; b < raw.bins.length; b++) {
          var bin = Model.createBinNode(raw.bins[b]);
          binsById[bin.id] = bin;
        }
        hydrateExcludedPaths(raw.excludedPaths);
      }

      if (Array.isArray(raw.assets)) {
        for (var i = 0; i < raw.assets.length; i++) {
          var item = Model.createSfxAsset(raw.assets[i]);
          if (item.pathKey) {
            assetsById[item.id] = item;
            assetsByPathKey[item.pathKey] = item.id;
          }
        }
      }

      if (!isV2Payload) {
        migrateV1ToV2();
      } else {
        // Ensure any asset with missing/orphaned binId still attaches cleanly
        var assetIds = Object.keys(assetsById);
        for (var k = 0; k < assetIds.length; k++) {
          var a = assetsById[assetIds[k]];
          if (!a.binId || !binsById[a.binId]) {
            var owner = sourcesById[a.sourceId];
            a.binId =
              owner && (owner.kind === "folder" || owner.kind === "repository")
                ? resolveBinIdForSourceAsset(owner, a, findSourceRootBin(owner.id))
                : ensureManualRootBin().id;
          }
        }
      }

      recountSources();
      return !isV2Payload;
    }

    function assetBelongsToSource(asset, source) {
      if (!asset || !source) {
        return false;
      }
      if (asset.sourceId === source.id) {
        return true;
      }
      if ((source.kind === "folder" || source.kind === "repository") && source.rootPath && asset.pathKey) {
        return isPathWithinRoot(asset.pathKey, source.rootPath);
      }
      return false;
    }

    function recountSources() {
      var sourceIds = Object.keys(sourcesById);
      var countMap = Object.create(null);
      var folderSources = [];
      for (var s = 0; s < sourceIds.length; s++) {
        var sid = sourceIds[s];
        countMap[sid] = 0;
        var srcObj = sourcesById[sid];
        if (srcObj && (srcObj.kind === "folder" || srcObj.kind === "repository") && srcObj.rootPath) {
          folderSources.push(srcObj);
        }
      }
      var ids = Object.keys(assetsById);
      for (var i = 0; i < ids.length; i++) {
        var asset = assetsById[ids[i]];
        var matched = false;
        var aSid = asset.sourceId === "manual-files" ? "src_manual_files" : asset.sourceId;
        if (aSid && countMap[aSid] !== undefined) {
          countMap[aSid]++;
          matched = true;
        }
        if (asset.pathKey && folderSources.length) {
          for (var f = 0; f < folderSources.length; f++) {
            var fs = folderSources[f];
            if (fs.id === aSid && matched) {
              continue;
            }
            if (isPathWithinRoot(asset.pathKey, fs.rootPath)) {
              countMap[fs.id]++;
            }
          }
        }
      }
      for (var u = 0; u < sourceIds.length; u++) {
        sourcesById[sourceIds[u]].assetCount = countMap[sourceIds[u]] || 0;
      }
    }

    function runHashWorkerPool(jobs, concurrency, yieldEveryMs) {
      if (!jobs.length) {
        return Promise.resolve();
      }
      var limit = Math.max(1, Math.min(concurrency || 4, jobs.length));
      var cursor = 0;
      var lastYield = Date.now();

      function runNext() {
        if (cursor >= jobs.length) {
          return Promise.resolve();
        }
        var job = jobs[cursor++];
        return Promise.resolve(job()).then(function () {
          var now = Date.now();
          if (yieldEveryMs > 0 && now - lastYield >= yieldEveryMs) {
            lastYield = now;
            return new Promise(function (resolve) {
              setTimeout(function () {
                resolve(runNext());
              }, 16);
            });
          }
          return runNext();
        });
      }

      var workers = [];
      for (var w = 0; w < limit; w++) {
        workers.push(runNext());
      }
      return Promise.all(workers);
    }

    /**
     * Computes SHA-1 content hashes only for assets that share an identical byte size
     * with another asset, enabling accurate deduplication without scanning unique files.
     */
    function computeSizeCollisionHashes() {
      if (hashJobPromise) {
        hashJobQueued = true;
        return hashJobPromise;
      }
      var fsMod = Env.getNodeModule("fs");
      var cryptoMod = Env.getNodeModule("crypto");
      if (!fsMod || !cryptoMod) {
        return Promise.resolve(0);
      }

      var groups = Object.create(null);
      var ids = Object.keys(assetsById);
      for (var i = 0; i < ids.length; i++) {
        var a = assetsById[ids[i]];
        if (!a || !a.path || /^browser:\/\//i.test(a.path) || typeof a.sizeBytes !== "number" || a.sizeBytes <= 0) {
          continue;
        }
        var sizeKey = String(a.sizeBytes);
        if (!groups[sizeKey]) {
          groups[sizeKey] = [];
        }
        groups[sizeKey].push(a);
      }

      var candidates = [];
      var sizeKeys = Object.keys(groups);
      for (var s = 0; s < sizeKeys.length; s++) {
        var group = groups[sizeKeys[s]];
        if (group.length > 1) {
          for (var g = 0; g < group.length; g++) {
            if (!group[g].contentHash) {
              candidates.push(group[g]);
            }
          }
        }
      }

      if (!candidates.length) {
        return Promise.resolve(0);
      }

      var updatedHashes = 0;
      var hashJobs = candidates.map(function (item) {
        return function () {
          return hashFilePath(item.path).then(function (digest) {
            if (assetsById[item.id] && digest) {
              assetsById[item.id].contentHash = digest;
              updatedHashes++;
            }
          });
        };
      });

      hashJobPromise = runHashWorkerPool(hashJobs, 3, 24)
        .then(function () {
          hashJobPromise = null;
          if (updatedHashes > 0) {
            invalidateStats();
            scheduleSave();
            bus.emit("library:changed", { added: 0, updated: updatedHashes, removed: 0 });
          }
          if (hashJobQueued) {
            hashJobQueued = false;
            return computeSizeCollisionHashes().then(function (more) {
              return updatedHashes + more;
            });
          }
          return updatedHashes;
        });

      return hashJobPromise;
    }

    function hashFilePath(filePath) {
      var fsMod = Env.getNodeModule("fs");
      var cryptoMod = Env.getNodeModule("crypto");
      if (!fsMod || !cryptoMod || !filePath || /^browser:\/\//i.test(filePath)) {
        return Promise.resolve("");
      }
      return new Promise(function (resolve) {
        var nativePath = Paths.toOsNativePath(filePath);
        if (!fsMod.existsSync(nativePath)) {
          resolve("");
          return;
        }
        try {
          var hash = cryptoMod.createHash("sha1");
          var stream = fsMod.createReadStream(nativePath);
          stream.on("data", function (chunk) {
            hash.update(chunk);
          });
          stream.on("end", function () {
            resolve(hash.digest("hex") || "");
          });
          stream.on("error", function () {
            resolve("");
          });
        } catch (e) {
          resolve("");
        }
      });
    }

    /**
     * Resolves SHA-1 hashes before importing for any incoming items whose byte size
     * collides with another incoming item or an existing item in the library.
     */
    function attachCollisionHashes(incomingList) {
      var fsMod = Env.getNodeModule("fs");
      var cryptoMod = Env.getNodeModule("crypto");
      if (!fsMod || !cryptoMod || !Array.isArray(incomingList) || !incomingList.length) {
        return Promise.resolve(incomingList || []);
      }

      var sizeCounts = Object.create(null);
      var existingBySize = Object.create(null);
      var ids = Object.keys(assetsById);
      for (var i = 0; i < ids.length; i++) {
        var existing = assetsById[ids[i]];
        if (existing && typeof existing.sizeBytes === "number" && existing.sizeBytes > 0) {
          var k = String(existing.sizeBytes);
          sizeCounts[k] = (sizeCounts[k] || 0) + 1;
          if (!existingBySize[k]) {
            existingBySize[k] = [];
          }
          existingBySize[k].push(existing);
        }
      }

      for (var j = 0; j < incomingList.length; j++) {
        var item = incomingList[j];
        if (item && typeof item.sizeBytes === "number" && item.sizeBytes > 0) {
          var ik = String(item.sizeBytes);
          sizeCounts[ik] = (sizeCounts[ik] || 0) + 1;
        }
      }

      var tasks = [];
      for (var m = 0; m < incomingList.length; m++) {
        (function (entry) {
          if (!entry || typeof entry.sizeBytes !== "number" || entry.sizeBytes <= 0) {
            return;
          }
          var sk = String(entry.sizeBytes);
          if (sizeCounts[sk] > 1) {
            if (!entry.contentHash && entry.path) {
              tasks.push(function () {
                return hashFilePath(entry.path).then(function (digest) {
                  if (digest) {
                    entry.contentHash = digest;
                  }
                });
              });
            }
            var storedMatches = existingBySize[sk] || [];
            for (var x = 0; x < storedMatches.length; x++) {
              (function (stored) {
                if (!stored.contentHash && stored.path) {
                  tasks.push(function () {
                    return hashFilePath(stored.path).then(function (digest) {
                      if (digest && assetsById[stored.id]) {
                        assetsById[stored.id].contentHash = digest;
                      }
                    });
                  });
                }
              })(storedMatches[x]);
            }
          }
        })(incomingList[m]);
      }

      if (!tasks.length) {
        return Promise.resolve(incomingList);
      }
      return runHashWorkerPool(tasks, 4, 16).then(function () {
        invalidateStats();
        return incomingList;
      });
    }

    function load() {
      var raw = null;
      var fsMod = Env.getNodeModule("fs");
      var filePath = getStorageFilePath();
      if (fsMod && filePath && fsMod.existsSync(filePath)) {
        try {
          raw = JSON.parse(fsMod.readFileSync(filePath, "utf8"));
        } catch (err) {
          if (global.console) {
            global.console.error("openImport failed reading library file:", err);
          }
        }
      }
      if (!raw) {
        try {
          var ls = global.localStorage.getItem(Config.storage.localStorageKey);
          if (ls) {
            raw = JSON.parse(ls);
          }
        } catch (eLs) {}
      }
      var migratedFromV1 = hydrate(raw);
      // UI preferences are tiny and change often, so they live in localStorage
      // instead of forcing a full library.json rewrite on every color/layout
      // change. Local values win over the copy embedded in library.json.
      applyPrefs(readLocalPrefs());
      if (migratedFromV1 && (Object.keys(assetsById).length > 0 || Object.keys(sourcesById).length > 0)) {
        scheduleSave();
      }
      bus.emit("library:loaded", {
        assetCount: Object.keys(assetsById).length,
        sourceCount: Object.keys(sourcesById).length,
        binCount: Object.keys(binsById).length
      });
      // Hashing colliding files is disk-heavy; defer it so the first paint is
      // responsive on slower PCs.
      setTimeout(function () {
        computeSizeCollisionHashes();
      }, 2400);
    }

    function ensureSource(sourceInput) {
      var normalized = Model.createAssetSource(sourceInput);
      var existing = sourcesById[normalized.id];
      if (existing) {
        var structuralChange = existing.rootPath !== normalized.rootPath || existing.kind !== normalized.kind;
        sourcesById[normalized.id] = Object.assign({}, existing, normalized, {
          lastSyncedAt: Date.now()
        });
        if (structuralChange) {
          invalidateStats();
        }
      } else {
        sourcesById[normalized.id] = normalized;
        invalidateStats();
      }
      return sourcesById[normalized.id];
    }

    function upsertAssets(rawList, sourceInput, opts) {
      var source = sourceInput ? ensureSource(sourceInput) : null;
      var explicitBinId = opts && opts.targetBinId && binsById[opts.targetBinId] ? String(opts.targetBinId) : null;
      var added = 0;
      var updated = 0;
      var duplicates = 0;

      var knownSignatures = Object.create(null);
      var existingIds = Object.keys(assetsById);
      for (var k = 0; k < existingIds.length; k++) {
        var existingAsset = assetsById[existingIds[k]];
        knownSignatures[dedupeSignatureFor(existingAsset)] = existingAsset.id;
      }

      for (var i = 0; i < rawList.length; i++) {
        var input = Object.assign({}, rawList[i]);
        if (source && !input.sourceId) {
          input.sourceId = source.id;
        }
        var candidate = Model.createSfxAsset(input);
        if (candidate.binId && !binsById[candidate.binId]) {
          candidate.binId = null;
        }
        if (!candidate.binId) {
          if (explicitBinId) {
            candidate.binId = explicitBinId;
          } else if (source && (source.kind === "folder" || source.kind === "repository")) {
            candidate.binId = resolveBinIdForSourceAsset(source, candidate, ensureSourceRootBin(source));
          } else {
            candidate.binId = ensureManualRootBin().id;
          }
        }
        if (source) {
          removeExcludedPath(source.id, candidate.pathKey);
        }

        var existingId = assetsByPathKey[candidate.pathKey];
        if (existingId && assetsById[existingId]) {
          // Exact same file path was re-imported
          duplicates++;
          var prev = assetsById[existingId];
          if (prev.status === "missing" || candidate.previewUrl) {
            assetsById[existingId] = Object.assign({}, prev, {
              status: "available",
              previewUrl: candidate.previewUrl || prev.previewUrl
            });
            updated++;
          }
          continue;
        }

        var sig = dedupeSignatureFor(candidate);
        if (knownSignatures[sig]) {
          duplicates++;
          continue;
        }

        knownSignatures[sig] = candidate.id;
        assetsById[candidate.id] = candidate;
        assetsByPathKey[candidate.pathKey] = candidate.id;
        added++;
      }

      recountSources();
      invalidateStats();
      if (added > 0 || updated > 0) {
        scheduleSave();
        bus.emit("library:changed", { added: added, updated: updated, removed: 0 });
      }
      computeSizeCollisionHashes();
      return { added: added, updated: updated, duplicates: duplicates };
    }

    function pruneRedundantEmptySubBin(binId) {
      var bin = binId ? binsById[binId] : null;
      if (!bin || bin.isVirtual || !normalizeRelPath(bin.relPath)) {
        return;
      }
      var hasChildBin = false;
      var binIds = Object.keys(binsById);
      for (var b = 0; b < binIds.length; b++) {
        if (binsById[binIds[b]].parentId === binId) {
          hasChildBin = true;
          break;
        }
      }
      if (hasChildBin) {
        return;
      }
      var assetIds = Object.keys(assetsById);
      for (var a = 0; a < assetIds.length; a++) {
        if (assetsById[assetIds[a]].binId === binId) {
          return;
        }
      }
      delete binsById[binId];
    }

    /**
     * Reconciles a watched folder or repository source against a fresh scan.
     * Preserves cached durations, content hashes, and waveform peaks for unmodified files.
     */
    function reconcileSource(sourceInput, scannedRawList, opts) {
      var source = ensureSource(sourceInput);
      var hadRootBin = Boolean(findSourceRootBin(source.id));
      var rootBin = ensureSourceRootBin(source, opts && opts.parentBinId);
      var seenPathKeys = Object.create(null);
      var added = 0;
      var uniqueAdded = 0;
      var duplicates = 0;
      var updated = 0;
      var removed = 0;

      // Pre-build O(1) lookup tables so 10,000+ file scans never do nested bin/source loops
      var binLookupsBySource = Object.create(null);
      binLookupsBySource[source.id] = buildSourceBinLookup(source.id);
      var rootBinsBySource = Object.create(null);
      rootBinsBySource[source.id] = rootBin;

      var nestedFolderSources = [];
      if (source.rootPath) {
        var allSrcIds = Object.keys(sourcesById);
        for (var sIdx = 0; sIdx < allSrcIds.length; sIdx++) {
          var candSrc = sourcesById[allSrcIds[sIdx]];
          if (
            candSrc &&
            candSrc.id !== source.id &&
            (candSrc.kind === "folder" || candSrc.kind === "repository") &&
            candSrc.rootPath &&
            isPathWithinRoot(candSrc.rootPath, source.rootPath)
          ) {
            nestedFolderSources.push({
              src: candSrc,
              len: Paths.normalizePathKey(candSrc.rootPath).length
            });
          }
        }
        nestedFolderSources.sort(function (a, b) {
          return b.len - a.len;
        });
      }

      var existingSigs = getUniqueSignatureMap();
      var seenNewSigs = Object.create(null);

      for (var i = 0; i < scannedRawList.length; i++) {
        var itemInput = Object.assign({}, scannedRawList[i], { sourceId: source.id });
        var candidate = Model.createSfxAsset(itemInput);

        var existingId = assetsByPathKey[candidate.pathKey];
        var effectiveSourceId = source.id;
        if (existingId && assetsById[existingId]) {
          var prevExisting = assetsById[existingId];
          if (prevExisting.sourceId && prevExisting.sourceId !== source.id && nestedFolderSources.length) {
            var prevOwner = sourcesById[prevExisting.sourceId];
            if (
              prevOwner &&
              prevOwner.rootPath &&
              source.rootPath &&
              isPathWithinRoot(prevOwner.rootPath, source.rootPath)
            ) {
              // Keep ownership on the deeper nested folder source instead of letting a parent scan steal it.
              effectiveSourceId = prevOwner.id;
            }
          }
        } else if (nestedFolderSources.length && candidate.pathKey) {
          for (var nIdx = 0; nIdx < nestedFolderSources.length; nIdx++) {
            var nEntry = nestedFolderSources[nIdx];
            if (isPathWithinRoot(candidate.pathKey, nEntry.src.rootPath)) {
              effectiveSourceId = nEntry.src.id;
              break;
            }
          }
        }

        if (isPathExcluded(effectiveSourceId, candidate.pathKey) || isPathExcluded(source.id, candidate.pathKey)) {
          continue;
        }
        seenPathKeys[candidate.pathKey] = true;

        var ownerLookup = binLookupsBySource[effectiveSourceId];
        if (!ownerLookup) {
          ownerLookup = buildSourceBinLookup(effectiveSourceId);
          binLookupsBySource[effectiveSourceId] = ownerLookup;
        }
        var ownerRootBin = rootBinsBySource[effectiveSourceId];
        if (!ownerRootBin) {
          ownerRootBin = findSourceRootBin(effectiveSourceId);
          rootBinsBySource[effectiveSourceId] = ownerRootBin;
        }

        if (existingId && assetsById[existingId]) {
          var prev = assetsById[existingId];
          var contentChanged =
            prev.modifiedMs !== candidate.modifiedMs ||
            prev.sizeBytes !== candidate.sizeBytes;
          var sourceChanged = prev.sourceId !== effectiveSourceId;
          var modified =
            contentChanged ||
            prev.status !== "available" ||
            sourceChanged;

          var ownerSource = sourcesById[effectiveSourceId] || source;
          var targetBinId = prev.binId && binsById[prev.binId] ? prev.binId : null;
          if (!targetBinId || sourceChanged) {
            targetBinId = resolveBinIdForSourceAsset(
              ownerSource,
              candidate,
              ownerRootBin,
              ownerLookup
            );
          }

          if (modified) {
            var prevBinIdToCheck = sourceChanged ? prev.binId : null;
            assetsById[existingId] = Object.assign({}, prev, candidate, {
              id: existingId,
              sourceId: effectiveSourceId,
              binId: targetBinId,
              folder: effectiveSourceId !== source.id ? prev.folder : candidate.folder,
              name: prev.hasCustomName ? prev.name : candidate.name,
              hasCustomName: Boolean(prev.hasCustomName),
              addedAt: prev.addedAt,
              favorite: Boolean(prev.favorite),
              contentHash: contentChanged ? "" : prev.contentHash,
              durationSec: contentChanged ? null : prev.durationSec,
              videoWidth: contentChanged ? candidate.videoWidth : (prev.videoWidth || candidate.videoWidth || null),
              videoHeight: contentChanged ? candidate.videoHeight : (prev.videoHeight || candidate.videoHeight || null),
              peaks: contentChanged ? null : prev.peaks,
              inRatio: contentChanged ? null : prev.inRatio,
              outRatio: contentChanged ? null : prev.outRatio,
              trimmedSlicePath: contentChanged ? "" : prev.trimmedSlicePath,
              gainDb: typeof prev.gainDb === "number" && isFinite(prev.gainDb) ? prev.gainDb : null,
              lastUsedAt: typeof prev.lastUsedAt === "number" && isFinite(prev.lastUsedAt) ? prev.lastUsedAt : 0,
              status: "available"
            });
            if (prevBinIdToCheck && prevBinIdToCheck !== targetBinId) {
              pruneRedundantEmptySubBin(prevBinIdToCheck);
            }
            updated++;
          } else if (!prev.binId && targetBinId) {
            assetsById[existingId].binId = targetBinId;
          }
        } else {
          var candSig = dedupeSignatureFor(candidate);
          if (existingSigs[candSig] || seenNewSigs[candSig]) {
            duplicates++;
          } else {
            seenNewSigs[candSig] = true;
            uniqueAdded++;
          }
          var newOwner = sourcesById[effectiveSourceId] || source;
          candidate.sourceId = newOwner.id;
          if (!candidate.binId || !binsById[candidate.binId]) {
            candidate.binId = resolveBinIdForSourceAsset(
              newOwner,
              candidate,
              ownerRootBin,
              ownerLookup
            );
          }
          assetsById[candidate.id] = candidate;
          assetsByPathKey[candidate.pathKey] = candidate.id;
          added++;
        }
      }

      var allIds = Object.keys(assetsById);
      for (var j = 0; j < allIds.length; j++) {
        var id = allIds[j];
        var asset = assetsById[id];
        if (asset.sourceId === source.id && !seenPathKeys[asset.pathKey]) {
          delete assetsByPathKey[asset.pathKey];
          delete assetsById[id];
          removed++;
        }
      }

      source.lastSyncedAt = Date.now();
      source.lastError = "";
      recountSources();
      invalidateStats();
      if (!hadRootBin) {
        bus.emit("bins:changed", { action: "create", bin: rootBin });
      }
      if (added || updated || removed) {
        scheduleSave();
        bus.emit("library:changed", { added: added, updated: updated, removed: removed, sourceId: source.id });
        computeSizeCollisionHashes();
      } else {
        if (!hadRootBin) {
          scheduleSave();
        }
        bus.emit("sources:changed", { sourceId: source.id });
      }
      return { added: added, uniqueAdded: uniqueAdded, duplicates: duplicates, updated: updated, removed: removed };
    }

    function classifyPatchPersistence(patch, prevAsset) {
      if (!patch || typeof patch !== "object") {
        return "user";
      }
      var keys = Object.keys(patch);
      if (!keys.length) {
        return "none";
      }
      var hasPersistedChange = false;
      var hasUserField = false;
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        var isRuntimeOnly =
          k === "thumbnailUrl" ||
          k === "previewUrl" ||
          k === "audioUnsupported" ||
          k === "unsupportedCodec" ||
          k === "unsupportedImage" ||
          (k === "peaks" && !Config.storage.persistWaveformPeaks);
        if (isRuntimeOnly) {
          continue;
        }
        if (prevAsset && prevAsset[k] === patch[k]) {
          continue;
        }
        hasPersistedChange = true;
        if (k !== "durationSec" && k !== "videoWidth" && k !== "videoHeight" && k !== "peaks") {
          hasUserField = true;
        }
      }
      if (!hasPersistedChange) {
        return "none";
      }
      return hasUserField ? "user" : "background";
    }

    function updateAssetMetadata(assetId, patch) {
      var asset = assetsById[assetId];
      if (!asset) {
        return null;
      }
      var persistKind = classifyPatchPersistence(patch, asset);
      var structural =
        !patch ||
        Object.prototype.hasOwnProperty.call(patch, "favorite") ||
        Object.prototype.hasOwnProperty.call(patch, "contentHash") ||
        Object.prototype.hasOwnProperty.call(patch, "name") ||
        Object.prototype.hasOwnProperty.call(patch, "fileName") ||
        Object.prototype.hasOwnProperty.call(patch, "folder") ||
        Object.prototype.hasOwnProperty.call(patch, "ext") ||
        Object.prototype.hasOwnProperty.call(patch, "mediaType") ||
        Object.prototype.hasOwnProperty.call(patch, "binId") ||
        Object.prototype.hasOwnProperty.call(patch, "status") ||
        Object.prototype.hasOwnProperty.call(patch, "path");
      var nextAsset = Object.assign({}, asset, patch);
      if (
        !patch ||
        structural ||
        Object.prototype.hasOwnProperty.call(patch, "peaks") ||
        Object.prototype.hasOwnProperty.call(patch, "durationSec")
      ) {
        nextAsset._searchKey = undefined;
        nextAsset._searchNameLower = undefined;
        nextAsset._searchNormName = undefined;
        nextAsset._searchFileLower = undefined;
        nextAsset._searchFileNorm = undefined;
        nextAsset._catKey = undefined;
        nextAsset._catIds = undefined;
      }
      lastQueryCache = null;
      queryEpoch++;
      assetsById[assetId] = nextAsset;
      if (structural) {
        invalidateStats();
      } else if (allAssetsCache) {
        for (var i = 0; i < allAssetsCache.length; i++) {
          if (allAssetsCache[i].id === assetId) {
            allAssetsCache[i] = nextAsset;
            break;
          }
        }
        if (masterAscCache) {
          for (var j = 0; j < masterAscCache.length; j++) {
            if (masterAscCache[j].id === assetId) {
              masterAscCache[j] = nextAsset;
              break;
            }
          }
        }
        if (masterDescCache) {
          for (var k = 0; k < masterDescCache.length; k++) {
            if (masterDescCache[k].id === assetId) {
              masterDescCache[k] = nextAsset;
              break;
            }
          }
        }
      }
      if (persistKind === "user") {
        scheduleSave(420);
      } else if (persistKind === "background") {
        scheduleSave(1200);
      }
      bus.emit("asset:updated", { id: assetId, asset: nextAsset, patch: patch || null });
      if (patch && Object.prototype.hasOwnProperty.call(patch, "favorite")) {
        bus.emit("library:changed", { added: 0, updated: 1, removed: 0 });
      }
      return nextAsset;
    }

    function removeAsset(assetId, opts) {
      var asset = assetsById[assetId];
      if (!asset) {
        return false;
      }
      var ownerSource = sourcesById[asset.sourceId];
      if (
        !(opts && opts.skipExclude) &&
        asset.status !== "missing" &&
        ownerSource &&
        (ownerSource.kind === "folder" || ownerSource.kind === "repository") &&
        asset.pathKey
      ) {
        addExcludedPath(ownerSource.id, asset.pathKey);
      }
      delete assetsByPathKey[asset.pathKey];
      delete assetsById[assetId];
      recountSources();
      invalidateStats();
      scheduleSave();
      bus.emit("library:changed", { added: 0, updated: 0, removed: 1 });
      return true;
    }

    function findEnclosingFolderSource(pathKey, excludedSourceId) {
      if (!pathKey) {
        return null;
      }
      var best = null;
      var bestLen = -1;
      var sourceIds = Object.keys(sourcesById);
      for (var i = 0; i < sourceIds.length; i++) {
        var sid = sourceIds[i];
        if (sid === excludedSourceId) {
          continue;
        }
        var src = sourcesById[sid];
        if (
          (src.kind === "folder" || src.kind === "repository") &&
          src.rootPath &&
          isPathWithinRoot(pathKey, src.rootPath)
        ) {
          var len = Paths.normalizePathKey(src.rootPath).length;
          if (len > bestLen) {
            bestLen = len;
            best = src;
          }
        }
      }
      return best;
    }

    function findNonSourceAncestorId(bin, removedSourceId) {
      var curId = bin ? bin.parentId : null;
      var seen = Object.create(null);
      while (curId && !seen[curId]) {
        seen[curId] = true;
        var parent = binsById[curId];
        if (!parent) {
          return null;
        }
        if (parent.sourceId !== removedSourceId) {
          return parent.id;
        }
        curId = parent.parentId;
      }
      return null;
    }

    function removeSource(sourceId) {
      delete sourcesById[sourceId];
      delete excludedPathsBySource[sourceId];
      var removed = 0;
      var ids = Object.keys(assetsById);
      for (var i = 0; i < ids.length; i++) {
        var id = ids[i];
        var asset = assetsById[id];
        if (asset.sourceId === sourceId || (sourceId === "src_manual_files" && asset.sourceId === "manual-files")) {
          var enclosing = findEnclosingFolderSource(asset.pathKey, sourceId);
          if (enclosing) {
            asset.sourceId = enclosing.id;
            asset.binId = resolveBinIdForSourceAsset(enclosing, asset, findSourceRootBin(enclosing.id));
            asset._searchKey = undefined;
          } else {
            delete assetsByPathKey[asset.pathKey];
            delete assetsById[id];
            removed++;
          }
        }
      }
      var binIds = Object.keys(binsById);
      for (var b = 0; b < binIds.length; b++) {
        var bin = binsById[binIds[b]];
        if (bin && bin.sourceId === sourceId) {
          var fallbackParentId = findNonSourceAncestorId(bin, sourceId);
          var childKeys = Object.keys(binsById);
          for (var c = 0; c < childKeys.length; c++) {
            var child = binsById[childKeys[c]];
            if (child && child.parentId === bin.id && child.sourceId !== sourceId) {
              child.parentId = fallbackParentId;
            }
          }
          delete binsById[bin.id];
        }
      }
      recountSources();
      invalidateStats();
      scheduleSave();
      bus.emit("bins:changed", { action: "removeSource", sourceId: sourceId });
      bus.emit("sources:changed", { action: "removeSource", sourceId: sourceId });
      bus.emit("library:changed", { added: 0, updated: 0, removed: removed, sourceId: sourceId });
      return removed;
    }

    function ensureBinIndexes() {
      if (assetsByBinCache && directSubfolderCountCache && childBinsByParentCache) {
        return;
      }
      var byBin = Object.create(null);
      var all = getAllAssets();
      for (var i = 0; i < all.length; i++) {
        var a = all[i];
        var bid = a && a.binId;
        if (bid) {
          if (!byBin[bid]) {
            byBin[bid] = [];
          }
          byBin[bid].push(a);
        }
      }
      var subCounts = Object.create(null);
      var childrenMap = Object.create(null);
      var allBinIds = Object.keys(binsById);
      for (var b = 0; b < allBinIds.length; b++) {
        var bin = binsById[allBinIds[b]];
        var pid = bin && bin.parentId ? bin.parentId : "__root__";
        subCounts[pid] = (subCounts[pid] || 0) + 1;
        if (!childrenMap[pid]) {
          childrenMap[pid] = [];
        }
        childrenMap[pid].push(bin);
      }
      assetsByBinCache = byBin;
      directSubfolderCountCache = subCounts;
      childBinsByParentCache = childrenMap;
    }

    function collectDescendantBinIds(binId) {
      var map = Object.create(null);
      if (!binId || !binsById[binId]) {
        return map;
      }
      ensureBinIndexes();
      var queue = [binId];
      map[binId] = true;
      while (queue.length) {
        var curId = queue.shift();
        var children = childBinsByParentCache[curId] || [];
        for (var i = 0; i < children.length; i++) {
          var child = children[i];
          if (child && !map[child.id]) {
            map[child.id] = true;
            queue.push(child.id);
          }
        }
      }
      return map;
    }

    function clearSearchIndexForBins(binSet) {
      var ids = Object.keys(assetsById);
      for (var i = 0; i < ids.length; i++) {
        var a = assetsById[ids[i]];
        if (a && a.binId && binSet[a.binId]) {
          a._searchKey = undefined;
        }
      }
    }

    function getBin(binId) {
      return binId ? binsById[binId] || null : null;
    }

    function getChildBins(parentId) {
      var targetParent = parentId ? String(parentId) : null;
      var children = [];
      var ids = Object.keys(binsById);
      for (var i = 0; i < ids.length; i++) {
        var b = binsById[ids[i]];
        if ((b.parentId || null) === targetParent) {
          children.push(b);
        }
      }
      return sortBinList(children);
    }

    function getBinAncestors(binId) {
      var chain = [];
      var cur = binId ? binsById[binId] : null;
      var seen = Object.create(null);
      while (cur && !seen[cur.id]) {
        seen[cur.id] = true;
        chain.unshift(cur);
        cur = cur.parentId ? binsById[cur.parentId] || null : null;
      }
      return chain;
    }

    function createBin(opts) {
      var input = opts && typeof opts === "object" ? opts : {};
      var parentId = input.parentId && binsById[input.parentId] ? String(input.parentId) : null;
      var name = String(input.name || "New Folder").trim() || "New Folder";
      var id = input.id ? String(input.id) : "";
      if (!id) {
        id = "bin_" + Paths.hashString([parentId || "root", name.toLowerCase(), Date.now(), ++binSeq].join("|"));
      }
      while (binsById[id]) {
        id = "bin_" + Paths.hashString([id, Date.now(), ++binSeq].join("|"));
      }
      var bin = Model.createBinNode({
        id: id,
        name: name,
        parentId: parentId,
        sourceId: input.sourceId || "",
        rootPath: input.rootPath || "",
        relPath: input.relPath || "",
        isVirtual: input.isVirtual !== undefined ? Boolean(input.isVirtual) : !input.sourceId,
        color: typeof input.color === "string" ? input.color : "",
        sortOrder:
          typeof input.sortOrder === "number" && isFinite(input.sortOrder)
            ? input.sortOrder
            : nextSortOrderForParent(parentId),
        createdAt: input.createdAt
      });
      binsById[bin.id] = bin;
      invalidateStats();
      scheduleSave();
      bus.emit("bins:changed", { action: "create", bin: bin });
      return bin;
    }

    function renameBin(binId, name) {
      var bin = binsById[binId];
      if (!bin) {
        return null;
      }
      var nextName = String(name || "").trim();
      if (!nextName) {
        return null;
      }
      var updated = Object.assign({}, bin, { name: nextName });
      binsById[binId] = updated;
      clearSearchIndexForBins(collectDescendantBinIds(binId));
      invalidateStats();
      scheduleSave();
      bus.emit("bins:changed", { action: "rename", bin: updated });
      return updated;
    }

    function setBinColor(binId, hex) {
      var bin = binsById[binId];
      if (!bin) {
        return null;
      }
      var nextColor = "";
      if (typeof hex === "string" && hex.trim()) {
        nextColor =
          OpenImport.Theme && typeof OpenImport.Theme.normalizeHex === "function"
            ? OpenImport.Theme.normalizeHex(hex)
            : hex.trim().toLowerCase();
      }
      var updated = Object.assign({}, bin, { color: nextColor });
      binsById[binId] = updated;
      scheduleSave();
      bus.emit("bins:changed", { action: "color", bin: updated });
      return updated;
    }

    function moveBin(binId, nextParentId) {
      var bin = binsById[binId];
      if (!bin) {
        return null;
      }
      var targetParentId = nextParentId ? String(nextParentId) : null;
      if (targetParentId && !binsById[targetParentId]) {
        return null;
      }
      if (targetParentId === binId) {
        return null;
      }
      var ancestors = targetParentId ? getBinAncestors(targetParentId) : [];
      for (var i = 0; i < ancestors.length; i++) {
        if (ancestors[i].id === binId) {
          return null;
        }
      }
      if ((bin.parentId || null) === targetParentId) {
        return bin;
      }
      var updated = Object.assign({}, bin, {
        parentId: targetParentId,
        sortOrder: nextSortOrderForParent(targetParentId)
      });
      binsById[binId] = updated;
      clearSearchIndexForBins(collectDescendantBinIds(binId));
      invalidateStats();
      scheduleSave();
      bus.emit("bins:changed", { action: "move", bin: updated });
      return updated;
    }

    function reorderRootBins(orderedIds) {
      var roots = getChildBins(null);
      var byId = Object.create(null);
      for (var i = 0; i < roots.length; i++) {
        byId[roots[i].id] = roots[i];
      }
      var orderIdx = 0;
      var assigned = Object.create(null);
      if (Array.isArray(orderedIds)) {
        for (var j = 0; j < orderedIds.length; j++) {
          var id = orderedIds[j];
          if (byId[id] && !assigned[id]) {
            assigned[id] = true;
            binsById[id] = Object.assign({}, byId[id], { sortOrder: orderIdx++ });
          }
        }
      }
      for (var k = 0; k < roots.length; k++) {
        var rem = roots[k];
        if (!assigned[rem.id]) {
          binsById[rem.id] = Object.assign({}, rem, { sortOrder: orderIdx++ });
        }
      }
      invalidateStats();
      scheduleSave();
      bus.emit("bins:changed", { action: "reorder" });
      return getChildBins(null);
    }

    function deleteBin(binId, opts) {
      var bin = binsById[binId];
      if (!bin) {
        return { ok: false, deletedBins: 0, removedAssets: 0, deletedPaths: [], deletedBinPaths: [] };
      }
      var options = opts || {};
      if (options.moveChildrenToParent) {
        var targetParentId = bin.parentId && binsById[bin.parentId] ? bin.parentId : null;
        var allBinKeys = Object.keys(binsById);
        for (var c = 0; c < allBinKeys.length; c++) {
          var child = binsById[allBinKeys[c]];
          if (child && child.parentId === binId) {
            binsById[child.id] = Object.assign({}, child, { parentId: targetParentId });
          }
        }
        var fallbackAssetBinId = targetParentId || ensureManualRootBin().id;
        var allAssetKeys = Object.keys(assetsById);
        for (var a = 0; a < allAssetKeys.length; a++) {
          var assetItem = assetsById[allAssetKeys[a]];
          if (assetItem && assetItem.binId === binId) {
            assetsById[assetItem.id] = Object.assign({}, assetItem, { binId: fallbackAssetBinId, _searchKey: undefined });
          }
        }
        delete binsById[binId];
        if (bin.sourceId && !normalizeRelPath(bin.relPath) && !findSourceRootBin(bin.sourceId)) {
          delete sourcesById[bin.sourceId];
          delete excludedPathsBySource[bin.sourceId];
        }
        recountSources();
        invalidateStats();
        scheduleSave();
        bus.emit("bins:changed", { action: "delete", binId: binId });
        bus.emit("library:changed", { added: 0, updated: 0, removed: 0 });
        return { ok: true, deletedBins: 1, removedAssets: 0, deletedPaths: [], deletedBinPaths: [] };
      }

      var subtreeMap = collectDescendantBinIds(binId);
      var subtreeIds = Object.keys(subtreeMap);
      var deletedRootSourceIds = Object.create(null);
      var deletedPaths = [];
      var deletedBinPaths = [];
      var removedAssets = 0;

      for (var s = 0; s < subtreeIds.length; s++) {
        var bNode = binsById[subtreeIds[s]];
        if (bNode && bNode.sourceId && !normalizeRelPath(bNode.relPath)) {
          var hasOtherRoot = false;
          var otherBinIds = Object.keys(binsById);
          for (var ob = 0; ob < otherBinIds.length; ob++) {
            var obId = otherBinIds[ob];
            if (!subtreeMap[obId] && binsById[obId].sourceId === bNode.sourceId && !normalizeRelPath(binsById[obId].relPath)) {
              hasOtherRoot = true;
              break;
            }
          }
          if (!hasOtherRoot) {
            deletedRootSourceIds[bNode.sourceId] = true;
          }
        }
      }

      var assetIds = Object.keys(assetsById);
      for (var i = 0; i < assetIds.length; i++) {
        var aid = assetIds[i];
        var asset = assetsById[aid];
        if (asset && subtreeMap[asset.binId]) {
          if (asset.path && !/^browser:\/\//i.test(asset.path)) {
            deletedPaths.push(asset.path);
          }
          if (!options.skipExclude && asset.sourceId && !deletedRootSourceIds[asset.sourceId]) {
            var ownerSrc = sourcesById[asset.sourceId];
            if (ownerSrc && (ownerSrc.kind === "folder" || ownerSrc.kind === "repository") && asset.pathKey) {
              addExcludedPath(ownerSrc.id, asset.pathKey);
            }
          }
          delete assetsByPathKey[asset.pathKey];
          delete assetsById[aid];
          removedAssets++;
        }
      }

      for (var j = 0; j < subtreeIds.length; j++) {
        var bid = subtreeIds[j];
        var targetBin = binsById[bid];
        if (targetBin) {
          if (!targetBin.isVirtual && targetBin.rootPath) {
            deletedBinPaths.push(targetBin.rootPath);
          }
          if (!options.skipExclude && targetBin.sourceId && !deletedRootSourceIds[targetBin.sourceId]) {
            var rel = normalizeRelPath(targetBin.relPath);
            var binSrc = sourcesById[targetBin.sourceId];
            if (rel && binSrc && (binSrc.kind === "folder" || binSrc.kind === "repository")) {
              var exclDir = targetBin.rootPath || (binSrc.rootPath ? joinSlashes(binSrc.rootPath, rel) : "");
              if (exclDir) {
                addExcludedPath(binSrc.id, exclDir);
              }
            }
          }
          delete binsById[bid];
        }
      }

      var deletedSourceKeys = Object.keys(deletedRootSourceIds);
      for (var ds = 0; ds < deletedSourceKeys.length; ds++) {
        var dsid = deletedSourceKeys[ds];
        delete sourcesById[dsid];
        delete excludedPathsBySource[dsid];
      }

      recountSources();
      invalidateStats();
      scheduleSave();
      bus.emit("bins:changed", { action: "delete", binId: binId });
      bus.emit("library:changed", { added: 0, updated: 0, removed: removedAssets });
      return {
        ok: true,
        deletedBins: subtreeIds.length,
        removedAssets: removedAssets,
        deletedPaths: deletedPaths,
        deletedBinPaths: deletedBinPaths
      };
    }

    function moveAssetToBin(assetId, targetBinId) {
      var asset = assetsById[assetId];
      var targetBin = targetBinId ? binsById[targetBinId] : null;
      if (!asset || !targetBin) {
        return null;
      }
      if (asset.binId === targetBin.id) {
        return asset;
      }
      var updated = updateAssetMetadata(assetId, { binId: targetBin.id });
      bus.emit("bins:changed", { action: "moveAsset", binId: targetBin.id, assetId: assetId });
      return updated;
    }

    function ensureFolderHierarchy(sourceOrId, relDirs, opts) {
      var source = typeof sourceOrId === "string" ? sourcesById[sourceOrId] : ensureSource(sourceOrId);
      if (!source) {
        return {};
      }
      var options = opts || {};
      var rootBin = ensureSourceRootBin(source, options.parentBinId);
      var binLookup = buildSourceBinLookup(source.id);
      var result = Object.create(null);
      result[""] = rootBin;

      var list = Array.isArray(relDirs) ? relDirs : [];
      var createdAny = false;
      var binCount = Object.keys(binsById).length;
      for (var i = 0; i < list.length; i++) {
        var normRel = normalizeRelPath(list[i]);
        if (!normRel) {
          continue;
        }
        var resolved = ensureFolderPath(source, normRel, {
          rootBin: rootBin,
          binLookup: binLookup,
          parentBinId: options.parentBinId,
          respectExclusions: !options.ignoreExclusions,
          skipIndependentSources: true
        });
        if (resolved) {
          result[normRel] = resolved;
        }
        var nextCount = Object.keys(binsById).length;
        if (nextCount !== binCount) {
          binCount = nextCount;
          createdAny = true;
        }
      }

      if (options.pruneMissing) {
        ensureBinIndexes();
        var binIds = Object.keys(binsById);
        for (var j = 0; j < binIds.length; j++) {
          var b = binsById[binIds[j]];
          var bRel = b ? normalizeRelPath(b.relPath) : "";
          if (b && !b.isVirtual && b.sourceId === source.id && bRel && !result[bRel]) {
            var hasKids = Boolean(childBinsByParentCache[b.id] && childBinsByParentCache[b.id].length);
            var hasDirectAssets = Boolean(assetsByBinCache[b.id] && assetsByBinCache[b.id].length);
            if (!hasKids && !hasDirectAssets) {
              delete binsById[b.id];
            }
          }
        }
      }

      if (createdAny || options.pruneMissing) {
        invalidateStats();
        if (!options.silent) {
          scheduleSave();
          bus.emit("bins:changed", { action: "hierarchy", sourceId: source.id });
        }
      }
      return result;
    }

    var BGM_HINT_RE = /\b(bgm|music|score|soundtrack|song|songs|beat|beats|stem|stems|lofi|orchestral)\b/i;
    var VID_HINT_RE = /\b(video|videos|footage|overlay|overlays|clip|clips|vfx|broll|b-roll|transition|transitions)\b/i;
    var IMG_HINT_RE = /\b(image|images|img|photo|photos|pic|pics|picture|pictures|graphic|graphics|texture|textures|background|backgrounds|bg|icon|icons|sprite|sprites|lut|png|jpg|psd|svg|stills)\b/i;

    function getBinStats(binId) {
      var bin = binId ? binsById[binId] : null;
      if (!bin) {
        return null;
      }
      if (binStatsCache[binId]) {
        return binStatsCache[binId];
      }

      ensureBinIndexes();
      var subtreeMap = collectDescendantBinIds(binId);
      var directSubfolderCount = directSubfolderCountCache[binId] || 0;
      var subtreeIds = Object.keys(subtreeMap);
      var subfolderCount = Math.max(0, subtreeIds.length - 1);

      var subtreeAssets = [];
      for (var sIdx = 0; sIdx < subtreeIds.length; sIdx++) {
        var bucket = assetsByBinCache[subtreeIds[sIdx]];
        if (bucket && bucket.length) {
          for (var k = 0; k < bucket.length; k++) {
            subtreeAssets.push(bucket[k]);
          }
        }
      }
      var deduped = subtreeAssets.length ? deduplicateList(subtreeAssets).items : [];

      var directCount = 0;
      var audioCount = 0;
      var videoCount = 0;
      var imageCount = 0;
      var mogrtCount = 0;
      var bgmHintCount = 0;
      for (var j = 0; j < deduped.length; j++) {
        var item = deduped[j];
        if (item.binId === binId) {
          directCount++;
        }
        if (item.mediaType === "mogrt") {
          mogrtCount++;
        } else if (item.mediaType === "video") {
          videoCount++;
        } else if (item.mediaType === "image") {
          imageCount++;
        } else {
          audioCount++;
          if (
            (typeof item.durationSec === "number" && item.durationSec >= 30) ||
            BGM_HINT_RE.test((item.name || "") + " " + (item.folder || ""))
          ) {
            bgmHintCount++;
          }
        }
      }

      var totalCount = deduped.length;
      var typeBuckets = (audioCount > 0 ? 1 : 0) + (videoCount > 0 ? 1 : 0) + (imageCount > 0 ? 1 : 0) + (mogrtCount > 0 ? 1 : 0);
      var kindTag = "SFX";
      if (typeBuckets > 1) {
        kindTag = "MIX";
      } else if (mogrtCount > 0) {
        kindTag = "MGT";
      } else if (imageCount > 0) {
        kindTag = "IMG";
      } else if (videoCount > 0) {
        kindTag = "VID";
      } else if (audioCount > 0) {
        kindTag = BGM_HINT_RE.test(bin.name) || bgmHintCount > audioCount / 2 ? "BGM" : "SFX";
      } else if (IMG_HINT_RE.test(bin.name)) {
        kindTag = "IMG";
      } else if (VID_HINT_RE.test(bin.name)) {
        kindTag = "VID";
      } else if (BGM_HINT_RE.test(bin.name)) {
        kindTag = "BGM";
      }

      var result = {
        binId: binId,
        totalCount: totalCount,
        directCount: directCount,
        nestedCount: Math.max(0, totalCount - directCount),
        subfolderCount: subfolderCount,
        directSubfolderCount: directSubfolderCount,
        audioCount: audioCount,
        videoCount: videoCount,
        imageCount: imageCount,
        kindTag: kindTag
      };
      binStatsCache[binId] = result;
      return result;
    }

    function setSourceError(sourceId, errMessage) {
      if (sourcesById[sourceId]) {
        sourcesById[sourceId].lastError = String(errMessage || "");
        scheduleSave();
        bus.emit("sources:changed", { sourceId: sourceId });
      }
    }

    function getAsset(assetId) {
      return assetsById[assetId] || null;
    }

    function getAllAssets() {
      if (allAssetsCache) {
        return allAssetsCache;
      }
      var ids = Object.keys(assetsById);
      var out = new Array(ids.length);
      for (var i = 0; i < ids.length; i++) {
        out[i] = assetsById[ids[i]];
      }
      allAssetsCache = out;
      return out;
    }

    function getSources() {
      return Object.keys(sourcesById).map(function (id) {
        return sourcesById[id];
      });
    }

    function getSource(sourceId) {
      return sourcesById[sourceId] || null;
    }

    function dedupeSignatureFor(asset) {
      if (asset._dedupeSig && asset._dedupeHash === (asset.contentHash || "")) {
        return asset._dedupeSig;
      }
      var sig;
      if (asset.contentHash) {
        sig = "hash:" + asset.contentHash;
      } else if (typeof asset.sizeBytes === "number" && asset.sizeBytes > 0) {
        sig =
          "nameSize:" +
          asset.ext +
          "|" +
          asset.sizeBytes +
          "|" +
          Model.normalizeDuplicateStem(asset.name);
      } else {
        sig = "path:" + asset.pathKey;
      }
      asset._dedupeSig = sig;
      asset._dedupeHash = asset.contentHash || "";
      return sig;
    }

    function ensureSearchIndex(asset) {
      if (asset._searchKey !== undefined) {
        return asset;
      }
      var rawName = String(asset.name || "").toLowerCase();
      var normName = rawName.replace(/[_\-.\/\\]+/g, " ").replace(/\s+/g, " ").trim();
      var rawFile = String(asset.fileName || "").toLowerCase();
      var normFile = rawFile.replace(/[_\-.\/\\]+/g, " ").replace(/\s+/g, " ").trim();
      var binText = "";
      if (asset.binId && binsById[asset.binId]) {
        var ancestors = getBinAncestors(asset.binId);
        var binNames = [];
        for (var b = 0; b < ancestors.length; b++) {
          binNames.push(ancestors[b].name);
        }
        if (binNames.length) {
          binText = " " + binNames.join(" ");
        }
      }
      var mediaText = asset.mediaType ? " " + asset.mediaType : "";
      var rawMeta = (
        rawName +
        " " +
        rawFile +
        " " +
        String(asset.folder || "") +
        binText +
        mediaText +
        " " +
        String(asset.ext || "")
      ).toLowerCase();
      var normMeta = rawMeta.replace(/[_\-.\/\\]+/g, " ");
      var catText = "";
      if (OpenImport.Categories && typeof OpenImport.Categories.detectForAsset === "function") {
        var cats = OpenImport.Categories.detectForAsset(asset);
        if (cats && cats.length) {
          catText = " " + cats.join(" ");
        }
      }
      asset._searchNameLower = rawName;
      asset._searchNormName = normName;
      asset._searchFileLower = rawFile;
      asset._searchFileNorm = normFile;
      asset._searchKey = (normMeta !== rawMeta ? rawMeta + " " + normMeta : rawMeta) + catText;
      return asset;
    }

    var soundWords = Object.create(null);
    [
      "punch punches hit impact slam smack thud strike", "whoosh woosh swoosh swish sweep flyby",
      "boom explosion blast detonation", "footstep footsteps walk walking steps",
      "rise riser buildup build swell", "wind breeze gust", "rain rainfall drizzle storm",
      "glitch static distortion", "click tap button tick", "ding chime bell notification ping",
      "music song instrumental soundtrack bgm", "crowd audience applause cheering",
      "ambient ambience ambiance atmosphere background roomtone", "water splash liquid drip",
      "car vehicle engine motor", "gun gunshot pistol rifle shot", "laugh laughter giggle",
      "break smash shatter crash", "transition wipe stinger", "bass sub lowend"
    ].forEach(function(group) {
      var words = group.split(" ");
      words.forEach(function(word) { soundWords[word] = words; });
    });

    function nearWord(a, b) {
      if (a.length < 4 || Math.abs(a.length-b.length) > 1 || !/^[a-z]+$/.test(a)) return false;
      var i = 0;
      while (i < a.length && a[i] === b[i]) i++;
      if (a.length !== b.length) return a.length > b.length ?
        a.slice(i+1) === b.slice(i) : b.slice(i+1) === a.slice(i);
      return a.slice(i+1) === b.slice(i+1) ||
        (a[i] === b[i+1] && b[i] === a[i+1] && a.slice(i+2) === b.slice(i+2));
    }

    function parseSearchQuery(rawQuery) {
      var q = String(rawQuery || "").trim().toLowerCase();
      if (!q) {
        return null;
      }
      var tokens = q.split(/\s+/);
      var parsedTokens = [];
      for (var i = 0; i < tokens.length; i++) {
        var tok = tokens[i];
        if (!tok) {
          continue;
        }
        var subTokens = /[_\-]/.test(tok) ? tok.split(/[_\-]+/).filter(Boolean) : null;
        parsedTokens.push({ raw: tok, sub: subTokens });
      }
      if (!parsedTokens.length) {
        return null;
      }
      return {
        raw: q,
        norm: q.replace(/[_\-.\/\\]+/g, " ").replace(/\s+/g, " ").trim(),
        tokens: parsedTokens
      };
    }

    function tokenMatchesText(text, tokObj) {
      if (text.indexOf(tokObj.raw) !== -1) {
        return true;
      }
      if (tokObj.sub && tokObj.sub.length) {
        for (var i = 0; i < tokObj.sub.length; i++) {
          if (text.indexOf(tokObj.sub[i]) === -1) {
            return false;
          }
        }
        return true;
      }
      return false;
    }

    function assetMatchesQuery(asset, spec) {
      ensureSearchIndex(asset);
      var key = asset._searchKey;
      var tokens = spec.tokens;
      var words;
      for (var i = 0; i < tokens.length; i++) {
        var token = tokens[i];
        if (tokenMatchesText(key, token)) continue;
        if (!words) words = (asset._searchNormName + " " + asset._searchFileNorm).split(/[^a-z0-9]+/);
        var aliases = soundWords[token.raw];
        if (!words.some(function(word) {
          return (aliases && aliases.indexOf(word) >= 0) || nearWord(token.raw, word);
        })) return false;
      }
      return true;
    }

    function getSearchMatchTier(asset, spec) {
      var nameRaw = asset._searchNameLower;
      var nameNorm = asset._searchNormName;
      var fileRaw = asset._searchFileLower;
      var fileNorm = asset._searchFileNorm;
      var firstTok = spec.tokens[0];
      if (
        nameRaw.indexOf(spec.raw) === 0 ||
        (spec.norm && nameNorm.indexOf(spec.norm) === 0)
      ) {
        return 0;
      }
      var allInFile = true;
      var someInName = false;
      for (var i = 0; i < spec.tokens.length; i++) {
        var tok = spec.tokens[i];
        if (tokenMatchesText(nameRaw, tok) || tokenMatchesText(nameNorm, tok)) {
          someInName = true;
        }
        if (!tokenMatchesText(fileRaw, tok) && !tokenMatchesText(fileNorm, tok)) {
          allInFile = false;
        }
      }
      var firstWord = firstTok.sub && firstTok.sub.length ? firstTok.sub[0] : firstTok.raw;
      if (allInFile && (nameNorm.indexOf(firstWord) === 0 || nameNorm.indexOf(" " + firstWord) !== -1)) {
        return 1;
      }
      if (allInFile || someInName) {
        return 2;
      }
      return 3;
    }

    function rankSearchResults(sortedList, spec) {
      if (!spec || sortedList.length <= 1) {
        return sortedList;
      }
      var related = [];
      var fav0 = [], fav1 = [], fav2 = [], fav3 = [];
      var norm0 = [], norm1 = [], norm2 = [], norm3 = [];
      for (var i = 0; i < sortedList.length; i++) {
        var item = sortedList[i];
        if (!spec.tokens.every(function(t) { return tokenMatchesText(item._searchKey,t); })) {
          related.push(item);
          continue;
        }
        var tier = getSearchMatchTier(item, spec);
        if (item.favorite) {
          if (tier === 0) fav0.push(item);
          else if (tier === 1) fav1.push(item);
          else if (tier === 2) fav2.push(item);
          else fav3.push(item);
        } else {
          if (tier === 0) norm0.push(item);
          else if (tier === 1) norm1.push(item);
          else if (tier === 2) norm2.push(item);
          else norm3.push(item);
        }
      }
      return fav0.concat(fav1, fav2, fav3, norm0, norm1, norm2, norm3, related);
    }

    function shouldPreferRepresentative(candidate, current) {
      var candAvail = candidate.status !== "missing";
      var currAvail = current.status !== "missing";
      if (candAvail !== currAvail) {
        return candAvail;
      }
      var candCopy = Model.hasCopySuffix(candidate.name);
      var currCopy = Model.hasCopySuffix(current.name);
      if (candCopy !== currCopy) {
        return !candCopy;
      }
      if (candidate.addedAt !== current.addedAt) {
        return candidate.addedAt < current.addedAt;
      }
      if (candidate.name.length !== current.name.length) {
        return candidate.name.length < current.name.length;
      }
      return candidate.pathKey < current.pathKey;
    }

    function deduplicateList(list) {
      var chosenBySig = Object.create(null);
      var orderedSigs = [];
      var hiddenCount = 0;

      for (var i = 0; i < list.length; i++) {
        var asset = list[i];
        var sig = dedupeSignatureFor(asset);
        if (!chosenBySig[sig]) {
          chosenBySig[sig] = asset;
          orderedSigs.push(sig);
        } else {
          hiddenCount++;
          if (shouldPreferRepresentative(asset, chosenBySig[sig])) {
            chosenBySig[sig] = asset;
          }
        }
      }

      var items = orderedSigs.map(function (sig) {
        return chosenBySig[sig];
      });
      return { items: items, hiddenCount: hiddenCount };
    }

    function sortAssets(list, sortBy) {
      list.sort(function (a, b) {
        var favA = Boolean(a.favorite);
        var favB = Boolean(b.favorite);
        if (favA !== favB) {
          return favA ? -1 : 1;
        }
        if (sortBy === "recent") {
          return b.addedAt - a.addedAt;
        }
        if (sortBy === "duration") {
          return (a.durationSec || 0) - (b.durationSec || 0);
        }
        if (sortBy === "name-desc") {
          return compareNames(b, a);
        }
        return compareNames(a, b);
      });
      return list;
    }

    function getMasterSortedDeduped(sortBy) {
      if (sortBy === "name-desc") {
        if (!masterDescCache) {
          var copyDesc = deduplicateList(getAllAssets()).items.slice();
          masterDescCache = sortAssets(copyDesc, "name-desc");
        }
        return masterDescCache;
      }
      if (!masterAscCache) {
        var copyAsc = deduplicateList(getAllAssets()).items.slice();
        masterAscCache = sortAssets(copyAsc, "name-asc");
      }
      return masterAscCache;
    }

    function queryAssetsWithStats(filter) {
      var opts = filter || {};
      var q = String(opts.search || "").trim().toLowerCase();
      var searchSpec = q ? parseSearchQuery(q) : null;
      var extFilter = String(opts.ext || "all").toLowerCase();
      var mediaTypeFilter = String(opts.mediaType || "all").toLowerCase();
      if (mediaTypeFilter === "images") {
        mediaTypeFilter = "image";
      }
      var sourceFilter = String(opts.sourceId || "all");
      var categoryFilter = String(opts.category || "all").toLowerCase();
      var favoritesOnly = Boolean(opts.favoritesOnly);
      var hasBinFilter = typeof opts.binId === "string" && opts.binId.length > 0;
      var binIdKey = opts.binId === undefined ? "__undef__" : opts.binId === null ? "__null__" : String(opts.binId);
      var recursive = hasBinFilter
        ? typeof opts.includeSubfolders === "boolean"
          ? opts.includeSubfolders
          : Boolean(searchSpec)
        : true;
      var sortBy = opts.sortBy || prefs.sortBy || "name-asc";
      var dedupe = typeof opts.hideDuplicates === "boolean" ? opts.hideDuplicates : true;
      var hasCatMod = Boolean(OpenImport.Categories);

      if (
        lastQueryCache &&
        lastQueryCache.epoch === queryEpoch &&
        lastQueryCache.q === q &&
        lastQueryCache.extFilter === extFilter &&
        lastQueryCache.mediaTypeFilter === mediaTypeFilter &&
        lastQueryCache.sourceFilter === sourceFilter &&
        lastQueryCache.binIdKey === binIdKey &&
        lastQueryCache.recursive === recursive &&
        lastQueryCache.categoryFilter === categoryFilter &&
        lastQueryCache.favoritesOnly === favoritesOnly &&
        lastQueryCache.sortBy === sortBy &&
        lastQueryCache.dedupe === dedupe
      ) {
        return lastQueryCache.res;
      }

      function saveQueryResult(resObj) {
        lastQueryCache = {
          epoch: queryEpoch,
          q: q,
          extFilter: extFilter,
          mediaTypeFilter: mediaTypeFilter,
          sourceFilter: sourceFilter,
          binIdKey: binIdKey,
          recursive: recursive,
          categoryFilter: categoryFilter,
          favoritesOnly: favoritesOnly,
          sortBy: sortBy,
          dedupe: dedupe,
          res: resObj
        };
        return resObj;
      }

      // Fast O(N) path for default sorted & deduped queries (handles 1000s of items without re-sorting)
      if (
        dedupe &&
        !hasBinFilter &&
        sourceFilter === "all" &&
        (sortBy === "name-asc" || sortBy === "name-desc" || sortBy === "name")
      ) {
        var master = getMasterSortedDeduped(sortBy);
        var stats = getLibraryStats();
        var hasCustomAudioFilter = Array.isArray(prefs.enabledAudioFormats);
        if (!hasCustomAudioFilter && !favoritesOnly && mediaTypeFilter === "all" && extFilter === "all" && categoryFilter === "all" && !searchSpec) {
          return saveQueryResult({
            items: master,
            hiddenDuplicates: stats.hiddenDuplicates,
            totalUniqueInScope: master.length
          });
        }
        var fastResults = [];
        var activeAudioSet = getActiveAudioFormatSet();
        for (var m = 0; m < master.length; m++) {
          var item = master[m];
          if (activeAudioSet && item.mediaType === "audio" && !activeAudioSet[String(item.ext || "").toLowerCase()]) {
            continue;
          }
          if (favoritesOnly && !item.favorite) {
            continue;
          }
          if (mediaTypeFilter !== "all" && item.mediaType !== mediaTypeFilter) {
            continue;
          }
          if (extFilter !== "all" && item.ext !== extFilter) {
            continue;
          }
          if (categoryFilter !== "all" && hasCatMod && !OpenImport.Categories.matches(item, categoryFilter)) {
            continue;
          }
          if (searchSpec && !assetMatchesQuery(item, searchSpec)) {
            continue;
          }
          fastResults.push(item);
        }
        if (searchSpec && fastResults.length > 1) {
          fastResults = rankSearchResults(fastResults, searchSpec);
        }
        return saveQueryResult({
          items: fastResults,
          hiddenDuplicates: stats.hiddenDuplicates,
          totalUniqueInScope: master.length
        });
      }

      if (hasBinFilter && !binsById[opts.binId]) {
        return saveQueryResult({
          items: [],
          hiddenDuplicates: 0,
          totalUniqueInScope: 0
        });
      }
      var allowedBins = hasBinFilter && recursive ? collectDescendantBinIds(opts.binId) : null;
      var targetSource = sourceFilter !== "all" ? sourcesById[sourceFilter] || null : null;
      var matchingScope = [];
      var scopedAudioSet = getActiveAudioFormatSet();
      var all = getAllAssets();
      for (var i = 0; i < all.length; i++) {
        var a = all[i];
        if (scopedAudioSet && a.mediaType === "audio" && !scopedAudioSet[String(a.ext || "").toLowerCase()]) {
          continue;
        }
        if (favoritesOnly && !a.favorite) {
          continue;
        }
        if (mediaTypeFilter !== "all" && a.mediaType !== mediaTypeFilter) {
          continue;
        }
        if (extFilter !== "all" && a.ext !== extFilter) {
          continue;
        }
        if (hasBinFilter) {
          if (recursive ? !allowedBins[a.binId] : a.binId !== opts.binId) {
            continue;
          }
        }
        if (sourceFilter !== "all") {
          if (targetSource ? !assetBelongsToSource(a, targetSource) : a.sourceId !== sourceFilter) {
            continue;
          }
        }
        if (categoryFilter !== "all" && hasCatMod && !OpenImport.Categories.matches(a, categoryFilter)) {
          continue;
        }
        matchingScope.push(a);
      }

      var hiddenDuplicates = 0;
      if (dedupe) {
        var deduped = deduplicateList(matchingScope);
        matchingScope = deduped.items;
        hiddenDuplicates = deduped.hiddenCount;
      }

      var results = matchingScope;
      if (searchSpec) {
        results = [];
        for (var k = 0; k < matchingScope.length; k++) {
          if (assetMatchesQuery(matchingScope[k], searchSpec)) {
            results.push(matchingScope[k]);
          }
        }
      }

      sortAssets(results, sortBy);
      if (searchSpec && results.length > 1) {
        results = rankSearchResults(results, searchSpec);
      }
      return saveQueryResult({
        items: results,
        hiddenDuplicates: hiddenDuplicates,
        totalUniqueInScope: matchingScope.length
      });
    }

    function queryAssets(filter) {
      return queryAssetsWithStats(filter).items;
    }

    function getUniqueSignatureMap() {
      var map = Object.create(null);
      var ids = Object.keys(assetsById);
      for (var i = 0; i < ids.length; i++) {
        var asset = assetsById[ids[i]];
        map[dedupeSignatureFor(asset)] = true;
      }
      return map;
    }

    function getUniqueAssetCount() {
      return deduplicateList(getAllAssets()).items.length;
    }

    function getLibraryStats() {
      if (statsCache) {
        return statsCache;
      }
      var all = getAllAssets();
      var deduped = deduplicateList(all);
      var missingCount = 0;
      for (var i = 0; i < all.length; i++) {
        if (all[i].status === "missing") {
          missingCount++;
        }
      }
      statsCache = {
        totalCount: all.length,
        uniqueCount: deduped.items.length,
        hiddenDuplicates: deduped.hiddenCount,
        missingCount: missingCount
      };
      return statsCache;
    }

    function pruneMissingAssets() {
      var ids = Object.keys(assetsById);
      var removed = 0;
      for (var i = 0; i < ids.length; i++) {
        var asset = assetsById[ids[i]];
        if (asset && asset.status === "missing") {
          delete assetsByPathKey[asset.pathKey];
          delete assetsById[ids[i]];
          removed++;
        }
      }
      if (removed > 0) {
        recountSources();
        invalidateStats();
        scheduleSave();
        bus.emit("library:changed", { added: 0, updated: 0, removed: removed });
      }
      return removed;
    }

    function exportBackup() {
      var state = serializeState();
      return {
        app: "openImport",
        formatVersion: 2,
        exportedAt: Date.now(),
        prefs: state.prefs,
        sources: state.sources,
        bins: state.bins,
        excludedPaths: state.excludedPaths,
        assets: state.assets
      };
    }

    function importBackup(payload) {
      if (!payload || typeof payload !== "object" || !Array.isArray(payload.assets)) {
        return { ok: false, error: "Invalid openImport backup file." };
      }
      hydrate(payload);
      if (payload.prefs && typeof payload.prefs === "object") {
        saveLocalPrefs();
      }
      scheduleSave();
      bus.emit("library:loaded", {
        assetsCount: Object.keys(assetsById).length,
        sourcesCount: Object.keys(sourcesById).length,
        binCount: Object.keys(binsById).length
      });
      bus.emit("bins:changed", { action: "importBackup" });
      bus.emit("library:changed", { added: payload.assets.length, updated: 0, removed: 0 });
      return {
        ok: true,
        restoredAssets: Object.keys(assetsById).length,
        restoredBins: Object.keys(binsById).length
      };
    }

    function getAvailableExtensions() {
      var seen = Object.create(null);
      var ids = Object.keys(assetsById);
      for (var i = 0; i < ids.length; i++) {
        var ext = assetsById[ids[i]].ext;
        if (ext) {
          seen[ext] = (seen[ext] || 0) + 1;
        }
      }
      return Object.keys(seen).sort();
    }

    function normalizeEnabledAudioFormats(rawList) {
      if (rawList === null || rawList === undefined) {
        return null;
      }
      if (!Array.isArray(rawList)) {
        return null;
      }
      var allowedSource = Array.isArray(Config.audioExtensions) ? Config.audioExtensions : [];
      var validMap = Object.create(null);
      for (var i = 0; i < allowedSource.length; i++) {
        validMap[allowedSource[i]] = true;
      }
      var seen = Object.create(null);
      var clean = [];
      for (var j = 0; j < rawList.length; j++) {
        var ext = String(rawList[j] || "").trim().toLowerCase();
        if (ext && validMap[ext] && !seen[ext]) {
          seen[ext] = true;
          clean.push(ext);
        }
      }
      if (allowedSource.length && clean.length === allowedSource.length) {
        return null;
      }
      return clean;
    }

    function getActiveAudioFormatSet() {
      return null;
    }

    function getPrefs() {
      var copy = Object.assign({}, prefs);
      if (Array.isArray(prefs.categoryOrder)) {
        copy.categoryOrder = prefs.categoryOrder.slice();
      }
      if (Array.isArray(prefs.enabledAudioFormats)) {
        copy.enabledAudioFormats = prefs.enabledAudioFormats.slice();
      }
      return copy;
    }

    function updatePrefs(patch) {
      var nextPatch = patch && typeof patch === "object" ? Object.assign({}, patch) : {};
      var audioFormatsChanged = false;
      if (Object.prototype.hasOwnProperty.call(nextPatch, "categoryOrder")) {
        nextPatch.categoryOrder = normalizeCategoryOrder(nextPatch.categoryOrder);
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "enabledAudioFormats")) {
        nextPatch.enabledAudioFormats = null;
        audioFormatsChanged = true;
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "waveformStyle")) {
        nextPatch.waveformStyle =
          nextPatch.waveformStyle === "envelope" ||
          nextPatch.waveformStyle === "line" ||
          nextPatch.waveformStyle === "blocks" ||
          nextPatch.waveformStyle === "peaks"
            ? nextPatch.waveformStyle
            : "bars";
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "showMediaFilterBar")) {
        nextPatch.showMediaFilterBar = Boolean(nextPatch.showMediaFilterBar);
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "showTagsFeature")) {
        nextPatch.showTagsFeature = Boolean(nextPatch.showTagsFeature);
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "showFavoritesFeature")) {
        nextPatch.showFavoritesFeature = Boolean(nextPatch.showFavoritesFeature);
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "deleteFromDisk")) {
        nextPatch.deleteFromDisk = Boolean(nextPatch.deleteFromDisk);
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "renameFilesOnDisk")) {
        nextPatch.renameFilesOnDisk = Boolean(nextPatch.renameFilesOnDisk);
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "imageDurationSec")) {
        var imgDur = Number(nextPatch.imageDurationSec);
        nextPatch.imageDurationSec =
          isFinite(imgDur) && imgDur >= 0 ? Math.min(3600, Math.round(imgDur * 100) / 100) : 0;
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "defaultVideoImportMode")) {
        nextPatch.defaultVideoImportMode =
          nextPatch.defaultVideoImportMode === "video" || nextPatch.defaultVideoImportMode === "audio"
            ? nextPatch.defaultVideoImportMode
            : "both";
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "skippedUpdateVersion")) {
        nextPatch.skippedUpdateVersion =
          typeof nextPatch.skippedUpdateVersion === "string"
            ? nextPatch.skippedUpdateVersion.trim()
            : "";
      }
      prefs = Object.assign({}, prefs, nextPatch);
      if (audioFormatsChanged) {
        invalidateStats();
      }
      // Preferences are stored separately so changing the accent color never
      // serializes the whole SFX library (which used to freeze large libraries).
      saveLocalPrefs();
      bus.emit("prefs:changed", getPrefs());
    }

    function verifyLocalFiles() {
      var fsMod = Env.getNodeModule("fs");
      if (!fsMod) {
        return 0;
      }
      var ids = Object.keys(assetsById);
      if (!ids.length) {
        return 0;
      }
      var index = 0;
      var changed = 0;
      var batchSize = 24;
      var batchGapMs = ids.length > 2000 ? 32 : 16;
      var finished = false;

      function finish() {
        if (finished) {
          return;
        }
        finished = true;
        if (changed > 0) {
          invalidateStats();
          scheduleSave();
          bus.emit("library:changed", { added: 0, updated: changed, removed: 0 });
        }
      }

      function processBatch() {
        var pending = 0;
        var checked = 0;

        while (index < ids.length && checked < batchSize) {
          var id = ids[index++];
          var asset = assetsById[id];
          if (!asset || !asset.path || /^browser:\/\//i.test(asset.path)) {
            continue;
          }
          checked++;
          pending++;

          (function (assetId, nativePath) {
            function applyStatus(exists) {
              var current = assetsById[assetId];
              if (current) {
                var nextStatus = exists ? "available" : "missing";
                if (current.status !== nextStatus) {
                  current.status = nextStatus;
                  changed++;
                }
              }
              pending--;
              if (pending === 0) {
                if (index < ids.length) {
                  setTimeout(processBatch, batchGapMs);
                } else {
                  finish();
                }
              }
            }

            if (typeof fsMod.access === "function") {
              fsMod.access(nativePath, function (err) {
                applyStatus(!err);
              });
            } else {
              applyStatus(fsMod.existsSync(nativePath));
            }
          })(id, Paths.toOsNativePath(asset.path));
        }

        if (pending === 0) {
          if (index < ids.length) {
            setTimeout(processBatch, batchGapMs);
          } else {
            finish();
          }
        }
      }

      setTimeout(processBatch, 60);
      return 0;
    }

    function sanitizeFileBaseName(rawName) {
      return String(rawName || "")
        .replace(/[\\/:*?"<>|]+/g, "")
        .replace(/^\.+/, "")
        .trim();
    }

    function renameAsset(assetId, nextName, opts) {
      var asset = assetsById[assetId];
      if (!asset) {
        return { ok: false, error: "Clip not found." };
      }
      var clean = String(nextName || "").trim();
      if (!clean) {
        return { ok: false, error: "Name cannot be empty." };
      }

      var useDisk =
        opts && typeof opts.renameOnDisk === "boolean"
          ? opts.renameOnDisk
          : Boolean(prefs.renameFilesOnDisk);

      var ext = asset.ext || Paths.getExtension(asset.path || asset.fileName || "");
      var extSuffix = ext ? "." + ext.toLowerCase() : "";
      var hasExplicitExt = extSuffix && clean.length > extSuffix.length && clean.slice(-extSuffix.length).toLowerCase() === extSuffix;
      var stemName = hasExplicitExt ? clean.slice(0, -extSuffix.length).trim() : clean;
      if (!stemName) {
        return { ok: false, error: "Name cannot be empty." };
      }

      if (!useDisk || !asset.path || /^browser:\/\//i.test(asset.path)) {
        if (stemName === asset.name) {
          return { ok: true, unchanged: true, diskRenamed: false, asset: asset };
        }
        var diskStem = Paths.getStem(asset.fileName || asset.path || "");
        var updatedVirtual = updateAssetMetadata(assetId, {
          name: stemName,
          hasCustomName: stemName !== diskStem
        });
        bus.emit("library:changed", { added: 0, updated: 1, removed: 0 });
        return { ok: true, diskRenamed: false, asset: updatedVirtual };
      }

      var fsMod = Env.getNodeModule("fs");
      var pathMod = Env.getNodeModule("path");
      if (!fsMod || !pathMod) {
        return { ok: false, error: "File system access unavailable in browser preview." };
      }

      var safeStem = sanitizeFileBaseName(stemName);
      if (!safeStem) {
        return { ok: false, error: "Name contains only invalid filename characters." };
      }

      var nextFileName = safeStem + extSuffix;
      var oldNativePath = Paths.toOsNativePath(asset.path);
      var dirNative = pathMod.dirname(oldNativePath);
      var newNativePath = pathMod.join(dirNative, nextFileName);
      var newSlashPath = Paths.normalizeSlashes(newNativePath);
      var oldPathKey = asset.pathKey;
      var newPathKey = Paths.normalizePathKey(newSlashPath);

      if (newPathKey === oldPathKey && asset.fileName === nextFileName) {
        if (safeStem === asset.name) {
          return { ok: true, unchanged: true, diskRenamed: false, asset: asset };
        }
        var sameFileRenamed = updateAssetMetadata(assetId, { name: safeStem, hasCustomName: false });
        bus.emit("library:changed", { added: 0, updated: 1, removed: 0 });
        return { ok: true, diskRenamed: false, asset: sameFileRenamed };
      }

      if (!fsMod.existsSync(oldNativePath)) {
        return { ok: false, error: "Original file could not be found on PC." };
      }
      if (newPathKey !== oldPathKey && fsMod.existsSync(newNativePath)) {
        return { ok: false, error: 'A file named "' + nextFileName + '" already exists in this folder.' };
      }

      try {
        if (newPathKey === oldPathKey && oldNativePath !== newNativePath) {
          // Case-only rename on Windows needs an intermediate hop or direct renameSync
          var tmpNative = newNativePath + ".oi_rename_" + Date.now();
          fsMod.renameSync(oldNativePath, tmpNative);
          fsMod.renameSync(tmpNative, newNativePath);
        } else {
          fsMod.renameSync(oldNativePath, newNativePath);
        }
      } catch (eRen) {
        return { ok: false, error: "Could not rename file on PC: " + (eRen && eRen.message ? eRen.message : eRen) };
      }

      delete assetsByPathKey[oldPathKey];
      var updatedDisk = updateAssetMetadata(assetId, {
        path: newSlashPath,
        pathKey: newPathKey,
        fileName: nextFileName,
        name: safeStem,
        hasCustomName: false,
        trimmedSlicePath: ""
      });
      assetsByPathKey[newPathKey] = updatedDisk;
      recountSources();
      invalidateStats();
      bus.emit("library:changed", { added: 0, updated: 1, removed: 0 });
      return {
        ok: true,
        diskRenamed: true,
        oldPath: asset.path,
        newPath: newSlashPath,
        asset: updatedDisk
      };
    }

    return {
      load: load,
      flushSave: writeSyncNow,
      ensureSource: ensureSource,
      upsertAssets: upsertAssets,
      reconcileSource: reconcileSource,
      updateAssetMetadata: updateAssetMetadata,
      renameAsset: renameAsset,
      removeAsset: removeAsset,
      removeSource: removeSource,
      setSourceError: setSourceError,
      getAsset: getAsset,
      getAllAssets: getAllAssets,
      getSources: getSources,
      getSource: getSource,
      createBin: createBin,
      renameBin: renameBin,
      setBinColor: setBinColor,
      moveBin: moveBin,
      reorderRootBins: reorderRootBins,
      deleteBin: deleteBin,
      getBin: getBin,
      getAllBins: getAllBins,
      getChildBins: getChildBins,
      getBinAncestors: getBinAncestors,
      getBinStats: getBinStats,
      getSourceRootBin: findSourceRootBin,
      moveAssetToBin: moveAssetToBin,
      ensureFolderHierarchy: ensureFolderHierarchy,
      isPathExcluded: isPathExcluded,
      restoreExcludedPaths: restoreExcludedPaths,
      getExcludedPathsCount: getExcludedPathsCount,
      queryAssets: queryAssets,
      queryAssetsWithStats: queryAssetsWithStats,
      getLibraryStats: getLibraryStats,
      getUniqueAssetCount: getUniqueAssetCount,
      getUniqueSignatureMap: getUniqueSignatureMap,
      dedupeSignatureFor: dedupeSignatureFor,
      attachCollisionHashes: attachCollisionHashes,
      computeSizeCollisionHashes: computeSizeCollisionHashes,
      getAvailableExtensions: getAvailableExtensions,
      getPrefs: getPrefs,
      updatePrefs: updatePrefs,
      verifyLocalFiles: verifyLocalFiles,
      pruneMissingAssets: pruneMissingAssets,
      exportBackup: exportBackup,
      importBackup: importBackup
    };
  }

  OpenImport.createLibraryStore = createLibraryStore;
})(window);
