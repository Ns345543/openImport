(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Env = OpenImport.Env;
  var Paths = OpenImport.Paths;

  /**
   * Renders trimmed 16-bit PCM WAV slices for drag-and-drop onto Premiere Pro Timeline
   * when an SFX has a custom In/Out range selected.
   */
  function createWavSlicer() {
    var bufferCache = new Map(); // pathKey -> AudioBuffer (LRU max 6)
    var audioCtx = null;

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

    function buildSliceFileName(asset, inSec, outSec) {
      var safeStem = String(asset.name || "sfx")
        .replace(/[^A-Za-z0-9._-]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 42) || "sfx";
      var inMs = Math.round(inSec * 1000);
      var outMs = Math.round(outSec * 1000);
      var sig = Paths.hashString([asset.pathKey, inMs, outMs, asset.modifiedMs || 0].join("|"));
      return safeStem + "_" + inMs + "-" + outMs + "ms_" + sig + ".wav";
    }

    /**
     * Generates (or reuses) a trimmed .wav file on disk for the given [inRatio, outRatio].
     * Returns the normalized file path or "" when running without Node fs.
     */
    function createSliceFile(asset, inRatio, outRatio) {
      var fsMod = Env.getNodeModule("fs");
      var pathMod = Env.getNodeModule("path");
      var slicesDir = getSlicesDir();
      if (!fsMod || !pathMod || !slicesDir) {
        return Promise.resolve("");
      }

      return decodeAssetBuffer(asset).then(function (audioBuffer) {
        var dur = audioBuffer.duration || 0;
        if (!dur) {
          return "";
        }
        var inSec = Math.max(0, Math.min(dur, inRatio * dur));
        var outSec = Math.max(inSec + 0.02, Math.min(dur, outRatio * dur));
        var startSample = Math.max(0, Math.floor(inSec * audioBuffer.sampleRate));
        var endSample = Math.min(audioBuffer.length, Math.ceil(outSec * audioBuffer.sampleRate));
        if (endSample <= startSample) {
          return "";
        }

        var sliceName = buildSliceFileName(asset, inSec, outSec);
        var slicePath = pathMod.join(slicesDir, sliceName);
        if (!fsMod.existsSync(slicePath)) {
          var bytes = encodePcm16WavBuffer(audioBuffer, startSample, endSample);
          fsMod.writeFileSync(slicePath, Buffer.from(bytes));
        }
        return Paths.normalizeSlashes(slicePath);
      });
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
      encodePcm16WavBuffer: encodePcm16WavBuffer,
      pruneOldSlices: pruneOldSlices
    };
  }

  OpenImport.createWavSlicer = createWavSlicer;
})(window);
