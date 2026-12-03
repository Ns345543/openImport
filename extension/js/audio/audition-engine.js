(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Config = OpenImport.Config;
  var Env = OpenImport.Env;
  var Paths = OpenImport.Paths;

  /**
   * Audio audition player + background real-waveform peak extractor.
   * Extracts real amplitude peaks via Web Audio API and caches them in IndexedDB
   * keyed by asset path, size, and mtime so UI rendering stays fast.
   */
  function createAuditionEngine(options) {
    var bus = options.bus;
    var store = options.store;

    var audio = new Audio();
    audio.preload = "metadata";
    audio.volume = store.getPrefs().volume;

    var activeVideoEl = null;
    var detachVideoFn = null;
    var pendingMetaCleanup = null;

    var currentAssetId = null;
    var isPlaying = false;
    var shouldLoop = false;
    var rafId = null;
    var activeBounds = null; // { startRatio, endRatio }
    var pendingSeekRatio = null;
    var playSessionToken = 0;

    var NON_WEBAUDIO_VIDEO_EXTS = {
      mkv: true,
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

    var audioCtx = null;
    var decodeQueue = [];
    var queuedIds = Object.create(null);
    var failedWaveKeys = Object.create(null);
    var activeDecodes = 0;
    var dbPromise = null;

    function getActiveMediaEl() {
      return activeVideoEl || audio;
    }

    function openWaveDb() {
      if (dbPromise) {
        return dbPromise;
      }
      if (!global.indexedDB) {
        dbPromise = Promise.resolve(null);
        return dbPromise;
      }
      dbPromise = new Promise(function (resolve) {
        try {
          var req = global.indexedDB.open(Config.storage.waveformDbName, 1);
          req.onupgradeneeded = function (e) {
            var db = e.target.result;
            if (!db.objectStoreNames.contains("peaks")) {
              db.createObjectStore("peaks", { keyPath: "cacheKey" });
            }
          };
          req.onsuccess = function (e) {
            resolve(e.target.result);
          };
          req.onerror = function () {
            resolve(null);
          };
        } catch (err) {
          resolve(null);
        }
      });
      return dbPromise;
    }

    function cacheKeyFor(asset) {
      return [asset.pathKey, asset.sizeBytes || 0, asset.modifiedMs || 0].join("|");
    }

    function readCachedPeaks(asset) {
      return openWaveDb().then(function (db) {
        if (!db) {
          return null;
        }
        return new Promise(function (resolve) {
          try {
            var tx = db.transaction("peaks", "readonly");
            var req = tx.objectStore("peaks").get(cacheKeyFor(asset));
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

    function writeCachedPeaks(asset, durationSec, peaks) {
      return openWaveDb().then(function (db) {
        if (!db) {
          return;
        }
        return new Promise(function (resolve) {
          try {
            var tx = db.transaction("peaks", "readwrite");
            tx.objectStore("peaks").put({
              cacheKey: cacheKeyFor(asset),
              durationSec: durationSec,
              peaks: peaks,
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

    function getAudioContext() {
      if (!audioCtx) {
        var Ctor = global.AudioContext || global.webkitAudioContext;
        if (Ctor) {
          audioCtx = new Ctor();
        }
      }
      return audioCtx;
    }

    function readArrayBufferForAsset(asset) {
      var fsMod = Env.getNodeModule("fs");
      if (fsMod && asset.path && !/^browser:\/\//i.test(asset.path)) {
        return new Promise(function (resolve, reject) {
          fsMod.readFile(Paths.toOsNativePath(asset.path), function (err, buf) {
            if (err) {
              reject(err);
              return;
            }
            var ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
            resolve(ab);
          });
        });
      }
      var url = asset.previewUrl || Paths.toFileUrl(asset.path);
      if (!url) {
        return Promise.reject(new Error("No readable audio path."));
      }
      return fetch(url).then(function (resp) {
        if (!resp.ok) {
          throw new Error("Could not read audio file.");
        }
        return resp.arrayBuffer();
      });
    }

    function getTargetWaveformBars(asset, durationSec) {
      var baseBars = Math.max(140, Number(Config.ui.waveformBars) || 640);
      var dur =
        typeof durationSec === "number" && isFinite(durationSec) && durationSec > 0
          ? durationSec
          : asset && typeof asset.durationSec === "number" && isFinite(asset.durationSec)
            ? asset.durationSec
            : 0;
      if (dur >= 4) {
        return Math.max(baseBars, 1024);
      }
      return baseBars;
    }

    function computePeaksFromBuffer(audioBuffer, barCount) {
      var channels = audioBuffer.numberOfChannels || 1;
      var length = audioBuffer.length || 0;
      var count = Math.max(1, Math.floor(Number(barCount) || 640));
      if (!length) {
        return [];
      }
      var channelData = [];
      for (var c = 0; c < channels; c++) {
        channelData.push(audioBuffer.getChannelData(c));
      }

      var peaks = new Array(count);
      var maxPeak = 0.0001;

      for (var i = 0; i < count; i++) {
        var start = Math.min(length - 1, Math.floor((i * length) / count));
        var end =
          i === count - 1
            ? length
            : Math.max(start + 1, Math.min(length, Math.floor(((i + 1) * length) / count)));
        var step = Math.max(1, Math.floor((end - start) / 256));
        var peak = 0;
        for (var idx = start; idx < end; idx += step) {
          for (var ch = 0; ch < channels; ch++) {
            var v = Math.abs(channelData[ch][idx] || 0);
            if (v > peak) {
              peak = v;
            }
          }
        }
        peaks[i] = peak;
        if (peak > maxPeak) {
          maxPeak = peak;
        }
      }

      // Normalize peaks cleanly while preserving natural dynamic quiet regions
      for (var j = 0; j < count; j++) {
        var normalized = peaks[j] / maxPeak;
        peaks[j] = Number(Math.max(0.02, Math.min(1, normalized)).toFixed(3));
      }
      return peaks;
    }

    function markWaveFailure(asset) {
      failedWaveKeys[cacheKeyFor(asset)] = true;
    }

    function isSkippableVideoForWaveform(asset) {
      if (!asset || asset.mediaType !== "video") {
        return false;
      }
      if (asset.unsupportedCodec) {
        return true;
      }
      var ext = (asset.ext || Paths.getExtension(asset.path || asset.fileName || "")).toLowerCase();
      if (ext && NON_WEBAUDIO_VIDEO_EXTS[ext]) {
        return true;
      }
      if (/^browser:\/\//i.test(asset.path || "") && !asset.previewUrl) {
        return true;
      }
      return false;
    }

    function decodeAssetPeaks(asset) {
      return readCachedPeaks(asset).then(function (cached) {
        var cachedDur = cached && typeof cached.durationSec === "number" ? cached.durationSec : asset.durationSec;
        var targetBars = getTargetWaveformBars(asset, cachedDur);
        if (cached && Array.isArray(cached.peaks) && cached.peaks.length >= targetBars) {
          var nextCachedDur =
            asset.mediaType === "video" && asset.durationSec && asset.durationSec > 0
              ? asset.durationSec
              : cached.durationSec;
          if (
            asset.durationSec !== nextCachedDur ||
            !Array.isArray(asset.peaks) ||
            asset.peaks.length !== cached.peaks.length
          ) {
            store.updateAssetMetadata(asset.id, {
              durationSec: nextCachedDur,
              peaks: cached.peaks
            });
          }
          return;
        }

        if (isSkippableVideoForWaveform(asset)) {
          markWaveFailure(asset);
          return;
        }

        if (asset.sizeBytes && asset.sizeBytes > Config.ui.maxWaveformDecodeBytes) {
          if (cached && Array.isArray(cached.peaks) && cached.peaks.length > 0 && !Array.isArray(asset.peaks)) {
            store.updateAssetMetadata(asset.id, {
              durationSec: cached.durationSec,
              peaks: cached.peaks
            });
          }
          markWaveFailure(asset);
          return;
        }

        var ctx = getAudioContext();
        if (!ctx) {
          markWaveFailure(asset);
          return;
        }

        return readArrayBufferForAsset(asset)
          .then(function (arrayBuf) {
            return new Promise(function (resolve, reject) {
              try {
                ctx.decodeAudioData(arrayBuf, resolve, reject);
              } catch (eDecode) {
                reject(eDecode);
              }
            });
          })
          .then(function (decoded) {
            var dur = Number((decoded.duration || 0).toFixed(3));
            var decodeBars = getTargetWaveformBars(asset, dur);
            var peaks = computePeaksFromBuffer(decoded, decodeBars);
            var finalDur =
              asset.mediaType === "video" && asset.durationSec && asset.durationSec > 0
                ? asset.durationSec
                : dur;
            delete failedWaveKeys[cacheKeyFor(asset)];
            store.updateAssetMetadata(asset.id, {
              durationSec: finalDur,
              peaks: peaks
            });
            return writeCachedPeaks(asset, finalDur, peaks);
          })
          .catch(function () {
            // Some audio/video codecs (e.g. BWF/WMA, ProRes, MKV/MXF, or silent video)
            // may not decode in Chromium WebAudio even though Premiere Pro supports them
            // natively. Remember the failure silently so scrolling never retries forever.
            markWaveFailure(asset);
          });
      });
    }

    function pumpDecodeQueue() {
      var maxConcurrent = Config.ui.maxConcurrentWaveformDecodes || 1;
      while (activeDecodes < maxConcurrent && decodeQueue.length > 0) {
        var assetId = decodeQueue.shift();
        delete queuedIds[assetId];
        var asset = store.getAsset(assetId);
        var targetBars = asset ? getTargetWaveformBars(asset) : 640;
        if (!asset || (Array.isArray(asset.peaks) && asset.peaks.length >= targetBars)) {
          continue;
        }
        activeDecodes++;
        decodeAssetPeaks(asset).finally(function () {
          activeDecodes--;
          if (decodeQueue.length > 0) {
            setTimeout(pumpDecodeQueue, 16);
          }
        });
      }
    }

    function enqueueWaveform(asset) {
      if (!asset || asset.status === "missing") {
        return;
      }
      if (isSkippableVideoForWaveform(asset)) {
        markWaveFailure(asset);
        return;
      }
      var targetBars = getTargetWaveformBars(asset);
      if (Array.isArray(asset.peaks) && asset.peaks.length >= targetBars && typeof asset.durationSec === "number") {
        return;
      }
      if (failedWaveKeys[cacheKeyFor(asset)]) {
        return;
      }
      if (queuedIds[asset.id]) {
        return;
      }
      if (decodeQueue.length >= 80) {
        var dropped = decodeQueue.shift();
        if (dropped) {
          delete queuedIds[dropped];
        }
      }
      queuedIds[asset.id] = true;
      decodeQueue.push(asset.id);
      pumpDecodeQueue();
    }

    function getActiveTimeWindow() {
      var dur = getDuration();
      if (!dur || !isFinite(dur)) {
        return { startSec: 0, endSec: 0, dur: 0 };
      }
      if (
        activeBounds &&
        typeof activeBounds.startRatio === "number" &&
        typeof activeBounds.endRatio === "number" &&
        activeBounds.endRatio > activeBounds.startRatio
      ) {
        var startSec = Math.max(0, Math.min(dur, activeBounds.startRatio * dur));
        var endSec = Math.max(startSec + 0.02, Math.min(dur, activeBounds.endRatio * dur));
        return { startSec: startSec, endSec: endSec, dur: dur };
      }
      return { startSec: 0, endSec: dur, dur: dur };
    }

    var lastProgressEmitMs = 0;
    var lastEmittedProgress = -1;

    function stopTick() {
      if (rafId && typeof global.cancelAnimationFrame === "function") {
        global.cancelAnimationFrame(rafId);
      }
      rafId = null;
      lastProgressEmitMs = 0;
      lastEmittedProgress = -1;
    }

    function checkLoopWindowAndEmit(forceEmitOnChange) {
      var mediaEl = getActiveMediaEl();
      var win = getActiveTimeWindow();
      if (isPlaying && win.dur > 0 && win.endSec < win.dur && mediaEl.currentTime >= win.endSec) {
        if (shouldLoop) {
          try {
            mediaEl.currentTime = win.startSec;
          } catch (eSeekLoop) {}
          if (mediaEl.paused) {
            invokePlay(mediaEl, playSessionToken);
          }
        } else {
          try {
            if (typeof mediaEl.pause === "function") {
              mediaEl.pause();
            }
          } catch (ePauseLoop) {}
          try {
            mediaEl.currentTime = win.startSec;
          } catch (eStopSeek) {}
          isPlaying = false;
          stopTick();
          bus.emit("audio:state", getState());
          return false;
        }
      }
      var now = Date.now();
      var state = getState();
      var shouldEmit = forceEmitOnChange
        ? state.progress !== lastEmittedProgress
        : now - lastProgressEmitMs >= 16 || Math.abs(state.progress - lastEmittedProgress) >= 0.002;
      if (shouldEmit) {
        lastProgressEmitMs = now;
        lastEmittedProgress = state.progress;
        bus.emit("audio:progress", state);
      }
      return true;
    }

    function startTick() {
      stopTick();
      if (typeof global.requestAnimationFrame !== "function") {
        return;
      }
      function frame() {
        var keepGoing = checkLoopWindowAndEmit(false);
        if (keepGoing && isPlaying && typeof global.requestAnimationFrame === "function") {
          rafId = global.requestAnimationFrame(frame);
        }
      }
      rafId = global.requestAnimationFrame(frame);
    }

    function clearPendingMetaWaiter() {
      if (pendingMetaCleanup) {
        pendingMetaCleanup();
        pendingMetaCleanup = null;
      }
    }

    function waitForMetadataAndStart(token, mediaEl) {
      clearPendingMetaWaiter();
      if (!mediaEl || typeof mediaEl.addEventListener !== "function") {
        return;
      }
      var onMeta = function () {
        clearPendingMetaWaiter();
        beginPlaybackAtStart(token, mediaEl);
      };
      mediaEl.addEventListener("loadedmetadata", onMeta);
      pendingMetaCleanup = function () {
        if (typeof mediaEl.removeEventListener === "function") {
          mediaEl.removeEventListener("loadedmetadata", onMeta);
        }
      };
    }

    function isSameMediaSrc(mediaEl, targetSrc) {
      if (!mediaEl || !mediaEl.src || !targetSrc) {
        return false;
      }
      if (mediaEl.src === targetSrc) {
        return true;
      }
      if (typeof mediaEl.getAttribute === "function" && mediaEl.getAttribute("src") === targetSrc) {
        return true;
      }
      return false;
    }

    function computeEffectiveGainLinear(asset) {
      var prefs = store.getPrefs();
      var effGainDb =
        asset && typeof asset.gainDb === "number" && isFinite(asset.gainDb)
          ? asset.gainDb
          : typeof prefs.defaultGainDb === "number" && isFinite(prefs.defaultGainDb)
            ? prefs.defaultGainDb
            : 0;
      return Math.pow(10, effGainDb / 20);
    }

    function applyElementAudioPrefs(mediaEl, asset) {
      if (!mediaEl) {
        return;
      }
      var prefs = store.getPrefs();
      var baseVol = typeof prefs.volume === "number" && isFinite(prefs.volume) ? prefs.volume : 0.85;
      var gainLinear = computeEffectiveGainLinear(asset);
      mediaEl.muted = Boolean(prefs.muted);
      mediaEl.volume = Math.max(0, Math.min(1, baseVol * gainLinear));
    }

    function pauseAndResetMedia(mediaEl) {
      if (!mediaEl) {
        return;
      }
      mediaEl.loop = false;
      if (typeof mediaEl.pause === "function") {
        try {
          mediaEl.pause();
        } catch (ePause) {}
      }
      if (mediaEl.readyState >= 1 || mediaEl.currentTime > 0) {
        try {
          mediaEl.currentTime = 0;
        } catch (eReset) {}
      }
    }

    function invokePlay(mediaEl, token) {
      if (!mediaEl || typeof mediaEl.play !== "function") {
        return;
      }
      try {
        var res = mediaEl.play();
        if (res && typeof res.then === "function") {
          res.then(
            function () {
              if (
                token === playSessionToken &&
                mediaEl === getActiveMediaEl() &&
                !mediaEl.paused &&
                !isPlaying
              ) {
                isPlaying = true;
                startTick();
                bus.emit("audio:state", getState());
              }
            },
            handlePlayReject
          );
        }
      } catch (err) {
        handlePlayReject(err);
      }
    }

    function detachActiveVideo() {
      clearPendingMetaWaiter();
      if (detachVideoFn) {
        detachVideoFn();
        detachVideoFn = null;
      }
      activeVideoEl = null;
    }

    function attachMediaListeners(mediaEl) {
      if (!mediaEl || typeof mediaEl.addEventListener !== "function") {
        return function () {};
      }

      function onLoadedMetadata() {
        if (mediaEl !== getActiveMediaEl()) {
          return;
        }
        if (currentAssetId && isFinite(mediaEl.duration) && mediaEl.duration > 0) {
          var existing = store.getAsset(currentAssetId);
          var patch = {};
          var changed = false;
          if (existing && !existing.durationSec) {
            patch.durationSec = Number(mediaEl.duration.toFixed(3));
            changed = true;
          }
          if (
            existing &&
            typeof mediaEl.videoWidth === "number" &&
            mediaEl.videoWidth > 0 &&
            typeof mediaEl.videoHeight === "number" &&
            mediaEl.videoHeight > 0 &&
            (!existing.videoWidth || !existing.videoHeight)
          ) {
            patch.videoWidth = Math.round(mediaEl.videoWidth);
            patch.videoHeight = Math.round(mediaEl.videoHeight);
            changed = true;
          }
          if (changed) {
            store.updateAssetMetadata(currentAssetId, patch);
          }
        }
        bus.emit("audio:state", getState());
      }

      function onPlay() {
        if (mediaEl !== getActiveMediaEl()) {
          return;
        }
        isPlaying = true;
        startTick();
        bus.emit("audio:state", getState());
      }

      function onPause() {
        if (mediaEl !== getActiveMediaEl()) {
          return;
        }
        isPlaying = false;
        stopTick();
        bus.emit("audio:state", getState());
      }

      function onEnded() {
        if (mediaEl !== getActiveMediaEl()) {
          return;
        }
        if (shouldLoop && currentAssetId) {
          var win = getActiveTimeWindow();
          try {
            mediaEl.currentTime = win.startSec;
          } catch (eEndSeek) {}
          invokePlay(mediaEl, playSessionToken);
          return;
        }
        isPlaying = false;
        try {
          mediaEl.currentTime = 0;
        } catch (eEndZero) {}
        stopTick();
        bus.emit("audio:state", getState());
      }

      function onTimeUpdate() {
        if (mediaEl !== getActiveMediaEl()) {
          return;
        }
        checkLoopWindowAndEmit(true);
      }

      function onError() {
        if (mediaEl !== getActiveMediaEl()) {
          return;
        }
        if (currentAssetId) {
          emitPlayError();
        }
      }

      mediaEl.addEventListener("loadedmetadata", onLoadedMetadata);
      mediaEl.addEventListener("play", onPlay);
      mediaEl.addEventListener("pause", onPause);
      mediaEl.addEventListener("ended", onEnded);
      mediaEl.addEventListener("timeupdate", onTimeUpdate);
      mediaEl.addEventListener("error", onError);

      return function detach() {
        if (typeof mediaEl.removeEventListener === "function") {
          mediaEl.removeEventListener("loadedmetadata", onLoadedMetadata);
          mediaEl.removeEventListener("play", onPlay);
          mediaEl.removeEventListener("pause", onPause);
          mediaEl.removeEventListener("ended", onEnded);
          mediaEl.removeEventListener("timeupdate", onTimeUpdate);
          mediaEl.removeEventListener("error", onError);
        }
      };
    }

    function attachActiveVideo(videoEl) {
      if (activeVideoEl === videoEl) {
        return;
      }
      detachActiveVideo();
      activeVideoEl = videoEl;
      detachVideoFn = attachMediaListeners(videoEl);
    }

    function beginPlaybackAtStart(token, mediaEl) {
      var el = mediaEl || getActiveMediaEl();
      if (token !== playSessionToken || !el || el !== getActiveMediaEl()) {
        return;
      }
      var dur = getDuration();
      if (pendingSeekRatio !== null && dur > 0) {
        var target = Math.max(0, Math.min(1, pendingSeekRatio)) * dur;
        pendingSeekRatio = null;
        try {
          el.currentTime = target;
        } catch (eSeekRatio) {}
      } else {
        var win = getActiveTimeWindow();
        try {
          el.currentTime = win.startSec;
        } catch (eSeek) {}
      }
      invokePlay(el, token);
    }

    function playMediaElement(asset, targetVideoEl) {
      if (!asset) {
        return;
      }
      var isExternalVideo = Boolean(targetVideoEl && targetVideoEl !== audio);
      var mediaEl = isExternalVideo ? targetVideoEl : audio;
      var src = asset.previewUrl || Paths.toFileUrl(asset.path);
      if (!src) {
        bus.emit("audio:error", {
          assetId: asset.id,
          mediaType: isExternalVideo ? "video" : asset.mediaType || "audio",
          message: "No media source available for preview."
        });
        return;
      }

      playSessionToken++;
      var token = playSessionToken;
      clearPendingMetaWaiter();

      var prevEl = getActiveMediaEl();
      if (prevEl && prevEl !== mediaEl) {
        if (prevEl !== audio) {
          detachActiveVideo();
        }
        pauseAndResetMedia(prevEl);
        isPlaying = false;
        stopTick();
      }

      if (isExternalVideo) {
        attachActiveVideo(mediaEl);
      } else {
        detachActiveVideo();
      }

      var hasBounds =
        typeof asset.inRatio === "number" &&
        typeof asset.outRatio === "number" &&
        asset.outRatio > asset.inRatio;
      activeBounds =
        hasBounds && (pendingSeekRatio === null || (pendingSeekRatio >= asset.inRatio && pendingSeekRatio <= asset.outRatio))
          ? { startRatio: asset.inRatio, endRatio: asset.outRatio }
          : null;
      shouldLoop = true;
      mediaEl.loop = !hasBounds;
      applyElementAudioPrefs(mediaEl, asset);

      var sameSrc = isSameMediaSrc(mediaEl, src);
      currentAssetId = asset.id;

      if (sameSrc) {
        if (mediaEl.readyState >= 1) {
          beginPlaybackAtStart(token, mediaEl);
        } else {
          waitForMetadataAndStart(token, mediaEl);
        }
        bus.emit("audio:state", getState());
        return;
      }

      if (!mediaEl.paused && typeof mediaEl.pause === "function") {
        try {
          mediaEl.pause();
        } catch (ePauseSwap) {}
      }
      isPlaying = false;
      stopTick();
      mediaEl.src = src;
      if (mediaEl.readyState >= 1) {
        beginPlaybackAtStart(token, mediaEl);
      } else {
        waitForMetadataAndStart(token, mediaEl);
      }
      bus.emit("audio:state", getState());
    }

    function playAsset(asset, videoEl) {
      playMediaElement(asset, videoEl || null);
    }

    function playVideoElement(asset, videoEl) {
      if (!asset) {
        return;
      }
      playMediaElement(asset, videoEl || null);
    }

    function handlePlayReject(err) {
      if (err && err.name === "AbortError") {
        return;
      }
      isPlaying = false;
      stopTick();
      if (err && err.name === "NotAllowedError") {
        bus.emit("audio:state", getState());
        return;
      }
      emitPlayError();
    }

    function emitPlayError() {
      isPlaying = false;
      stopTick();
      bus.emit("audio:error", {
        assetId: currentAssetId,
        mediaType: activeVideoEl ? "video" : "audio",
        message: "Preview unsupported in panel (Premiere can still import)."
      });
      bus.emit("audio:state", getState());
    }

    function togglePlayPause(asset, videoEl) {
      var targetVideo = videoEl || (asset && currentAssetId === asset.id ? activeVideoEl : null);
      if (asset && (asset.id !== currentAssetId || (videoEl && videoEl !== getActiveMediaEl()))) {
        playMediaElement(asset, targetVideo);
        return;
      }
      if (!currentAssetId) {
        return;
      }
      var activeEl = getActiveMediaEl();
      if (activeEl.paused) {
        invokePlay(activeEl, playSessionToken);
      } else if (typeof activeEl.pause === "function") {
        activeEl.pause();
      }
    }

    function stop() {
      playSessionToken++;
      shouldLoop = false;
      var prevVideo = activeVideoEl;
      detachActiveVideo();
      pauseAndResetMedia(audio);
      if (prevVideo && prevVideo !== audio) {
        pauseAndResetMedia(prevVideo);
      }
      currentAssetId = null;
      activeBounds = null;
      pendingSeekRatio = null;
      isPlaying = false;
      stopTick();
      bus.emit("audio:state", getState());
    }

    function seekRatio(ratio) {
      var dur = getDuration();
      if (!dur || !isFinite(dur)) {
        return;
      }
      var clamped = Math.max(0, Math.min(1, ratio));
      var activeEl = getActiveMediaEl();
      if (activeBounds && (clamped < activeBounds.startRatio || clamped > activeBounds.endRatio)) {
        activeBounds = null;
        activeEl.loop = Boolean(shouldLoop);
      }
      try {
        activeEl.currentTime = clamped * dur;
      } catch (eSeekRatio) {}
      bus.emit("audio:progress", getState());
    }

    function seekAssetAtRatio(asset, ratio, videoEl) {
      if (!asset) {
        return;
      }
      var clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
      var activeEl = getActiveMediaEl();
      var matchingElement = !videoEl || videoEl === activeEl;
      if (currentAssetId === asset.id && matchingElement && activeEl.src && activeEl.readyState >= 1) {
        seekRatio(clamped);
        if (activeEl.paused) {
          shouldLoop = true;
          invokePlay(activeEl, playSessionToken);
        }
        return;
      }
      pendingSeekRatio = clamped;
      playMediaElement(asset, videoEl || (currentAssetId === asset.id ? activeVideoEl : null));
    }

    function setVolume(vol) {
      var parsed = Number(vol);
      var clamped = isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : 0;
      var activeAsset = currentAssetId ? store.getAsset(currentAssetId) : null;
      var gainLinear = computeEffectiveGainLinear(activeAsset);
      var effectiveVol = Math.max(0, Math.min(1, clamped * gainLinear));
      var activeEl = getActiveMediaEl();
      audio.volume = effectiveVol;
      if (activeEl && activeEl !== audio) {
        activeEl.volume = effectiveVol;
      }
      if (clamped > 0 && (audio.muted || (activeEl && activeEl.muted) || store.getPrefs().muted)) {
        audio.muted = false;
        if (activeEl) {
          activeEl.muted = false;
        }
        store.updatePrefs({ volume: clamped, muted: false });
      } else {
        store.updatePrefs({ volume: clamped });
      }
      bus.emit("audio:state", getState());
    }

    function setMuted(muted) {
      var next = Boolean(muted);
      audio.muted = next;
      if (activeVideoEl) {
        activeVideoEl.muted = next;
      }
      store.updatePrefs({ muted: next });
      bus.emit("audio:state", getState());
    }

    function getDuration() {
      var activeEl = getActiveMediaEl();
      if (activeEl && isFinite(activeEl.duration) && activeEl.duration > 0) {
        return activeEl.duration;
      }
      var asset = currentAssetId ? store.getAsset(currentAssetId) : null;
      return asset && typeof asset.durationSec === "number" ? asset.durationSec : 0;
    }

    function getState() {
      var activeEl = getActiveMediaEl();
      var dur = getDuration();
      var currentTime = activeEl && isFinite(activeEl.currentTime) ? activeEl.currentTime : 0;
      var progress = dur > 0 ? Math.max(0, Math.min(1, currentTime / dur)) : 0;
      return {
        assetId: currentAssetId,
        mediaType: activeVideoEl ? "video" : "audio",
        isPlaying: isPlaying,
        currentTime: currentTime,
        duration: dur,
        progress: progress,
        volume: activeEl ? activeEl.volume : audio.volume,
        muted: Boolean(activeEl ? activeEl.muted : audio.muted)
      };
    }

    attachMediaListeners(audio);

    return {
      playAsset: playAsset,
      playVideoElement: playVideoElement,
      togglePlayPause: togglePlayPause,
      stop: stop,
      seekRatio: seekRatio,
      seekAssetAtRatio: seekAssetAtRatio,
      setVolume: setVolume,
      setMuted: setMuted,
      enqueueWaveform: enqueueWaveform,
      getState: getState,
      getActiveElement: getActiveMediaEl
    };
  }

  OpenImport.createAuditionEngine = createAuditionEngine;
})(window);
