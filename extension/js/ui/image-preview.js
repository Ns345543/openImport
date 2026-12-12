(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Config = OpenImport.Config || {};
  var Env = OpenImport.Env;
  var Paths = OpenImport.Paths;

  // Image formats natively decodable inside Chromium/CEF <img> & <canvas>.
  var WEB_IMAGE_EXTS = {
    png: true,
    jpg: true,
    jpeg: true,
    webp: true,
    gif: true,
    bmp: true,
    svg: true,
    avif: true,
    ico: true,
    jfif: true
  };

  // Formats that Premiere Pro imports natively on timeline/bins, even when Chromium
  // cannot decode them inside an <img> tag.
  var PREMIERE_NATIVE_IMAGE_EXTS = {
    tif: true,
    tiff: true,
    tga: true,
    psd: true,
    ai: true,
    eps: true,
    heic: true,
    heif: true,
    exr: true,
    dpx: true,
    cin: true,
    raw: true,
    dng: true,
    cr2: true,
    cr3: true,
    nef: true,
    arw: true
  };

  var OPAQUE_JPEG_EXTS = {
    jpg: true,
    jpeg: true,
    jfif: true,
    bmp: true
  };

  var MIME_BY_EXT = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    jfif: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    bmp: "image/bmp",
    svg: "image/svg+xml",
    avif: "image/avif",
    ico: "image/x-icon"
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
    if (/^(?:blob:|file:\/\/|https?:\/\/|data:)/i.test(asset.path)) {
      return asset.path;
    }
    return Paths && typeof Paths.toFileUrl === "function" ? Paths.toFileUrl(asset.path) : asset.path;
  }

  function isWebDecodableImage(asset) {
    var ext = getExtensionForAsset(asset);
    return Boolean(ext && WEB_IMAGE_EXTS[ext]);
  }

  function isPremiereNativeImage(asset) {
    var ext = getExtensionForAsset(asset);
    if (!ext) {
      return false;
    }
    if (PREMIERE_NATIVE_IMAGE_EXTS[ext]) {
      return true;
    }
    return !WEB_IMAGE_EXTS[ext];
  }

  function getFallbackLabel(asset) {
    var ext = getExtensionForAsset(asset);
    return ext ? ext.toUpperCase() : "IMG";
  }

  function getFallbackDetail(asset) {
    return getFallbackLabel(asset) + " — Premiere Native (panel preview unavailable)";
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

  function buildAssetCacheKey(asset) {
    if (!asset) {
      return "";
    }
    return [
      "img",
      asset.id || asset.pathKey || asset.path || "",
      asset.sizeBytes || 0,
      asset.modifiedMs || 0
    ].join("|");
  }

  function createImagePreview(options) {
    var opts = options || {};
    var store = opts.store || null;
    var bus = opts.bus || null;
    var lightboxEl = opts.lightboxEl || null;
    var onMetadata = typeof opts.onMetadata === "function" ? opts.onMetadata : null;
    var onThumbnail = typeof opts.onThumbnail === "function" ? opts.onThumbnail : null;
    var onUnsupportedImage = typeof opts.onUnsupportedImage === "function" ? opts.onUnsupportedImage : null;

    var unsupportedByKey = Object.create(null);
    var metaSigByAssetId = Object.create(null);

    // Downscaled poster thumbnail cache (memory LRU + IndexedDB v2 "thumbnails" store)
    var thumbLruCache = new Map();
    var thumbDbPromise = null;
    var thumbQueue = [];
    var queuedThumbIds = Object.create(null);
    var failedThumbKeys = Object.create(null);
    var activeThumbWorkers = 0;
    var thumbBusyReasons = Object.create(null);
    var thumbResumeTimer = null;
    var isAuditionBusy = false;
    var workerCanvasEl = null;
    var disposed = false;

    // Floating Lightbox Hover Preview state
    var lightboxTimer = null;
    var lightboxFadeRaf = null;
    var lightboxAssetId = null;
    var lightboxRefs = null;
    var lightboxRequestToken = 0;
    var explicitLightboxEnabled = null;
    var explicitLightboxScale = null;

    function isLightboxEnabled() {
      if (explicitLightboxEnabled !== null) {
        return explicitLightboxEnabled;
      }
      if (store && typeof store.getPrefs === "function") {
        return store.getPrefs().imagePreviewEnabled !== false;
      }
      return true;
    }

    function getLightboxScale() {
      var raw =
        explicitLightboxScale !== null
          ? explicitLightboxScale
          : store && typeof store.getPrefs === "function"
            ? store.getPrefs().imagePreviewScale
            : 1;
      var parsed = Number(raw);
      return isFinite(parsed) && parsed > 0 ? Math.max(0.6, Math.min(1.6, parsed)) : 1;
    }

    function setLightboxEnabled(enabled) {
      explicitLightboxEnabled = Boolean(enabled);
      if (!explicitLightboxEnabled) {
        hideLightbox();
      }
    }

    function setLightboxScale(scale) {
      var parsed = Number(scale);
      explicitLightboxScale = isFinite(parsed) && parsed > 0 ? Math.max(0.6, Math.min(1.6, parsed)) : 1;
    }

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
      var maxCache = Math.max(24, getUiCfg("imageThumbnailMaxCache", 160));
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
              dataUrl: payload.dataUrl,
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

    function buildUnsupportedInfo(asset) {
      var label = getFallbackLabel(asset);
      return {
        assetId: asset && asset.id ? asset.id : "",
        unsupportedImage: true,
        format: label,
        label: label,
        detail: getFallbackDetail(asset),
        message: label + " preview unsupported in panel (Premiere can still import)."
      };
    }

    function getUnsupportedInfo(asset) {
      if (!asset) {
        return null;
      }
      if (isPremiereNativeImage(asset)) {
        return buildUnsupportedInfo(asset);
      }
      var key = buildAssetCacheKey(asset);
      return key ? unsupportedByKey[key] || null : null;
    }

    function isUnsupportedAsset(asset) {
      return Boolean(getUnsupportedInfo(asset));
    }

    function recordUnsupported(asset) {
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
      if (!alreadyRecorded) {
        if (onUnsupportedImage) {
          onUnsupportedImage(asset, info);
        }
        if (bus) {
          bus.emit("image:unsupported", info);
        }
      }
      return info;
    }

    function isThumbnailQueuePaused() {
      if (disposed || isAuditionBusy) {
        return true;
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

    function applyImageMetadataPatch(asset, patch) {
      if (!asset || !patch) {
        return asset;
      }
      var current = store && typeof store.getAsset === "function" && asset.id ? store.getAsset(asset.id) || asset : asset;
      var filtered = {};
      var hasChange = false;
      if (patch.videoWidth !== undefined && patch.videoWidth !== null && patch.videoWidth > 0 && current.videoWidth !== patch.videoWidth) {
        filtered.videoWidth = patch.videoWidth;
        hasChange = true;
      }
      if (patch.videoHeight !== undefined && patch.videoHeight !== null && patch.videoHeight > 0 && current.videoHeight !== patch.videoHeight) {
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

      var hasDimChange = filtered.videoWidth !== undefined || filtered.videoHeight !== undefined;
      if (hasDimChange) {
        var assetKey = current.id || buildAssetCacheKey(current);
        var sig = [
          buildAssetCacheKey(current),
          filtered.videoWidth !== undefined ? filtered.videoWidth : current.videoWidth || 0,
          filtered.videoHeight !== undefined ? filtered.videoHeight : current.videoHeight || 0
        ].join("|");
        if (assetKey && metaSigByAssetId[assetKey] === sig) {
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
          onMetadata(updated, filtered);
        }
        if (filtered.thumbnailUrl && onThumbnail) {
          onThumbnail(updated, filtered.thumbnailUrl);
        }
      }
      if (bus) {
        bus.emit("image:metadata", {
          assetId: updated.id || "",
          meta: filtered,
          asset: updated
        });
      }
      return updated;
    }

    function encodeCanvasThumbnail(canvas, ext) {
      if (!canvas || typeof canvas.toDataURL !== "function") {
        return "";
      }
      if (OPAQUE_JPEG_EXTS[ext]) {
        var jpgUrl = canvas.toDataURL("image/jpeg", 0.8);
        return jpgUrl && jpgUrl !== "data:," ? jpgUrl : "";
      }
      var webpUrl = canvas.toDataURL("image/webp", 0.82);
      if (webpUrl && webpUrl.indexOf("data:image/webp") === 0) {
        return webpUrl;
      }
      var pngUrl = canvas.toDataURL("image/png");
      return pngUrl && pngUrl !== "data:," ? pngUrl : "";
    }

    function loadLocalImageBlobUrl(asset) {
      var fsMod = Env && typeof Env.getNodeModule === "function" ? Env.getNodeModule("fs") : null;
      if (
        !fsMod ||
        typeof fsMod.readFile !== "function" ||
        !asset ||
        !asset.path ||
        /^browser:\/\//i.test(asset.path) ||
        typeof global.Blob !== "function" ||
        !global.URL ||
        typeof global.URL.createObjectURL !== "function"
      ) {
        return Promise.resolve("");
      }
      var ext = getExtensionForAsset(asset);
      var mime = MIME_BY_EXT[ext] || "application/octet-stream";
      var nativePath = Paths && typeof Paths.toOsNativePath === "function" ? Paths.toOsNativePath(asset.path) : asset.path;
      return new Promise(function (resolve) {
        fsMod.readFile(nativePath, function (err, buf) {
          if (err || !buf) {
            resolve("");
            return;
          }
          try {
            var blob = new global.Blob([buf], { type: mime });
            resolve(global.URL.createObjectURL(blob));
          } catch (eBlob) {
            resolve("");
          }
        });
      });
    }

    function downscaleLoadedImage(img, ext) {
      var natW = Math.round(Number(img.naturalWidth || img.width) || 0);
      var natH = Math.round(Number(img.naturalHeight || img.height) || 0);
      var isSvg = ext === "svg";
      var drawW = natW > 0 ? natW : isSvg ? 240 : 0;
      var drawH = natH > 0 ? natH : isSvg ? 240 : 0;
      if (drawW <= 0 || drawH <= 0) {
        return null;
      }
      if (!workerCanvasEl && global.document && typeof global.document.createElement === "function") {
        workerCanvasEl = global.document.createElement("canvas");
      }
      if (!workerCanvasEl) {
        return null;
      }
      var maxDim = Math.max(64, getUiCfg("imageThumbnailMaxDim", 280));
      var scale = Math.min(1, maxDim / Math.max(drawW, drawH));
      var outW = Math.max(1, Math.round(drawW * scale));
      var outH = Math.max(1, Math.round(drawH * scale));
      workerCanvasEl.width = outW;
      workerCanvasEl.height = outH;
      var ctx = workerCanvasEl.getContext("2d");
      if (!ctx) {
        return null;
      }
      ctx.clearRect(0, 0, outW, outH);
      ctx.drawImage(img, 0, 0, outW, outH);
      return {
        dataUrl: encodeCanvasThumbnail(workerCanvasEl, ext),
        videoWidth: natW > 0 ? natW : null,
        videoHeight: natH > 0 ? natH : null
      };
    }

    function decodeImageElement(url, ext) {
      if (typeof global.Image !== "function" || !url) {
        return Promise.resolve({ ok: false, tainted: false });
      }
      return new Promise(function (resolve) {
        var img = new global.Image();
        var settled = false;
        var timer = null;

        function cleanup(res) {
          if (settled) {
            return;
          }
          settled = true;
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          img.onload = null;
          img.onerror = null;
          try {
            img.src = "";
          } catch (eClr) {}
          resolve(res);
        }

        img.decoding = "async";
        img.onload = function () {
          try {
            var res = downscaleLoadedImage(img, ext);
            if (!res) {
              cleanup({ ok: false, tainted: false });
              return;
            }
            cleanup({
              ok: true,
              tainted: false,
              dataUrl: res.dataUrl,
              videoWidth: res.videoWidth,
              videoHeight: res.videoHeight
            });
          } catch (eDraw) {
            var w = Math.round(Number(img.naturalWidth || img.width) || 0);
            var h = Math.round(Number(img.naturalHeight || img.height) || 0);
            cleanup({
              ok: false,
              tainted: Boolean(eDraw && eDraw.name === "SecurityError"),
              videoWidth: w > 0 ? w : null,
              videoHeight: h > 0 ? h : null
            });
          }
        };
        img.onerror = function () {
          cleanup({ ok: false, tainted: false, decodeError: true });
        };
        timer = setTimeout(function () {
          cleanup({ ok: false, tainted: false });
        }, 5000);
        img.src = url;
      });
    }

    function extractThumbnailForAsset(asset) {
      var cacheKey = buildAssetCacheKey(asset);
      if (!cacheKey || disposed) {
        return Promise.resolve();
      }
      if (isPremiereNativeImage(asset)) {
        recordUnsupported(asset);
        return Promise.resolve();
      }
      var lruHit = getLruThumbnail(cacheKey);
      if (lruHit && lruHit.thumbnailUrl) {
        applyImageMetadataPatch(asset, lruHit);
        return Promise.resolve();
      }

      return readCachedThumbnailIdb(cacheKey).then(function (idbRec) {
        if (idbRec && idbRec.dataUrl) {
          var hitEntry = {
            thumbnailUrl: idbRec.dataUrl,
            videoWidth: idbRec.videoWidth || null,
            videoHeight: idbRec.videoHeight || null
          };
          setLruThumbnail(cacheKey, hitEntry);
          applyImageMetadataPatch(asset, hitEntry);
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
        var ext = getExtensionForAsset(asset);

        return decodeImageElement(srcUrl, ext).then(function (res) {
          if (res.ok && res.dataUrl) {
            var entry = {
              thumbnailUrl: res.dataUrl,
              videoWidth: res.videoWidth,
              videoHeight: res.videoHeight
            };
            setLruThumbnail(cacheKey, entry);
            applyImageMetadataPatch(asset, entry);
            return writeCachedThumbnailIdb(cacheKey, {
              dataUrl: res.dataUrl,
              videoWidth: res.videoWidth,
              videoHeight: res.videoHeight
            });
          }
          if (res.tainted) {
            return loadLocalImageBlobUrl(asset).then(function (blobUrl) {
              if (!blobUrl) {
                if (res.videoWidth || res.videoHeight) {
                  applyImageMetadataPatch(asset, {
                    videoWidth: res.videoWidth,
                    videoHeight: res.videoHeight
                  });
                }
                failedThumbKeys[cacheKey] = true;
                return;
              }
              return decodeImageElement(blobUrl, ext).then(
                function (blobRes) {
                  if (global.URL && typeof global.URL.revokeObjectURL === "function") {
                    try {
                      global.URL.revokeObjectURL(blobUrl);
                    } catch (eRev) {}
                  }
                  if (blobRes.ok && blobRes.dataUrl) {
                    var bEntry = {
                      thumbnailUrl: blobRes.dataUrl,
                      videoWidth: blobRes.videoWidth,
                      videoHeight: blobRes.videoHeight
                    };
                    setLruThumbnail(cacheKey, bEntry);
                    applyImageMetadataPatch(asset, bEntry);
                    return writeCachedThumbnailIdb(cacheKey, {
                      dataUrl: blobRes.dataUrl,
                      videoWidth: blobRes.videoWidth,
                      videoHeight: blobRes.videoHeight
                    });
                  }
                  failedThumbKeys[cacheKey] = true;
                },
                function () {
                  if (global.URL && typeof global.URL.revokeObjectURL === "function") {
                    try {
                      global.URL.revokeObjectURL(blobUrl);
                    } catch (eRev2) {}
                  }
                  failedThumbKeys[cacheKey] = true;
                }
              );
            });
          }
          if (res.decodeError) {
            recordUnsupported(asset);
          } else {
            failedThumbKeys[cacheKey] = true;
          }
        });
      });
    }

    function pumpThumbnailQueue() {
      var maxWorkers = 3;
      if (isThumbnailQueuePaused() || activeThumbWorkers >= maxWorkers || thumbQueue.length === 0) {
        return;
      }
      while (!isThumbnailQueuePaused() && activeThumbWorkers < maxWorkers && thumbQueue.length > 0) {
        var assetId = thumbQueue.pop();
        delete queuedThumbIds[assetId];
        var asset = store && typeof store.getAsset === "function" ? store.getAsset(assetId) : null;
        if (!asset || asset.status === "missing" || asset.mediaType !== "image") {
          continue;
        }
        var cacheKey = buildAssetCacheKey(asset);
        if (asset.thumbnailUrl || failedThumbKeys[cacheKey] || getUnsupportedInfo(asset)) {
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
      if (!asset || asset.status === "missing" || asset.mediaType !== "image") {
        return;
      }
      if (isPremiereNativeImage(asset)) {
        recordUnsupported(asset);
        return;
      }
      if (getUnsupportedInfo(asset)) {
        return;
      }
      var cacheKey = buildAssetCacheKey(asset);
      if (asset.thumbnailUrl) {
        return;
      }
      var lruHit = getLruThumbnail(cacheKey);
      if (lruHit && lruHit.thumbnailUrl) {
        applyImageMetadataPatch(asset, lruHit);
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
      // Fast non-blocking IDB lookup so cached thumbnails appear instantaneously
      readCachedThumbnailIdb(cacheKey).then(function (idbRec) {
        if (disposed || !queuedThumbIds[asset.id]) {
          return;
        }
        var latest = store && typeof store.getAsset === "function" ? store.getAsset(asset.id) || asset : asset;
        if (!latest || latest.status === "missing" || latest.thumbnailUrl) {
          delete queuedThumbIds[asset.id];
          return;
        }
        if (idbRec && idbRec.dataUrl) {
          delete queuedThumbIds[asset.id];
          var hitEntry = {
            thumbnailUrl: idbRec.dataUrl,
            videoWidth: idbRec.videoWidth || null,
            videoHeight: idbRec.videoHeight || null
          };
          setLruThumbnail(cacheKey, hitEntry);
          applyImageMetadataPatch(latest, hitEntry);
          return;
        }
        if (thumbQueue.length >= 160) {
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

    function ensureLightboxRefs() {
      if (lightboxRefs || !lightboxEl || !global.document) {
        return lightboxRefs;
      }
      lightboxEl.textContent = "";

      var stage = global.document.createElement("div");
      stage.className = "image-lightbox-stage";

      var img = global.document.createElement("img");
      img.className = "image-lightbox-img";
      img.alt = "";
      img.setAttribute("draggable", "false");

      var fallback = global.document.createElement("div");
      fallback.className = "image-lightbox-fallback";
      fallback.hidden = true;

      var fallbackFormat = global.document.createElement("span");
      fallbackFormat.className = "sfx-image-fallback-format";

      var fallbackHint = global.document.createElement("span");
      fallbackHint.className = "sfx-image-fallback-hint";
      fallbackHint.textContent = "Premiere Native";

      fallback.appendChild(fallbackFormat);
      fallback.appendChild(fallbackHint);
      stage.appendChild(img);
      stage.appendChild(fallback);

      var footer = global.document.createElement("div");
      footer.className = "image-lightbox-footer";

      var title = global.document.createElement("span");
      title.className = "image-lightbox-title";

      var meta = global.document.createElement("span");
      meta.className = "image-lightbox-meta";

      footer.appendChild(title);
      footer.appendChild(meta);

      lightboxEl.appendChild(stage);
      lightboxEl.appendChild(footer);

      lightboxRefs = {
        stage: stage,
        img: img,
        fallback: fallback,
        fallbackFormat: fallbackFormat,
        title: title,
        meta: meta
      };
      return lightboxRefs;
    }

    function positionLightbox(anchorEl) {
      if (!lightboxEl || !global.innerWidth || !global.innerHeight) {
        return;
      }
      var vw = global.innerWidth;
      var vh = global.innerHeight;
      var margin = 8;
      var lbScale = getLightboxScale();
      var maxW = Math.max(108, Math.min(Math.round(264 * lbScale), vw - margin * 2));
      lightboxEl.style.maxWidth = maxW + "px";

      var rect = lightboxEl.getBoundingClientRect();
      var popW = rect.width || Math.min(220, maxW);
      var popH = rect.height || 180;

      var anchorRect =
        anchorEl && typeof anchorEl.getBoundingClientRect === "function"
          ? anchorEl.getBoundingClientRect()
          : null;

      var top;
      var left;

      if (anchorRect && (anchorRect.width > 0 || anchorRect.height > 0)) {
        var spaceBelow = vh - anchorRect.bottom - margin;
        var spaceAbove = anchorRect.top - margin;
        if (spaceBelow >= popH + 6 || spaceBelow >= spaceAbove) {
          top = anchorRect.bottom + 6;
        } else {
          top = anchorRect.top - popH - 6;
        }
        var preferredLeft = anchorRect.left + (anchorRect.width - popW) * 0.5;
        if (anchorRect.width > popW + 20) {
          preferredLeft = anchorRect.left + 14;
        }
        left = Math.max(margin, Math.min(vw - popW - margin, preferredLeft));
      } else {
        left = Math.max(margin, Math.round((vw - popW) * 0.5));
        top = Math.max(margin, Math.round((vh - popH) * 0.5));
      }

      top = Math.max(margin, Math.min(vh - popH - margin, top));
      lightboxEl.style.left = Math.round(left) + "px";
      lightboxEl.style.top = Math.round(top) + "px";
    }

    function clearLightboxTimers() {
      if (lightboxTimer) {
        clearTimeout(lightboxTimer);
        lightboxTimer = null;
      }
      if (lightboxFadeRaf && typeof global.cancelAnimationFrame === "function") {
        global.cancelAnimationFrame(lightboxFadeRaf);
      }
      lightboxFadeRaf = null;
    }

    function hideLightbox() {
      clearLightboxTimers();
      lightboxRequestToken++;
      lightboxAssetId = null;
      if (!lightboxEl) {
        return;
      }
      lightboxEl.classList.remove("is-visible");
      lightboxEl.hidden = true;
      lightboxEl.setAttribute("aria-hidden", "true");
      if (lightboxRefs && lightboxRefs.img) {
        lightboxRefs.img.onload = null;
        lightboxRefs.img.onerror = null;
        lightboxRefs.img.removeAttribute("src");
      }
    }

    function openLightboxNow(asset, anchorEl, showFallbackCard) {
      if (disposed || !lightboxEl || !asset || asset.status === "missing") {
        hideLightbox();
        return false;
      }
      var refs = ensureLightboxRefs();
      if (!refs) {
        return false;
      }

      var current = store && typeof store.getAsset === "function" && asset.id ? store.getAsset(asset.id) || asset : asset;
      var isMogrt = current.mediaType === "mogrt";
      var unsupported = isMogrt ? false : isUnsupportedAsset(current);
      if (unsupported && !showFallbackCard) {
        hideLightbox();
        return false;
      }

      var srcUrl = isMogrt ? "" : unsupported ? "" : resolveSourceUrl(current);
      var thumbUrl = isMogrt ? (current.thumbnailUrl || "") : unsupported ? "" : getCachedThumbnailUrl(current);
      if (isMogrt && !thumbUrl && !showFallbackCard) {
        hideLightbox();
        return false;
      }
      if (!unsupported && !srcUrl && !thumbUrl) {
        hideLightbox();
        return false;
      }

      var token = ++lightboxRequestToken;
      lightboxAssetId = current.id || null;
      refs.title.textContent = current.name || current.fileName || "Image";

      function updateMetaLine(widthVal, heightVal) {
        var parts = [];
        var w = Number(widthVal || current.videoWidth || 0);
        var h = Number(heightVal || current.videoHeight || 0);
        if (isFinite(w) && isFinite(h) && w > 0 && h > 0) {
          parts.push(Math.round(w) + "×" + Math.round(h));
        }
        if (current.ext) {
          parts.push(current.ext.toUpperCase());
        }
        if (current.sizeBytes) {
          parts.push(Paths && typeof Paths.formatBytes === "function" ? Paths.formatBytes(current.sizeBytes) : "");
        }
        refs.meta.textContent = parts.filter(Boolean).join(" · ");
      }

      updateMetaLine(current.videoWidth, current.videoHeight);

      if (unsupported) {
        var vwUnsup = global.innerWidth || 360;
        var scaleUnsup = getLightboxScale();
        var unsupW = Math.max(108, Math.min(Math.round(216 * scaleUnsup), vwUnsup - 20));
        var unsupH = Math.max(76, Math.round(120 * Math.min(1.4, scaleUnsup)));
        lightboxEl.style.width = unsupW + "px";
        refs.img.hidden = true;
        refs.img.removeAttribute("src");
        refs.fallback.hidden = false;
        refs.fallbackFormat.textContent = getFallbackLabel(current);
        refs.stage.style.width = "100%";
        refs.stage.style.height = unsupH + "px";
      } else {
        refs.fallback.hidden = true;
        refs.img.hidden = false;

        var vw = global.innerWidth || 360;
        var vh = global.innerHeight || 580;
        var lbScale = getLightboxScale();
        var maxBoxW = Math.max(96, Math.min(Math.round(248 * lbScale), vw - 24));
        var maxBoxH = Math.max(76, Math.min(Math.round(214 * lbScale), Math.round(vh * 0.72)));
        var minCardW = Math.max(96, Math.min(Math.round(176 * lbScale), maxBoxW));
        var knownW = Number(current.videoWidth) || 0;
        var knownH = Number(current.videoHeight) || 0;
        function applyLightboxStageSize(wVal, hVal) {
          if (wVal > 0 && hVal > 0) {
            var boxScale = Math.min(1, maxBoxW / wVal, maxBoxH / hVal);
            var dispW = Math.max(72, Math.round(wVal * boxScale));
            var dispH = Math.max(58, Math.round(hVal * boxScale));
            var cardW = Math.max(minCardW, dispW);
            lightboxEl.style.width = cardW + 16 + "px";
            refs.stage.style.width = "100%";
            refs.stage.style.height = dispH + 12 + "px";
          } else {
            lightboxEl.style.width = Math.min(Math.round(210 * lbScale), maxBoxW + 16) + "px";
            refs.stage.style.width = "100%";
            refs.stage.style.height = Math.min(Math.round(148 * lbScale), maxBoxH) + "px";
          }
        }
        applyLightboxStageSize(knownW, knownH);

        var initialSrc = thumbUrl || srcUrl;
        refs.img.onload = function () {
          if (token !== lightboxRequestToken || lightboxAssetId !== (current.id || null)) {
            return;
          }
          var nw = Math.round(Number(refs.img.naturalWidth) || 0);
          var nh = Math.round(Number(refs.img.naturalHeight) || 0);
          if (nw > 0 && nh > 0 && (!current.videoWidth || !current.videoHeight)) {
            applyImageMetadataPatch(current, { videoWidth: nw, videoHeight: nh });
            updateMetaLine(nw, nh);
          }
          if (nw > 0 && nh > 0) {
            applyLightboxStageSize(nw, nh);
          }
          positionLightbox(anchorEl);
        };
        refs.img.onerror = function () {
          if (token !== lightboxRequestToken) {
            return;
          }
          if (thumbUrl && refs.img.src !== thumbUrl) {
            refs.img.src = thumbUrl;
            return;
          }
          recordUnsupported(current);
          if (showFallbackCard) {
            refs.img.hidden = true;
            refs.fallback.hidden = false;
            refs.fallbackFormat.textContent = getFallbackLabel(current);
            positionLightbox(anchorEl);
          } else {
            hideLightbox();
          }
        };
        refs.img.src = srcUrl || initialSrc;
      }

      lightboxEl.classList.remove("is-visible");
      lightboxEl.style.visibility = "hidden";
      lightboxEl.hidden = false;
      lightboxEl.setAttribute("aria-hidden", "false");
      positionLightbox(anchorEl);
      lightboxEl.style.visibility = "";

      if (typeof global.requestAnimationFrame === "function") {
        lightboxFadeRaf = global.requestAnimationFrame(function () {
          lightboxFadeRaf = null;
          if (token === lightboxRequestToken && !lightboxEl.hidden) {
            lightboxEl.classList.add("is-visible");
          }
        });
      } else {
        lightboxEl.classList.add("is-visible");
      }
      return true;
    }

    function showLightbox(asset, anchorEl, showOpts) {
      var o = showOpts || {};
      clearLightboxTimers();
      if (disposed || !lightboxEl || !asset || asset.status === "missing" || !isLightboxEnabled()) {
        hideLightbox();
        return false;
      }
      if (o.immediate) {
        return openLightboxNow(asset, anchorEl, Boolean(o.allowFallbackCard));
      }
      var delayMs = typeof o.delayMs === "number" ? o.delayMs : 55;
      if (delayMs <= 0) {
        return openLightboxNow(asset, anchorEl, Boolean(o.allowFallbackCard));
      }
      lightboxTimer = setTimeout(function () {
        lightboxTimer = null;
        openLightboxNow(asset, anchorEl, Boolean(o.allowFallbackCard));
      }, delayMs);
      return true;
    }

    function toggleLightbox(asset, anchorEl) {
      if (!asset || asset.status === "missing" || !isLightboxEnabled()) {
        hideLightbox();
        return false;
      }
      if (isLightboxOpen() && lightboxAssetId === asset.id) {
        hideLightbox();
        return false;
      }
      return showLightbox(asset, anchorEl, { immediate: true, allowFallbackCard: true });
    }

    function isLightboxOpen() {
      return Boolean(lightboxEl && !lightboxEl.hidden);
    }

    function getLightboxAssetId() {
      return isLightboxOpen() ? lightboxAssetId : null;
    }

    function clearUnsupportedCache() {
      unsupportedByKey = Object.create(null);
    }

    function dispose() {
      disposed = true;
      clearThumbResumeTimer();
      hideLightbox();
      workerCanvasEl = null;
      thumbQueue = [];
      queuedThumbIds = Object.create(null);
      thumbLruCache.clear();
      unsupportedByKey = Object.create(null);
      metaSigByAssetId = Object.create(null);
    }

    return {
      resolveSourceUrl: resolveSourceUrl,
      isWebDecodableImage: isWebDecodableImage,
      isPremiereNativeImage: isPremiereNativeImage,
      isUnsupportedAsset: isUnsupportedAsset,
      getUnsupportedInfo: getUnsupportedInfo,
      getFallbackLabel: getFallbackLabel,
      getFallbackDetail: getFallbackDetail,
      getResolutionLabel: getResolutionLabel,
      enqueueThumbnail: enqueueThumbnail,
      getCachedThumbnailUrl: getCachedThumbnailUrl,
      setBackgroundPaused: setBackgroundPaused,
      isBackgroundPaused: isThumbnailQueuePaused,
      showLightbox: showLightbox,
      hideLightbox: hideLightbox,
      toggleLightbox: toggleLightbox,
      isLightboxOpen: isLightboxOpen,
      getLightboxAssetId: getLightboxAssetId,
      isLightboxEnabled: isLightboxEnabled,
      setLightboxEnabled: setLightboxEnabled,
      getLightboxScale: getLightboxScale,
      setLightboxScale: setLightboxScale,
      clearUnsupportedCache: clearUnsupportedCache,
      dispose: dispose
    };
  }

  OpenImport.createImagePreview = createImagePreview;
  OpenImport.ImagePreview = {
    create: createImagePreview,
    resolveSourceUrl: resolveSourceUrl,
    isWebDecodableImage: isWebDecodableImage,
    isPremiereNativeImage: isPremiereNativeImage,
    getFallbackLabel: getFallbackLabel,
    getFallbackDetail: getFallbackDetail,
    getResolutionLabel: getResolutionLabel
  };
})(window);