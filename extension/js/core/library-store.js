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
    var prefs = {
      volume: Config.ui.defaultVolume,
      layoutMode: Config.ui.layoutMode || "list",
      sortBy: (Config.ui && Config.ui.sortBy) || "name-asc",
      accentColor: (Config.ui && Config.ui.defaultAccentColor) || "#e58e26",
      themePreset: "premiere",
      uiDensity: "normal",
      uiRadius: "rounded",
      onboardingSeen: false,
      showCategoryBar: false,
      defaultGainDb: 0,
      uiScale: 1,
      showToasts: true,
      muted: false
    };
    var prefsStorageKey = Config.storage.prefsStorageKey || "openimport.prefs.v1";
    var saveTimer = null;
    var hasUnsavedChanges = false;
    var isWritingAsync = false;
    var rerunAsyncWrite = false;
    var hashJobPromise = null;
    var hashJobQueued = false;
    var statsCache = null;
    var allAssetsCache = null;
    var masterAscCache = null;
    var masterDescCache = null;
    var nameCollator =
      typeof Intl !== "undefined" && Intl.Collator
        ? new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
        : null;

    function invalidateStats() {
      statsCache = null;
      allAssetsCache = null;
      masterAscCache = null;
      masterDescCache = null;
    }

    function compareNames(a, b) {
      if (nameCollator) {
        return nameCollator.compare(a.name, b.name);
      }
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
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

    function serializeState() {
      var assets = [];
      var ids = Object.keys(assetsById);
      for (var i = 0; i < ids.length; i++) {
        var a = assetsById[ids[i]];
        // Never persist ephemeral runtime blob URLs
        assets.push({
          id: a.id,
          path: a.path,
          fileName: a.fileName,
          name: a.name,
          ext: a.ext,
          folder: a.folder,
          sourceId: a.sourceId,
          sizeBytes: a.sizeBytes,
          modifiedMs: a.modifiedMs,
          contentHash: a.contentHash || "",
          durationSec: a.durationSec,
          peaks: Config.storage.persistWaveformPeaks ? a.peaks : undefined,
          inRatio: typeof a.inRatio === "number" ? a.inRatio : null,
          outRatio: typeof a.outRatio === "number" ? a.outRatio : null,
          trimmedSlicePath: a.trimmedSlicePath || "",
          gainDb: typeof a.gainDb === "number" && isFinite(a.gainDb) ? a.gainDb : null,
          favorite: Boolean(a.favorite),
          lastUsedAt: typeof a.lastUsedAt === "number" && isFinite(a.lastUsedAt) ? a.lastUsedAt : 0,
          status: a.status,
          addedAt: a.addedAt
        });
      }

      var sources = Object.keys(sourcesById).map(function (id) {
        return sourcesById[id];
      });

      return {
        version: 1,
        updatedAt: Date.now(),
        prefs: prefs,
        sources: sources,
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

    function scheduleSave() {
      hasUnsavedChanges = true;
      if (saveTimer) {
        clearTimeout(saveTimer);
      }
      saveTimer = setTimeout(function () {
        saveTimer = null;
        writeAsyncNow();
      }, 420);
    }

    function hydrate(raw) {
      assetsById = Object.create(null);
      assetsByPathKey = Object.create(null);
      sourcesById = Object.create(null);
      invalidateStats();

      if (!raw || typeof raw !== "object") {
        return;
      }
      applyPrefs(raw.prefs);

      if (Array.isArray(raw.sources)) {
        for (var s = 0; s < raw.sources.length; s++) {
          var src = Model.createAssetSource(raw.sources[s]);
          sourcesById[src.id] = src;
        }
      }

      if (Array.isArray(raw.assets)) {
        for (var i = 0; i < raw.assets.length; i++) {
          var item = Model.createSfxAsset(raw.assets[i]);
          assetsById[item.id] = item;
          assetsByPathKey[item.pathKey] = item.id;
        }
      }
      recountSources();
    }

    function recountSources() {
      var counts = Object.create(null);
      var ids = Object.keys(assetsById);
      for (var i = 0; i < ids.length; i++) {
        var sid = assetsById[ids[i]].sourceId;
        counts[sid] = (counts[sid] || 0) + 1;
      }
      var sourceIds = Object.keys(sourcesById);
      for (var s = 0; s < sourceIds.length; s++) {
        var sourceId = sourceIds[s];
        sourcesById[sourceId].assetCount = counts[sourceId] || 0;
      }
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

      hashJobPromise = candidates
        .reduce(function (chain, item) {
          return chain.then(function () {
            return hashFilePath(item.path).then(function (digest) {
              if (assetsById[item.id] && digest) {
                assetsById[item.id].contentHash = digest;
                updatedHashes++;
              }
            });
          });
        }, Promise.resolve())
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
              tasks.push(
                hashFilePath(entry.path).then(function (digest) {
                  if (digest) {
                    entry.contentHash = digest;
                  }
                })
              );
            }
            var storedMatches = existingBySize[sk] || [];
            for (var x = 0; x < storedMatches.length; x++) {
              (function (stored) {
                if (!stored.contentHash && stored.path) {
                  tasks.push(
                    hashFilePath(stored.path).then(function (digest) {
                      if (digest && assetsById[stored.id]) {
                        assetsById[stored.id].contentHash = digest;
                      }
                    })
                  );
                }
              })(storedMatches[x]);
            }
          }
        })(incomingList[m]);
      }

      if (!tasks.length) {
        return Promise.resolve(incomingList);
      }
      return Promise.all(tasks).then(function () {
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
      hydrate(raw);
      // UI preferences are tiny and change often, so they live in localStorage
      // instead of forcing a full library.json rewrite on every color/layout
      // change. Local values win over the copy embedded in library.json.
      applyPrefs(readLocalPrefs());
      bus.emit("library:loaded", {
        assetCount: Object.keys(assetsById).length,
        sourceCount: Object.keys(sourcesById).length
      });
      // Hashing colliding files is disk-heavy; defer it so the first paint is
      // responsive on slower PCs.
      setTimeout(function () {
        computeSizeCollisionHashes();
      }, 1200);
    }

    function ensureSource(sourceInput) {
      var normalized = Model.createAssetSource(sourceInput);
      var existing = sourcesById[normalized.id];
      if (existing) {
        sourcesById[normalized.id] = Object.assign({}, existing, normalized, {
          lastSyncedAt: Date.now()
        });
      } else {
        sourcesById[normalized.id] = normalized;
      }
      return sourcesById[normalized.id];
    }

    function upsertAssets(rawList, sourceInput) {
      var source = sourceInput ? ensureSource(sourceInput) : null;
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

    /**
     * Reconciles a watched folder or repository source against a fresh scan.
     * Preserves cached durations, content hashes, and waveform peaks for unmodified files.
     */
    function reconcileSource(sourceInput, scannedRawList) {
      var source = ensureSource(sourceInput);
      var seenPathKeys = Object.create(null);
      var added = 0;
      var updated = 0;
      var removed = 0;

      for (var i = 0; i < scannedRawList.length; i++) {
        var itemInput = Object.assign({}, scannedRawList[i], { sourceId: source.id });
        var candidate = Model.createSfxAsset(itemInput);
        seenPathKeys[candidate.pathKey] = true;

        var existingId = assetsByPathKey[candidate.pathKey];
        if (existingId && assetsById[existingId]) {
          var prev = assetsById[existingId];
          var modified =
            prev.modifiedMs !== candidate.modifiedMs ||
            prev.sizeBytes !== candidate.sizeBytes ||
            prev.status !== "available" ||
            prev.sourceId !== source.id;

          if (modified) {
            var contentChanged =
              prev.modifiedMs !== candidate.modifiedMs ||
              prev.sizeBytes !== candidate.sizeBytes;
            assetsById[existingId] = Object.assign({}, prev, candidate, {
              id: existingId,
              addedAt: prev.addedAt,
              favorite: Boolean(prev.favorite),
              contentHash: contentChanged ? "" : prev.contentHash,
              durationSec: contentChanged ? null : prev.durationSec,
              peaks: contentChanged ? null : prev.peaks,
              inRatio: contentChanged ? null : prev.inRatio,
              outRatio: contentChanged ? null : prev.outRatio,
              trimmedSlicePath: contentChanged ? "" : prev.trimmedSlicePath,
              gainDb: typeof prev.gainDb === "number" && isFinite(prev.gainDb) ? prev.gainDb : null,
              lastUsedAt: typeof prev.lastUsedAt === "number" && isFinite(prev.lastUsedAt) ? prev.lastUsedAt : 0,
              status: "available"
            });
            updated++;
          }
        } else {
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
      if (added || updated || removed) {
        scheduleSave();
        bus.emit("library:changed", { added: added, updated: updated, removed: removed, sourceId: source.id });
        computeSizeCollisionHashes();
      } else {
        bus.emit("sources:changed", { sourceId: source.id });
      }
      return { added: added, updated: updated, removed: removed };
    }

    function updateAssetMetadata(assetId, patch) {
      var asset = assetsById[assetId];
      if (!asset) {
        return null;
      }
      var structural =
        !patch ||
        Object.prototype.hasOwnProperty.call(patch, "favorite") ||
        Object.prototype.hasOwnProperty.call(patch, "contentHash") ||
        Object.prototype.hasOwnProperty.call(patch, "name") ||
        Object.prototype.hasOwnProperty.call(patch, "status") ||
        Object.prototype.hasOwnProperty.call(patch, "path");
      var nextAsset = Object.assign({}, asset, patch);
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
      scheduleSave();
      bus.emit("asset:updated", { id: assetId, asset: nextAsset });
      if (patch && Object.prototype.hasOwnProperty.call(patch, "favorite")) {
        bus.emit("library:changed", { added: 0, updated: 1, removed: 0 });
      }
      return nextAsset;
    }

    function removeAsset(assetId) {
      var asset = assetsById[assetId];
      if (!asset) {
        return false;
      }
      delete assetsByPathKey[asset.pathKey];
      delete assetsById[assetId];
      recountSources();
      invalidateStats();
      scheduleSave();
      bus.emit("library:changed", { added: 0, updated: 0, removed: 1 });
      return true;
    }

    function removeSource(sourceId) {
      var removed = 0;
      var ids = Object.keys(assetsById);
      for (var i = 0; i < ids.length; i++) {
        var id = ids[i];
        if (assetsById[id].sourceId === sourceId) {
          delete assetsByPathKey[assetsById[id].pathKey];
          delete assetsById[id];
          removed++;
        }
      }
      delete sourcesById[sourceId];
      recountSources();
      invalidateStats();
      scheduleSave();
      bus.emit("library:changed", { added: 0, updated: 0, removed: removed, sourceId: sourceId });
      return removed;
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

    function getSearchKey(asset) {
      if (!asset._searchKey) {
        asset._searchKey = (
          asset.name +
          " " +
          asset.fileName +
          " " +
          asset.folder +
          " " +
          asset.ext
        ).toLowerCase();
      }
      return asset._searchKey;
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
      var extFilter = String(opts.ext || "all").toLowerCase();
      var sourceFilter = String(opts.sourceId || "all");
      var categoryFilter = String(opts.category || "all").toLowerCase();
      var sortBy = opts.sortBy || prefs.sortBy || "name-asc";
      var dedupe = typeof opts.hideDuplicates === "boolean" ? opts.hideDuplicates : true;
      var hasCatMod = Boolean(OpenImport.Categories);

      // Fast O(N) path for default sorted & deduped queries (handles 1000s of SFX without sorting on every filter change)
      if (
        dedupe &&
        sourceFilter === "all" &&
        (sortBy === "name-asc" || sortBy === "name-desc" || sortBy === "name")
      ) {
        var master = getMasterSortedDeduped(sortBy);
        var stats = getLibraryStats();
        if (extFilter === "all" && categoryFilter === "all" && !q) {
          return {
            items: master,
            hiddenDuplicates: stats.hiddenDuplicates,
            totalUniqueInScope: master.length
          };
        }
        var fastResults = [];
        for (var m = 0; m < master.length; m++) {
          var item = master[m];
          if (extFilter !== "all" && item.ext !== extFilter) {
            continue;
          }
          if (categoryFilter !== "all" && hasCatMod && !OpenImport.Categories.matches(item, categoryFilter)) {
            continue;
          }
          if (q && getSearchKey(item).indexOf(q) === -1) {
            continue;
          }
          fastResults.push(item);
        }
        return {
          items: fastResults,
          hiddenDuplicates: stats.hiddenDuplicates,
          totalUniqueInScope: master.length
        };
      }

      var matchingScope = [];
      var all = getAllAssets();
      for (var i = 0; i < all.length; i++) {
        var a = all[i];
        if (extFilter !== "all" && a.ext !== extFilter) {
          continue;
        }
        if (sourceFilter !== "all" && a.sourceId !== sourceFilter) {
          continue;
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
      if (q) {
        results = [];
        for (var k = 0; k < matchingScope.length; k++) {
          if (getSearchKey(matchingScope[k]).indexOf(q) !== -1) {
            results.push(matchingScope[k]);
          }
        }
      }

      sortAssets(results, sortBy);
      return {
        items: results,
        hiddenDuplicates: hiddenDuplicates,
        totalUniqueInScope: matchingScope.length
      };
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
        formatVersion: 1,
        exportedAt: Date.now(),
        prefs: state.prefs,
        sources: state.sources,
        assets: state.assets
      };
    }

    function importBackup(payload) {
      if (!payload || typeof payload !== "object" || !Array.isArray(payload.assets)) {
        return { ok: false, error: "Invalid openImport backup file." };
      }
      if (payload.prefs && typeof payload.prefs === "object") {
        applyPrefs(payload.prefs);
        saveLocalPrefs();
      }
      sourcesById = Object.create(null);
      if (Array.isArray(payload.sources)) {
        for (var s = 0; s < payload.sources.length; s++) {
          var src = payload.sources[s];
          if (src && src.id) {
            sourcesById[src.id] = Object.assign({}, src);
          }
        }
      }
      assetsById = Object.create(null);
      assetsByPathKey = Object.create(null);
      for (var i = 0; i < payload.assets.length; i++) {
        var asset = Model.createSfxAsset(payload.assets[i]);
        if (asset.pathKey) {
          assetsById[asset.id] = asset;
          assetsByPathKey[asset.pathKey] = asset.id;
        }
      }
      recountSources();
      invalidateStats();
      scheduleSave();
      bus.emit("library:loaded", { assetsCount: payload.assets.length, sourcesCount: Object.keys(sourcesById).length });
      bus.emit("library:changed", { added: payload.assets.length, updated: 0, removed: 0 });
      return { ok: true, restoredAssets: Object.keys(assetsById).length };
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

    function getPrefs() {
      return Object.assign({}, prefs);
    }

    function updatePrefs(patch) {
      prefs = Object.assign({}, prefs, patch);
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
      var batchSize = 16;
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
                  setTimeout(processBatch, 16);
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
            setTimeout(processBatch, 16);
          } else {
            finish();
          }
        }
      }

      setTimeout(processBatch, 60);
      return 0;
    }

    return {
      load: load,
      flushSave: writeSyncNow,
      ensureSource: ensureSource,
      upsertAssets: upsertAssets,
      reconcileSource: reconcileSource,
      updateAssetMetadata: updateAssetMetadata,
      removeAsset: removeAsset,
      removeSource: removeSource,
      setSourceError: setSourceError,
      getAsset: getAsset,
      getAllAssets: getAllAssets,
      getSources: getSources,
      getSource: getSource,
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
