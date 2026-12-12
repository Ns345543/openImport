(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Config = OpenImport.Config || {};
  var Env = OpenImport.Env;
  var Paths = OpenImport.Paths;

  var DB_NAME = "OpenImport_MogrtThumbnails_v2";
  var DB_STORE = "thumbs";

  /**
   * Asynchronous MOGRT (.mogrt) ZIP thumbnail, preview video (thumb.mp4), & metadata extractor.
   * Reads only the ZIP Central Directory tail and extracts embedded image/video preview entries
   * cleanly without loading large .mogrt archives into memory.
   */
  function createMogrtPreview(options) {
    var opts = options || {};
    var store = opts.store || null;
    var onThumbnail = typeof opts.onThumbnail === "function" ? opts.onThumbnail : function () {};

    var maxCache = (Config.ui && Config.ui.imageThumbnailMaxCache) || 260;
    var lruCache = new Map();
    var pendingIds = Object.create(null);
    var inFlightVideos = new Map();
    var failedKeys = Object.create(null);
    var queue = [];
    var activeWorkers = 0;
    var maxConcurrentWorkers = 4;
    var pauseReasons = Object.create(null);
    var resumeTimer = null;
    var dbPromise = null;
    var disposed = false;

    function isPaused() {
      // Only pause background MOGRT extraction during active fast scroll (never block on hover)
      return Boolean(pauseReasons.scroll);
    }

    function setBackgroundPaused(reason, paused) {
      if (!reason) {
        return;
      }
      if (paused) {
        pauseReasons[reason] = true;
        if (resumeTimer) {
          clearTimeout(resumeTimer);
          resumeTimer = null;
        }
      } else {
        delete pauseReasons[reason];
        if (!isPaused() && queue.length > 0 && !resumeTimer) {
          resumeTimer = setTimeout(function () {
            resumeTimer = null;
            pumpQueue();
          }, 40);
        }
      }
    }

    function buildCacheKey(asset) {
      if (!asset || !asset.pathKey) {
        return "";
      }
      return asset.pathKey + "|" + (asset.sizeBytes || 0) + "|" + (asset.modifiedMs || 0);
    }

    function getLru(key) {
      if (!key || !lruCache.has(key)) {
        return null;
      }
      var val = lruCache.get(key);
      lruCache.delete(key);
      lruCache.set(key, val);
      return val;
    }

    function setLru(key, val) {
      if (!key || !val) {
        return;
      }
      if (lruCache.has(key)) {
        lruCache.delete(key);
      }
      lruCache.set(key, val);
      while (lruCache.size > maxCache) {
        var firstKey = lruCache.keys().next().value;
        lruCache.delete(firstKey);
      }
    }

    function getCacheDir() {
      var dataDir = Env && typeof Env.getUserDataDir === "function" ? Env.getUserDataDir() : "";
      var fsMod = Env && typeof Env.getNodeModule === "function" ? Env.getNodeModule("fs") : null;
      var pathMod = Env && typeof Env.getNodeModule === "function" ? Env.getNodeModule("path") : null;
      if (!dataDir || !fsMod || !pathMod) {
        return "";
      }
      var dir = pathMod.join(dataDir, "mogrt-cache");
      try {
        if (!fsMod.existsSync(dir)) {
          fsMod.mkdirSync(dir, { recursive: true });
        }
        return dir;
      } catch (eDir) {
        return "";
      }
    }

    function getMp4CachePath(asset, extHint) {
      var cacheDir = getCacheDir();
      var pathMod = Env && typeof Env.getNodeModule === "function" ? Env.getNodeModule("path") : null;
      if (!cacheDir || !pathMod || !asset) {
        return "";
      }
      var hash = Paths && typeof Paths.hashString === "function"
        ? Paths.hashString(asset.pathKey || asset.id || asset.name || "")
        : String(asset.id || "mgt");
      var stamp = (asset.sizeBytes || 0) + "_" + (asset.modifiedMs || 0);
      var ext = extHint && extHint.charAt(0) === "." ? extHint : ".mp4";
      return pathMod.join(cacheDir, hash + "_" + stamp + ext);
    }

    function openDb() {
      if (dbPromise) {
        return dbPromise;
      }
      if (!global.indexedDB) {
        return Promise.resolve(null);
      }
      dbPromise = new Promise(function (resolve) {
        try {
          var req = global.indexedDB.open(DB_NAME, 1);
          req.onupgradeneeded = function (ev) {
            var db = ev.target.result;
            if (!db.objectStoreNames.contains(DB_STORE)) {
              db.createObjectStore(DB_STORE, { keyPath: "key" });
            }
          };
          req.onsuccess = function (ev) {
            resolve(ev.target.result);
          };
          req.onerror = function () {
            resolve(null);
          };
        } catch (eDb) {
          resolve(null);
        }
      });
      return dbPromise;
    }

    function readIdb(key) {
      if (!key) {
        return Promise.resolve(null);
      }
      return openDb().then(function (db) {
        if (!db) {
          return null;
        }
        return new Promise(function (resolve) {
          try {
            var tx = db.transaction(DB_STORE, "readonly");
            var req = tx.objectStore(DB_STORE).get(key);
            req.onsuccess = function () {
              resolve(req.result || null);
            };
            req.onerror = function () {
              resolve(null);
            };
          } catch (eRead) {
            resolve(null);
          }
        });
      });
    }

    function writeIdb(key, payload) {
      if (!key || !payload) {
        return Promise.resolve();
      }
      return openDb().then(function (db) {
        if (!db) {
          return;
        }
        return new Promise(function (resolve) {
          try {
            var tx = db.transaction(DB_STORE, "readwrite");
            tx.objectStore(DB_STORE).put({
              key: key,
              dataUrl: payload.thumbnailUrl || "",
              previewUrl: payload.previewUrl || "",
              durationSec: payload.durationSec || null,
              savedAt: Date.now()
            });
            tx.oncomplete = function () { resolve(); };
            tx.onerror = function () { resolve(); };
          } catch (eWrite) {
            resolve();
          }
        });
      });
    }

    function getCachedThumbnailUrl(asset) {
      if (!asset) {
        return "";
      }
      if (asset.thumbnailUrl) {
        return asset.thumbnailUrl;
      }
      var hit = getLru(buildCacheKey(asset));
      return hit && hit.thumbnailUrl ? hit.thumbnailUrl : "";
    }

    function getCachedVideoUrl(asset) {
      if (!asset) {
        return "";
      }
      if (asset.previewUrl) {
        return asset.previewUrl;
      }
      var hit = getLru(buildCacheKey(asset));
      return hit && hit.previewUrl ? hit.previewUrl : "";
    }

    function fsReadRange(fsMod, fd, pos, length) {
      return new Promise(function (resolve, reject) {
        var buf = Buffer.alloc(length);
        fsMod.read(fd, buf, 0, length, pos, function (err, bytesRead) {
          if (err) {
            reject(err);
            return;
          }
          resolve(bytesRead < length ? buf.slice(0, bytesRead) : buf);
        });
      });
    }

    function readZipEntryBytes(fsMod, fd, fileSize, entry, zlibMod) {
      if (!entry || entry.localOffset + 30 > fileSize) {
        return Promise.resolve(null);
      }
      return fsReadRange(fsMod, fd, entry.localOffset, 30).then(function (lh) {
        if (
          lh.length < 30 ||
          lh[0] !== 0x50 ||
          lh[1] !== 0x4b ||
          lh[2] !== 0x03 ||
          lh[3] !== 0x04
        ) {
          return null;
        }
        var lhNameLen = lh.readUInt16LE(26);
        var lhExtraLen = lh.readUInt16LE(28);
        var dataOffset = entry.localOffset + 30 + lhNameLen + lhExtraLen;
        if (dataOffset + entry.compSize > fileSize) {
          return null;
        }
        return fsReadRange(fsMod, fd, dataOffset, entry.compSize).then(function (rawBytes) {
          if (entry.method === 0) {
            return rawBytes;
          }
          return new Promise(function (resInflate) {
            zlibMod.inflateRaw(rawBytes, function (errInf, outBuf) {
              if (errInf || !outBuf) {
                resInflate(null);
              } else {
                resInflate(outBuf);
              }
            });
          });
        });
      }).catch(function () {
        return null;
      });
    }

    function parseZipEntriesFromArchive(filePath, wantOptions) {
      var optsWant = wantOptions || { image: true, video: true, definition: true };
      var fsMod = Env.getNodeModule("fs");
      var zlibMod = Env.getNodeModule("zlib");
      if (!fsMod || !zlibMod || typeof fsMod.open !== "function") {
        return Promise.resolve(null);
      }
      var nativePath = Paths.toOsNativePath(filePath);
      return new Promise(function (resolve) {
        fsMod.open(nativePath, "r", function (errOpen, fd) {
          if (errOpen || typeof fd !== "number") {
            resolve(null);
            return;
          }
          function closeAndResolve(val) {
            try {
              fsMod.close(fd, function () {});
            } catch (eClose) {}
            resolve(val);
          }
          fsMod.fstat(fd, function (errStat, st) {
            if (errStat || !st || st.size < 22) {
              closeAndResolve(null);
              return;
            }
            var tailSize = Math.min(st.size, 65558);
            var tailStart = st.size - tailSize;
            fsReadRange(fsMod, fd, tailStart, tailSize).then(function (tailBuf) {
              var eocdOffset = -1;
              for (var i = tailBuf.length - 22; i >= 0; i--) {
                if (
                  tailBuf[i] === 0x50 &&
                  tailBuf[i + 1] === 0x4b &&
                  tailBuf[i + 2] === 0x05 &&
                  tailBuf[i + 3] === 0x06
                ) {
                  var commentLen = tailBuf.readUInt16LE(i + 20);
                  if (i + 22 + commentLen <= tailBuf.length) {
                    eocdOffset = i;
                    break;
                  }
                }
              }
              if (eocdOffset < 0) {
                closeAndResolve(null);
                return;
              }
              var cdSize = tailBuf.readUInt32LE(eocdOffset + 12);
              var cdOffset = tailBuf.readUInt32LE(eocdOffset + 16);
              if (!cdSize || cdOffset + cdSize > st.size || cdSize > 4 * 1024 * 1024) {
                closeAndResolve(null);
                return;
              }
              fsReadRange(fsMod, fd, cdOffset, cdSize).then(function (cdBuf) {
                var pos = 0;
                var bestImage = null;
                var bestImgScore = -1;
                var bestVideo = null;
                var bestVidScore = -1;
                var defEntry = null;

                while (pos + 46 <= cdBuf.length) {
                  if (
                    cdBuf[pos] !== 0x50 ||
                    cdBuf[pos + 1] !== 0x4b ||
                    cdBuf[pos + 2] !== 0x01 ||
                    cdBuf[pos + 3] !== 0x02
                  ) {
                    break;
                  }
                  var method = cdBuf.readUInt16LE(pos + 10);
                  var compSize = cdBuf.readUInt32LE(pos + 20);
                  var nameLen = cdBuf.readUInt16LE(pos + 28);
                  var extraLen = cdBuf.readUInt16LE(pos + 30);
                  var commentEntryLen = cdBuf.readUInt16LE(pos + 32);
                  var localOffset = cdBuf.readUInt32LE(pos + 42);
                  var entryName = cdBuf.toString("utf8", pos + 46, pos + 46 + nameLen);
                  pos += 46 + nameLen + extraLen + commentEntryLen;

                  if ((method !== 0 && method !== 8) || compSize <= 0 || compSize > 64 * 1024 * 1024) {
                    continue;
                  }
                  var low = entryName.toLowerCase().replace(/\\/g, "/");
                  var base = low.slice(low.lastIndexOf("/") + 1);
                  if (low.indexOf("__macosx") !== -1) {
                    continue;
                  }

                  if (optsWant.image && compSize <= 10 * 1024 * 1024) {
                    var iScore = -1;
                    if (low === "thumb.png" || base === "thumb.png") iScore = 100;
                    else if (base === "thumbnail.png" || low === "thumb.jpg") iScore = 90;
                    else if (base === "thumbnail.jpg" || base === "preview.png" || base === "preview.jpg") iScore = 80;
                    else if (/\.(png|jpe?g|webp|gif|bmp)$/i.test(base)) iScore = 40;
                    if (iScore > bestImgScore) {
                      bestImgScore = iScore;
                      bestImage = { name: base, method: method, compSize: compSize, localOffset: localOffset };
                    }
                  }

                  if (optsWant.video && compSize <= 50 * 1024 * 1024) {
                    var vScore = -1;
                    if (low === "thumb.mp4" || base === "thumb.mp4") vScore = 100;
                    else if (base === "thumbnail.mp4" || base === "preview.mp4") vScore = 90;
                    else if (/\.(mp4|mov|webm|m4v)$/i.test(base)) vScore = 40;
                    if (vScore > bestVidScore) {
                      bestVidScore = vScore;
                      bestVideo = { name: base, method: method, compSize: compSize, localOffset: localOffset };
                    }
                  }

                  if (optsWant.definition && (low === "definition.json" || base === "definition.json") && compSize <= 512 * 1024) {
                    defEntry = { name: base, method: method, compSize: compSize, localOffset: localOffset };
                  }
                }

                var jobs = [];
                jobs.push(bestImage ? readZipEntryBytes(fsMod, fd, st.size, bestImage, zlibMod) : Promise.resolve(null));
                jobs.push(bestVideo ? readZipEntryBytes(fsMod, fd, st.size, bestVideo, zlibMod) : Promise.resolve(null));
                jobs.push(defEntry ? readZipEntryBytes(fsMod, fd, st.size, defEntry, zlibMod) : Promise.resolve(null));

                Promise.all(jobs).then(function (results) {
                  closeAndResolve({
                    imageEntry: bestImage,
                    imageBytes: results[0],
                    videoEntry: bestVideo,
                    videoBytes: results[1],
                    definitionBytes: results[2]
                  });
                }).catch(function () {
                  closeAndResolve(null);
                });
              }).catch(function () { closeAndResolve(null); });
            }).catch(function () { closeAndResolve(null); });
          });
        });
      });
    }

    function capturePosterFromVideoUrl(videoUrl) {
      if (!videoUrl || !global.document || typeof global.document.createElement !== "function") {
        return Promise.resolve({ dataUrl: "", durationSec: null });
      }
      return new Promise(function (resolve) {
        var v = global.document.createElement("video");
        v.muted = true;
        v.defaultMuted = true;
        v.playsInline = true;
        v.preload = "auto";
        var settled = false;
        var timer = setTimeout(done, 2500);
        function done(res) {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          try {
            v.removeAttribute("src");
            v.load();
          } catch (eClean) {}
          resolve(res || { dataUrl: "", durationSec: null });
        }
        v.addEventListener("loadedmetadata", function () {
          var dur = Number(v.duration);
          if (isFinite(dur) && dur > 0.3) {
            try { v.currentTime = Math.min(0.25, dur * 0.15); return; } catch (eS) {}
          }
        });
        function tryCapture() {
          if (settled || v.readyState < 2 || !v.videoWidth || !v.videoHeight) {
            return;
          }
          try {
            var c = global.document.createElement("canvas");
            var maxW = 240;
            var maxH = 135;
            var s = Math.min(1, maxW / v.videoWidth, maxH / v.videoHeight);
            c.width = Math.max(16, Math.round(v.videoWidth * s));
            c.height = Math.max(16, Math.round(v.videoHeight * s));
            var ctx = c.getContext("2d");
            if (ctx) {
              ctx.drawImage(v, 0, 0, c.width, c.height);
              var url = c.toDataURL("image/jpeg", 0.78);
              var d = isFinite(Number(v.duration)) && Number(v.duration) > 0 ? Number(Number(v.duration).toFixed(3)) : null;
              done({ dataUrl: url && url !== "data:," ? url : "", durationSec: d });
              return;
            }
          } catch (eCap) {}
          done();
        }
        v.addEventListener("seeked", tryCapture);
        v.addEventListener("loadeddata", tryCapture);
        v.addEventListener("error", function () { done(); });
        v.src = videoUrl;
      });
    }

    function applyPatch(asset, patch) {
      if (!asset || !patch) {
        return;
      }
      var clean = {};
      if (patch.thumbnailUrl) clean.thumbnailUrl = patch.thumbnailUrl;
      if (patch.previewUrl) clean.previewUrl = patch.previewUrl;
      if (typeof patch.durationSec === "number" && isFinite(patch.durationSec) && patch.durationSec > 0 && !asset.durationSec) {
        clean.durationSec = patch.durationSec;
      }
      if (!Object.keys(clean).length) {
        return;
      }
      if (store && typeof store.updateAssetMetadata === "function") {
        store.updateAssetMetadata(asset.id, clean);
      } else {
        Object.assign(asset, clean);
        onThumbnail(asset);
      }
    }

    function writeVideoCacheBytes(asset, entry, videoBytes) {
      var fsMod = Env && typeof Env.getNodeModule === "function" ? Env.getNodeModule("fs") : null;
      if (!fsMod || !entry || !videoBytes || !videoBytes.length) {
        return "";
      }
      var dotIdx = entry.name ? entry.name.lastIndexOf(".") : -1;
      var extHint = dotIdx >= 0 ? entry.name.slice(dotIdx).toLowerCase() : ".mp4";
      var outPath = getMp4CachePath(asset, extHint);
      if (!outPath) {
        return "";
      }
      try {
        if (!fsMod.existsSync(outPath) || fsMod.statSync(outPath).size !== videoBytes.length) {
          fsMod.writeFileSync(outPath, videoBytes);
        }
        return Paths.toFileUrl(outPath);
      } catch (eWr) {
        return "";
      }
    }

    function extractForAsset(asset, wantVideoToo) {
      var cacheKey = buildCacheKey(asset);
      if (!cacheKey || disposed) {
        return Promise.resolve({ thumbnailUrl: "", previewUrl: "" });
      }
      var mem = getLru(cacheKey);
      if (mem && mem.thumbnailUrl && (!wantVideoToo || mem.previewUrl !== undefined)) {
        applyPatch(asset, mem);
        return Promise.resolve(mem);
      }

      return parseZipEntriesFromArchive(asset.path, {
        image: true,
        video: true,
        definition: true
      }).then(function (parsed) {
        if (!parsed) {
          failedKeys[cacheKey] = true;
          return { thumbnailUrl: "", previewUrl: "" };
        }

        var thumbUrl = "";
        if (parsed.imageEntry && parsed.imageBytes && parsed.imageBytes.length) {
          var mime = /\.jpe?g$/i.test(parsed.imageEntry.name)
            ? "image/jpeg"
            : /\.webp$/i.test(parsed.imageEntry.name)
              ? "image/webp"
              : "image/png";
          thumbUrl = "data:" + mime + ";base64," + parsed.imageBytes.toString("base64");
        }

        var previewUrl = writeVideoCacheBytes(asset, parsed.videoEntry, parsed.videoBytes);
        var durationSec = null;
        if (parsed.definitionBytes && parsed.definitionBytes.length) {
          try {
            var defJson = JSON.parse(parsed.definitionBytes.toString("utf8"));
            var rawDur = Number(defJson && (defJson.duration || defJson.aeDuration || defJson.capsuleDuration));
            if (isFinite(rawDur) && rawDur > 0 && rawDur < 3600) {
              durationSec = Number(rawDur.toFixed(3));
            }
          } catch (eDef) {}
        }

        var finishWithEntry = function (finalThumbUrl, finalDur) {
          var resultEntry = {
            thumbnailUrl: finalThumbUrl || "",
            previewUrl: previewUrl || "",
            durationSec: finalDur || durationSec || null
          };
          if (!resultEntry.thumbnailUrl && !resultEntry.previewUrl) {
            failedKeys[cacheKey] = true;
          } else {
            setLru(cacheKey, resultEntry);
            applyPatch(asset, resultEntry);
            writeIdb(cacheKey, resultEntry);
          }
          return resultEntry;
        };

        if (!thumbUrl && previewUrl) {
          return capturePosterFromVideoUrl(previewUrl).then(function (cap) {
            return finishWithEntry(cap && cap.dataUrl ? cap.dataUrl : "", cap && cap.durationSec);
          });
        }
        return finishWithEntry(thumbUrl, durationSec);
      });
    }

    function ensurePreviewVideo(asset) {
      if (disposed || !asset || asset.status === "missing" || asset.mediaType !== "mogrt") {
        return Promise.resolve("");
      }
      var existing = getCachedVideoUrl(asset);
      if (existing) {
        return Promise.resolve(existing);
      }
      var cacheKey = buildCacheKey(asset);
      if (inFlightVideos.has(cacheKey)) {
        return inFlightVideos.get(cacheKey);
      }
      var p = readIdb(cacheKey).then(function (rec) {
        var fsMod = Env && typeof Env.getNodeModule === "function" ? Env.getNodeModule("fs") : null;
        if (rec && rec.previewUrl) {
          // Verify cached mp4 still exists on disk
          var rawLocal = rec.previewUrl.replace(/^file:\/\//i, "").replace(/^\/([A-Za-z]:)/, "$1");
          var decoded = rawLocal;
          try { decoded = decodeURI(rawLocal); } catch (eDec) {}
          if (!fsMod || fsMod.existsSync(Paths.toOsNativePath(decoded))) {
            var hit = { thumbnailUrl: rec.dataUrl || "", previewUrl: rec.previewUrl, durationSec: rec.durationSec || null };
            setLru(cacheKey, hit);
            applyPatch(asset, hit);
            return rec.previewUrl;
          }
        }
        return extractForAsset(asset, true).then(function (res) {
          return (res && res.previewUrl) || "";
        });
      }).finally(function () {
        inFlightVideos.delete(cacheKey);
      });
      inFlightVideos.set(cacheKey, p);
      return p;
    }

    function pumpQueue() {
      if (disposed || isPaused() || activeWorkers >= maxConcurrentWorkers || queue.length === 0) {
        return;
      }
      while (!disposed && !isPaused() && activeWorkers < maxConcurrentWorkers && queue.length > 0) {
        var assetId = queue.pop();
        delete pendingIds[assetId];
        var asset = store && typeof store.getAsset === "function" ? store.getAsset(assetId) : null;
        if (!asset || asset.status === "missing" || asset.mediaType !== "mogrt") {
          continue;
        }
        var cacheKey = buildCacheKey(asset);
        if ((asset.thumbnailUrl && asset.previewUrl) || failedKeys[cacheKey]) {
          continue;
        }
        activeWorkers++;
        extractForAsset(asset, true).finally(function () {
          activeWorkers--;
          if (queue.length > 0 && !isPaused() && !disposed) {
            pumpQueue();
          }
        });
      }
    }

    function enqueueThumbnail(asset) {
      if (disposed || !asset || asset.status === "missing" || asset.mediaType !== "mogrt") {
        return;
      }
      if (asset.thumbnailUrl && asset.previewUrl) {
        return;
      }
      var cacheKey = buildCacheKey(asset);
      if (!cacheKey || failedKeys[cacheKey]) {
        return;
      }
      var mem = getLru(cacheKey);
      if (mem && mem.thumbnailUrl && mem.previewUrl) {
        applyPatch(asset, mem);
        return;
      }
      if (pendingIds[asset.id]) {
        return;
      }
      pendingIds[asset.id] = true;
      readIdb(cacheKey).then(function (rec) {
        if (disposed) {
          delete pendingIds[asset.id];
          return;
        }
        var latest = store && typeof store.getAsset === "function" ? store.getAsset(asset.id) : asset;
        if (!latest || latest.status === "missing") {
          delete pendingIds[asset.id];
          return;
        }
        if (rec && rec.dataUrl) {
          var hit = {
            thumbnailUrl: rec.dataUrl,
            previewUrl: rec.previewUrl || "",
            durationSec: rec.durationSec || null
          };
          var fsMod = Env && typeof Env.getNodeModule === "function" ? Env.getNodeModule("fs") : null;
          var videoValid = true;
          if (hit.previewUrl && fsMod) {
            try {
              var decoded = decodeURI(hit.previewUrl.replace(/^file:\/\//i, "").replace(/^\/([A-Za-z]:)/, "$1"));
              videoValid = fsMod.existsSync(Paths.toOsNativePath(decoded));
            } catch (eChk) {
              videoValid = false;
            }
          }
          if (videoValid) {
            delete pendingIds[asset.id];
            setLru(cacheKey, hit);
            applyPatch(latest, hit);
            return;
          }
        }
        if (queue.length >= 160) {
          var dropped = queue.shift();
          if (dropped) {
            delete pendingIds[dropped];
          }
        }
        queue.push(asset.id);
        if (!isPaused()) {
          pumpQueue();
        }
      });
    }

    function dispose() {
      disposed = true;
      queue = [];
      pendingIds = Object.create(null);
      inFlightVideos.clear();
      if (resumeTimer) {
        clearTimeout(resumeTimer);
        resumeTimer = null;
      }
    }

    return {
      enqueueThumbnail: enqueueThumbnail,
      getCachedThumbnailUrl: getCachedThumbnailUrl,
      getCachedVideoUrl: getCachedVideoUrl,
      ensurePreviewVideo: ensurePreviewVideo,
      setBackgroundPaused: setBackgroundPaused,
      dispose: dispose
    };
  }

  OpenImport.createMogrtPreview = createMogrtPreview;
})(window);
