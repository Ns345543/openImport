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
    var busyReasons = Object.create(null);
    var resumeTimer = null;
    var probeAudioEl = null;
    var startedPlayToken = -1;

    function getActiveMediaEl() {
      return activeVideoEl || audio;
    }

    function isBackgroundPaused() {
      if (isPlaying) {
        return true;
      }
      for (var key in busyReasons) {
        if (Object.prototype.hasOwnProperty.call(busyReasons, key) && busyReasons[key]) {
          return true;
        }
      }
      return false;
    }

    function clearResumeTimer() {
      if (resumeTimer) {
        clearTimeout(resumeTimer);
        resumeTimer = null;
      }
    }

    function scheduleBackgroundResume() {
      clearResumeTimer();
      if (isBackgroundPaused() || decodeQueue.length === 0) {
        return;
      }
      var delay = Math.max(0, Number(Config.ui.backgroundResumeDelayMs) || 200);
      resumeTimer = setTimeout(function () {
        resumeTimer = null;
        if (!isBackgroundPaused()) {
          pumpDecodeQueue();
        }
      }, delay);
    }

    function setBackgroundPaused(reason, paused) {
      var key = String(reason || "external");
      if (paused) {
        busyReasons[key] = true;
        clearResumeTimer();
      } else {
        delete busyReasons[key];
        scheduleBackgroundResume();
      }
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
          var dbVersion = (Config.storage && Config.storage.waveformDbVersion) || 2;
          var req = global.indexedDB.open(Config.storage.waveformDbName, dbVersion);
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
              dbPromise = null;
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

    function fsOpenReadAsync(fsMod, nativePath) {
      return new Promise(function (resolve, reject) {
        fsMod.open(nativePath, "r", function (err, fd) {
          if (err) {
            reject(err);
          } else {
            resolve(fd);
          }
        });
      });
    }

    function fsReadAtAsync(fsMod, fd, buf, len, pos) {
      return new Promise(function (resolve, reject) {
        fsMod.read(fd, buf, 0, len, pos, function (err, bytesRead) {
          if (err) {
            reject(err);
          } else {
            resolve(bytesRead || 0);
          }
        });
      });
    }

    function fsGetSizeAsync(fsMod, fd, nativePath) {
      return new Promise(function (resolve, reject) {
        if (typeof fsMod.fstat === "function") {
          fsMod.fstat(fd, function (err, st) {
            if (err) {
              reject(err);
            } else {
              resolve(st && typeof st.size === "number" ? st.size : 0);
            }
          });
          return;
        }
        fsMod.stat(nativePath, function (err, st) {
          if (err) {
            reject(err);
          } else {
            resolve(st && typeof st.size === "number" ? st.size : 0);
          }
        });
      });
    }

    function readAscii(buf, start, len) {
      var out = "";
      for (var i = 0; i < len && start + i < buf.length; i++) {
        out += String.fromCharCode(buf[start + i]);
      }
      return out;
    }

    function readUint64LE(buf, off) {
      return buf.readUInt32LE(off) + buf.readUInt32LE(off + 4) * 4294967296;
    }

    function parseWavFormatChunk(buf, offset, chunkSize) {
      if (chunkSize < 16 || offset + 16 > buf.length) {
        return null;
      }
      var audioFormat = buf.readUInt16LE(offset);
      var channels = buf.readUInt16LE(offset + 2);
      var sampleRate = buf.readUInt32LE(offset + 4);
      var blockAlign = buf.readUInt16LE(offset + 12);
      var bitsPerSample = buf.readUInt16LE(offset + 14);
      if (audioFormat === 0xfffe && chunkSize >= 40 && offset + 26 <= buf.length) {
        audioFormat = buf.readUInt16LE(offset + 24);
      }
      var isFloat = audioFormat === 3 && bitsPerSample === 32;
      var isPcm =
        audioFormat === 1 &&
        (bitsPerSample === 8 || bitsPerSample === 16 || bitsPerSample === 24 || bitsPerSample === 32);
      if ((!isFloat && !isPcm) || channels < 1 || channels > 64 || sampleRate < 1 || sampleRate > 768000) {
        return null;
      }
      var bytesPerSample = bitsPerSample / 8;
      var frameBytes = blockAlign >= channels * bytesPerSample ? blockAlign : channels * bytesPerSample;
      return {
        isFloat: isFloat,
        bitsPerSample: bitsPerSample,
        channels: channels,
        sampleRate: sampleRate,
        bytesPerSample: bytesPerSample,
        frameBytes: frameBytes
      };
    }

    function parseWavStructure(fsMod, fd, fileSize) {
      if (!fileSize || fileSize < 44) {
        return Promise.resolve(null);
      }
      var headLen = Math.min(fileSize, 4096);
      var headBuf = Buffer.alloc(headLen);
      return fsReadAtAsync(fsMod, fd, headBuf, headLen, 0).then(function (bytesRead) {
        if (bytesRead < 12) {
          return null;
        }
        var riffId = readAscii(headBuf, 0, 4);
        var waveId = readAscii(headBuf, 8, 4);
        if ((riffId !== "RIFF" && riffId !== "RF64") || waveId !== "WAVE") {
          return null;
        }

        var fmt = null;
        var dataOffset = -1;
        var dataSize = 0;
        var rf64DataSize = 0;
        var offset = 12;
        var chunkCount = 0;
        var scratchHdr = Buffer.alloc(8);

        function readChunkSlice(pos, len) {
          if (pos + len <= bytesRead) {
            return Promise.resolve({ buf: headBuf, off: pos });
          }
          var tmp = Buffer.alloc(len);
          return fsReadAtAsync(fsMod, fd, tmp, len, pos).then(function (n) {
            return n >= len ? { buf: tmp, off: 0 } : null;
          });
        }

        function stepChunk() {
          if (offset + 8 > fileSize || chunkCount >= 64) {
            return Promise.resolve(null);
          }
          chunkCount++;
          var hdrPromise =
            offset + 8 <= bytesRead
              ? Promise.resolve({ buf: headBuf, off: offset })
              : fsReadAtAsync(fsMod, fd, scratchHdr, 8, offset).then(function (n) {
                  return n === 8 ? { buf: scratchHdr, off: 0 } : null;
                });

          return hdrPromise.then(function (hdr) {
            if (!hdr) {
              return null;
            }
            var chunkId = readAscii(hdr.buf, hdr.off, 4);
            var chunkSize = hdr.buf.readUInt32LE(hdr.off + 4);
            var payloadPos = offset + 8;

            if (chunkId === "ds64" && chunkSize >= 16) {
              return readChunkSlice(payloadPos, 16).then(function (slice) {
                if (slice) {
                  rf64DataSize = readUint64LE(slice.buf, slice.off + 8);
                }
                offset = payloadPos + chunkSize + (chunkSize % 2);
                return stepChunk();
              });
            }

            if (chunkId === "fmt ") {
              var fmtReadLen = Math.min(chunkSize, 40);
              return readChunkSlice(payloadPos, fmtReadLen).then(function (slice) {
                if (!slice) {
                  return null;
                }
                fmt = parseWavFormatChunk(slice.buf, slice.off, chunkSize);
                if (!fmt) {
                  return null;
                }
                if (dataOffset >= 0) {
                  return { fmt: fmt, dataOffset: dataOffset, dataSize: dataSize };
                }
                offset = payloadPos + chunkSize + (chunkSize % 2);
                return stepChunk();
              });
            }

            if (chunkId === "data") {
              dataOffset = payloadPos;
              var rawSize = chunkSize === 0xffffffff && rf64DataSize > 0 ? rf64DataSize : chunkSize;
              dataSize = Math.min(rawSize, Math.max(0, fileSize - dataOffset));
              if (fmt) {
                return { fmt: fmt, dataOffset: dataOffset, dataSize: dataSize };
              }
            }

            offset = payloadPos + chunkSize + (chunkSize % 2);
            return stepChunk();
          });
        }

        return stepChunk();
      });
    }

    function peakAmplitudeInRange(buf, startByte, endByte, fmt) {
      var peak = 0;
      var bits = fmt.bitsPerSample;
      var bps = fmt.bytesPerSample;
      var channels = fmt.channels;
      var frameBytes = fmt.frameBytes;
      var isFloat = fmt.isFloat;
      for (var framePos = startByte; framePos + frameBytes <= endByte; framePos += frameBytes) {
        for (var ch = 0; ch < channels; ch++) {
          var pos = framePos + ch * bps;
          var amp = 0;
          if (isFloat) {
            var fv = buf.readFloatLE(pos);
            amp = isFinite(fv) ? Math.abs(fv) : 0;
          } else if (bits === 16) {
            amp = Math.abs(buf.readInt16LE(pos) / 32768);
          } else if (bits === 24) {
            var s24 = buf[pos] | (buf[pos + 1] << 8) | (buf[pos + 2] << 16);
            if (s24 & 0x800000) {
              s24 |= ~0xffffff;
            }
            amp = Math.abs(s24 / 8388608);
          } else if (bits === 32) {
            amp = Math.abs(buf.readInt32LE(pos) / 2147483648);
          } else if (bits === 8) {
            amp = Math.abs((buf[pos] - 128) / 128);
          }
          if (amp > peak) {
            peak = amp;
          }
        }
      }
      return peak;
    }

    /**
     * Streams RIFF/RF64 PCM & IEEE-float WAV headers and sparse sample slices via
     * fs.open/fs.read so arbitrarily huge stems (>25 MB to multi-GB) extract peaks
     * in milliseconds without reading the full file into memory.
     */
    function extractWavPeaksStreaming(filePath, opts) {
      var fsMod = Env.getNodeModule("fs");
      if (
        !fsMod ||
        typeof fsMod.open !== "function" ||
        typeof fsMod.read !== "function" ||
        !filePath ||
        /^browser:\/\//i.test(filePath)
      ) {
        return Promise.resolve(null);
      }

      var nativePath = Paths.toOsNativePath(filePath);
      var fdRef = null;

      return fsOpenReadAsync(fsMod, nativePath)
        .then(function (fd) {
          fdRef = fd;
          return fsGetSizeAsync(fsMod, fd, nativePath).then(function (fileSize) {
            return parseWavStructure(fsMod, fd, fileSize).then(function (info) {
              if (!info || !info.fmt || info.dataSize <= 0) {
                return null;
              }
              var fmt = info.fmt;
              var totalFrames = Math.floor(info.dataSize / fmt.frameBytes);
              if (totalFrames <= 0) {
                return null;
              }
              var durationSec = Number((totalFrames / fmt.sampleRate).toFixed(3));
              var barCount =
                opts && typeof opts.targetBars === "number" && opts.targetBars > 0
                  ? Math.floor(opts.targetBars)
                  : getTargetWaveformBars(opts && opts.asset, durationSec);

              var maxFramesPerRead = Math.max(1, Math.min(128, Math.floor(16384 / fmt.frameBytes)));
              var barTasks = new Array(barCount);
              for (var i = 0; i < barCount; i++) {
                var barStartFrame = Math.min(totalFrames - 1, Math.floor((i * totalFrames) / barCount));
                var barEndFrame =
                  i === barCount - 1
                    ? totalFrames
                    : Math.max(barStartFrame + 1, Math.min(totalFrames, Math.floor(((i + 1) * totalFrames) / barCount)));
                var barFrames = Math.max(1, barEndFrame - barStartFrame);
                var sampleFrames = Math.min(barFrames, maxFramesPerRead);
                var frameOffset = barStartFrame + Math.floor((barFrames - sampleFrames) / 2);
                var byteStart = info.dataOffset + frameOffset * fmt.frameBytes;
                var byteEnd = byteStart + sampleFrames * fmt.frameBytes;
                barTasks[i] = { index: i, byteStart: byteStart, byteEnd: byteEnd };
              }

              // Coalesce nearby slices into <= 64 KB chunks so small/medium WAVs take minimal syscalls
              var batches = [];
              var curBatch = null;
              for (var b = 0; b < barTasks.length; b++) {
                var t = barTasks[b];
                if (
                  curBatch &&
                  t.byteStart <= curBatch.byteEnd + 8192 &&
                  t.byteEnd - curBatch.byteStart <= 65536
                ) {
                  curBatch.byteEnd = Math.max(curBatch.byteEnd, t.byteEnd);
                  curBatch.tasks.push(t);
                } else {
                  curBatch = { byteStart: t.byteStart, byteEnd: t.byteEnd, tasks: [t] };
                  batches.push(curBatch);
                }
              }

              var rawPeaks = new Array(barCount);
              var maxPeak = 0.0001;
              var scratch = Buffer.alloc(65536);
              var batchIdx = 0;

              function processNextBatch() {
                if (batchIdx >= batches.length) {
                  var normalizedPeaks = new Array(barCount);
                  for (var p = 0; p < barCount; p++) {
                    var norm = (rawPeaks[p] || 0) / maxPeak;
                    normalizedPeaks[p] = Number(Math.max(0.02, Math.min(1, norm)).toFixed(3));
                  }
                  return Promise.resolve({
                    durationSec: durationSec,
                    peaks: normalizedPeaks,
                    sampleRate: fmt.sampleRate,
                    channels: fmt.channels,
                    bitsPerSample: fmt.bitsPerSample,
                    isFloat: fmt.isFloat
                  });
                }

                var batch = batches[batchIdx++];
                var readLen = Math.min(scratch.length, batch.byteEnd - batch.byteStart);
                return fsReadAtAsync(fsMod, fd, scratch, readLen, batch.byteStart).then(function (bytesRead) {
                  for (var k = 0; k < batch.tasks.length; k++) {
                    var task = batch.tasks[k];
                    var relStart = Math.max(0, task.byteStart - batch.byteStart);
                    var relEnd = Math.min(bytesRead, task.byteEnd - batch.byteStart);
                    var val = relEnd > relStart ? peakAmplitudeInRange(scratch, relStart, relEnd, fmt) : 0;
                    rawPeaks[task.index] = val;
                    if (val > maxPeak) {
                      maxPeak = val;
                    }
                  }
                  return processNextBatch();
                });
              }

              return processNextBatch();
            });
          });
        })
        .catch(function () {
          return null;
        })
        .then(function (result) {
          if (fdRef !== null && typeof fsMod.close === "function") {
            try {
              fsMod.close(fdRef, function () {});
            } catch (eClose) {}
          }
          return result;
        });
    }

    function probeAudioDuration(asset) {
      if (!asset || asset.mediaType === "video" || asset.mediaType === "image" || typeof global.Audio !== "function") {
        return Promise.resolve(null);
      }
      var url = asset.previewUrl || Paths.toFileUrl(asset.path);
      if (!url) {
        return Promise.resolve(null);
      }
      return new Promise(function (resolve) {
        var el = probeAudioEl || new global.Audio();
        probeAudioEl = el;
        var settled = false;
        var timer = null;

        function cleanup(durVal) {
          if (settled) {
            return;
          }
          settled = true;
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          if (typeof el.removeEventListener === "function") {
            el.removeEventListener("loadedmetadata", onMeta);
            el.removeEventListener("error", onErr);
          }
          if (typeof el.removeAttribute === "function") {
            el.removeAttribute("src");
          } else {
            el.src = "";
          }
          if (typeof el.load === "function") {
            try {
              el.load();
            } catch (eLoad) {}
          }
          resolve(durVal);
        }

        function onMeta() {
          var d = Number(el.duration);
          if (isFinite(d) && d > 0) {
            var cleanDur = Number(d.toFixed(3));
            var latest = store.getAsset(asset.id);
            if (latest && latest.durationSec !== cleanDur) {
              store.updateAssetMetadata(asset.id, { durationSec: cleanDur });
            }
            cleanup(cleanDur);
          } else {
            cleanup(null);
          }
        }

        function onErr() {
          cleanup(null);
        }

        el.muted = true;
        el.preload = "metadata";
        if (typeof el.setAttribute === "function") {
          el.setAttribute("preload", "metadata");
        }
        if (typeof el.addEventListener === "function") {
          el.addEventListener("loadedmetadata", onMeta);
          el.addEventListener("error", onErr);
        }
        timer = setTimeout(function () {
          cleanup(null);
        }, 5000);
        el.src = url;
        if (el.readyState >= 1 && isFinite(el.duration) && el.duration > 0) {
          onMeta();
        }
      });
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

    function applyDecodedPeaks(asset, dur, peaks) {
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
    }

    function decodeAssetPeaks(asset) {
      if (!asset || asset.mediaType === "image" || asset.mediaType === "mogrt") {
        return Promise.resolve();
      }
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

        var ext = (asset.ext || Paths.getExtension(asset.path || asset.fileName || "")).toLowerCase();
        var isWavExt = ext === "wav" || ext === "bwf";
        var streamPromise =
          isWavExt && asset.path && !/^browser:\/\//i.test(asset.path)
            ? extractWavPeaksStreaming(asset.path, { asset: asset })
            : Promise.resolve(null);

        return streamPromise.then(function (streamRes) {
          if (streamRes && Array.isArray(streamRes.peaks) && streamRes.peaks.length > 0) {
            return applyDecodedPeaks(asset, streamRes.durationSec, streamRes.peaks);
          }

          if (asset.sizeBytes && asset.sizeBytes > Config.ui.maxWaveformDecodeBytes) {
            if (cached && Array.isArray(cached.peaks) && cached.peaks.length > 0 && !Array.isArray(asset.peaks)) {
              store.updateAssetMetadata(asset.id, {
                durationSec: cached.durationSec,
                peaks: cached.peaks
              });
            }
            markWaveFailure(asset);
            if (!asset.durationSec && asset.mediaType !== "video") {
              return probeAudioDuration(asset);
            }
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
              return applyDecodedPeaks(asset, dur, peaks);
            })
            .catch(function () {
              // Some audio/video codecs (e.g. BWF/WMA, ProRes, MKV/MXF, or silent video)
              // may not decode in Chromium WebAudio even though Premiere Pro supports them
              // natively. Remember the failure silently so scrolling never retries forever.
              markWaveFailure(asset);
            });
        });
      });
    }

    function pumpDecodeQueue() {
      if (isBackgroundPaused()) {
        return;
      }
      var maxConcurrent = Config.ui.maxConcurrentWaveformDecodes || 2;
      while (!isBackgroundPaused() && activeDecodes < maxConcurrent && decodeQueue.length > 0) {
        var assetId = decodeQueue.pop();
        delete queuedIds[assetId];
        var asset = store.getAsset(assetId);
        var targetBars = asset ? getTargetWaveformBars(asset) : 640;
        if (!asset || (Array.isArray(asset.peaks) && asset.peaks.length >= targetBars)) {
          continue;
        }
        activeDecodes++;
        decodeAssetPeaks(asset).finally(function () {
          activeDecodes--;
          if (decodeQueue.length > 0 && !isBackgroundPaused()) {
            pumpDecodeQueue();
          }
        });
      }
    }

    function enqueueWaveform(asset) {
      if (!asset || asset.status === "missing" || asset.mediaType === "image" || asset.mediaType === "mogrt") {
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
        // Promote newly visible/active row to the top of the LIFO stack
        var existingIdx = decodeQueue.indexOf(asset.id);
        if (existingIdx !== -1 && existingIdx !== decodeQueue.length - 1) {
          decodeQueue.splice(existingIdx, 1);
          decodeQueue.push(asset.id);
        }
        return;
      }
      queuedIds[asset.id] = true;
      // Fast non-blocking IndexedDB lookup so cached waveform peaks render right away
      readCachedPeaks(asset).then(function (cached) {
        if (!queuedIds[asset.id]) {
          return;
        }
        var latest = store.getAsset(asset.id) || asset;
        var reqBars = getTargetWaveformBars(latest, cached && cached.durationSec);
        if (cached && Array.isArray(cached.peaks) && cached.peaks.length >= reqBars) {
          delete queuedIds[asset.id];
          var nextCachedDur =
            latest.mediaType === "video" && latest.durationSec && latest.durationSec > 0
              ? latest.durationSec
              : cached.durationSec;
          if (
            latest.durationSec !== nextCachedDur ||
            !Array.isArray(latest.peaks) ||
            latest.peaks.length !== cached.peaks.length
          ) {
            store.updateAssetMetadata(latest.id, {
              durationSec: nextCachedDur,
              peaks: cached.peaks
            });
          }
          return;
        }
        if (decodeQueue.length >= 120) {
          var dropped = decodeQueue.shift();
          if (dropped) {
            delete queuedIds[dropped];
          }
        }
        decodeQueue.push(asset.id);
        if (!isBackgroundPaused()) {
          pumpDecodeQueue();
        }
      });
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
    var videoSeekTimer = null;
    var pendingVideoSeekSec = null;
    var pendingVideoSeekEl = null;
    var lastVideoSeekMs = 0;

    function clearPendingVideoSeek() {
      if (videoSeekTimer) {
        clearTimeout(videoSeekTimer);
        videoSeekTimer = null;
      }
      pendingVideoSeekSec = null;
      pendingVideoSeekEl = null;
    }

    function applyVideoSeekSafe(mediaEl, targetSec, throttleContinuous) {
      if (!mediaEl) {
        return;
      }
      if (mediaEl === audio || !throttleContinuous) {
        clearPendingVideoSeek();
        if (mediaEl !== audio) {
          lastVideoSeekMs = Date.now();
        }
        try {
          mediaEl.currentTime = targetSec;
        } catch (eImmediateSeek) {}
        return;
      }
      var isSeekingNow = Boolean(mediaEl.seeking);
      var now = Date.now();
      var elapsed = now - lastVideoSeekMs;
      if (!isSeekingNow && elapsed >= 60) {
        clearPendingVideoSeek();
        lastVideoSeekMs = now;
        try {
          mediaEl.currentTime = targetSec;
        } catch (eVidSeek) {}
        return;
      }
      pendingVideoSeekEl = mediaEl;
      pendingVideoSeekSec = targetSec;
      if (!videoSeekTimer) {
        var waitMs = Math.max(18, 60 - elapsed);
        videoSeekTimer = setTimeout(function () {
          videoSeekTimer = null;
          var el = pendingVideoSeekEl;
          var sec = pendingVideoSeekSec;
          if (!el || sec === null || el !== getActiveMediaEl()) {
            clearPendingVideoSeek();
            return;
          }
          if (el.seeking) {
            return;
          }
          pendingVideoSeekSec = null;
          pendingVideoSeekEl = null;
          lastVideoSeekMs = Date.now();
          try {
            el.currentTime = sec;
          } catch (eVidSeekTimer) {}
        }, waitMs);
      }
    }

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
      var progressDelta = Math.abs(state.progress - lastEmittedProgress);
      var shouldEmit = forceEmitOnChange
        ? state.progress !== lastEmittedProgress
        : now - lastProgressEmitMs >= 32 || progressDelta >= 0.01;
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
      var triggered = false;
      var onReady = function () {
        if (triggered) {
          return;
        }
        triggered = true;
        clearPendingMetaWaiter();
        beginPlaybackAtStart(token, mediaEl);
      };
      mediaEl.addEventListener("loadedmetadata", onReady);
      mediaEl.addEventListener("canplay", onReady);
      pendingMetaCleanup = function () {
        if (typeof mediaEl.removeEventListener === "function") {
          mediaEl.removeEventListener("loadedmetadata", onReady);
          mediaEl.removeEventListener("canplay", onReady);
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

    function syncElementMuteState(mediaEl, shouldMute) {
      if (!mediaEl) {
        return;
      }
      var mutedBool = Boolean(shouldMute);
      if (!mutedBool && typeof mediaEl.removeAttribute === "function") {
        mediaEl.removeAttribute("muted");
      }
      mediaEl.defaultMuted = mutedBool;
      mediaEl.muted = mutedBool;
    }

    function applyElementAudioPrefs(mediaEl, asset) {
      if (!mediaEl) {
        return;
      }
      var prefs = store.getPrefs();
      var baseVol = typeof prefs.volume === "number" && isFinite(prefs.volume) ? prefs.volume : 0.85;
      var gainLinear = computeEffectiveGainLinear(asset);
      syncElementMuteState(mediaEl, prefs.muted);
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
                token !== playSessionToken ||
                !currentAssetId ||
                mediaEl !== getActiveMediaEl()
              ) {
                pauseAndResetMedia(mediaEl);
                return;
              }
              if (!mediaEl.paused && !isPlaying) {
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
        var existing = currentAssetId ? store.getAsset(currentAssetId) : null;
        applyElementAudioPrefs(mediaEl, existing);
        if (currentAssetId && isFinite(mediaEl.duration) && mediaEl.duration > 0) {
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
        if (mediaEl !== getActiveMediaEl() || !currentAssetId) {
          pauseAndResetMedia(mediaEl);
          return;
        }
        clearResumeTimer();
        isPlaying = true;
        startTick();
        bus.emit("audio:state", getState());
      }

      function onPlaying() {
        if (mediaEl !== getActiveMediaEl() || !currentAssetId) {
          pauseAndResetMedia(mediaEl);
          return;
        }
        clearResumeTimer();
        applyElementAudioPrefs(mediaEl, store.getAsset(currentAssetId));
        if (!isPlaying) {
          isPlaying = true;
          startTick();
          bus.emit("audio:state", getState());
        }
      }

      function onPause() {
        if (mediaEl !== getActiveMediaEl() || !currentAssetId) {
          return;
        }
        isPlaying = false;
        delete busyReasons.playback;
        stopTick();
        bus.emit("audio:state", getState());
        scheduleBackgroundResume();
      }

      function onEnded() {
        if (mediaEl !== getActiveMediaEl() || !currentAssetId) {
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
        delete busyReasons.playback;
        try {
          if (mediaEl.currentTime > 0) {
            mediaEl.currentTime = 0;
          }
        } catch (eEndZero) {}
        stopTick();
        bus.emit("audio:state", getState());
        scheduleBackgroundResume();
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

      function onSeeked() {
        if (mediaEl !== getActiveMediaEl()) {
          return;
        }
        if (mediaEl === pendingVideoSeekEl && pendingVideoSeekSec !== null) {
          var nextSec = pendingVideoSeekSec;
          clearPendingVideoSeek();
          lastVideoSeekMs = Date.now();
          try {
            mediaEl.currentTime = nextSec;
          } catch (eFlushSeek) {}
        }
      }

      mediaEl.addEventListener("loadedmetadata", onLoadedMetadata);
      mediaEl.addEventListener("play", onPlay);
      mediaEl.addEventListener("playing", onPlaying);
      mediaEl.addEventListener("pause", onPause);
      mediaEl.addEventListener("ended", onEnded);
      mediaEl.addEventListener("timeupdate", onTimeUpdate);
      mediaEl.addEventListener("seeked", onSeeked);
      mediaEl.addEventListener("error", onError);

      return function detach() {
        if (typeof mediaEl.removeEventListener === "function") {
          mediaEl.removeEventListener("loadedmetadata", onLoadedMetadata);
          mediaEl.removeEventListener("play", onPlay);
          mediaEl.removeEventListener("playing", onPlaying);
          mediaEl.removeEventListener("pause", onPause);
          mediaEl.removeEventListener("ended", onEnded);
          mediaEl.removeEventListener("timeupdate", onTimeUpdate);
          mediaEl.removeEventListener("seeked", onSeeked);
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
      if (
        token !== playSessionToken ||
        startedPlayToken === token ||
        !currentAssetId ||
        !el ||
        el !== getActiveMediaEl()
      ) {
        return;
      }
      startedPlayToken = token;
      var activeAsset = currentAssetId ? store.getAsset(currentAssetId) : null;
      applyElementAudioPrefs(el, activeAsset);

      var dur = getDuration();
      var targetTime = 0;
      if (pendingSeekRatio !== null && dur > 0) {
        targetTime = Math.max(0, Math.min(1, pendingSeekRatio)) * dur;
        pendingSeekRatio = null;
      } else {
        var win = getActiveTimeWindow();
        targetTime = win.startSec;
      }
      var curTime = Number(el.currentTime) || 0;
      if (Math.abs(curTime - targetTime) > 0.08) {
        try {
          el.currentTime = targetTime;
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
      busyReasons.playback = true;
      clearResumeTimer();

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
        mediaEl.preload = "auto";
        if (typeof mediaEl.setAttribute === "function") {
          mediaEl.setAttribute("preload", "auto");
        }
      } else {
        detachActiveVideo();
        audio.preload = "auto";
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
      delete busyReasons.playback;
      stopTick();
      scheduleBackgroundResume();
      if (err && err.name === "NotAllowedError") {
        bus.emit("audio:state", getState());
        return;
      }
      emitPlayError();
    }

    function emitPlayError() {
      isPlaying = false;
      delete busyReasons.playback;
      stopTick();
      scheduleBackgroundResume();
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
        busyReasons.playback = true;
        clearResumeTimer();
        applyElementAudioPrefs(activeEl, store.getAsset(currentAssetId));
        invokePlay(activeEl, playSessionToken);
      } else if (typeof activeEl.pause === "function") {
        activeEl.pause();
      }
    }

    function stop() {
      playSessionToken++;
      shouldLoop = false;
      clearPendingMetaWaiter();
      clearPendingVideoSeek();
      currentAssetId = null;
      activeBounds = null;
      pendingSeekRatio = null;
      isPlaying = false;
      delete busyReasons.playback;
      stopTick();
      var prevVideo = activeVideoEl;
      detachActiveVideo();
      pauseAndResetMedia(audio);
      audio.preload = "metadata";
      if (prevVideo && prevVideo !== audio) {
        pauseAndResetMedia(prevVideo);
      }
      bus.emit("audio:state", getState());
      scheduleBackgroundResume();
    }

    function seekRatio(ratio, seekOpts) {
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
      applyVideoSeekSafe(activeEl, clamped * dur, Boolean(seekOpts && seekOpts.isScrub));
      var stateNow = getState();
      if (activeEl !== audio && dur > 0) {
        stateNow = Object.assign({}, stateNow, {
          currentTime: clamped * dur,
          progress: clamped
        });
      }
      lastEmittedProgress = stateNow.progress;
      lastProgressEmitMs = Date.now();
      bus.emit("audio:progress", stateNow);
    }

    function seekAssetAtRatio(asset, ratio, videoEl, seekOpts) {
      if (!asset) {
        return;
      }
      var clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
      var activeEl = getActiveMediaEl();
      var matchingElement = !videoEl || videoEl === activeEl;
      if (currentAssetId === asset.id && matchingElement && activeEl.src && activeEl.readyState >= 1) {
        applyElementAudioPrefs(activeEl, asset);
        seekRatio(clamped, seekOpts);
        if (activeEl.paused) {
          shouldLoop = true;
          busyReasons.playback = true;
          clearResumeTimer();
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
        syncElementMuteState(audio, false);
        if (activeEl && activeEl !== audio) {
          syncElementMuteState(activeEl, false);
        }
        store.updatePrefs({ volume: clamped, muted: false });
      } else {
        store.updatePrefs({ volume: clamped });
      }
      bus.emit("audio:state", getState());
    }

    function setMuted(muted) {
      var next = Boolean(muted);
      syncElementMuteState(audio, next);
      if (activeVideoEl) {
        syncElementMuteState(activeVideoEl, next);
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
      extractWavPeaksStreaming: extractWavPeaksStreaming,
      setBackgroundPaused: setBackgroundPaused,
      isBackgroundPaused: isBackgroundPaused,
      getState: getState,
      getActiveElement: getActiveMediaEl
    };
  }

  OpenImport.createAuditionEngine = createAuditionEngine;
})(window);
