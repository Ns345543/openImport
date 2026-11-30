/**
 * openImport Premiere Pro ExtendScript Host Bridge (ES3-compatible)
 * Handles project bin management, importing SFX files, optional In/Out trimming,
 * and placing audio clips onto the first non-overlapping (empty) audio track.
 */
(function () {
    var DEFAULT_BIN_NAME = "openImport SFX";
    var OVERLAP_EPSILON_SEC = 0.002;
    var FALLBACK_DURATION_SEC = 2.0;

    function jsonEscape(value) {
        return String(value === undefined || value === null ? "" : value)
            .replace(/\\/g, "\\\\")
            .replace(/"/g, "\\\"")
            .replace(/\r/g, "\\r")
            .replace(/\n/g, "\\n")
            .replace(/\t/g, "\\t");
    }

    function jsonString(value) {
        return "\"" + jsonEscape(value) + "\"";
    }

    function toJson(val) {
        if (val === null || val === undefined) {
            return "null";
        }
        var t = typeof val;
        if (t === "boolean") {
            return val ? "true" : "false";
        }
        if (t === "number") {
            return isFinite(val) ? String(val) : "null";
        }
        if (t === "string") {
            return jsonString(val);
        }
        if (val instanceof Array) {
            var arrParts = [];
            for (var i = 0; i < val.length; i++) {
                arrParts.push(toJson(val[i]));
            }
            return "[" + arrParts.join(",") + "]";
        }
        var objParts = [];
        for (var k in val) {
            if (val.hasOwnProperty(k) && typeof val[k] !== "function") {
                objParts.push(jsonString(k) + ":" + toJson(val[k]));
            }
        }
        return "{" + objParts.join(",") + "}";
    }

    function okResult(data) {
        var payload = { ok: true };
        if (data) {
            for (var k in data) {
                if (data.hasOwnProperty(k)) {
                    payload[k] = data[k];
                }
            }
        }
        return toJson(payload);
    }

    function errResult(code, message, extra) {
        var payload = {
            ok: false,
            code: String(code || "HOST_ERROR"),
            message: String(message || "Premiere Pro operation failed.")
        };
        if (extra) {
            for (var k in extra) {
                if (extra.hasOwnProperty(k)) {
                    payload[k] = extra[k];
                }
            }
        }
        return toJson(payload);
    }

    function normalizePath(pathStr) {
        var normalized = String(pathStr || "").replace(/\\/g, "/");
        if (File.fs === "Windows") {
            normalized = normalized.toLowerCase();
        }
        return normalized;
    }

    function parseOptions(optionsJson) {
        var opts = {
            binName: DEFAULT_BIN_NAME,
            preferTargetedTrack: true,
            createTrackIfOccupied: true,
            inSeconds: null,
            outSeconds: null,
            gainDb: null
        };
        if (!optionsJson) {
            return opts;
        }
        try {
            var parsed = eval("(" + String(optionsJson) + ")");
            if (parsed && typeof parsed === "object") {
                if (parsed.binName) {
                    opts.binName = String(parsed.binName);
                }
                if (typeof parsed.preferTargetedTrack === "boolean") {
                    opts.preferTargetedTrack = parsed.preferTargetedTrack;
                }
                if (typeof parsed.createTrackIfOccupied === "boolean") {
                    opts.createTrackIfOccupied = parsed.createTrackIfOccupied;
                }
                if (typeof parsed.inSeconds === "number" && isFinite(parsed.inSeconds) && parsed.inSeconds >= 0) {
                    opts.inSeconds = parsed.inSeconds;
                }
                if (typeof parsed.outSeconds === "number" && isFinite(parsed.outSeconds) && parsed.outSeconds > 0) {
                    opts.outSeconds = parsed.outSeconds;
                }
                if (typeof parsed.gainDb === "number" && isFinite(parsed.gainDb)) {
                    opts.gainDb = Math.max(-48, Math.min(15, parsed.gainDb));
                }
            }
        } catch (e) {
            // Keep default options when parsing fails
        }
        return opts;
    }

    function dbToPremiereLevel(db) {
        if (db <= -96) {
            return 0;
        }
        return Math.pow(10, (db - 15) / 20);
    }

    function setTrackItemGainDb(clip, gainDb) {
        if (!clip || typeof gainDb !== "number" || !isFinite(gainDb) || gainDb === 0) {
            return false;
        }
        try {
            var comps = clip.components;
            if (!comps) {
                return false;
            }
            var targetVal = dbToPremiereLevel(gainDb);
            for (var c = 0; c < comps.numItems; c++) {
                var comp = comps[c];
                if (comp && (comp.displayName === "Volume" || comp.matchName === "ADBE Volume" || comp.matchName === "AE.ADBE Volume")) {
                    var props = comp.properties;
                    for (var p = 0; p < props.numItems; p++) {
                        var prop = props[p];
                        if (prop && prop.displayName === "Level") {
                            try {
                                prop.setTimeVarying(false);
                            } catch (eTv) {}
                            prop.setValue(targetVal, true);
                            return true;
                        }
                    }
                }
            }
        } catch (eGain) {}
        return false;
    }

    function applyGainOnTrackAtStart(track, startSeconds, targetPath, gainDb) {
        if (!track || typeof gainDb !== "number" || !isFinite(gainDb) || gainDb === 0) {
            return false;
        }
        var normTarget = targetPath ? normalizePath(targetPath) : "";
        try {
            var clips = track.clips;
            if (!clips) {
                return false;
            }
            for (var i = clips.numItems - 1; i >= 0; i--) {
                var clip = clips[i];
                if (!clip) {
                    continue;
                }
                var clipStart = clip.start ? Number(clip.start.seconds) : -9999;
                if (Math.abs(clipStart - startSeconds) > 0.05) {
                    continue;
                }
                if (normTarget && clip.projectItem) {
                    try {
                        var mp = clip.projectItem.getMediaPath();
                        if (mp && normalizePath(mp) !== normTarget) {
                            continue;
                        }
                    } catch (eMp) {}
                }
                return setTrackItemGainDb(clip, gainDb);
            }
        } catch (eTrack) {}
        return false;
    }

    function parseStringArray(jsonStr) {
        if (!jsonStr) {
            return [];
        }
        try {
            var arr = eval("(" + String(jsonStr) + ")");
            return (arr instanceof Array) ? arr : [];
        } catch (e) {
            return [];
        }
    }

    function isBinItem(item) {
        return item && item.type === ProjectItemType.BIN;
    }

    function findOrCreateBin(proj, binName) {
        var root = proj.rootItem;
        for (var i = 0; i < root.children.numItems; i++) {
            var child = root.children[i];
            if (isBinItem(child) && child.name === binName) {
                return child;
            }
        }
        return root.createBin(binName);
    }

    function findItemByMediaPath(container, normalizedTarget) {
        if (!container || !container.children) {
            return null;
        }
        for (var i = 0; i < container.children.numItems; i++) {
            var child = container.children[i];
            if (isBinItem(child)) {
                var nested = findItemByMediaPath(child, normalizedTarget);
                if (nested) {
                    return nested;
                }
            } else {
                try {
                    var mediaPath = child.getMediaPath();
                    if (mediaPath && normalizePath(mediaPath) === normalizedTarget) {
                        return child;
                    }
                } catch (e) {
                    // Some ProjectItem types (e.g. sequences) throw or return empty
                }
            }
        }
        return null;
    }

    function findOrImportAudioItem(proj, filePath, binName) {
        var fileObj = new File(filePath);
        if (!fileObj.exists) {
            return { errorCode: "FILE_NOT_FOUND", errorMessage: "Audio file not found on disk: " + filePath };
        }

        var nativeFsPath = fileObj.fsName;
        var normTarget = normalizePath(nativeFsPath);
        var bin = findOrCreateBin(proj, binName || DEFAULT_BIN_NAME);

        // Reuse existing ProjectItem if already imported in target bin or project root
        var existing = findItemByMediaPath(bin, normTarget) || findItemByMediaPath(proj.rootItem, normTarget);
        if (existing) {
            return { item: existing, reused: true, fsName: nativeFsPath };
        }

        var importedOk = proj.importFiles([nativeFsPath], true, bin, false);
        if (!importedOk) {
            return {
                errorCode: "IMPORT_FAILED",
                errorMessage: "Premiere Pro could not import this audio file: " + fileObj.name
            };
        }

        var imported = findItemByMediaPath(bin, normTarget) || findItemByMediaPath(proj.rootItem, normTarget);
        if (!imported) {
            return {
                errorCode: "IMPORT_NOT_FOUND",
                errorMessage: "File imported, but could not be located in the project bin: " + fileObj.name
            };
        }

        return { item: imported, reused: false, fsName: nativeFsPath };
    }

    function getProjectItemDurationInfo(projectItem) {
        var inSec = 0;
        var outSec = 0;
        try {
            // mediaType 2 = Audio only, fallback to 4 = All
            var inPt = projectItem.getInPoint(2);
            var outPt = projectItem.getOutPoint(2);
            if (!outPt || outPt.seconds <= 0) {
                inPt = projectItem.getInPoint(4);
                outPt = projectItem.getOutPoint(4);
            }
            if (inPt && typeof inPt.seconds === "number") {
                inSec = inPt.seconds;
            }
            if (outPt && typeof outPt.seconds === "number") {
                outSec = outPt.seconds;
            }
        } catch (e) {
            outSec = 0;
        }
        var dur = outSec - inSec;
        if (dur > 0 && isFinite(dur)) {
            return { known: true, duration: dur };
        }
        return { known: false, duration: FALLBACK_DURATION_SEC };
    }

    /**
     * Resets ProjectItem In/Out points first, then applies custom In/Out range
     * (converted to Premiere Time.ticks) when provided.
     */
    function applyProjectItemRange(projectItem, inSeconds, outSeconds) {
        try {
            if (typeof projectItem.clearInPoint === "function") {
                projectItem.clearInPoint();
            }
            if (typeof projectItem.clearOutPoint === "function") {
                projectItem.clearOutPoint();
            }
        } catch (eClear) {}

        var durInfo = getProjectItemDurationInfo(projectItem);
        if (inSeconds === null || outSeconds === null || outSeconds <= inSeconds) {
            return { trimmed: false, durationSeconds: durInfo.duration };
        }

        var clampedIn = Math.max(0, inSeconds);
        var clampedOut = durInfo.known ? Math.min(durInfo.duration, outSeconds) : outSeconds;
        if (clampedOut <= clampedIn) {
            return { trimmed: false, durationSeconds: durInfo.duration };
        }

        try {
            var tIn = new Time();
            tIn.seconds = clampedIn;
            var tOut = new Time();
            tOut.seconds = clampedOut;
            // mediaType 4 = All media types (also covers audio-only items)
            projectItem.setInPoint(tIn.ticks, 4);
            projectItem.setOutPoint(tOut.ticks, 4);
            return { trimmed: true, durationSeconds: clampedOut - clampedIn };
        } catch (eSet) {
            return { trimmed: false, durationSeconds: durInfo.duration };
        }
    }

    function removeTempProjectItem(proj, targetItem) {
        if (!proj || !targetItem) {
            return;
        }
        try {
            var root = proj.rootItem;
            var trashName = "__openImport_trash__";
            var trashBin = null;
            for (var i = 0; i < root.children.numItems; i++) {
                var child = root.children[i];
                if (isBinItem(child) && child.name === trashName) {
                    trashBin = child;
                    break;
                }
            }
            if (!trashBin) {
                trashBin = root.createBin(trashName);
            }
            if (trashBin && typeof targetItem.moveBin === "function") {
                targetItem.moveBin(trashBin);
                if (typeof trashBin.deleteBin === "function") {
                    trashBin.deleteBin();
                }
            }
        } catch (eTrash) {}
    }

    function isTrackFreeInRange(track, startSec, endSec) {
        try {
            if (typeof track.isLocked === "function" && track.isLocked()) {
                return false;
            }
        } catch (eLock) {}

        var clips = track.clips;
        if (!clips) {
            return true;
        }
        for (var i = 0; i < clips.numItems; i++) {
            var clip = clips[i];
            if (!clip || !clip.start || !clip.end) {
                continue;
            }
            var cStart = clip.start.seconds;
            var cEnd = clip.end.seconds;
            if (cStart < (endSec - OVERLAP_EPSILON_SEC) && cEnd > (startSec + OVERLAP_EPSILON_SEC)) {
                return false;
            }
        }
        return true;
    }

    function pickBestEmptyAudioTrack(seq, startSec, endSec, preferTargeted) {
        var tracks = seq.audioTracks;
        var count = tracks.numTracks;
        var firstFreeIndex = -1;

        if (preferTargeted) {
            for (var t = 0; t < count; t++) {
                var candidate = tracks[t];
                try {
                    if (typeof candidate.isTargeted === "function" && candidate.isTargeted()) {
                        if (isTrackFreeInRange(candidate, startSec, endSec)) {
                            return { index: t, track: candidate };
                        }
                    }
                } catch (eTarget) {}
            }
        }

        for (var i = 0; i < count; i++) {
            if (isTrackFreeInRange(tracks[i], startSec, endSec)) {
                firstFreeIndex = i;
                break;
            }
        }

        if (firstFreeIndex >= 0) {
            return { index: firstFreeIndex, track: tracks[firstFreeIndex] };
        }
        return null;
    }

    function appendAudioTrackViaQE(currentAudioTrackCount) {
        try {
            app.enableQE();
            var qeSeq = qe.project.getActiveSequence();
            if (!qeSeq || typeof qeSeq.addTracks !== "function") {
                return false;
            }
            qeSeq.addTracks(0, 0, 1, 1, currentAudioTrackCount);
            return true;
        } catch (e) {
            return false;
        }
    }

    function formatTimecode(seq, timeObj) {
        try {
            var settings = seq.getSettings();
            if (timeObj && typeof timeObj.getFormatted === "function" && settings) {
                return timeObj.getFormatted(settings.videoFrameRate, settings.videoDisplayFormat);
            }
        } catch (e) {}
        if (timeObj && typeof timeObj.seconds === "number") {
            return timeObj.seconds.toFixed(2) + "s";
        }
        return "0.00s";
    }

    $.global.openImportHost = {
        ping: function () {
            try {
                var proj = app.project;
                var hasProject = Boolean(proj);
                var seq = hasProject ? proj.activeSequence : null;
                var playheadSec = 0;
                var timecode = "";
                var audioTrackCount = 0;

                if (seq) {
                    var pos = seq.getPlayerPosition();
                    playheadSec = pos ? pos.seconds : 0;
                    timecode = formatTimecode(seq, pos);
                    audioTrackCount = seq.audioTracks ? seq.audioTracks.numTracks : 0;
                }

                return okResult({
                    appName: "Premiere Pro",
                    appVersion: String(app.version || ""),
                    hasProject: hasProject,
                    projectName: hasProject ? String(proj.name || "") : "",
                    hasActiveSequence: Boolean(seq),
                    sequenceName: seq ? String(seq.name || "") : "",
                    playheadSeconds: playheadSec,
                    playheadTimecode: timecode,
                    audioTrackCount: audioTrackCount
                });
            } catch (e) {
                return errResult("PING_FAILED", "Could not read Premiere Pro status: " + e.toString());
            }
        },

        importAudioFiles: function (pathsJson, optionsJson) {
            var proj = app.project;
            if (!proj) {
                return errResult("NO_PROJECT", "Open a Premiere Pro project before importing into bins.");
            }
            var opts = parseOptions(optionsJson);
            var paths = parseStringArray(pathsJson);
            if (!paths.length) {
                return errResult("EMPTY_PATHS", "No audio file paths were provided.");
            }

            var imported = 0;
            var reused = 0;
            var failed = [];

            for (var i = 0; i < paths.length; i++) {
                var res = findOrImportAudioItem(proj, paths[i], opts.binName);
                if (res.item) {
                    if (res.reused) {
                        reused++;
                    } else {
                        imported++;
                    }
                } else {
                    failed.push({ path: paths[i], message: res.errorMessage });
                }
            }

            return okResult({
                importedCount: imported,
                reusedCount: reused,
                failedCount: failed.length,
                failed: failed
            });
        },

        placeAudioOnEmptyTrack: function (filePath, optionsJson) {
            try {
                var proj = app.project;
                if (!proj) {
                    return errResult("NO_PROJECT", "Open a Premiere Pro project first.");
                }
                var seq = proj.activeSequence;
                if (!seq) {
                    return errResult("NO_SEQUENCE", "Open a timeline sequence in Premiere Pro before placing SFX.");
                }

                var opts = parseOptions(optionsJson);
                var resolved = findOrImportAudioItem(proj, filePath, opts.binName);
                if (!resolved.item) {
                    return errResult(resolved.errorCode, resolved.errorMessage);
                }

                var projectItem = resolved.item;
                var rangeInfo = applyProjectItemRange(projectItem, opts.inSeconds, opts.outSeconds);
                var playheadTime = seq.getPlayerPosition();
                var startSec = playheadTime ? playheadTime.seconds : 0;
                var durSec = rangeInfo.durationSeconds;
                var endSec = startSec + durSec;

                var picked = pickBestEmptyAudioTrack(seq, startSec, endSec, opts.preferTargetedTrack);
                var createdTrack = false;

                if (!picked && opts.createTrackIfOccupied) {
                    var beforeCount = seq.audioTracks.numTracks;
                    if (appendAudioTrackViaQE(beforeCount)) {
                        seq = proj.activeSequence;
                        if (seq && seq.audioTracks.numTracks > beforeCount) {
                            createdTrack = true;
                            var newIndex = seq.audioTracks.numTracks - 1;
                            picked = { index: newIndex, track: seq.audioTracks[newIndex] };
                        }
                    }
                }

                if (!picked) {
                    return errResult(
                        "NO_FREE_TRACK",
                        "All audio tracks are locked or occupied at the playhead. Unlock or add an audio track and try again."
                    );
                }

                var placed = picked.track.overwriteClip(projectItem, playheadTime.ticks);
                if (placed === false) {
                    return errResult(
                        "OVERWRITE_FAILED",
                        "Premiere Pro could not place \"" + projectItem.name + "\" on track A" + (picked.index + 1) + "."
                    );
                }

                if (opts.gainDb !== null && opts.gainDb !== 0) {
                    applyGainOnTrackAtStart(picked.track, startSec, filePath, opts.gainDb);
                }

                var trackName = "A" + (picked.index + 1);
                try {
                    if (picked.track.name) {
                        trackName = String(picked.track.name);
                    }
                } catch (eName) {}

                return okResult({
                    clipName: String(projectItem.name || ""),
                    trackIndex: picked.index,
                    trackNumber: picked.index + 1,
                    trackName: trackName,
                    seconds: startSec,
                    timecode: formatTimecode(seq, playheadTime),
                    durationSeconds: durSec,
                    trimmed: rangeInfo.trimmed,
                    createdTrack: createdTrack,
                    reusedProjectItem: Boolean(resolved.reused)
                });
            } catch (e) {
                return errResult("PLACE_FAILED", "Failed to place SFX on timeline: " + e.toString());
            }
        },

        /**
         * Replaces a dragged temporary trimmed WAV clip on the active sequence
         * with the original full-length ProjectItem trimmed via In/Out points,
         * so timeline edges remain extendable across the entire source audio.
         */
        upgradeDroppedSliceToFullHandles: function (slicePath, originalPath, optionsJson) {
            try {
                var proj = app.project;
                var seq = proj ? proj.activeSequence : null;
                if (!proj || !seq || !seq.audioTracks) {
                    return okResult({ upgraded: false, reason: "NO_SEQUENCE" });
                }

                var normSlice = normalizePath(new File(slicePath).fsName || slicePath);
                var opts = parseOptions(optionsJson);
                var matchedTrack = null;
                var matchedTrackIndex = -1;
                var matchedClip = null;

                for (var t = 0; t < seq.audioTracks.numTracks; t++) {
                    var track = seq.audioTracks[t];
                    var clips = track.clips;
                    if (!clips) {
                        continue;
                    }
                    for (var c = clips.numItems - 1; c >= 0; c--) {
                        var clip = clips[c];
                        if (!clip || !clip.projectItem) {
                            continue;
                        }
                        try {
                            var mp = clip.projectItem.getMediaPath();
                            if (mp && normalizePath(mp) === normSlice) {
                                matchedTrack = track;
                                matchedTrackIndex = t;
                                matchedClip = clip;
                                break;
                            }
                        } catch (ePath) {}
                    }
                    if (matchedClip) {
                        break;
                    }
                }

                if (!matchedClip || !matchedTrack) {
                    return okResult({ upgraded: false, reason: "NOT_FOUND_YET" });
                }

                var droppedStartTime = matchedClip.start;
                var droppedStartTicks = droppedStartTime ? droppedStartTime.ticks : "0";
                var tempSliceItem = matchedClip.projectItem;

                var resolved = findOrImportAudioItem(proj, originalPath, opts.binName);
                if (!resolved.item) {
                    return errResult(resolved.errorCode, resolved.errorMessage);
                }

                var fullItem = resolved.item;
                var rangeInfo = applyProjectItemRange(fullItem, opts.inSeconds, opts.outSeconds);

                matchedClip.remove(false, false);
                var replaced = matchedTrack.overwriteClip(fullItem, droppedStartTicks);
                if (replaced === false) {
                    return errResult("UPGRADE_FAILED", "Could not replace dropped slice with full source handles.");
                }

                if (opts.gainDb !== null && opts.gainDb !== 0) {
                    var dropSec = droppedStartTime ? Number(droppedStartTime.seconds) : 0;
                    applyGainOnTrackAtStart(matchedTrack, dropSec, originalPath, opts.gainDb);
                }

                removeTempProjectItem(proj, tempSliceItem);

                var trackName = "A" + (matchedTrackIndex + 1);
                try {
                    if (matchedTrack.name) {
                        trackName = String(matchedTrack.name);
                    }
                } catch (eName) {}

                return okResult({
                    upgraded: true,
                    clipName: String(fullItem.name || ""),
                    trackName: trackName,
                    timecode: formatTimecode(seq, droppedStartTime),
                    durationSeconds: rangeInfo.durationSeconds
                });
            } catch (e) {
                return errResult("UPGRADE_ERROR", "Failed restoring source handles: " + e.toString());
            }
        },

        applyGainToDroppedClip: function (filePath, optionsJson) {
            try {
                var proj = app.project;
                var seq = proj ? proj.activeSequence : null;
                if (!proj || !seq) {
                    return okResult({ applied: false, reason: "NO_SEQUENCE" });
                }
                var opts = parseOptions(optionsJson);
                if (opts.gainDb === null || opts.gainDb === 0) {
                    return okResult({ applied: false, reason: "ZERO_GAIN" });
                }
                var normTarget = normalizePath(filePath);
                var audioTracks = seq.audioTracks;
                for (var t = audioTracks.numTracks - 1; t >= 0; t--) {
                    var track = audioTracks[t];
                    var clips = track ? track.clips : null;
                    if (!clips) {
                        continue;
                    }
                    for (var c = clips.numItems - 1; c >= 0; c--) {
                        var clip = clips[c];
                        if (!clip || !clip.projectItem) {
                            continue;
                        }
                        try {
                            var mp = clip.projectItem.getMediaPath();
                            if (mp && normalizePath(mp) === normTarget) {
                                var applied = setTrackItemGainDb(clip, opts.gainDb);
                                return okResult({
                                    applied: applied,
                                    gainDb: opts.gainDb,
                                    trackName: track.name ? String(track.name) : "A" + (t + 1)
                                });
                            }
                        } catch (eMp) {}
                    }
                }
                return okResult({ applied: false, reason: "NOT_FOUND_YET" });
            } catch (e) {
                return errResult("GAIN_ERROR", "Failed applying gain to dropped clip: " + e.toString());
            }
        }
    };
})();
