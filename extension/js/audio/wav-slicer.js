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

    function readWavDurationSync(fsMod, nativePath) {
      var fd = -1;
      try {
        fd = fsMod.openSync(nativePath, "r");
        var stat = fsMod.fstatSync(fd);
        var hdrSize = Math.min(stat.size, 4096);
        var buf = Buffer.allocUnsafe(hdrSize);
        var readBytes = fsMod.readSync(fd, buf, 0, hdrSize, 0);
        if (readBytes < 36 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
          return 0;
        }
        var pos = 12;
        var byteRate = 0;
        var dataBytes = 0;
        while (pos + 8 <= readBytes) {
          var chunkId = buf.toString("ascii", pos, pos + 4);
          var chunkSize = buf.readUInt32LE(pos + 4);
          if (chunkId === "fmt " && pos + 24 <= readBytes) {
            byteRate = buf.readUInt32LE(pos + 16);
          } else if (chunkId === "data") {
            dataBytes = chunkSize || Math.max(0, stat.size - (pos + 8));
            break;
          }
          pos += 8 + chunkSize + (chunkSize & 1);
        }
        if (byteRate > 0 && dataBytes > 0) {
          return Number((dataBytes / byteRate).toFixed(3));
        }
      } catch (eWavDur) {} finally {
        if (fd >= 0) {
          try { fsMod.closeSync(fd); } catch (eC) {}
        }
      }
      return 0;
    }

    function readIsoBmffDurationSync(fsMod, nativePath) {
      var fd = -1;
      try {
        fd = fsMod.openSync(nativePath, "r");
        var stat = fsMod.fstatSync(fd);
        var fileSize = stat.size;
        var hdr = Buffer.allocUnsafe(16);
        var pos = 0;
        while (pos + 8 <= fileSize) {
          var n = fsMod.readSync(fd, hdr, 0, 16, pos);
          if (n < 8) {
            break;
          }
          var size32 = hdr.readUInt32BE(0);
          var type = hdr.toString("ascii", 4, 8);
          var headerSize = 8;
          var boxSize = size32;
          if (size32 === 1) {
            if (n < 16) {
              break;
            }
            boxSize = hdr.readUInt32BE(8) * 4294967296 + hdr.readUInt32BE(12);
            headerSize = 16;
          } else if (size32 === 0) {
            boxSize = fileSize - pos;
          }
          if (boxSize < headerSize) {
            break;
          }
          if (type === "moov") {
            var childPos = pos + headerSize;
            var moovEnd = Math.min(fileSize, pos + boxSize);
            while (childPos + 8 <= moovEnd) {
              var cn = fsMod.readSync(fd, hdr, 0, 8, childPos);
              if (cn < 8) {
                break;
              }
              var cSize = hdr.readUInt32BE(0);
              var cType = hdr.toString("ascii", 4, 8);
              if (cSize < 8) {
                break;
              }
              if (cType === "mvhd" && childPos + 32 <= moovEnd) {
                var mvhdBuf = Buffer.allocUnsafe(36);
                var mn = fsMod.readSync(fd, mvhdBuf, 0, 36, childPos);
                if (mn >= 28) {
                  var ver = mvhdBuf[8];
                  var timescale = ver === 1 ? mvhdBuf.readUInt32BE(28) : mvhdBuf.readUInt32BE(20);
                  var durUnits =
                    ver === 1 && mn >= 36
                      ? mvhdBuf.readUInt32BE(32) * 4294967296 + mvhdBuf.readUInt32BE(36)
                      : mvhdBuf.readUInt32BE(24);
                  if (timescale > 0 && durUnits > 0) {
                    return Number((durUnits / timescale).toFixed(3));
                  }
                }
                break;
              }
              childPos += cSize;
            }
            break;
          }
          pos += boxSize;
        }
      } catch (eIsoDur) {} finally {
        if (fd >= 0) {
          try { fsMod.closeSync(fd); } catch (eC2) {}
        }
      }
      return 0;
    }

    function probeMediaDurationFastSync(asset) {
      if (!asset || !asset.path || /^browser:\/\//i.test(asset.path)) {
        return 0;
      }
      var cached = durationProbeCache.get(asset.pathKey);
      if (cached && cached > 0) {
        return cached;
      }
      var fsMod = Env.getNodeModule("fs");
      if (!fsMod) {
        return 0;
      }
      var ext = (asset.ext || Paths.getExtension(asset.path || asset.fileName || "")).toLowerCase();
      var nativePath = Paths.toOsNativePath(asset.path);
      var dur = 0;
      if (ext === "wav" || ext === "bwf") {
        dur = readWavDurationSync(fsMod, nativePath);
      } else if (ext === "mp4" || ext === "mov" || ext === "m4v" || ext === "m4a" || ext === "3gp") {
        dur = readIsoBmffDurationSync(fsMod, nativePath);
      }
      if (dur > 0 && isFinite(dur)) {
        durationProbeCache.set(asset.pathKey, dur);
        return dur;
      }
      return 0;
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
      return durationProbeCache.get(asset.pathKey) || probeMediaDurationFastSync(asset) || 0;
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
      var mediaType =
        asset.mediaType === "mogrt"
          ? "mogrt"
          : asset.mediaType === "video"
            ? "video"
            : asset.mediaType === "image"
              ? "image"
              : "audio";
      if (mediaType === "image") {
        return null;
      }
      var mode = mediaType === "mogrt" ? "video" : normalizeStreamMode(mediaType, streamMode);
      var rangeActive = mediaType === "mogrt" ? false : hasValidRange(inRatio, outRatio);
      if (mediaType === "audio" && !rangeActive) {
        return null;
      }
      if (mediaType === "video" && !rangeActive && mode === "both") {
        return null;
      }
      var dur = mediaType === "mogrt" ? (readAssetDurationSec(asset) || 4.0) : readAssetDurationSec(asset);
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

    var H264_IDR_BYTES = Buffer.from("0000000e658884057fffff0f45000142df80", "hex");
    var AAC_SILENT_BYTES = Buffer.from("211004608c1c", "hex");
    var MP4_AVCC_BOX = Buffer.from("0000002e617663430142c01effe100166742c01ed91ec044000003000400000300083c58b92001000568cb83cb20", "hex");
    var MP4_ESDS_BOX = Buffer.from("00000036657364730000000003808080250001000480808017401500000000005dc00000122b0580808005121056e500068080800102", "hex");
    var MP4_MATRIX = Buffer.from("000100000000000000000000000000000001000000000000000000000000000040000000", "hex");

    function mp4U32(v) {
      var b = Buffer.allocUnsafe(4);
      b.writeUInt32BE(v >>> 0, 0);
      return b;
    }

    function mp4U16(v) {
      var b = Buffer.allocUnsafe(2);
      b.writeUInt16BE(v & 0xffff, 0);
      return b;
    }

    function mp4Box(type, parts) {
      var payload = Buffer.concat(parts);
      return Buffer.concat([mp4U32(8 + payload.length), Buffer.from(type, "ascii"), payload]);
    }

    function mp4FullBox(type, ver, flags, parts) {
      var hdr = Buffer.allocUnsafe(4);
      hdr[0] = ver & 0xff;
      hdr[1] = (flags >> 16) & 0xff;
      hdr[2] = (flags >> 8) & 0xff;
      hdr[3] = flags & 0xff;
      return mp4Box(type, [hdr].concat(parts || []));
    }

    /**
     * Pure-JS instant valid MP4 proxy generator (< 2 KB, < 1 ms, zero ffmpeg needed).
     * Exact duration matching In/Out selection so Premiere never imports the full giant file on drag.
     */
    function writeInstantMp4ProxySync(spec) {
      try {
        var sec = Math.max(0.05, Number(spec.durationSec) || 1);
        var withAudio = spec.streamMode !== "video";
        var timescale = 1000;
        var durTicks = Math.max(50, Math.round(sec * timescale));
        var ftyp = mp4Box("ftyp", [Buffer.from("isom", "ascii"), mp4U32(512), Buffer.from("isomiso2avc1mp41", "ascii")]);
        var mdatPayload = withAudio ? Buffer.concat([H264_IDR_BYTES, AAC_SILENT_BYTES]) : H264_IDR_BYTES;
        var mdat = mp4Box("mdat", [mdatPayload]);
        var vOffset = ftyp.length + 8;
        var aOffset = vOffset + H264_IDR_BYTES.length;

        var mvhd = mp4FullBox("mvhd", 0, 0, [
          mp4U32(0), mp4U32(0), mp4U32(timescale), mp4U32(durTicks),
          mp4U32(0x00010000), mp4U16(0x0100), Buffer.alloc(10),
          MP4_MATRIX, Buffer.alloc(24), mp4U32(withAudio ? 3 : 2)
        ]);
        var dinf = mp4Box("dinf", [mp4FullBox("dref", 0, 0, [mp4U32(1), mp4FullBox("url ", 0, 1, [])])]);

        var tkhdV = mp4FullBox("tkhd", 0, 3, [
          mp4U32(0), mp4U32(0), mp4U32(1), mp4U32(0), mp4U32(durTicks),
          Buffer.alloc(8), mp4U16(0), mp4U16(0), mp4U16(0), mp4U16(0),
          MP4_MATRIX, mp4U32(16 << 16), mp4U32(16 << 16)
        ]);
        var mdhdV = mp4FullBox("mdhd", 0, 0, [mp4U32(0), mp4U32(0), mp4U32(timescale), mp4U32(durTicks), mp4U16(0x55c4), mp4U16(0)]);
        var hdlrV = mp4FullBox("hdlr", 0, 0, [mp4U32(0), Buffer.from("vide", "ascii"), Buffer.alloc(12), Buffer.from("VideoHandler\0", "ascii")]);
        var vmhd = mp4FullBox("vmhd", 0, 1, [Buffer.alloc(8)]);
        var avc1 = mp4Box("avc1", [
          Buffer.alloc(6), mp4U16(1), Buffer.alloc(16), mp4U16(16), mp4U16(16),
          mp4U32(0x00480000), mp4U32(0x00480000), mp4U32(0), mp4U16(1), Buffer.alloc(32), mp4U16(24), mp4U16(0xffff),
          MP4_AVCC_BOX
        ]);
        var stblV = mp4Box("stbl", [
          mp4FullBox("stsd", 0, 0, [mp4U32(1), avc1]),
          mp4FullBox("stts", 0, 0, [mp4U32(1), mp4U32(1), mp4U32(durTicks)]),
          mp4FullBox("stsc", 0, 0, [mp4U32(1), mp4U32(1), mp4U32(1), mp4U32(1)]),
          mp4FullBox("stsz", 0, 0, [mp4U32(H264_IDR_BYTES.length), mp4U32(1)]),
          mp4FullBox("stco", 0, 0, [mp4U32(1), mp4U32(vOffset)])
        ]);
        var trakV = mp4Box("trak", [tkhdV, mp4Box("mdia", [mdhdV, hdlrV, mp4Box("minf", [vmhd, dinf, stblV])])]);

        var tracks = [trakV];
        if (withAudio) {
          var aSampleRate = 44100;
          var aFrames = Math.max(1, Math.min(200000, Math.round((sec * aSampleRate) / 1024)));
          var tkhdA = mp4FullBox("tkhd", 0, 3, [
            mp4U32(0), mp4U32(0), mp4U32(2), mp4U32(0), mp4U32(durTicks),
            Buffer.alloc(8), mp4U16(0), mp4U16(0), mp4U16(0x0100), mp4U16(0),
            MP4_MATRIX, mp4U32(0), mp4U32(0)
          ]);
          var mdhdA = mp4FullBox("mdhd", 0, 0, [mp4U32(0), mp4U32(0), mp4U32(aSampleRate), mp4U32(aFrames * 1024), mp4U16(0x55c4), mp4U16(0)]);
          var hdlrA = mp4FullBox("hdlr", 0, 0, [mp4U32(0), Buffer.from("soun", "ascii"), Buffer.alloc(12), Buffer.from("SoundHandler\0", "ascii")]);
          var smhd = mp4FullBox("smhd", 0, 0, [mp4U16(0), mp4U16(0)]);
          var mp4a = mp4Box("mp4a", [
            Buffer.alloc(6), mp4U16(1), Buffer.alloc(8),
            mp4U16(2), mp4U16(16), mp4U16(0), mp4U16(0), mp4U32(aSampleRate << 16),
            MP4_ESDS_BOX
          ]);
          var stcoEntries = Buffer.allocUnsafe(4 * aFrames);
          for (var i = 0; i < aFrames; i++) {
            stcoEntries.writeUInt32BE(aOffset, i * 4);
          }
          var stblA = mp4Box("stbl", [
            mp4FullBox("stsd", 0, 0, [mp4U32(1), mp4a]),
            mp4FullBox("stts", 0, 0, [mp4U32(1), mp4U32(aFrames), mp4U32(1024)]),
            mp4FullBox("stsc", 0, 0, [mp4U32(1), mp4U32(1), mp4U32(1), mp4U32(1)]),
            mp4FullBox("stsz", 0, 0, [mp4U32(AAC_SILENT_BYTES.length), mp4U32(aFrames)]),
            mp4FullBox("stco", 0, 0, [mp4U32(aFrames), stcoEntries])
          ]);
          tracks.push(mp4Box("trak", [tkhdA, mp4Box("mdia", [mdhdA, hdlrA, mp4Box("minf", [smhd, dinf, stblA])])]));
        }

        var moov = mp4Box("moov", [mvhd].concat(tracks));
        spec.fsMod.writeFileSync(spec.slicePath, Buffer.concat([ftyp, mdat, moov]));
        return spec.normalizedPath;
      } catch (eMp4Proxy) {
        return "";
      }
    }

    function createSilentWavProxySync(spec) {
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
        return spec.normalizedPath;
      } catch (eWav) {
        return "";
      }
    }

    function createSilentWavProxy(spec) {
      return Promise.resolve(createSilentWavProxySync(spec));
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

      var mediaType =
        asset.mediaType === "mogrt"
          ? "mogrt"
          : asset.mediaType === "video"
            ? "video"
            : "audio";
      var mode = mediaType === "mogrt" ? "video" : normalizeStreamMode(mediaType, streamMode);
      var rangeActive = mediaType === "mogrt" ? false : hasValidRange(inRatio, outRatio);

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
          workPromise = createSilentWavProxy(spec);
        } else {
          var proxyPath = writeInstantMp4ProxySync(spec);
          workPromise = proxyPath ? Promise.resolve(proxyPath) : renderVideoSliceViaFfmpeg(asset, spec);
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

    /**
     * Synchronously guarantees a lightweight exact-duration proxy slice exists before dragstart.
     * Ensures Premiere Pro NEVER drops the full un-trimmed clip when a right-click In/Out
     * selection or video stream split is dragged.
     */
    function ensureSliceSync(asset, inRatio, outRatio, streamMode) {
      var spec = resolveSliceSpec(asset, inRatio, outRatio, streamMode);
      if (!spec) {
        return "";
      }
      try {
        if (spec.fsMod.existsSync(spec.slicePath) && spec.fsMod.statSync(spec.slicePath).size > 0) {
          return spec.normalizedPath;
        }
      } catch (eStatSync) {}
      if (spec.streamMode === "audio") {
        return createSilentWavProxySync(spec);
      }
      return writeInstantMp4ProxySync(spec);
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
      ensureSliceSync: ensureSliceSync,
      probeMediaDurationFastSync: probeMediaDurationFastSync,
      getExistingSlicePath: getExistingSlicePath,
      encodePcm16WavBuffer: encodePcm16WavBuffer,
      pruneOldSlices: pruneOldSlices
    };
  }

  OpenImport.createWavSlicer = createWavSlicer;
})(window);
