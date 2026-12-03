(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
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

  /**
   * Coordinates HTML5 <video> configuration, metadata extraction, Premiere-only
   * codec fallback detection, and unified hover playback via AuditionEngine.
   */
  function createVideoPreview(options) {
    var opts = options || {};
    var store = opts.store || null;
    var audition = opts.audition || null;
    var bus = opts.bus || null;
    var onMetadata = typeof opts.onMetadata === "function" ? opts.onMetadata : null;
    var onUnsupportedCodec = typeof opts.onUnsupportedCodec === "function" ? opts.onUnsupportedCodec : null;

    var unsupportedByKey = Object.create(null);
    var metaSigByAssetId = Object.create(null);
    var bindingByEl = typeof WeakMap === "function" ? new WeakMap() : null;
    var activePreviewEl = null;
    var activePreviewAssetId = null;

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

    function configureVideoElement(videoEl) {
      if (!videoEl) {
        return videoEl;
      }
      videoEl.muted = true;
      videoEl.defaultMuted = true;
      videoEl.playsInline = true;
      videoEl.preload = "metadata";
      videoEl.controls = false;
      safeSetAttr(videoEl, "playsinline", "");
      safeSetAttr(videoEl, "preload", "metadata");
      return videoEl;
    }

    function detachVideo(videoEl) {
      if (!videoEl) {
        return;
      }
      var binding = getBinding(videoEl);
      if (binding) {
        binding.disposed = true;
        if (typeof videoEl.removeEventListener === "function") {
          videoEl.removeEventListener("loadedmetadata", binding.onLoadedMetadata);
          videoEl.removeEventListener("error", binding.onError);
        }
        setBinding(videoEl, null);
      }
      if (activePreviewEl === videoEl) {
        stopPreview(videoEl);
      }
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
      }
      applyUnsupportedDomState(videoEl, info);
      if (activePreviewEl === videoEl) {
        stopPreview(videoEl);
      }
      if (!alreadyRecorded) {
        if (onUnsupportedCodec) {
          onUnsupportedCodec(asset, info, videoEl);
        }
        if (bus) {
          bus.emit("video:unsupported", info);
        }
      }
      return info;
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
      var hasNew = false;
      if (dur !== null && current.durationSec !== dur) {
        patch.durationSec = dur;
        hasNew = true;
      }
      if (w !== null && current.videoWidth !== w) {
        patch.videoWidth = w;
        hasNew = true;
      }
      if (h !== null && current.videoHeight !== h) {
        patch.videoHeight = h;
        hasNew = true;
      }

      if (!hasNew) {
        return;
      }

      var assetKey = current.id || buildAssetCacheKey(current);
      var sig = [
        buildAssetCacheKey(current),
        patch.durationSec !== undefined ? patch.durationSec : current.durationSec || 0,
        patch.videoWidth !== undefined ? patch.videoWidth : current.videoWidth || 0,
        patch.videoHeight !== undefined ? patch.videoHeight : current.videoHeight || 0
      ].join("|");

      if (assetKey && metaSigByAssetId[assetKey] === sig) {
        return;
      }
      if (assetKey) {
        metaSigByAssetId[assetKey] = sig;
      }

      var updated = current;
      if (store && typeof store.updateAssetMetadata === "function" && current.id) {
        updated = store.updateAssetMetadata(current.id, patch) || current;
      }
      if (onMetadata) {
        onMetadata(updated, patch, videoEl);
      }
      if (bus) {
        bus.emit("video:metadata", {
          assetId: updated.id || "",
          meta: patch,
          asset: updated
        });
      }
    }

    function attachVideo(videoEl, asset, attachOpts) {
      if (!videoEl || !asset) {
        return null;
      }
      configureVideoElement(videoEl);
      var existing = getBinding(videoEl);
      var cacheKey = buildAssetCacheKey(asset);
      var targetUrl = resolveSourceUrl(asset);

      if (existing && existing.cacheKey === cacheKey && existing.src === targetUrl) {
        existing.asset = asset;
        var cachedUnsupported = getUnsupportedInfo(asset);
        if (cachedUnsupported) {
          applyUnsupportedDomState(videoEl, cachedUnsupported);
        }
        return existing;
      }

      detachVideo(videoEl);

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
        onError: null
      };

      binding.onLoadedMetadata = function () {
        if (binding.disposed || getBinding(videoEl) !== binding) {
          return;
        }
        extractAndPersistMetadata(binding.asset, videoEl);
      };

      binding.onError = function (ev) {
        if (binding.disposed || getBinding(videoEl) !== binding) {
          return;
        }
        if (isSupportedCodecError(ev || videoEl, binding.asset) || isSupportedCodecError(videoEl, binding.asset)) {
          recordUnsupported(binding.asset, videoEl);
        }
      };

      setBinding(videoEl, binding);

      if (typeof videoEl.addEventListener === "function") {
        videoEl.addEventListener("loadedmetadata", binding.onLoadedMetadata);
        videoEl.addEventListener("error", binding.onError);
      }

      if (!targetUrl) {
        if (videoEl.src) {
          safeRemoveAttr(videoEl, "src");
          if (typeof videoEl.load === "function") {
            try {
              videoEl.load();
            } catch (eLoadEmpty) {}
          }
        }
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

    function startPreview(asset, videoEl) {
      if (!asset || !videoEl || asset.status === "missing") {
        return false;
      }
      attachVideo(videoEl, asset, { silentCachedUnsupported: true });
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
      return true;
    }

    function stopPreview(videoEl) {
      var target = videoEl || activePreviewEl;
      var activeAuditionEl =
        audition && typeof audition.getActiveElement === "function" ? audition.getActiveElement() : null;
      var shouldStopAudition =
        audition &&
        typeof audition.stop === "function" &&
        (!videoEl || activePreviewEl === target || activeAuditionEl === target);

      if (shouldStopAudition) {
        audition.stop();
      }

      if (target) {
        if (typeof target.pause === "function") {
          try {
            target.pause();
          } catch (ePause) {}
        }
        if (target.readyState >= 1 || target.currentTime > 0) {
          try {
            target.currentTime = 0;
          } catch (eResetTime) {}
        }
        target.loop = false;
        target.muted = true;
      }

      if (!videoEl || activePreviewEl === target) {
        activePreviewEl = null;
        activePreviewAssetId = null;
      }
    }

    function clearUnsupportedCache() {
      unsupportedByKey = Object.create(null);
    }

    function dispose() {
      stopPreview(activePreviewEl);
      unsupportedByKey = Object.create(null);
      metaSigByAssetId = Object.create(null);
    }

    return {
      resolveSourceUrl: resolveSourceUrl,
      isLikelyUnsupportedContainer: isLikelyUnsupportedContainer,
      isUnsupportedAsset: isUnsupportedAsset,
      getUnsupportedInfo: getUnsupportedInfo,
      isSupportedCodecError: isSupportedCodecError,
      getFallbackLabel: getFallbackLabel,
      getFallbackDetail: getFallbackDetail,
      getResolutionLabel: getResolutionLabel,
      configureVideoElement: configureVideoElement,
      prepareVideoElement: configureVideoElement,
      attachVideo: attachVideo,
      detachVideo: detachVideo,
      startPreview: startPreview,
      stopPreview: stopPreview,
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
