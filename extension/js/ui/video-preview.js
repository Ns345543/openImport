(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Config = OpenImport.Config || {};
  var Paths = OpenImport.Paths;

  // Video containers that Chromium/CEF cannot natively decode in <video>
  // (Premiere Pro still imports and plays them natively on timeline).
  var PREMIERE_NATIVE_CONTAINERS = {
    mxf: true,
    avi: true,
    wmv: true,
    flv: true,
    ts: true,
    mts: true,
    m2ts: true,
    mpg: true,
    mpeg: true
  };

  var FALLBACK_CONTAINER_EXTS = {
    mkv: true,
    mxf: true,
    mov: true,
    avi: true,
    wmv: true,
    flv: true,
    ts: true,
    mts: true,
    m2ts: true,
    mpg: true,
    mpeg: true
  };

  function getExtensionForAsset(asset) {
    if (!asset) {
      return "";
    }
    if (asset.ext) {
      return String(asset.ext).trim().toLowerCase();
    }
    if (Paths && typeof Paths.getExtension === "function") {
      return Paths.getExtension(asset.path || asset.fileName || "");
    }
    return "";
  }

  function resolveSourceUrl(asset) {
    if (!asset) {
      return "";
    }
    if (asset.previewUrl && typeof asset.previewUrl === "string") {
      return asset.previewUrl;
    }
    if (!asset.path || typeof asset.path !== "string") {
      return "";
    }
    if (/^browser:\/\//i.test(asset.path)) {
      return "";
    }
    if (/^(?:blob:|file:\/\/|https?:\/\/)/i.test(asset.path)) {
      return asset.path;
    }
    return Paths && typeof Paths.toFileUrl === "function" ? Paths.toFileUrl(asset.path) : asset.path;
  }

  function isLikelyUnsupportedContainer(asset) {
    var ext = getExtensionForAsset(asset);
    return Boolean(ext && PREMIERE_NATIVE_CONTAINERS[ext]);
  }

  function getFallbackLabel(asset) {
    var ext = getExtensionForAsset(asset);
    return ext ? ext.toUpperCase() : "VIDEO";
  }

  function getFallbackDetail(asset) {
    var label = getFallbackLabel(asset);
    return label + " — Premiere native (panel preview unavailable)";
  }

  function getResolutionLabel(asset) {
    if (!asset) {
      return "";
    }
    var w = Number(asset.videoWidth);
    var h = Number(asset.videoHeight);
    if (!isFinite(w) || !isFinite(h) || w <= 0 || h <= 0) {
      return "";
    }
    return Math.round(w) + "×" + Math.round(h);
  }

  function isSupportedCodecError(errOrVideoEl, asset) {
    if (!errOrVideoEl) {
      return isLikelyUnsupportedContainer(asset);
    }
    var target = errOrVideoEl.target && typeof errOrVideoEl.target === "object" ? errOrVideoEl.target : errOrVideoEl;
    var mediaErr = target && target.error ? target.error : errOrVideoEl;
    var code = mediaErr && typeof mediaErr.code === "number" ? mediaErr.code : 0;

    if (code === 3 || code === 4) {
      return true;
    }
    if (code === 1) {
      return false;
    }
    var msg = String((mediaErr && mediaErr.message) || "").toLowerCase();
    if (msg && /(codec|format|support|decode|demux|src_not_supported|not supported)/i.test(msg)) {
      return true;
    }
    if (code === 2) {
      return isLikelyUnsupportedContainer(asset);
    }
    var ext = getExtensionForAsset(asset);
    if (target && target.error === null && ext && FALLBACK_CONTAINER_EXTS[ext]) {
      return true;
    }
    return false;
  }

  function buildAssetCacheKey(asset) {
    if (!asset) {
      return "";
    }
    return [
      asset.id || asset.pathKey || asset.path || "",
      asset.sizeBytes || 0,
      asset.modifiedMs || 0
    ].join("|");
  }

  function isSameVideoSrc(videoEl, targetUrl) {
    if (!videoEl || !targetUrl) {
      return false;
    }
    if (videoEl.src === targetUrl) {
      return true;
    }
    if (typeof videoEl.getAttribute === "function" && videoEl.getAttribute("src") === targetUrl) {
      return true;
    }
    return false;
  }

  function safeSetAttr(el, name, val) {
    if (el && typeof el.setAttribute === "function") {
      el.setAttribute(name, val);
    }
  }

  function safeRemoveAttr(el, name) {
    if (el && typeof el.removeAttribute === "function") {
      el.removeAttribute(name);
    }
  }

  function invokePlaySafe(videoEl) {
    if (!videoEl || typeof videoEl.play !== "function") {
      return;
    }
    try {
      var res = videoEl.play();
      if (res && typeof res.catch === "function") {
        res.catch(function () {});
      }
    } catch (e) {}
  }

  function detectVideoAudioUnsupported(videoEl) {
    if (!videoEl) {
      return false;
    }
    if (videoEl.audioTracks !== undefined && videoEl.audioTracks !== null) {
      if (Number(videoEl.audioTracks.length) === 0) {
        return true;
      }
    }
    if (typeof videoEl.mozHasAudio === "boolean" && videoEl.mozHasAudio === false) {
      return true;
    }
    if (
      !videoEl.muted &&
      Number(videoEl.volume) > 0 &&
      Number(videoEl.currentTime) >= 0.15 &&
      typeof videoEl.webkitAudioDecodedByteCount === "number" &&
      videoEl.webkitAudioDecodedByteCount === 0 &&
      (typeof videoEl.webkitVideoDecodedByteCount !== "number" || videoEl.webkitVideoDecodedByteCount > 0)
    ) {
      return true;
    }
    return false;
  }

  /**
   * Coordinates HTML5 <video> configuration, metadata extraction, Premiere-only
   * codec fallback detection, cached idle poster thumbnails, silent-audio track
   * detection, and unified hover playback via AuditionEngine.
   */
  function createVideoPreview(options) {
    var opts = options || {};
    var store = opts.store || null;
    var audition = opts.audition || null;
    var bus = opts.bus || null;
    var onMetadata = typeof opts.onMetadata === "function" ? opts.onMetadata : null;
    var onUnsupportedCodec = typeof opts.onUnsupportedCodec === "function" ? opts.onUnsupportedCodec : null;
    var onThumbnail = typeof opts.onThumbnail === "function" ? opts.onThumbnail : null;
    var onAudioUnsupported = typeof opts.onAudioUnsupported === "function" ? opts.onAudioUnsupported : null;

    var unsupportedByKey = Object.create(null);
    var audioUnsupportedByKey = Object.create(null);
    var metaSigByAssetId = Object.create(null);
    var bindingByEl = typeof WeakMap === "function" ? new WeakMap() : null;
    var activePreviewEl = null;
    var activePreviewAssetId = null;
    var audioCheckTimer = null;

    // Lazy poster thumbnail cache (memory LRU + IndexedDB v2 "thumbnails" store)
    var thumbLruCache = new Map();
    var thumbDbPromise = null;
    var thumbQueue = [];
    var queuedThumbIds = Object.create(null);
    var failedThumbKeys = Object.create(null);
    var activeThumbWorkers = 0;
    var thumbBusyReasons = Object.create(null);
    var thumbResumeTimer = null;
    var isAuditionBusy = false;
    var workerPool = [];
    var lumaProbeCanvas = null;
    var disposed = false;

    function getUiCfg(key, fallback) {
      return Config.ui && typeof Config.ui[key] === "number" ? Config.ui[key] : fallback;
    }

    function openThumbDb() {
      if (thumbDbPromise) {
        return thumbDbPromise;
      }
      if (!global.indexedDB) {
        thumbDbPromise = Promise.resolve(null);
        return thumbDbPromise;
      }
      var dbName = (Config.storage && Config.storage.waveformDbName) || "openimport_waveforms_v1";
      var dbVer = (Config.storage && Config.storage.waveformDbVersion) || 2;
      thumbDbPromise = new Promise(function (resolve) {
        try {
          var req = global.indexedDB.open(dbName, dbVer);
          req.onupgradeneeded = function (e) {
            var db = e.target.result;
            if (!db.objectStoreNames.contains("peaks")) {
              db.createObjectStore("peaks", { keyPath: "cacheKey" });
            }
            if (!db.objectStoreNames.contains("thumbnails")) {
              db.createObjectStore("thumbnails", { keyPath: "cacheKey" });
            }
          };
          req.onsuccess = function (e) {
            var db = e.target.result;
            db.onversionchange = function () {
              try {
                db.close();
              } catch (eClose) {}
              thumbDbPromise = null;
            };
            resolve(db);
          };
          req.onerror = function () {
            resolve(null);
          };
          req.onblocked = function () {
            resolve(null);
          };
        } catch (err) {
          resolve(null);
        }
      });
      return thumbDbPromise;
    }

    function getLruThumbnail(cacheKey) {
      if (!cacheKey || !thumbLruCache.has(cacheKey)) {
        return null;
      }
      var entry = thumbLruCache.get(cacheKey);
      thumbLruCache.delete(cacheKey);
      thumbLruCache.set(cacheKey, entry);
      return entry;
    }

    function setLruThumbnail(cacheKey, entry) {
      if (!cacheKey || !entry || !entry.thumbnailUrl) {
        return;
      }
      var maxCache = Math.max(16, getUiCfg("videoThumbnailMaxCache", 120));
      if (thumbLruCache.has(cacheKey)) {
        thumbLruCache.delete(cacheKey);
      } else if (thumbLruCache.size >= maxCache) {
        var oldestKey = thumbLruCache.keys().next().value;
        if (oldestKey !== undefined) {
          thumbLruCache.delete(oldestKey);
        }
      }
      thumbLruCache.set(cacheKey, entry);
    }

    function readCachedThumbnailIdb(cacheKey) {
      if (!cacheKey) {
        return Promise.resolve(null);
      }
      return openThumbDb().then(function (db) {
        if (!db || !db.objectStoreNames || !db.objectStoreNames.contains("thumbnails")) {
          return null;
        }
        return new Promise(function (resolve) {
          try {
            var tx = db.transaction("thumbnails", "readonly");
            var req = tx.objectStore("thumbnails").get(cacheKey);
            req.onsuccess = function () {
              resolve(req.result || null);
            };
            req.onerror = function () {
              resolve(null);
            };
          } catch (e) {
            resolve(null);
          }
        });
      });
    }

    function writeCachedThumbnailIdb(cacheKey, payload) {
      if (!cacheKey || !payload || !payload.dataUrl) {
        return Promise.resolve();
      }
      return openThumbDb().then(function (db) {
        if (!db || !db.objectStoreNames || !db.objectStoreNames.contains("thumbnails")) {
          return;
        }
        return new Promise(function (resolve) {
          try {
            var tx = db.transaction("thumbnails", "readwrite");
            tx.objectStore("thumbnails").put({
              cacheKey: cacheKey,
              thumbVer: 2,
              dataUrl: payload.dataUrl,
              durationSec: payload.durationSec || null,
              videoWidth: payload.videoWidth || null,
              videoHeight: payload.videoHeight || null,
              savedAt: Date.now()
            });
            tx.oncomplete = function () {
              resolve();
            };
            tx.onerror = function () {
              resolve();
            };
          } catch (e) {
            slot.busy = false;
            resolve();
          }
        });
      });
    }

    function getCachedThumbnailUrl(asset) {
      if (!asset) {
        return "";
      }
      if (asset.thumbnailUrl && typeof asset.thumbnailUrl === "string") {
        return asset.thumbnailUrl;
      }
      var lru = getLruThumbnail(buildAssetCacheKey(asset));
      return lru && lru.thumbnailUrl ? lru.thumbnailUrl : "";
    }

    function isThumbnailQueuePaused() {
      if (disposed || activePreviewEl || isAuditionBusy) {
        return true;
      }
      if (audition && typeof audition.getState === "function") {
        var st = audition.getState();
        if (st && st.isPlaying) {
          return true;
        }
      }
      for (var k in thumbBusyReasons) {
        if (Object.prototype.hasOwnProperty.call(thumbBusyReasons, k) && thumbBusyReasons[k]) {
          return true;
        }
      }
      return false;
    }

    function clearThumbResumeTimer() {
      if (thumbResumeTimer) {
        clearTimeout(thumbResumeTimer);
        thumbResumeTimer = null;
      }
    }

    function scheduleThumbResume() {
      clearThumbResumeTimer();
      if (disposed || isThumbnailQueuePaused() || thumbQueue.length === 0) {
        return;
      }
      var delay = Math.max(0, getUiCfg("backgroundResumeDelayMs", 200));
      thumbResumeTimer = setTimeout(function () {
        thumbResumeTimer = null;
        if (!isThumbnailQueuePaused()) {
          pumpThumbnailQueue();
        }
      }, delay);
    }

    function setBackgroundPaused(reason, paused) {
      var key = String(reason || "external");
      if (paused) {
        thumbBusyReasons[key] = true;
        clearThumbResumeTimer();
      } else {
        delete thumbBusyReasons[key];
        scheduleThumbResume();
      }
    }

    if (bus && typeof bus.on === "function") {
      bus.on("audio:state", function (state) {
        var playingNow = Boolean(state && state.isPlaying);
        isAuditionBusy = playingNow;
        if (playingNow) {
          clearThumbResumeTimer();
        } else {
          scheduleThumbResume();
        }
      });
    }

    function getBinding(videoEl) {
      if (!videoEl) {
        return null;
      }
      if (bindingByEl) {
        return bindingByEl.get(videoEl) || null;
      }
      return videoEl._oiVideoBinding || null;
    }

    function setBinding(videoEl, binding) {
      if (!videoEl) {
        return;
      }
      if (bindingByEl) {
        if (binding) {
          bindingByEl.set(videoEl, binding);
        } else {
          bindingByEl.delete(videoEl);
        }
        return;
      }
      videoEl._oiVideoBinding = binding || null;
    }

    function setVideoStageDecodedFrame(videoEl, hasFrame) {
      if (!videoEl || !videoEl.parentNode || !videoEl.parentNode.classList) {
        return;
      }
      videoEl.parentNode.classList.toggle("has-decoded-frame", Boolean(hasFrame));
    }

    function syncVideoDecodedFrameState(videoEl) {
      if (!videoEl) {
        return;
      }
      var hasFrame =
        Boolean(videoEl.readyState >= 2) &&
        Number(videoEl.videoWidth) > 0 &&
        Number(videoEl.videoHeight) > 0 &&
        !videoEl.seeking;
      setVideoStageDecodedFrame(videoEl, hasFrame);
    }

    function clearVideoElementSource(videoEl) {
      if (!videoEl) {
        return;
      }
      setVideoStageDecodedFrame(videoEl, false);
      var binding = getBinding(videoEl);
      if (binding) {
        binding.src = "";
      }
      if (!videoEl.paused && typeof videoEl.pause === "function") {
        try {
          videoEl.pause();
        } catch (ePauseClear) {}
      }
      var hadSrc =
        Boolean(videoEl.src) ||
        (typeof videoEl.getAttribute === "function" && videoEl.getAttribute("src") !== null);
      if (hadSrc) {
        safeRemoveAttr(videoEl, "src");
        if (!videoEl.getAttribute && videoEl.src) {
          videoEl.src = "";
        }
        if (typeof videoEl.load === "function") {
          try {
            videoEl.load();
          } catch (eLoadClear) {}
        }
      }
    }

    function buildUnsupportedInfo(asset) {
      var label = getFallbackLabel(asset);
      return {
        assetId: asset && asset.id ? asset.id : "",
        unsupportedCodec: true,
        format: label,
        label: label,
        detail: getFallbackDetail(asset),
        message: label + " preview unsupported in panel (Premiere can still import)."
      };
    }

    function getUnsupportedInfo(asset) {
      var key = buildAssetCacheKey(asset);
      return key ? unsupportedByKey[key] || null : null;
    }

    function isUnsupportedAsset(asset) {
      return Boolean(getUnsupportedInfo(asset));
    }

    function applyUnsupportedDomState(videoEl, info) {
      if (!videoEl || !info) {
        return;
      }
      if (videoEl.dataset) {
        videoEl.dataset.unsupportedCodec = "true";
        videoEl.dataset.fallbackLabel = info.label;
      } else {
        safeSetAttr(videoEl, "data-unsupported-codec", "true");
        safeSetAttr(videoEl, "data-fallback-label", info.label);
      }
    }

    function clearUnsupportedDomState(videoEl) {
      if (!videoEl) {
        return;
      }
      if (videoEl.dataset) {
        delete videoEl.dataset.unsupportedCodec;
        delete videoEl.dataset.fallbackLabel;
      } else {
        safeRemoveAttr(videoEl, "data-unsupported-codec");
        safeRemoveAttr(videoEl, "data-fallback-label");
      }
    }

    function configureVideoElement(videoEl, preloadMode) {
      if (!videoEl) {
        return videoEl;
      }
      var nextPreload = preloadMode || "none";
      safeRemoveAttr(videoEl, "muted");
      videoEl.muted = true;
      videoEl.defaultMuted = true;
      videoEl.playsInline = true;
      videoEl.preload = nextPreload;
      videoEl.controls = false;
      safeSetAttr(videoEl, "playsinline", "");
      safeSetAttr(videoEl, "preload", nextPreload);
      return videoEl;
    }

    function clearAudioSupportCheck() {
      if (audioCheckTimer) {
        clearTimeout(audioCheckTimer);
        audioCheckTimer = null;
      }
    }

    function detachVideo(videoEl) {
      if (!videoEl) {
        return;
      }
      if (activePreviewEl === videoEl) {
        stopPreview(videoEl);
      }
      var binding = getBinding(videoEl);
      if (binding) {
        binding.disposed = true;
        binding.src = "";
        if (typeof videoEl.removeEventListener === "function") {
          videoEl.removeEventListener("loadedmetadata", binding.onLoadedMetadata);
          videoEl.removeEventListener("loadeddata", binding.onLoadedData);
          videoEl.removeEventListener("playing", binding.onFrameReady);
          videoEl.removeEventListener("canplay", binding.onFrameReady);
          videoEl.removeEventListener("seeked", binding.onFrameReady);
          videoEl.removeEventListener("error", binding.onError);
        }
        setBinding(videoEl, null);
      }
      setVideoStageDecodedFrame(videoEl, false);
      configureVideoElement(videoEl, "none");
      clearVideoElementSource(videoEl);
    }

    function recordUnsupported(asset, videoEl) {
      if (!asset) {
        return null;
      }
      var key = buildAssetCacheKey(asset);
      var alreadyRecorded = Boolean(key && unsupportedByKey[key]);
      var info = alreadyRecorded ? unsupportedByKey[key] : buildUnsupportedInfo(asset);
      if (key) {
        unsupportedByKey[key] = info;
        failedThumbKeys[key] = true;
      }
      if (videoEl) {
        applyUnsupportedDomState(videoEl, info);
      }
      if (videoEl && activePreviewEl === videoEl) {
        stopPreview(videoEl);
      }
      if (!alreadyRecorded) {
        if (onUnsupportedCodec) {
          onUnsupportedCodec(asset, info, videoEl || null);
        }
        if (bus) {
          bus.emit("video:unsupported", info);
        }
      }
      return info;
    }

    function applyVideoMetadataPatch(asset, patch, videoEl) {
      if (!asset || !patch) {
        return asset;
      }
      var current = store && typeof store.getAsset === "function" && asset.id ? store.getAsset(asset.id) || asset : asset;
      var filtered = {};
      var hasChange = false;
      if (
        patch.durationSec !== undefined &&
        patch.durationSec !== null &&
        (!current.durationSec || current.durationSec <= 0)
      ) {
        filtered.durationSec = patch.durationSec;
        hasChange = true;
      }
      if (patch.videoWidth !== undefined && patch.videoWidth !== null && current.videoWidth !== patch.videoWidth) {
        filtered.videoWidth = patch.videoWidth;
        hasChange = true;
      }
      if (patch.videoHeight !== undefined && patch.videoHeight !== null && current.videoHeight !== patch.videoHeight) {
        filtered.videoHeight = patch.videoHeight;
        hasChange = true;
      }
      if (patch.thumbnailUrl && current.thumbnailUrl !== patch.thumbnailUrl) {
        filtered.thumbnailUrl = patch.thumbnailUrl;
        hasChange = true;
      }
      if (!hasChange) {
        return current;
      }

      var hasDimChange =
        filtered.durationSec !== undefined ||
        filtered.videoWidth !== undefined ||
        filtered.videoHeight !== undefined;

      if (hasDimChange) {
        var assetKey = current.id || buildAssetCacheKey(current);
        var sig = [
          buildAssetCacheKey(current),
          filtered.durationSec !== undefined ? filtered.durationSec : current.durationSec || 0,
          filtered.videoWidth !== undefined ? filtered.videoWidth : current.videoWidth || 0,
          filtered.videoHeight !== undefined ? filtered.videoHeight : current.videoHeight || 0
        ].join("|");
        if (assetKey && metaSigByAssetId[assetKey] === sig) {
          delete filtered.durationSec;
          delete filtered.videoWidth;
          delete filtered.videoHeight;
          hasDimChange = false;
          if (!filtered.thumbnailUrl) {
            return current;
          }
        } else if (assetKey) {
          metaSigByAssetId[assetKey] = sig;
        }
      }

      var updated = current;
      if (store && typeof store.updateAssetMetadata === "function" && current.id) {
        updated = store.updateAssetMetadata(current.id, filtered) || current;
      } else {
        if (hasDimChange && onMetadata) {
          onMetadata(updated, filtered, videoEl || null);
        }
        if (filtered.thumbnailUrl && onThumbnail) {
          onThumbnail(updated, filtered.thumbnailUrl);
        }
      }
      if (bus) {
        bus.emit("video:metadata", {
          assetId: updated.id || "",
          meta: filtered,
          asset: updated
        });
      }
      return updated;
    }

    function extractAndPersistMetadata(asset, videoEl) {
      if (!asset || !videoEl) {
        return;
      }
      var current = store && typeof store.getAsset === "function" && asset.id ? store.getAsset(asset.id) || asset : asset;
      var rawDur = Number(videoEl.duration);
      var dur = isFinite(rawDur) && rawDur > 0 ? Number(rawDur.toFixed(3)) : null;
      var rawW = Number(videoEl.videoWidth);
      var rawH = Number(videoEl.videoHeight);
      var w = isFinite(rawW) && rawW > 0 ? Math.round(rawW) : null;
      var h = isFinite(rawH) && rawH > 0 ? Math.round(rawH) : null;

      // Some Premiere-only containers (e.g. ProRes .mov) decode an audio stream in
      // Chromium without a video stream, firing loadedmetadata with 0x0 videoWidth/Height.
      var ext = getExtensionForAsset(current);
      if (
        videoEl.videoWidth === 0 &&
        videoEl.videoHeight === 0 &&
        videoEl.readyState >= 1 &&
        FALLBACK_CONTAINER_EXTS[ext]
      ) {
        recordUnsupported(current, videoEl);
        return;
      }

      var patch = {};
      if (dur !== null) {
        patch.durationSec = dur;
      }
      if (w !== null) {
        patch.videoWidth = w;
      }
      if (h !== null) {
        patch.videoHeight = h;
      }
      applyVideoMetadataPatch(current, patch, videoEl);
    }

    function acquireOffscreenThumbnailSlot() {
      if (!global.document || typeof global.document.createElement !== "function") {
        return null;
      }
      for (var i = 0; i < workerPool.length; i++) {
        if (!workerPool[i].busy) {
          workerPool[i].busy = true;
          return workerPool[i];
        }
      }
      if (workerPool.length >= 2) {
        return null;
      }
      var vEl = global.document.createElement("video");
      vEl.muted = true;
      vEl.defaultMuted = true;
      vEl.playsInline = true;
      vEl.controls = false;
      vEl.preload = "auto";
      safeSetAttr(vEl, "playsinline", "");
      safeSetAttr(vEl, "preload", "auto");
      safeSetAttr(vEl, "aria-hidden", "true");
      vEl.tabIndex = -1;
      if (vEl.style) {
        vEl.style.position = "fixed";
        vEl.style.left = "-9999px";
        vEl.style.top = "-9999px";
        vEl.style.width = "2px";
        vEl.style.height = "2px";
        vEl.style.opacity = "0.001";
        vEl.style.pointerEvents = "none";
        vEl.style.zIndex = "-1";
      }
      if (global.document.body && typeof global.document.body.appendChild === "function") {
        global.document.body.appendChild(vEl);
      }
      var slot = {
        video: vEl,
        canvas: global.document.createElement("canvas"),
        busy: true
      };
      workerPool.push(slot);
      return slot;
    }

    function extractThumbnailForAsset(asset) {
      var cacheKey = buildAssetCacheKey(asset);
      if (!cacheKey || disposed) {
        return Promise.resolve();
      }
      var lruHit = getLruThumbnail(cacheKey);
      if (lruHit && lruHit.thumbnailUrl) {
        applyVideoMetadataPatch(asset, lruHit, null);
        return Promise.resolve();
      }

      return readCachedThumbnailIdb(cacheKey).then(function (idbRec) {
        if (idbRec && idbRec.dataUrl && (idbRec.thumbVer || 1) >= 2) {
          var hitEntry = {
            thumbnailUrl: idbRec.dataUrl,
            durationSec: idbRec.durationSec || null,
            videoWidth: idbRec.videoWidth || null,
            videoHeight: idbRec.videoHeight || null
          };
          setLruThumbnail(cacheKey, hitEntry);
          applyVideoMetadataPatch(asset, hitEntry, null);
          return;
        }

        if (isThumbnailQueuePaused()) {
          if (!queuedThumbIds[asset.id]) {
            queuedThumbIds[asset.id] = true;
            thumbQueue.push(asset.id);
          }
          return;
        }

        var srcUrl = resolveSourceUrl(asset);
        if (!srcUrl) {
          failedThumbKeys[cacheKey] = true;
          return;
        }
        var slot = acquireOffscreenThumbnailSlot();
        if (!slot) {
          if (!queuedThumbIds[asset.id]) {
            queuedThumbIds[asset.id] = true;
            thumbQueue.push(asset.id);
          }
          return;
        }

        return new Promise(function (resolve) {
          var v = slot.video;
          var canvas = slot.canvas;
          var settled = false;
          var timeoutId = null;
          var captureRequested = false;
          var blackRetryUsed = false;

          function isMostlyBlackFrame(srcCanvas) {
            try {
              if (!lumaProbeCanvas && global.document) {
                lumaProbeCanvas = global.document.createElement("canvas");
                lumaProbeCanvas.width = 16;
                lumaProbeCanvas.height = 9;
              }
              var probeCtx = lumaProbeCanvas ? lumaProbeCanvas.getContext("2d") : null;
              if (!probeCtx || typeof probeCtx.getImageData !== "function") {
                return false;
              }
              probeCtx.drawImage(srcCanvas, 0, 0, 16, 9);
              var pixels = probeCtx.getImageData(0, 0, 16, 9).data;
              var maxLuma = 0;
              var brightSamples = 0;
              for (var idx = 0; idx < pixels.length; idx += 16) {
                var r = pixels[idx];
                var g = pixels[idx + 1];
                var b = pixels[idx + 2];
                var luma = (r * 299 + g * 587 + b * 114) / 1000;
                if (luma > maxLuma) {
                  maxLuma = luma;
                }
                if (luma >= 22) {
                  brightSamples++;
                }
              }
              return maxLuma < 16 && brightSamples === 0;
            } catch (eRead) {
              return false;
            }
          }

          function finish() {
            if (settled) {
              return;
            }
            settled = true;
            if (timeoutId) {
              clearTimeout(timeoutId);
              timeoutId = null;
            }
            if (typeof v.removeEventListener === "function") {
              v.removeEventListener("loadedmetadata", onWorkerMeta);
              v.removeEventListener("loadeddata", onWorkerFrame);
              v.removeEventListener("seeked", onWorkerFrame);
              v.removeEventListener("error", onWorkerError);
            }
            safeRemoveAttr(v, "src");
            if (typeof v.load === "function") {
              try {
                v.load();
              } catch (eLoadEnd) {}
            }
            slot.busy = false;
            resolve();
          }

          function captureFrame() {
            if (settled) {
              return;
            }
            var w = Math.round(Number(v.videoWidth) || 0);
            var h = Math.round(Number(v.videoHeight) || 0);
            var rawDur = Number(v.duration);
            var dur = isFinite(rawDur) && rawDur > 0 ? Number(rawDur.toFixed(3)) : null;

            if (w <= 0 || h <= 0) {
              if (v.readyState >= 1) {
                recordUnsupported(asset, null);
              }
              finish();
              return;
            }

            var maxW = getUiCfg("videoThumbnailWidth", 224);
            var maxH = getUiCfg("videoThumbnailHeight", 126);
            var scale = Math.min(1, maxW / w, maxH / h);
            var outW = Math.max(16, Math.round(w * scale));
            var outH = Math.max(16, Math.round(h * scale));
            var dataUrl = "";
            var blackFrame = false;

            try {
              canvas.width = outW;
              canvas.height = outH;
              var ctx = canvas.getContext("2d");
              if (ctx) {
                ctx.drawImage(v, 0, 0, outW, outH);
                blackFrame = !blackRetryUsed && isFinite(rawDur) && rawDur > 0.6 ? isMostlyBlackFrame(canvas) : false;
                if (blackFrame) {
                  blackRetryUsed = true;
                  captureRequested = false;
                  try {
                    v.currentTime = Math.min(rawDur * 0.45, Math.max(0.85, rawDur * 0.25));
                    return;
                  } catch (eRetrySeek) {}
                }
                dataUrl = canvas.toDataURL("image/jpeg", 0.76);
                if (!dataUrl || dataUrl === "data:,") {
                  dataUrl = "";
                }
              }
            } catch (eCanvas) {
              dataUrl = "";
            }

            var entry = {
              thumbnailUrl: dataUrl || "",
              durationSec: dur,
              videoWidth: w,
              videoHeight: h
            };
            if (dataUrl) {
              setLruThumbnail(cacheKey, entry);
            } else {
              failedThumbKeys[cacheKey] = true;
            }
            applyVideoMetadataPatch(asset, entry, null);
            if (dataUrl) {
              writeCachedThumbnailIdb(cacheKey, {
                dataUrl: dataUrl,
                durationSec: dur,
                videoWidth: w,
                videoHeight: h
              }).then(finish, finish);
            } else {
              finish();
            }
          }

          function onWorkerMeta() {
            if (settled) {
              return;
            }
            var rawW = Number(v.videoWidth) || 0;
            var rawH = Number(v.videoHeight) || 0;
            var ext = getExtensionForAsset(asset);
            if (rawW === 0 && rawH === 0 && v.readyState >= 1 && FALLBACK_CONTAINER_EXTS[ext]) {
              recordUnsupported(asset, null);
              finish();
              return;
            }
            var dur = Number(v.duration);
            if (isFinite(dur) && dur > 0.4) {
              try {
                v.currentTime = Math.min(0.25, dur * 0.1);
                return;
              } catch (eSeekThumb) {}
            }
            if (v.readyState >= 2 && !captureRequested) {
              captureRequested = true;
              captureFrame();
            }
          }

          function onWorkerFrame() {
            if (settled || captureRequested) {
              return;
            }
            if (v.readyState >= 2) {
              captureRequested = true;
              captureFrame();
            }
          }

          function onWorkerError() {
            if (settled || (typeof v.getAttribute === "function" && v.getAttribute("src") === null)) {
              return;
            }
            if (isSupportedCodecError(v, asset)) {
              recordUnsupported(asset, null);
            } else {
              failedThumbKeys[cacheKey] = true;
            }
            finish();
          }

          v.muted = true;
          v.defaultMuted = true;
          v.preload = "auto";
          if (typeof v.addEventListener === "function") {
            v.addEventListener("loadedmetadata", onWorkerMeta);
            v.addEventListener("loadeddata", onWorkerFrame);
            v.addEventListener("seeked", onWorkerFrame);
            v.addEventListener("error", onWorkerError);
          }
          timeoutId = setTimeout(function () {
            if (!settled) {
              if (v.readyState >= 2 && v.videoWidth > 0) {
                captureFrame();
              } else {
                failedThumbKeys[cacheKey] = true;
                finish();
              }
            }
          }, 4500);
          v.src = srcUrl;
        });
      });
    }

    function pumpThumbnailQueue() {
      var maxWorkers = 2;
      if (isThumbnailQueuePaused() || activeThumbWorkers >= maxWorkers || thumbQueue.length === 0) {
        return;
      }
      while (!isThumbnailQueuePaused() && activeThumbWorkers < maxWorkers && thumbQueue.length > 0) {
        var assetId = thumbQueue.pop();
        delete queuedThumbIds[assetId];
        var asset = store && typeof store.getAsset === "function" ? store.getAsset(assetId) : null;
        if (!asset || asset.status === "missing" || asset.mediaType !== "video") {
          continue;
        }
        var cacheKey = buildAssetCacheKey(asset);
        if (asset.thumbnailUrl || failedThumbKeys[cacheKey] || getUnsupportedInfo(asset)) {
          continue;
        }
        if (isLikelyUnsupportedContainer(asset)) {
          recordUnsupported(asset, null);
          continue;
        }
        activeThumbWorkers++;
        extractThumbnailForAsset(asset).finally(function () {
          activeThumbWorkers--;
          if (thumbQueue.length > 0 && !isThumbnailQueuePaused()) {
            pumpThumbnailQueue();
          }
        });
      }
    }

    function enqueueThumbnail(asset) {
      if (!asset || asset.status === "missing" || asset.mediaType !== "video") {
        return;
      }
      if (getUnsupportedInfo(asset)) {
        return;
      }
      if (isLikelyUnsupportedContainer(asset)) {
        recordUnsupported(asset, null);
        return;
      }
      var cacheKey = buildAssetCacheKey(asset);
      if (asset.thumbnailUrl) {
        return;
      }
      var lruHit = getLruThumbnail(cacheKey);
      if (lruHit && lruHit.thumbnailUrl) {
        applyVideoMetadataPatch(asset, lruHit, null);
        return;
      }
      if (failedThumbKeys[cacheKey]) {
        return;
      }
      if (queuedThumbIds[asset.id]) {
        var existingIdx = thumbQueue.indexOf(asset.id);
        if (existingIdx !== -1 && existingIdx !== thumbQueue.length - 1) {
          thumbQueue.splice(existingIdx, 1);
          thumbQueue.push(asset.id);
        }
        return;
      }
      queuedThumbIds[asset.id] = true;
      readCachedThumbnailIdb(cacheKey).then(function (idbRec) {
        if (disposed || !queuedThumbIds[asset.id]) {
          return;
        }
        var latest = store && typeof store.getAsset === "function" ? store.getAsset(asset.id) || asset : asset;
        if (!latest || latest.status === "missing" || latest.thumbnailUrl) {
          delete queuedThumbIds[asset.id];
          return;
        }
        if (idbRec && idbRec.dataUrl && (idbRec.thumbVer || 1) >= 2) {
          delete queuedThumbIds[asset.id];
          var hitEntry = {
            thumbnailUrl: idbRec.dataUrl,
            durationSec: idbRec.durationSec || null,
            videoWidth: idbRec.videoWidth || null,
            videoHeight: idbRec.videoHeight || null
          };
          setLruThumbnail(cacheKey, hitEntry);
          applyVideoMetadataPatch(latest, hitEntry, null);
          return;
        }
        if (thumbQueue.length >= 140) {
          var dropped = thumbQueue.shift();
          if (dropped) {
            delete queuedThumbIds[dropped];
          }
        }
        thumbQueue.push(asset.id);
        if (!isThumbnailQueuePaused()) {
          pumpThumbnailQueue();
        }
      });
    }

    function attachVideo(videoEl, asset, attachOpts) {
      if (!videoEl || !asset) {
        return null;
      }
      var preloadMode = (attachOpts && attachOpts.preload) || "metadata";
      var existing = getBinding(videoEl);
      var cacheKey = buildAssetCacheKey(asset);
      var targetUrl = resolveSourceUrl(asset);

      if (existing && existing.cacheKey === cacheKey && existing.src === targetUrl) {
        existing.asset = asset;
        if (videoEl.preload !== preloadMode) {
          videoEl.preload = preloadMode;
          safeSetAttr(videoEl, "preload", preloadMode);
        }
        var cachedUnsupported = getUnsupportedInfo(asset);
        if (cachedUnsupported) {
          applyUnsupportedDomState(videoEl, cachedUnsupported);
        }
        return existing;
      }

      detachVideo(videoEl);
      configureVideoElement(videoEl, preloadMode);

      var cachedInfo = getUnsupportedInfo(asset);
      if (cachedInfo) {
        applyUnsupportedDomState(videoEl, cachedInfo);
        if (onUnsupportedCodec && !(attachOpts && attachOpts.silentCachedUnsupported)) {
          onUnsupportedCodec(asset, cachedInfo, videoEl);
        }
        var cachedBinding = {
          asset: asset,
          cacheKey: cacheKey,
          src: "",
          disposed: false,
          onLoadedMetadata: function () {},
          onError: function () {}
        };
        setBinding(videoEl, cachedBinding);
        return cachedBinding;
      }

      clearUnsupportedDomState(videoEl);

      var binding = {
        asset: asset,
        cacheKey: cacheKey,
        src: targetUrl,
        disposed: false,
        onLoadedMetadata: null,
        onLoadedData: null,
        onFrameReady: null,
        onError: null
      };

      binding.onLoadedMetadata = function () {
        if (binding.disposed || getBinding(videoEl) !== binding) {
          return;
        }
        extractAndPersistMetadata(binding.asset, videoEl);
      };

      binding.onLoadedData = function () {
        if (binding.disposed || getBinding(videoEl) !== binding) {
          return;
        }
        if (videoEl.readyState >= 2 && Number(videoEl.videoWidth) === 0 && Number(videoEl.videoHeight) === 0) {
          recordUnsupported(binding.asset, videoEl);
          return;
        }
        syncVideoDecodedFrameState(videoEl);
      };

      binding.onFrameReady = function () {
        if (binding.disposed || getBinding(videoEl) !== binding) {
          return;
        }
        syncVideoDecodedFrameState(videoEl);
      };

      binding.onError = function (ev) {
        if (binding.disposed || getBinding(videoEl) !== binding || !binding.src) {
          return;
        }
        if (isSupportedCodecError(ev || videoEl, binding.asset) || isSupportedCodecError(videoEl, binding.asset)) {
          recordUnsupported(binding.asset, videoEl);
        }
      };

      setBinding(videoEl, binding);

      if (typeof videoEl.addEventListener === "function") {
        videoEl.addEventListener("loadedmetadata", binding.onLoadedMetadata);
        videoEl.addEventListener("loadeddata", binding.onLoadedData);
        videoEl.addEventListener("playing", binding.onFrameReady);
        videoEl.addEventListener("canplay", binding.onFrameReady);
        videoEl.addEventListener("seeked", binding.onFrameReady);
        videoEl.addEventListener("error", binding.onError);
      }

      if (!targetUrl) {
        clearVideoElementSource(videoEl);
        return binding;
      }

      if (!isSameVideoSrc(videoEl, targetUrl)) {
        if (!videoEl.paused && typeof videoEl.pause === "function") {
          try {
            videoEl.pause();
          } catch (ePauseSwap) {}
        }
        videoEl.src = targetUrl;
      }

      if (videoEl.error && isSupportedCodecError(videoEl, asset)) {
        recordUnsupported(asset, videoEl);
      } else if (videoEl.readyState >= 1) {
        extractAndPersistMetadata(asset, videoEl);
      }

      return binding;
    }

    function scheduleAudioSupportCheck(asset, videoEl) {
      clearAudioSupportCheck();
      if (!asset || !videoEl) {
        return;
      }
      var targetId = asset.id;
      var cacheKey = buildAssetCacheKey(asset);
      audioCheckTimer = setTimeout(function () {
        audioCheckTimer = null;
        if (disposed || activePreviewEl !== videoEl || activePreviewAssetId !== targetId) {
          return;
        }
        if (videoEl.paused || videoEl.ended || videoEl.readyState < 2) {
          return;
        }
        var current = store && typeof store.getAsset === "function" && targetId ? store.getAsset(targetId) || asset : asset;
        var decodedBytes = typeof videoEl.webkitAudioDecodedByteCount === "number" ? videoEl.webkitAudioDecodedByteCount : -1;
        if (decodedBytes > 0) {
          if (cacheKey) {
            delete audioUnsupportedByKey[cacheKey];
          }
          if (current.audioUnsupported && store && typeof store.updateAssetMetadata === "function") {
            store.updateAssetMetadata(targetId, { audioUnsupported: false });
          }
          return;
        }
        if (detectVideoAudioUnsupported(videoEl)) {
          if (cacheKey) {
            audioUnsupportedByKey[cacheKey] = true;
          }
          if (!current.audioUnsupported) {
            var updated =
              store && typeof store.updateAssetMetadata === "function" && targetId
                ? store.updateAssetMetadata(targetId, { audioUnsupported: true }) || current
                : Object.assign({}, current, { audioUnsupported: true });
            if (onAudioUnsupported) {
              onAudioUnsupported(updated, videoEl);
            }
            if (bus) {
              bus.emit("video:audioUnsupported", { assetId: targetId, asset: updated });
            }
          }
        }
      }, 450);
    }

    function startPreview(asset, videoEl) {
      if (!asset || !videoEl || asset.status === "missing") {
        return false;
      }
      clearThumbResumeTimer();
      attachVideo(videoEl, asset, { silentCachedUnsupported: true, preload: "auto" });
      var unsupported = getUnsupportedInfo(asset);
      if (unsupported) {
        applyUnsupportedDomState(videoEl, unsupported);
        return false;
      }

      if (activePreviewEl && activePreviewEl !== videoEl) {
        stopPreview(activePreviewEl);
      }

      activePreviewEl = videoEl;
      activePreviewAssetId = asset.id || null;

      var shouldMute = Boolean(store && typeof store.getPrefs === "function" && store.getPrefs().muted);
      if (!shouldMute) {
        safeRemoveAttr(videoEl, "muted");
      }
      videoEl.defaultMuted = shouldMute;
      videoEl.muted = shouldMute;
      videoEl.preload = "auto";
      safeSetAttr(videoEl, "preload", "auto");

      if (audition && typeof audition.playVideoElement === "function") {
        audition.playVideoElement(asset, videoEl);
      } else {
        var hasBounds =
          typeof asset.inRatio === "number" &&
          typeof asset.outRatio === "number" &&
          asset.outRatio > asset.inRatio;
        videoEl.loop = !hasBounds;
        var dur = Number(videoEl.duration) || Number(asset.durationSec) || 0;
        if (hasBounds && dur > 0) {
          try {
            videoEl.currentTime = asset.inRatio * dur;
          } catch (eSeekFallback) {}
        }
        invokePlaySafe(videoEl);
      }
      scheduleAudioSupportCheck(asset, videoEl);
      return true;
    }

    function stopPreview(videoEl) {
      var prevActive = activePreviewEl;
      var target = videoEl || prevActive;
      clearAudioSupportCheck();
      var activeAuditionEl =
        audition && typeof audition.getActiveElement === "function" ? audition.getActiveElement() : null;
      var shouldStopAudition =
        audition &&
        typeof audition.stop === "function" &&
        (!videoEl || prevActive === target || activeAuditionEl === target || Boolean(activeAuditionEl));

      if (shouldStopAudition) {
        audition.stop();
      }

      function resetVideoNode(el) {
        if (!el) {
          return;
        }
        if (typeof el.pause === "function") {
          try {
            el.pause();
          } catch (ePause) {}
        }
        if (el.readyState >= 1 || el.currentTime > 0) {
          try {
            el.currentTime = 0;
          } catch (eResetTime) {}
        }
        el.loop = false;
        el.muted = true;
        el.defaultMuted = true;
        el.preload = "none";
        safeSetAttr(el, "preload", "none");
        clearVideoElementSource(el);
      }

      resetVideoNode(target);
      if (prevActive && prevActive !== target) {
        resetVideoNode(prevActive);
      }

      activePreviewEl = null;
      activePreviewAssetId = null;
      scheduleThumbResume();
    }

    function clearUnsupportedCache() {
      unsupportedByKey = Object.create(null);
      audioUnsupportedByKey = Object.create(null);
    }

    function dispose() {
      disposed = true;
      clearAudioSupportCheck();
      clearThumbResumeTimer();
      stopPreview(activePreviewEl);
      for (var wp = 0; wp < workerPool.length; wp++) {
        var wv = workerPool[wp] && workerPool[wp].video;
        if (wv) {
          safeRemoveAttr(wv, "src");
          if (typeof wv.load === "function") {
            try {
              wv.load();
            } catch (eDispLoad) {}
          }
          if (wv.parentNode && typeof wv.parentNode.removeChild === "function") {
            try {
              wv.parentNode.removeChild(wv);
            } catch (eRemWorker) {}
          }
        }
      }
      workerPool = [];
      lumaProbeCanvas = null;
      thumbQueue = [];
      queuedThumbIds = Object.create(null);
      thumbLruCache.clear();
      unsupportedByKey = Object.create(null);
      audioUnsupportedByKey = Object.create(null);
      metaSigByAssetId = Object.create(null);
    }

    return {
      resolveSourceUrl: resolveSourceUrl,
      isLikelyUnsupportedContainer: isLikelyUnsupportedContainer,
      isUnsupportedAsset: isUnsupportedAsset,
      getUnsupportedInfo: getUnsupportedInfo,
      isSupportedCodecError: isSupportedCodecError,
      detectVideoAudioUnsupported: detectVideoAudioUnsupported,
      getFallbackLabel: getFallbackLabel,
      getFallbackDetail: getFallbackDetail,
      getResolutionLabel: getResolutionLabel,
      configureVideoElement: configureVideoElement,
      prepareVideoElement: configureVideoElement,
      attachVideo: attachVideo,
      detachVideo: detachVideo,
      startPreview: startPreview,
      stopPreview: stopPreview,
      enqueueThumbnail: enqueueThumbnail,
      getCachedThumbnailUrl: getCachedThumbnailUrl,
      setBackgroundPaused: setBackgroundPaused,
      isBackgroundPaused: isThumbnailQueuePaused,
      getActiveElement: function () {
        return activePreviewEl;
      },
      getActiveAssetId: function () {
        return activePreviewAssetId;
      },
      clearUnsupportedCache: clearUnsupportedCache,
      dispose: dispose
    };
  }

  var sharedDefaultInstance = null;
  function getDefaultInstance() {
    if (!sharedDefaultInstance) {
      sharedDefaultInstance = createVideoPreview({});
    }
    return sharedDefaultInstance;
  }

  OpenImport.createVideoPreview = createVideoPreview;
  OpenImport.VideoPreview = {
    create: createVideoPreview,
    resolveSourceUrl: resolveSourceUrl,
    isLikelyUnsupportedContainer: isLikelyUnsupportedContainer,
    isSupportedCodecError: isSupportedCodecError,
    getFallbackLabel: getFallbackLabel,
    getFallbackDetail: getFallbackDetail,
    getResolutionLabel: getResolutionLabel,
    configureVideoElement: function (videoEl) {
      return getDefaultInstance().configureVideoElement(videoEl);
    },
    prepareVideoElement: function (videoEl) {
      return getDefaultInstance().configureVideoElement(videoEl);
    },
    attachVideo: function (videoEl, asset, opts) {
      return getDefaultInstance().attachVideo(videoEl, asset, opts);
    },
    detachVideo: function (videoEl) {
      return getDefaultInstance().detachVideo(videoEl);
    },
    startPreview: function (asset, videoEl) {
      return getDefaultInstance().startPreview(asset, videoEl);
    },
    stopPreview: function (videoEl) {
      return getDefaultInstance().stopPreview(videoEl);
    },
    isUnsupportedAsset: function (asset) {
      return getDefaultInstance().isUnsupportedAsset(asset);
    },
    getUnsupportedInfo: function (asset) {
      return getDefaultInstance().getUnsupportedInfo(asset);
    }
  };
})(window);
