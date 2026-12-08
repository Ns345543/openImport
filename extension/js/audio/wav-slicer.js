(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Env = OpenImport.Env;
  var Paths = OpenImport.Paths;

  /**
   * Renders cached trimmed / stream-isolated slices (.wav for audio, .mp4 for video)
   * for drag-and-drop onto Premiere Pro Timeline so drops immediately match
   * the exact selected duration & streams without cutting neighboring clips.
   */
  function createWavSlicer() {
    var bufferCache = new Map(); // pathKey -> AudioBuffer (LRU max 6)
    var audioCtx = null;
    var inFlightSlices = new Map(); // slicePath -> Promise<string>
    var ffmpegAvailable = null; // null = untested, true/false after probe or run
    var durationProbeCache = new Map(); // pathKey -> number seconds

    function getAudioContext() {
      if (!audioCtx) {
        var Ctor = global.AudioContext || global.webkitAudioContext;
        if (Ctor) {
          audioCtx = new Ctor();
        }
      }
      return audioCtx;
    }

    function getSlicesDir() {
      var dataDir = Env.getUserDataDir();
      var pathMod = Env.getNodeModule("path");
      var fsMod = Env.getNodeModule("fs");
      if (!dataDir || !pathMod || !fsMod) {
        return "";
      }
      var dir = pathMod.join(dataDir, "slices");
      try {
        if (!fsMod.existsSync(dir)) {
          fsMod.mkdirSync(dir, { recursive: true });
        }
        return dir;
      } catch (e) {
        return "";
      }
    }

    function cacheAudioBuffer(key, audioBuf) {
      if (bufferCache.has(key)) {
        bufferCache.delete(key);
      } else if (bufferCache.size >= 6) {
        var oldestKey = bufferCache.keys().next().value;
        bufferCache.delete(oldestKey);
      }
      bufferCache.set(key, audioBuf);
    }

    function decodeAssetBuffer(asset) {
      var cacheKey = asset.pathKey + "|" + (asset.modifiedMs || 0);
      if (bufferCache.has(cacheKey)) {
        return Promise.resolve(bufferCache.get(cacheKey));
      }

      var ctx = getAudioContext();
      if (!ctx) {
        return Promise.reject(new Error("AudioContext unavailable."));
      }

      var fsMod = Env.getNodeModule("fs");
      var readPromise;
      if (fsMod && asset.path && !/^browser:\/\//i.test(asset.path)) {
        readPromise = new Promise(function (resolve, reject) {
          fsMod.readFile(Paths.toOsNativePath(asset.path), function (err, buf) {
            if (err) {
              reject(err);
              return;
            }
            resolve(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
          });
        });
      } else {
        var url = asset.previewUrl || Paths.toFileUrl(asset.path);
        readPromise = fetch(url).then(function (r) { return r.arrayBuffer(); });
      }

      return readPromise
        .then(function (ab) {
          return new Promise(function (resolve, reject) {
            ctx.decodeAudioData(ab, resolve, reject);
          });
        })
        .then(function (decoded) {
          cacheAudioBuffer(cacheKey, decoded);
          return decoded;
        });
    }

    function encodePcm16WavBuffer(audioBuffer, startSample, endSample) {
      var channels = Math.max(1, audioBuffer.numberOfChannels || 1);
      var sampleRate = audioBuffer.sampleRate || 44100;
      var frameCount = Math.max(1, endSample - startSample);
      var bytesPerSample = 2;
      var blockAlign = channels * bytesPerSample;
      var byteRate = sampleRate * blockAlign;
      var dataBytes = frameCount * blockAlign;
      var totalBytes = 44 + dataBytes;

      var ab = new ArrayBuffer(totalBytes);
      var view = new DataView(ab);

      function writeStr(offset, str) {
        for (var i = 0; i < str.length; i++) {
          view.setUint8(offset + i, str.charCodeAt(i));
        }
      }

      writeStr(0, "RIFF");
      view.setUint32(4, 36 + dataBytes, true);
      writeStr(8, "WAVE");
      writeStr(12, "fmt ");
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true); // PCM
      view.setUint16(22, channels, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, byteRate, true);
      view.setUint16(32, blockAlign, true);
      view.setUint16(34, 16, true);
      writeStr(36, "data");
      view.setUint32(40, dataBytes, true);

      var channelArrays = [];
      for (var c = 0; c < channels; c++) {
        channelArrays.push(audioBuffer.getChannelData(c));
      }

      var offset = 44;
      for (var i = 0; i < frameCount; i++) {
        var idx = startSample + i;
        for (var ch = 0; ch < channels; ch++) {
          var sample = Math.max(-1, Math.min(1, channelArrays[ch][idx] || 0));
          var int16 = sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767);
          view.setInt16(offset, int16, true);
          offset += 2;
        }
      }
      return new Uint8Array(ab);
    }

    function buildSliceFileName(asset, inSec, outSec, streamMode, extOverride) {
      var safeStem = String(asset.name || "sfx")
        .replace(/[^A-Za-z0-9._-]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 42) || "sfx";
      var inMs = Math.max(0, Math.round(inSec * 1000));
      var outMs = Math.max(inMs + 20, Math.round(outSec * 1000));
      var modeTag = streamMode && streamMode !== "both" ? streamMode : "both";
      var sig = Paths.hashString([asset.pathKey, inMs, outMs, modeTag, asset.modifiedMs || 0].join("|"));
      var ext = extOverride || ".wav";
      return safeStem + "_" + inMs + "-" + outMs + "ms_" + modeTag + "_v2_" + sig + ext;
    }

    function normalizeStreamMode(mediaType, streamMode) {
      if (mediaType === "audio") {
        return "audio";
      }
      if (mediaType === "video") {
        return streamMode === "video" || streamMode === "audio" ? streamMode : "both";
      }
      return "both";
    }

    function hasValidRange(inRatio, outRatio) {
      return (
        typeof inRatio === "number" &&
        typeof outRatio === "number" &&
        isFinite(inRatio) &&
        isFinite(outRatio) &&
        outRatio > inRatio &&
        !(inRatio <= 0.002 && outRatio >= 0.998)
      );
    }

    function readAssetDurationSec(asset) {
      if (!asset) {
        return 0;
      }
      if (typeof asset.durationSec === "number" && isFinite(asset.durationSec) && asset.durationSec > 0) {
        return asset.durationSec;
      }
      if (typeof asset.duration === "number" && isFinite(asset.duration) && asset.duration > 0) {
        return asset.duration;
      }
      return durationProbeCache.get(asset.pathKey) || 0;
    }

    function computeTimesFromDuration(dur, inRatio, outRatio, hasRange) {
      if (!dur || !isFinite(dur) || dur <= 0) {
        return null;
      }
      if (!hasRange) {
        return { inSec: 0, outSec: dur };
      }
      var clampedInRatio = Math.max(0, Math.min(1, inRatio));
      var clampedOutRatio = Math.max(clampedInRatio, Math.min(1, outRatio));
      var inSec = Math.max(0, Math.min(dur, clampedInRatio * dur));
      var outSec = Math.max(inSec + 0.02, Math.min(dur, clampedOutRatio * dur));
      if (outSec <= inSec) {
        return null;
      }
      return { inSec: inSec, outSec: outSec };
    }

    function resolveSliceSpec(asset, inRatio, outRatio, streamMode) {
      if (!asset || !asset.path || /^browser:\/\//i.test(asset.path)) {
        return null;
      }
      var fsMod = Env.getNodeModule("fs");
      var pathMod = Env.getNodeModule("path");
      var slicesDir = getSlicesDir();
      if (!fsMod || !pathMod || !slicesDir) {
        return null;
      }
      var mediaType = asset.mediaType === "video" ? "video" : asset.mediaType === "image" ? "image" : "audio";
      if (mediaType === "image") {
        return null;
      }
      var mode = normalizeStreamMode(mediaType, streamMode);
      var rangeActive = hasValidRange(inRatio, outRatio);
      if (mediaType === "audio" && !rangeActive) {
        return null;
      }
      if (mediaType === "video" && !rangeActive && mode === "both") {
        return null;
      }
      var dur = readAssetDurationSec(asset);
      var times = computeTimesFromDuration(dur, inRatio, outRatio, rangeActive);
      if (!times) {
        return null;
      }
      var ext = (mediaType === "audio" || mode === "audio") ? ".wav" : ".mp4";
      var fileName = buildSliceFileName(asset, times.inSec, times.outSec, mode, ext);
      var slicePath = pathMod.join(slicesDir, fileName);
      return {
        mediaType: mediaType,
        streamMode: mode,
        rangeActive: rangeActive,
        inSec: times.inSec,
        outSec: times.outSec,
        durationSec: times.outSec - times.inSec,
        ext: ext,
        slicePath: slicePath,
        normalizedPath: Paths.normalizeSlashes(slicePath),
        fsMod: fsMod
      };
    }

    function getExistingSlicePath(asset, inRatio, outRatio, streamMode) {
      var spec = resolveSliceSpec(asset, inRatio, outRatio, streamMode);
      if (!spec) {
        return "";
      }
      try {
        if (spec.fsMod.existsSync(spec.slicePath) && spec.fsMod.statSync(spec.slicePath).size > 0) {
          return spec.normalizedPath;
        }
      } catch (eStat) {}
      return "";
    }

    function runExecFile(bin, args, timeoutMs) {
      var cpMod = Env.getNodeModule("child_process");
      if (!cpMod || typeof cpMod.execFile !== "function") {
        return Promise.reject(new Error("child_process unavailable"));
      }
      return new Promise(function (resolve, reject) {
        cpMod.execFile(
          bin,
          args,
          { windowsHide: true, timeout: timeoutMs || 25000, maxBuffer: 2 * 1024 * 1024 },
          function (err, stdout, stderr) {
            if (err) {
              if (err.code === "ENOENT") {
                ffmpegAvailable = false;
              }
              reject(err);
              return;
            }
            ffmpegAvailable = true;
            resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
          }
        );
      });
    }

    function probeDurationViaFfprobe(asset) {
      if (!asset || !asset.path) {
        return Promise.resolve(0);
      }
      var cached = durationProbeCache.get(asset.pathKey);
      if (cached && cached > 0) {
        return Promise.resolve(cached);
      }
      if (ffmpegAvailable === false) {
        return Promise.resolve(0);
      }
      var nativeSrc = Paths.toOsNativePath(asset.path);
      return runExecFile(
        "ffprobe",
        ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", nativeSrc],
        8000
      ).then(function (res) {
        var val = parseFloat(String(res.stdout || "").trim());
        if (isFinite(val) && val > 0) {
          durationProbeCache.set(asset.pathKey, val);
          return val;
        }
        return 0;
      }).catch(function () {
        return 0;
      });
    }

    function renderAudioSliceViaFfmpeg(asset, spec) {
      if (ffmpegAvailable === false) {
        return Promise.resolve("");
      }
      var nativeSrc = Paths.toOsNativePath(asset.path);
      var tmpPath = spec.slicePath + ".tmp" + spec.ext;
      var args = ["-y", "-v", "error"];
      if (spec.rangeActive) {
        args.push("-ss", spec.inSec.toFixed(4), "-t", spec.durationSec.toFixed(4));
      }
      args.push("-i", nativeSrc, "-vn", "-c:a", "pcm_s16le", tmpPath);
      return runExecFile("ffmpeg", args, 30000).then(function () {
        if (spec.fsMod.existsSync(tmpPath) && spec.fsMod.statSync(tmpPath).size > 0) {
          try {
            if (spec.fsMod.existsSync(spec.slicePath)) {
              spec.fsMod.unlinkSync(spec.slicePath);
            }
          } catch (eUnlink) {}
          spec.fsMod.renameSync(tmpPath, spec.slicePath);
          return spec.normalizedPath;
        }
        return "";
      }).catch(function () {
        try {
          if (spec.fsMod.existsSync(tmpPath)) {
            spec.fsMod.unlinkSync(tmpPath);
          }
        } catch (eClean) {}
        return "";
      });
    }

    function createSilentWavProxy(spec) {
      try {
        var sampleRate = 8000;
        var frameCount = Math.max(160, Math.round(Math.max(0.02, spec.durationSec) * sampleRate));
        var dataBytes = frameCount * 2;
        var ab = new ArrayBuffer(44 + dataBytes);
        var view = new DataView(ab);
        function writeStr(offset, str) {
          for (var i = 0; i < str.length; i++) {
            view.setUint8(offset + i, str.charCodeAt(i));
          }
        }
        writeStr(0, "RIFF");
        view.setUint32(4, 36 + dataBytes, true);
        writeStr(8, "WAVE");
        writeStr(12, "fmt ");
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, 1, true);
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate * 2, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        writeStr(36, "data");
        view.setUint32(40, dataBytes, true);
        spec.fsMod.writeFileSync(spec.slicePath, Buffer.from(new Uint8Array(ab)));
        return Promise.resolve(spec.normalizedPath);
      } catch (eWav) {
        return Promise.resolve("");
      }
    }

    function renderVideoSliceViaFfmpeg(asset, spec) {
      if (ffmpegAvailable === false) {
        return Promise.resolve("");
      }
      var tmpPath = spec.slicePath + ".tmp" + spec.ext;

      function cleanupTmp() {
        try {
          if (spec.fsMod.existsSync(tmpPath)) {
            spec.fsMod.unlinkSync(tmpPath);
          }
        } catch (eClean) {}
      }

      var durStr = Math.max(0.05, spec.durationSec).toFixed(4);
      var args = [
        "-y", "-v", "error",
        "-f", "lavfi", "-i", "color=c=black:s=64x64:r=10:d=" + durStr
      ];
      if (spec.streamMode !== "video") {
        args.push("-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo:d=" + durStr);
      }
      args.push("-c:v", "libx264", "-preset", "ultrafast", "-tune", "stillimage", "-pix_fmt", "yuv420p", "-g", "100");
      if (spec.streamMode === "video") {
        args.push("-an");
      } else {
        args.push("-c:a", "aac", "-b:a", "24k");
      }
      args.push("-shortest", "-movflags", "+faststart", tmpPath);

      return runExecFile("ffmpeg", args, 15000).then(function () {
        if (spec.fsMod.existsSync(tmpPath) && spec.fsMod.statSync(tmpPath).size > 0) {
          try {
            if (spec.fsMod.existsSync(spec.slicePath)) {
              spec.fsMod.unlinkSync(spec.slicePath);
            }
          } catch (eUnlink) {}
          spec.fsMod.renameSync(tmpPath, spec.slicePath);
          return spec.normalizedPath;
        }
        cleanupTmp();
        return "";
      }).catch(function () {
        cleanupTmp();
        return "";
      });
    }

    /**
     * Generates (or reuses) a pre-trimmed / stream-isolated slice file on disk
     * for drag-and-drop onto Premiere Pro Timeline.
     */
    function createSliceFile(asset, inRatio, outRatio, streamMode) {
      var fsMod = Env.getNodeModule("fs");
      var pathMod = Env.getNodeModule("path");
      var slicesDir = getSlicesDir();
      if (!fsMod || !pathMod || !slicesDir || !asset || asset.mediaType === "image") {
        return Promise.resolve("");
      }

      var mediaType = asset.mediaType === "video" ? "video" : "audio";
      var mode = normalizeStreamMode(mediaType, streamMode);
      var rangeActive = hasValidRange(inRatio, outRatio);

      if (mediaType === "audio" && !rangeActive) {
        return Promise.resolve("");
      }
      if (mediaType === "video" && !rangeActive && mode === "both") {
        return Promise.resolve("");
      }

      var existingPath = getExistingSlicePath(asset, inRatio, outRatio, mode);
      if (existingPath) {
        return Promise.resolve(existingPath);
      }

      function executeWithSpec(spec) {
        if (!spec) {
          return Promise.resolve("");
        }
        try {
          if (fsMod.existsSync(spec.slicePath) && fsMod.statSync(spec.slicePath).size > 0) {
            return Promise.resolve(spec.normalizedPath);
          }
        } catch (eExist) {}

        if (inFlightSlices.has(spec.normalizedPath)) {
          return inFlightSlices.get(spec.normalizedPath);
        }

        var workPromise;
        if (mode === "audio") {
          if (mediaType === "video") {
            workPromise = createSilentWavProxy(spec);
          } else if (mediaType === "audio" && rangeActive && (!asset.sizeBytes || asset.sizeBytes <= 25 * 1024 * 1024)) {
            workPromise = decodeAssetBuffer(asset)
              .then(function (audioBuffer) {
                var dur = audioBuffer.duration || 0;
                if (!dur) {
                  return renderAudioSliceViaFfmpeg(asset, spec);
                }
                var times = computeTimesFromDuration(dur, inRatio, outRatio, true);
                if (!times) {
                  return "";
                }
                var startSample = Math.max(0, Math.floor(times.inSec * audioBuffer.sampleRate));
                var endSample = Math.min(audioBuffer.length, Math.ceil(times.outSec * audioBuffer.sampleRate));
                if (endSample <= startSample) {
                  return "";
                }
                if (!fsMod.existsSync(spec.slicePath)) {
                  var bytes = encodePcm16WavBuffer(audioBuffer, startSample, endSample);
                  fsMod.writeFileSync(spec.slicePath, Buffer.from(bytes));
                }
                return spec.normalizedPath;
              })
              .catch(function () {
                return renderAudioSliceViaFfmpeg(asset, spec);
              });
          } else {
            workPromise = renderAudioSliceViaFfmpeg(asset, spec);
          }
        } else {
          workPromise = renderVideoSliceViaFfmpeg(asset, spec);
        }

        var tracked = Promise.resolve(workPromise).finally(function () {
          inFlightSlices.delete(spec.normalizedPath);
        });
        inFlightSlices.set(spec.normalizedPath, tracked);
        return tracked;
      }

      var immediateSpec = resolveSliceSpec(asset, inRatio, outRatio, mode);
      if (immediateSpec) {
        return executeWithSpec(immediateSpec);
      }

      // Duration was not cached yet on the asset: probe once first (WebAudio or ffprobe)
      function executeFromDuration(dur) {
        if (!dur || !(dur > 0)) {
          return "";
        }
        durationProbeCache.set(asset.pathKey, dur);
        return executeWithSpec(resolveSliceSpec(asset, inRatio, outRatio, mode));
      }

      if (mediaType === "audio") {
        return decodeAssetBuffer(asset)
          .then(function (audioBuffer) {
            if (audioBuffer && audioBuffer.duration > 0) {
              return executeFromDuration(audioBuffer.duration);
            }
            return probeDurationViaFfprobe(asset).then(executeFromDuration);
          })
          .catch(function () {
            return probeDurationViaFfprobe(asset).then(executeFromDuration);
          });
      }

      return probeDurationViaFfprobe(asset).then(executeFromDuration);
    }

    function pruneOldSlices(maxAgeMs) {
      var fsMod = Env.getNodeModule("fs");
      var pathMod = Env.getNodeModule("path");
      var slicesDir = getSlicesDir();
      if (!fsMod || !pathMod || !slicesDir) {
        return;
      }
      var cutoff = Date.now() - (maxAgeMs || 3 * 24 * 60 * 60 * 1000);
      try {
        var entries = fsMod.readdirSync(slicesDir);
        for (var i = 0; i < entries.length; i++) {
          var full = pathMod.join(slicesDir, entries[i]);
          try {
            var st = fsMod.statSync(full);
            if (st.isFile() && st.mtimeMs < cutoff) {
              fsMod.unlinkSync(full);
            }
          } catch (eStat) {}
        }
      } catch (eRead) {}
    }

    return {
      createSliceFile: createSliceFile,
      getExistingSlicePath: getExistingSlicePath,
      encodePcm16WavBuffer: encodePcm16WavBuffer,
      pruneOldSlices: pruneOldSlices
    };
  }

  OpenImport.createWavSlicer = createWavSlicer;
})(window);
