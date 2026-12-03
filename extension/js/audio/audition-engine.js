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

    var currentAssetId = null;
    var isPlaying = false;
    var shouldLoop = false;
    var rafId = null;
    var activeBounds = null; // { startRatio, endRatio }
    var pendingSeekRatio = null;
    var playSessionToken = 0;

    var audioCtx = null;
    var decodeQueue = [];
    var queuedIds = Object.create(null);
    var failedWaveKeys = Object.create(null);
    var activeDecodes = 0;
    var dbPromise = null;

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

    function decodeAssetPeaks(asset) {
      return readCachedPeaks(asset).then(function (cached) {
        var cachedDur = cached && typeof cached.durationSec === "number" ? cached.durationSec : asset.durationSec;
        var targetBars = getTargetWaveformBars(asset, cachedDur);
        if (cached && Array.isArray(cached.peaks) && cached.peaks.length >= targetBars) {
          if (
            asset.durationSec !== cached.durationSec ||
            !Array.isArray(asset.peaks) ||
            asset.peaks.length !== cached.peaks.length
          ) {
            store.updateAssetMetadata(asset.id, {
              durationSec: cached.durationSec,
              peaks: cached.peaks
            });
          }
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
              ctx.decodeAudioData(arrayBuf, resolve, reject);
            });
          })
          .then(function (decoded) {
            var dur = Number((decoded.duration || 0).toFixed(3));
            var decodeBars = getTargetWaveformBars(asset, dur);
            var peaks = computePeaksFromBuffer(decoded, decodeBars);
            delete failedWaveKeys[cacheKeyFor(asset)];
            store.updateAssetMetadata(asset.id, {
              durationSec: dur,
              peaks: peaks
            });
            return writeCachedPeaks(asset, dur, peaks);
          })
          .catch(function () {
            // Some codecs (e.g. uncommon BWF/WMA) may not decode in Chromium WebAudio
            // even though Premiere Pro supports them natively. Remember the failure
            // so scrolling never retries the same expensive decode forever.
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
      if (rafId) {
        global.cancelAnimationFrame(rafId);
        rafId = null;
      }
      lastProgressEmitMs = 0;
      lastEmittedProgress = -1;
    }

    function startTick() {
      stopTick();
      function frame() {
        var win = getActiveTimeWindow();
        if (isPlaying && win.dur > 0 && win.endSec < win.dur && audio.currentTime >= win.endSec) {
          if (shouldLoop) {
            try {
              audio.currentTime = win.startSec;
            } catch (eSeekLoop) {}
            if (audio.paused) {
              audio.play().catch(handlePlayReject);
            }
          } else {
            audio.pause();
            audio.currentTime = win.startSec;
            isPlaying = false;
            stopTick();
            bus.emit("audio:state", getState());
            return;
          }
        }
        var now = Date.now();
        var state = getState();
        if (now - lastProgressEmitMs >= 16 || Math.abs(state.progress - lastEmittedProgress) >= 0.002) {
          lastProgressEmitMs = now;
          lastEmittedProgress = state.progress;
          bus.emit("audio:progress", state);
        }
        if (isPlaying) {
          rafId = global.requestAnimationFrame(frame);
        }
      }
      rafId = global.requestAnimationFrame(frame);
    }

    function beginPlaybackAtStart(token) {
      if (token !== playSessionToken) {
        return;
      }
      var dur = getDuration();
      if (pendingSeekRatio !== null && dur > 0) {
        var target = Math.max(0, Math.min(1, pendingSeekRatio)) * dur;
        pendingSeekRatio = null;
        try {
          audio.currentTime = target;
        } catch (eSeekRatio) {}
      } else {
        var win = getActiveTimeWindow();
        try {
          audio.currentTime = win.startSec;
        } catch (eSeek) {}
      }
      audio.play().catch(handlePlayReject);
    }

    function playAsset(asset) {
      if (!asset) {
        return;
      }
      var src = asset.previewUrl || Paths.toFileUrl(asset.path);
      if (!src) {
        bus.emit("audio:error", {
          assetId: asset.id,
          message: "No audio source available for preview."
        });
        return;
      }

      playSessionToken++;
      var token = playSessionToken;
      var hasBounds =
        typeof asset.inRatio === "number" &&
        typeof asset.outRatio === "number" &&
        asset.outRatio > asset.inRatio;
      activeBounds =
        hasBounds && (pendingSeekRatio === null || (pendingSeekRatio >= asset.inRatio && pendingSeekRatio <= asset.outRatio))
          ? { startRatio: asset.inRatio, endRatio: asset.outRatio }
          : null;
      shouldLoop = true;
      audio.loop = !hasBounds;
      var prefs = store.getPrefs();
      var effGainDb =
        typeof asset.gainDb === "number" && isFinite(asset.gainDb)
          ? asset.gainDb
          : typeof prefs.defaultGainDb === "number" && isFinite(prefs.defaultGainDb)
            ? prefs.defaultGainDb
            : 0;
      var gainLinear = Math.pow(10, effGainDb / 20);
      audio.muted = Boolean(prefs.muted);
      audio.volume = Math.max(0, Math.min(1, prefs.volume * gainLinear));

      if (currentAssetId === asset.id && audio.src) {
        if (audio.readyState >= 1) {
          beginPlaybackAtStart(token);
        } else {
          audio.addEventListener("loadedmetadata", function onMeta() {
            audio.removeEventListener("loadedmetadata", onMeta);
            beginPlaybackAtStart(token);
          });
        }
        return;
      }

      currentAssetId = asset.id;
      audio.src = src;
      audio.addEventListener("loadedmetadata", function onFirstMeta() {
        audio.removeEventListener("loadedmetadata", onFirstMeta);
        beginPlaybackAtStart(token);
      });
      if (audio.readyState >= 1) {
        beginPlaybackAtStart(token);
      }
      bus.emit("audio:state", getState());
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
        message: "Preview unsupported in panel (Premiere can still import)."
      });
      bus.emit("audio:state", getState());
    }

    function togglePlayPause(asset) {
      if (asset && asset.id !== currentAssetId) {
        playAsset(asset);
        return;
      }
      if (!currentAssetId) {
        return;
      }
      if (audio.paused) {
        audio.play().catch(handlePlayReject);
      } else {
        audio.pause();
      }
    }

    function stop() {
      playSessionToken++;
      shouldLoop = false;
      audio.loop = false;
      audio.pause();
      try {
        audio.currentTime = 0;
      } catch (e) {}
      currentAssetId = null;
      activeBounds = null;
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
      if (activeBounds && (clamped < activeBounds.startRatio || clamped > activeBounds.endRatio)) {
        activeBounds = null;
      }
      audio.currentTime = clamped * dur;
      bus.emit("audio:progress", getState());
    }

    function seekAssetAtRatio(asset, ratio) {
      if (!asset) {
        return;
      }
      var clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
      if (currentAssetId === asset.id && audio.src && audio.readyState >= 1) {
        seekRatio(clamped);
        if (audio.paused) {
          shouldLoop = true;
          audio.play().catch(handlePlayReject);
        }
        return;
      }
      pendingSeekRatio = clamped;
      playAsset(asset);
    }

    function setVolume(vol) {
      var clamped = Math.max(0, Math.min(1, Number(vol)));
      audio.volume = clamped;
      if (clamped > 0 && audio.muted) {
        audio.muted = false;
        store.updatePrefs({ volume: clamped, muted: false });
      } else {
        store.updatePrefs({ volume: clamped });
      }
      bus.emit("audio:state", getState());
    }

    function setMuted(muted) {
      var next = Boolean(muted);
      audio.muted = next;
      store.updatePrefs({ muted: next });
      bus.emit("audio:state", getState());
    }

    function getDuration() {
      if (isFinite(audio.duration) && audio.duration > 0) {
        return audio.duration;
      }
      var asset = currentAssetId ? store.getAsset(currentAssetId) : null;
      return asset && typeof asset.durationSec === "number" ? asset.durationSec : 0;
    }

    function getState() {
      var dur = getDuration();
      var currentTime = isFinite(audio.currentTime) ? audio.currentTime : 0;
      var progress = dur > 0 ? Math.max(0, Math.min(1, currentTime / dur)) : 0;
      return {
        assetId: currentAssetId,
        isPlaying: isPlaying,
        currentTime: currentTime,
        duration: dur,
        progress: progress,
        volume: audio.volume
      };
    }

    audio.addEventListener("loadedmetadata", function () {
      if (currentAssetId && isFinite(audio.duration) && audio.duration > 0) {
        var existing = store.getAsset(currentAssetId);
        if (existing && !existing.durationSec) {
          store.updateAssetMetadata(currentAssetId, {
            durationSec: Number(audio.duration.toFixed(3))
          });
        }
      }
      bus.emit("audio:state", getState());
    });

    audio.addEventListener("play", function () {
      isPlaying = true;
      startTick();
      bus.emit("audio:state", getState());
    });

    audio.addEventListener("pause", function () {
      isPlaying = false;
      stopTick();
      bus.emit("audio:state", getState());
    });

    audio.addEventListener("ended", function () {
      if (shouldLoop && currentAssetId) {
        var win = getActiveTimeWindow();
        try {
          audio.currentTime = win.startSec;
        } catch (e) {}
        audio.play().catch(handlePlayReject);
        return;
      }
      isPlaying = false;
      audio.currentTime = 0;
      stopTick();
      bus.emit("audio:state", getState());
    });

    audio.addEventListener("error", function () {
      if (currentAssetId) {
        emitPlayError();
      }
    });

    return {
      playAsset: playAsset,
      togglePlayPause: togglePlayPause,
      stop: stop,
      seekRatio: seekRatio,
      seekAssetAtRatio: seekAssetAtRatio,
      setVolume: setVolume,
      setMuted: setMuted,
      enqueueWaveform: enqueueWaveform,
      getState: getState
    };
  }

  OpenImport.createAuditionEngine = createAuditionEngine;
})(window);
