/**
 * openImport Premiere Pro ExtendScript Host Bridge (ES3-compatible)
 * Handles mirrored project bin management, importing audio/video files, optional In/Out trimming,
 * dB gain application, and placing media clips onto the first non-overlapping (empty) track.
 */
(function () {
    var DEFAULT_BIN_NAME = "openImport";
    var OVERLAP_EPSILON_SEC = 0.002;
    var FALLBACK_DURATION_SEC = 2.0;
    var TICKS_PER_SECOND = 254016000000;

    function trimString(value) {
        return String(value === undefined || value === null ? "" : value).replace(/^\s+|\s+$/g, "");
    }

    function isEs3Array(val) {
        if (!val || typeof val !== "object") {
            return false;
        }
        if (val instanceof Array) {
            return true;
        }
        return Object.prototype.toString.call(val) === "[object Array]";
    }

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
        if (isEs3Array(val)) {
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

    function resolveNormalizedPath(filePath) {
        if (!filePath) {
            return "";
        }
        try {
            var resolvedFile = new File(filePath);
            return normalizePath(resolvedFile.fsName || filePath);
        } catch (eFile) {
            return normalizePath(filePath);
        }
    }

    function getTimeTicksKey(timeObj) {
        if (!timeObj) {
            return "0";
        }
        if (timeObj.ticks !== undefined && timeObj.ticks !== null && String(timeObj.ticks) !== "") {
            return String(timeObj.ticks);
        }
        if (typeof timeObj.seconds === "number" && isFinite(timeObj.seconds)) {
            return String(timeObj.seconds);
        }
        return "0";
    }

    function buildClipSnapshotKey(trackKind, trackIndex, clip, normMediaPath) {
        return (
            String(trackKind || "A") +
            "|" +
            String(trackIndex) +
            "|" +
            getTimeTicksKey(clip.start) +
            "|" +
            getTimeTicksKey(clip.end) +
            "|" +
            String(normMediaPath || "")
        );
    }

    function parseOptions(optionsJson) {
        var opts = {
            binName: DEFAULT_BIN_NAME,
            binPath: [],
            mediaType: "",
            streamMode: "both",
            preferTargetedTrack: true,
            createTrackIfOccupied: true,
            inSeconds: null,
            outSeconds: null,
            imageDurationSec: 0,
            assetDurationSec: 0,
            gainDb: null,
            hasBaseline: false,
            knownClipCounts: null
        };
        if (!optionsJson) {
            return opts;
        }
        try {
            var parsed = eval("(" + String(optionsJson) + ")");
            if (parsed && typeof parsed === "object") {
                if (parsed.binName) {
                    var cleanBinName = trimString(parsed.binName);
                    if (cleanBinName) {
                        opts.binName = cleanBinName;
                    }
                }
                if (isEs3Array(parsed.binPath)) {
                    for (var bp = 0; bp < parsed.binPath.length; bp++) {
                        var seg = trimString(parsed.binPath[bp]);
                        if (seg) {
                            opts.binPath.push(seg);
                        }
                    }
                }
                if (
                    parsed.mediaType === "video" ||
                    parsed.mediaType === "audio" ||
                    parsed.mediaType === "image" ||
                    parsed.mediaType === "mogrt"
                ) {
                    opts.mediaType = parsed.mediaType;
                }
                if (parsed.streamMode === "video" || parsed.streamMode === "audio" || parsed.streamMode === "both") {
                    opts.streamMode = parsed.streamMode;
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
                if (
                    typeof parsed.imageDurationSec === "number" &&
                    isFinite(parsed.imageDurationSec) &&
                    parsed.imageDurationSec > 0
                ) {
                    opts.imageDurationSec = parsed.imageDurationSec;
                }
                if (
                    typeof parsed.assetDurationSec === "number" &&
                    isFinite(parsed.assetDurationSec) &&
                    parsed.assetDurationSec > 0
                ) {
                    opts.assetDurationSec = parsed.assetDurationSec;
                }
                if (typeof parsed.gainDb === "number" && isFinite(parsed.gainDb)) {
                    opts.gainDb = Math.max(-48, Math.min(15, parsed.gainDb));
                }
                if (typeof parsed.hasBaseline === "boolean") {
                    opts.hasBaseline = parsed.hasBaseline;
                }
                if (
                    parsed.knownClipCounts &&
                    typeof parsed.knownClipCounts === "object" &&
                    !isEs3Array(parsed.knownClipCounts)
                ) {
                    var cleanCounts = {};
                    for (var k in parsed.knownClipCounts) {
                        if (parsed.knownClipCounts.hasOwnProperty(k)) {
                            var countVal = Number(parsed.knownClipCounts[k]);
                            if (isFinite(countVal) && countVal >= 0) {
                                cleanCounts[String(k)] = Math.floor(countVal);
                            }
                        }
                    }
                    opts.knownClipCounts = cleanCounts;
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

    function findVolumeLevelProperty(props) {
        if (!props) {
            return null;
        }
        var fallbackProp = null;
        for (var p = 0; p < props.numItems; p++) {
            var prop = props[p];
            if (!prop) {
                continue;
            }
            var matchName = "";
            var displayName = "";
            try {
                matchName = String(prop.matchName || "");
            } catch (eMn) {}
            try {
                displayName = String(prop.displayName || "");
            } catch (eDn) {}
            if (matchName === "ADBE Volume Level" || matchName === "AE.ADBE Volume Level" || displayName === "Level") {
                return prop;
            }
            if (!fallbackProp && !/bypass|mute/i.test(displayName) && !/bypass|mute/i.test(matchName)) {
                try {
                    if (typeof prop.getValue === "function" && typeof prop.getValue() === "number") {
                        fallbackProp = prop;
                    }
                } catch (eVal) {}
            }
        }
        return fallbackProp;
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
                if (!comp) {
                    continue;
                }
                var compDisplay = "";
                var compMatch = "";
                try {
                    compDisplay = String(comp.displayName || "");
                } catch (eCd) {}
                try {
                    compMatch = String(comp.matchName || "");
                } catch (eCm) {}
                if (compDisplay === "Volume" || compMatch === "ADBE Volume" || compMatch === "AE.ADBE Volume") {
                    var levelProp = findVolumeLevelProperty(comp.properties);
                    if (levelProp) {
                        try {
                            levelProp.setTimeVarying(false);
                        } catch (eTv) {}
                        try {
                            levelProp.setValue(targetVal, true);
                            return true;
                        } catch (eSet) {}
                    }
                }
            }
        } catch (eGain) {}
        return false;
    }

    function findClipOnTrackAtStart(track, startSeconds, targetPath, startTicks) {
        if (!track) {
            return null;
        }
        var normTarget = resolveNormalizedPath(targetPath);
        var targetTicksStr = (startTicks !== undefined && startTicks !== null && String(startTicks) !== "")
            ? String(startTicks)
            : "";
        try {
            var clips = track.clips;
            if (!clips) {
                return null;
            }
            var bestClip = null;
            var bestDelta = Infinity;
            for (var i = clips.numItems - 1; i >= 0; i--) {
                var clip = clips[i];
                if (!clip) {
                    continue;
                }
                if (normTarget) {
                    if (!clip.projectItem) {
                        continue;
                    }
                    var mp = "";
                    try {
                        mp = clip.projectItem.getMediaPath();
                    } catch (eMp) {
                        mp = "";
                    }
                    if (!mp || normalizePath(mp) !== normTarget) {
                        continue;
                    }
                }
                var clipTicksStr = (clip.start && clip.start.ticks !== undefined && clip.start.ticks !== null)
                    ? String(clip.start.ticks)
                    : "";
                if (targetTicksStr && clipTicksStr && clipTicksStr === targetTicksStr) {
                    return clip;
                }
                var clipStart = clip.start ? Number(clip.start.seconds) : -9999;
                var delta = Math.abs(clipStart - startSeconds);
                if (delta <= 0.25 && delta < bestDelta) {
                    bestDelta = delta;
                    bestClip = clip;
                }
            }
            return bestClip;
        } catch (eTrack) {}
        return null;
    }

    function applyGainOnTrackAtStart(track, startSeconds, targetPath, gainDb, startTicks) {
        if (!track || typeof gainDb !== "number" || !isFinite(gainDb) || gainDb === 0) {
            return false;
        }
        var matchedClip = findClipOnTrackAtStart(track, startSeconds, targetPath, startTicks);
        if (matchedClip) {
            return setTrackItemGainDb(matchedClip, gainDb);
        }
        return false;
    }

    function parseStringArray(jsonStr) {
        if (!jsonStr) {
            return [];
        }
        try {
            var arr = eval("(" + String(jsonStr) + ")");
            return isEs3Array(arr) ? arr : [];
        } catch (e) {
            return [];
        }
    }

    function isBinItem(item) {
        return item && item.type === ProjectItemType.BIN;
    }

    function findOrCreateBinInContainer(container, binName) {
        if (!container) {
            return null;
        }
        var targetName = trimString(binName) || DEFAULT_BIN_NAME;
        if (container.children) {
            for (var i = 0; i < container.children.numItems; i++) {
                var child = container.children[i];
                if (isBinItem(child) && child.name === targetName) {
                    return child;
                }
            }
        }
        if (typeof container.createBin === "function") {
            return container.createBin(targetName);
        }
        return null;
    }

    function findOrCreateBin(proj, binName) {
        return findOrCreateBinInContainer(proj ? proj.rootItem : null, binName || DEFAULT_BIN_NAME);
    }

    function findOrCreateBinPath(proj, rootBinName, binPathParts) {
        if (!proj || !proj.rootItem) {
            return null;
        }
        var rootName = DEFAULT_BIN_NAME;
        var parts = null;
        if (isEs3Array(rootBinName)) {
            parts = rootBinName;
        } else {
            var trimmedRoot = trimString(rootBinName);
            if (trimmedRoot) {
                rootName = trimmedRoot;
            }
            if (isEs3Array(binPathParts)) {
                parts = binPathParts;
            }
        }
        var current = findOrCreateBin(proj, rootName);
        if (!current || !parts || !parts.length) {
            return current;
        }
        for (var i = 0; i < parts.length; i++) {
            var partName = trimString(parts[i]);
            if (!partName) {
                continue;
            }
            var nextBin = findOrCreateBinInContainer(current, partName);
            if (!nextBin) {
                break;
            }
            current = nextBin;
        }
        return current;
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

    function findOrImportMediaItem(proj, filePath, binName, binPathParts) {
        var fileObj = new File(filePath);
        if (!fileObj.exists) {
            return { errorCode: "FILE_NOT_FOUND", errorMessage: "Media file not found on disk: " + filePath };
        }

        var nativeFsPath = fileObj.fsName;
        var normTarget = normalizePath(nativeFsPath);
        var bin = findOrCreateBinPath(proj, binName || DEFAULT_BIN_NAME, binPathParts);

        // Reuse existing ProjectItem if already imported in target bin or project root
        var existing = findItemByMediaPath(bin, normTarget) || findItemByMediaPath(proj.rootItem, normTarget);
        if (existing) {
            return { item: existing, reused: true, fsName: nativeFsPath, bin: bin };
        }

        var importedOk = proj.importFiles([nativeFsPath], true, bin, false);
        if (!importedOk) {
            return {
                errorCode: "IMPORT_FAILED",
                errorMessage: "Premiere Pro could not import this media file: " + fileObj.name
            };
        }

        var imported = findItemByMediaPath(bin, normTarget) || findItemByMediaPath(proj.rootItem, normTarget);
        if (!imported) {
            return {
                errorCode: "IMPORT_NOT_FOUND",
                errorMessage: "File imported, but could not be located in the project bin: " + fileObj.name
            };
        }

        return { item: imported, reused: false, fsName: nativeFsPath, bin: bin };
    }

    function findOrImportAudioItem(proj, filePath, binName, binPathParts) {
        return findOrImportMediaItem(proj, filePath, binName, binPathParts);
    }

    function projectItemHasVideoStream(projectItem, mediaTypeOpt) {
        if (mediaTypeOpt === "video" || mediaTypeOpt === "image") {
            return true;
        }
        if (mediaTypeOpt === "audio") {
            return false;
        }
        try {
            if (projectItem && typeof projectItem.getOutPoint === "function") {
                var vOut = projectItem.getOutPoint(1);
                if (vOut && typeof vOut.seconds === "number" && vOut.seconds > 0) {
                    return true;
                }
            }
        } catch (eVid) {}
        return false;
    }

    function projectItemHasAudioStream(projectItem, mediaTypeOpt) {
        if (mediaTypeOpt === "image") {
            return false;
        }
        if (mediaTypeOpt === "audio") {
            return true;
        }
        try {
            if (projectItem && typeof projectItem.getOutPoint === "function") {
                var aOut = projectItem.getOutPoint(2);
                if (aOut && typeof aOut.seconds === "number" && aOut.seconds > 0) {
                    return true;
                }
            }
        } catch (eAud) {}
        return false;
    }

    function getProjectItemDurationInfo(projectItem, isVideo, fallbackDurationSec) {
        var inSec = 0;
        var outSec = 0;
        var found = false;
        var probes = isVideo ? [1, 4, 2] : [2, 4, 1];
        for (var i = 0; i < probes.length; i++) {
            try {
                var mt = probes[i];
                var inPt = projectItem.getInPoint(mt);
                var outPt = projectItem.getOutPoint(mt);
                if (outPt && typeof outPt.seconds === "number" && outPt.seconds > 0) {
                    inSec = inPt && typeof inPt.seconds === "number" && isFinite(inPt.seconds) ? inPt.seconds : 0;
                    outSec = outPt.seconds;
                    found = true;
                    break;
                }
            } catch (e) {}
        }
        var dur = outSec - inSec;
        if (found && dur > 0 && isFinite(dur)) {
            return { known: true, inSeconds: inSec, outSeconds: outSec, duration: dur };
        }
        var fb = (typeof fallbackDurationSec === "number" && isFinite(fallbackDurationSec) && fallbackDurationSec > 0)
            ? fallbackDurationSec
            : FALLBACK_DURATION_SEC;
        return { known: false, inSeconds: 0, outSeconds: fb, duration: fb };
    }

    function getSequenceFps(seq) {
        try {
            if (seq && typeof seq.getSettings === "function") {
                var s = seq.getSettings();
                if (s && s.videoFrameRate && typeof s.videoFrameRate.seconds === "number" && s.videoFrameRate.seconds > 0) {
                    var fps = 1 / s.videoFrameRate.seconds;
                    if (isFinite(fps) && fps >= 1 && fps <= 240) {
                        return fps;
                    }
                }
            }
        } catch (eSeqFps) {}
        try {
            if (app && app.properties && app.properties.doesPropertyExist("BE.Prefs.StillImages.DefaultFramerate")) {
                var rateTicks = parseFloat(String(app.properties.getProperty("BE.Prefs.StillImages.DefaultFramerate")));
                if (isFinite(rateTicks) && rateTicks > 0) {
                    var pFps = TICKS_PER_SECOND / rateTicks;
                    if (isFinite(pFps) && pFps >= 1 && pFps <= 240) {
                        return pFps;
                    }
                }
            }
        } catch (ePrefFps) {}
        return 30;
    }

    function saveAndApplyStillImageDurationPref(durationSec, seq) {
        if (typeof durationSec !== "number" || !isFinite(durationSec) || durationSec <= 0) {
            return false;
        }
        try {
            if (!app || !app.properties) {
                return false;
            }
            var props = app.properties;
            var keys = [
                "BE.Prefs.StillImages.DurationUnit",
                "BE.Prefs.StillImages.DurationInSeconds",
                "BE.Prefs.StillImages.Duration"
            ];
            if (!$.global.__OPENIMPORT_STILL_PREF_BACKUP__) {
                var backup = {};
                for (var i = 0; i < keys.length; i++) {
                    var k = keys[i];
                    var exists = false;
                    var val = "";
                    try {
                        exists = Boolean(props.doesPropertyExist(k));
                        if (exists) {
                            val = String(props.getProperty(k));
                        }
                    } catch (eRead) {}
                    backup[k] = { exists: exists, value: val };
                }
                $.global.__OPENIMPORT_STILL_PREF_BACKUP__ = backup;
            }
            var fps = getSequenceFps(seq);
            var frames = Math.max(1, Math.round(durationSec * fps));
            try { props.setProperty("BE.Prefs.StillImages.DurationUnit", "1", 0, true); } catch (eU) {}
            try { props.setProperty("BE.Prefs.StillImages.DurationInSeconds", String(durationSec), 0, true); } catch (eS) {}
            try { props.setProperty("BE.Prefs.StillImages.Duration", String(frames), 0, true); } catch (eD) {}
            return true;
        } catch (ePref) {
            return false;
        }
    }

    function restoreStillImageDurationPref() {
        try {
            var backup = $.global.__OPENIMPORT_STILL_PREF_BACKUP__;
            if (!backup || !app || !app.properties) {
                $.global.__OPENIMPORT_STILL_PREF_BACKUP__ = null;
                return false;
            }
            var props = app.properties;
            for (var k in backup) {
                if (backup.hasOwnProperty(k)) {
                    var entry = backup[k];
                    if (entry && entry.exists) {
                        try { props.setProperty(k, entry.value, 0, true); } catch (eRes) {}
                    }
                }
            }
            $.global.__OPENIMPORT_STILL_PREF_BACKUP__ = null;
            return true;
        } catch (eRestorePref) {
            $.global.__OPENIMPORT_STILL_PREF_BACKUP__ = null;
            return false;
        }
    }

    /**
     * Resets ProjectItem In/Out points first, then applies custom In/Out range
     * (converted to Premiere Time.ticks) when provided.
     */
    function applyProjectItemRange(projectItem, inSeconds, outSeconds, isVideo, allowBeyondDuration, fallbackDurationSec) {
        try {
            if (typeof projectItem.clearInPoint === "function") {
                projectItem.clearInPoint();
            }
            if (typeof projectItem.clearOutPoint === "function") {
                projectItem.clearOutPoint();
            }
        } catch (eClear) {}

        var durInfo = getProjectItemDurationInfo(projectItem, isVideo, fallbackDurationSec);
        if (inSeconds === null || outSeconds === null || outSeconds <= inSeconds) {
            return { trimmed: false, durationSeconds: durInfo.duration };
        }

        var baseIn = durInfo.known && durInfo.inSeconds > 0 ? durInfo.inSeconds : 0;
        var clampedIn = baseIn + Math.max(0, inSeconds);
        var requestedOut = baseIn + outSeconds;
        var clampedOut = (!allowBeyondDuration && durInfo.known)
            ? Math.min(durInfo.outSeconds, requestedOut)
            : requestedOut;
        var targetDuration = clampedOut - clampedIn;
        if (targetDuration <= 0) {
            return { trimmed: false, durationSeconds: durInfo.duration };
        }

        function tryApplyOnMediaType(mt, useSeconds) {
            var vIn = useSeconds ? clampedIn : tIn.ticks;
            var vOut = useSeconds ? clampedOut : tOut.ticks;
            try {
                projectItem.setOutPoint(vOut, mt);
            } catch (eOut1) {}
            try {
                projectItem.setInPoint(vIn, mt);
            } catch (eIn1) {}
            try {
                projectItem.setOutPoint(vOut, mt);
            } catch (eOut2) {}
        }

        try {
            var tIn = new Time();
            tIn.seconds = clampedIn;
            var tOut = new Time();
            tOut.seconds = clampedOut;
            var primaryMt = isVideo ? 1 : 2;

            // mediaType 4 = All media types (covers video, audio, and linked A/V)
            tryApplyOnMediaType(4, false);
            var afterInfo = getProjectItemDurationInfo(projectItem, isVideo, targetDuration);
            var tol = Math.max(0.05, Math.min(0.15, targetDuration * 0.1));

            if (!afterInfo.known || Math.abs(afterInfo.duration - targetDuration) > tol) {
                tryApplyOnMediaType(primaryMt, false);
                afterInfo = getProjectItemDurationInfo(projectItem, isVideo, targetDuration);
            }
            if (!afterInfo.known || Math.abs(afterInfo.duration - targetDuration) > tol) {
                tryApplyOnMediaType(primaryMt, true);
                tryApplyOnMediaType(4, true);
                afterInfo = getProjectItemDurationInfo(projectItem, isVideo, targetDuration);
            }

            var effectiveDuration = afterInfo.known ? afterInfo.duration : targetDuration;
            var isTrimmed = afterInfo.known ? Math.abs(effectiveDuration - targetDuration) <= Math.max(0.15, tol) : true;
            return { trimmed: isTrimmed, durationSeconds: effectiveDuration };
        } catch (eSet) {
            return { trimmed: false, durationSeconds: durInfo.duration };
        }
    }

    function applyTimelineClipTrim(clip, inSeconds, outSeconds, isVideo) {
        if (!clip || inSeconds === null || outSeconds === null || outSeconds <= inSeconds) {
            return false;
        }
        var clampedIn = Math.max(0, inSeconds);
        var clampedOut = outSeconds;
        try {
            if (clip.projectItem) {
                var durInfo = getProjectItemDurationInfo(clip.projectItem, isVideo);
                if (durInfo.known) {
                    clampedOut = Math.min(durInfo.duration, clampedOut);
                }
            }
        } catch (eDur) {}
        if (clampedOut <= clampedIn) {
            return false;
        }

        var startSec = 0;
        try {
            if (clip.start && typeof clip.start.seconds === "number" && isFinite(clip.start.seconds)) {
                startSec = clip.start.seconds;
            }
        } catch (eStart) {}

        var tIn = new Time();
        tIn.seconds = clampedIn;
        var tOut = new Time();
        tOut.seconds = clampedOut;
        var tEnd = new Time();
        tEnd.seconds = startSec + (clampedOut - clampedIn);

        var touched = false;
        try {
            clip.inPoint = tIn;
            touched = true;
        } catch (eIn) {}
        try {
            clip.outPoint = tOut;
            touched = true;
        } catch (eOut) {}
        try {
            clip.end = tEnd;
            touched = true;
        } catch (eEnd) {}
        return touched;
    }

    function getTimelineClipDurationSec(clip) {
        if (!clip || !clip.start || !clip.end) {
            return -1;
        }
        var startSec = Number(clip.start.seconds);
        var endSec = Number(clip.end.seconds);
        if (!isFinite(startSec) || !isFinite(endSec) || endSec <= startSec) {
            return -1;
        }
        return endSec - startSec;
    }

    function applyStillImageDuration(clip, durationSec) {
        if (!clip || typeof durationSec !== "number" || !isFinite(durationSec) || durationSec <= 0) {
            return false;
        }
        var startSec = 0;
        try {
            if (clip.start && typeof clip.start.seconds === "number" && isFinite(clip.start.seconds)) {
                startSec = clip.start.seconds;
            }
        } catch (eStart) {}

        var inSec = 0;
        try {
            if (clip.inPoint && typeof clip.inPoint.seconds === "number" && isFinite(clip.inPoint.seconds) && clip.inPoint.seconds >= 0) {
                inSec = clip.inPoint.seconds;
            }
        } catch (eIn) {}

        var tOut = new Time();
        tOut.seconds = inSec + durationSec;
        var tEnd = new Time();
        tEnd.seconds = startSec + durationSec;

        var touched = false;
        try {
            clip.outPoint = tOut;
            touched = true;
        } catch (eOut) {}
        try {
            clip.end = tEnd;
            touched = true;
        } catch (eEnd) {}
        return touched;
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

    function pickBestEmptyTrack(tracks, startSec, endSec, preferTargeted) {
        if (!tracks) {
            return null;
        }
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

    function pickBestEmptyAudioTrack(seq, startSec, endSec, preferTargeted) {
        return pickBestEmptyTrack(seq ? seq.audioTracks : null, startSec, endSec, preferTargeted);
    }

    function appendTrackViaQE(isVideo, currentTrackCount) {
        try {
            app.enableQE();
            var qeSeq = qe.project.getActiveSequence();
            if (!qeSeq || typeof qeSeq.addTracks !== "function") {
                return false;
            }
            if (isVideo) {
                qeSeq.addTracks(1, currentTrackCount, 0, 0, 0);
            } else {
                qeSeq.addTracks(0, 0, 1, 1, currentTrackCount);
            }
            return true;
        } catch (e) {
            return false;
        }
    }

    function appendAudioTrackViaQE(currentAudioTrackCount) {
        return appendTrackViaQE(false, currentAudioTrackCount);
    }

    function saveAndLockTracks(tracks, predicateFn) {
        var saved = [];
        if (!tracks) {
            return saved;
        }
        for (var i = 0; i < tracks.numTracks; i++) {
            var tr = tracks[i];
            if (predicateFn && !predicateFn(tr, i)) {
                continue;
            }
            var wasLocked = false;
            if (tr) {
                try {
                    if (typeof tr.isLocked === "function") {
                        wasLocked = Boolean(tr.isLocked());
                    }
                } catch (eReadLock) {}
                try {
                    if (typeof tr.setLocked === "function") {
                        tr.setLocked(1);
                    }
                } catch (eSetLock) {}
            }
            saved.push({ track: tr, locked: wasLocked });
        }
        return saved;
    }

    function pickBestEmptyPairedTracks(seq, startSec, endSec, preferTargeted) {
        var vTracks = seq ? seq.videoTracks : null;
        var aTracks = seq ? seq.audioTracks : null;
        if (!vTracks || !aTracks) {
            return null;
        }
        var vCount = vTracks.numTracks;
        var aCount = aTracks.numTracks;
        var pairCount = Math.min(vCount, aCount);

        if (preferTargeted) {
            for (var tv = 0; tv < pairCount; tv++) {
                try {
                    if (typeof vTracks[tv].isTargeted === "function" && vTracks[tv].isTargeted()) {
                        if (isTrackFreeInRange(vTracks[tv], startSec, endSec) && isTrackFreeInRange(aTracks[tv], startSec, endSec)) {
                            return { index: tv, track: vTracks[tv], audioIndex: tv, audioTrack: aTracks[tv] };
                        }
                    }
                } catch (eTgt) {}
            }
        }

        for (var i = 0; i < pairCount; i++) {
            if (isTrackFreeInRange(vTracks[i], startSec, endSec) && isTrackFreeInRange(aTracks[i], startSec, endSec)) {
                return { index: i, track: vTracks[i], audioIndex: i, audioTrack: aTracks[i] };
            }
        }

        var vFree = pickBestEmptyTrack(vTracks, startSec, endSec, preferTargeted);
        var aFree = pickBestEmptyTrack(aTracks, startSec, endSec, preferTargeted);
        if (vFree && aFree) {
            return { index: vFree.index, track: vFree.track, audioIndex: aFree.index, audioTrack: aFree.track };
        }
        return null;
    }

    function restoreTrackLocks(saved) {
        if (!saved || !saved.length) {
            return;
        }
        for (var i = 0; i < saved.length; i++) {
            var entry = saved[i];
            if (entry && entry.track && typeof entry.track.setLocked === "function") {
                try {
                    entry.track.setLocked(entry.locked ? 1 : 0);
                } catch (eRestore) {}
            }
        }
    }

    function removeTrackClips(clipEntries) {
        var removed = 0;
        if (!clipEntries || !clipEntries.length) {
            return 0;
        }
        for (var i = clipEntries.length - 1; i >= 0; i--) {
            var entry = clipEntries[i];
            var clip = entry && entry.clip ? entry.clip : entry;
            if (clip && typeof clip.remove === "function") {
                try {
                    clip.remove(false, false);
                    removed++;
                } catch (eRem) {}
            }
        }
        return removed;
    }

    function resolveTrackName(track, trackKind, trackIndex) {
        var prefix = trackKind === "V" ? "V" : "A";
        try {
            if (track && track.name) {
                return String(track.name);
            }
        } catch (eName) {}
        return prefix + (trackIndex + 1);
    }

    function scanTrackCollectionCounts(tracks, trackKind, normTarget, countsOut) {
        if (!tracks) {
            return 0;
        }
        var total = 0;
        for (var t = 0; t < tracks.numTracks; t++) {
            var track = tracks[t];
            var clips = track ? track.clips : null;
            if (!clips) {
                continue;
            }
            for (var c = 0; c < clips.numItems; c++) {
                var clip = clips[c];
                if (!clip || !clip.projectItem) {
                    continue;
                }
                var mp = "";
                try {
                    mp = clip.projectItem.getMediaPath();
                } catch (eMp) {
                    mp = "";
                }
                var normMp = mp ? normalizePath(mp) : "";
                if (normTarget && (!mp || normMp !== normTarget)) {
                    continue;
                }
                var key = buildClipSnapshotKey(trackKind, t, clip, normMp);
                countsOut[key] = (countsOut[key] || 0) + 1;
                total++;
            }
        }
        return total;
    }

    function collectNewlyLandedClips(tracks, trackKind, normTarget, knownCounts) {
        var matches = [];
        if (!tracks) {
            return matches;
        }
        var seenCounts = {};
        var baseline = knownCounts || {};
        for (var t = 0; t < tracks.numTracks; t++) {
            var track = tracks[t];
            var clips = track ? track.clips : null;
            if (!clips) {
                continue;
            }
            for (var c = 0; c < clips.numItems; c++) {
                var clip = clips[c];
                if (!clip || !clip.projectItem) {
                    continue;
                }
                try {
                    var mp = clip.projectItem.getMediaPath();
                    var normMp = mp ? normalizePath(mp) : "";
                    if (mp && normMp === normTarget) {
                        var key = buildClipSnapshotKey(trackKind, t, clip, normMp);
                        seenCounts[key] = (seenCounts[key] || 0) + 1;
                        var known = baseline.hasOwnProperty(key) ? Number(baseline[key]) : 0;
                        if (!isFinite(known) || known < 0) {
                            known = 0;
                        }
                        if (seenCounts[key] > known) {
                            matches.push({
                                clip: clip,
                                track: track,
                                trackIndex: t,
                                trackName: resolveTrackName(track, trackKind, t)
                            });
                        }
                    }
                } catch (eMp) {}
            }
        }
        return matches;
    }

    function findLatestMatchingClip(tracks, trackKind, normTarget) {
        if (!tracks) {
            return null;
        }
        var targetName = "";
        var slashIdx = normTarget ? normTarget.lastIndexOf("/") : -1;
        targetName = slashIdx >= 0 ? normTarget.slice(slashIdx + 1) : normTarget;
        var baseMatch = null;
        for (var t = tracks.numTracks - 1; t >= 0; t--) {
            var track = tracks[t];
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
                    var normMp = mp ? normalizePath(mp) : "";
                    if (normMp && normMp === normTarget) {
                        return {
                            clip: clip,
                            track: track,
                            trackIndex: t,
                            trackName: resolveTrackName(track, trackKind, t)
                        };
                    }
                    if (!baseMatch && targetName) {
                        var mpSlash = normMp.lastIndexOf("/");
                        var mpBase = mpSlash >= 0 ? normMp.slice(mpSlash + 1) : normMp;
                        if (mpBase && mpBase === targetName) {
                            baseMatch = {
                                clip: clip,
                                track: track,
                                trackIndex: t,
                                trackName: resolveTrackName(track, trackKind, t)
                            };
                        }
                    }
                } catch (eMp) {}
            }
        }
        return baseMatch;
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

    function importMediaFilesImpl(pathsJson, optionsJson) {
        var proj = app.project;
        if (!proj) {
            return errResult("NO_PROJECT", "Open a Premiere Pro project before importing into bins.");
        }
        var opts = parseOptions(optionsJson);
        var paths = parseStringArray(pathsJson);
        if (!paths.length) {
            return errResult("EMPTY_PATHS", "No media file paths were provided.");
        }

        var imported = 0;
        var reused = 0;
        var failed = [];

        for (var i = 0; i < paths.length; i++) {
            var res = findOrImportMediaItem(proj, paths[i], opts.binName, opts.binPath);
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
    }

    function placeMogrtOnTrackImpl(proj, seq, filePath, opts) {
        try {
            var fsFile = new File(filePath);
            if (!fsFile.exists) {
                return errResult("FILE_MISSING", "MOGRT file does not exist on disk: " + filePath);
            }
            var nativeFsPath = String(fsFile.fsName || filePath);
            if (File.fs === "Windows") {
                nativeFsPath = nativeFsPath.replace(/\//g, "\\");
            }
            if (typeof seq.importMGT !== "function") {
                return errResult("MOGRT_UNSUPPORTED", "This Premiere Pro version does not support scripting importMGT.");
            }
            var playheadTime = seq.getPlayerPosition();
            var startSec = playheadTime ? playheadTime.seconds : 0;
            var startTicks = playheadTime && playheadTime.ticks !== undefined ? playheadTime.ticks : "0";
            var probeEndSec = startSec + 5;
            var pickedV = seq.videoTracks ? pickBestEmptyTrack(seq.videoTracks, startSec, probeEndSec, opts.preferTargetedTrack) : null;
            var createdTrack = false;
            if (!pickedV && opts.createTrackIfOccupied && seq.videoTracks) {
                var beforeV = seq.videoTracks.numTracks;
                if (appendTrackViaQE(true, beforeV)) {
                    seq = proj.activeSequence;
                    if (seq && seq.videoTracks && seq.videoTracks.numTracks > beforeV) {
                        createdTrack = true;
                        var newVIdx = seq.videoTracks.numTracks - 1;
                        pickedV = { index: newVIdx, track: seq.videoTracks[newVIdx] };
                    }
                }
            }
            var vidOffset = pickedV ? pickedV.index : 0;
            var pickedA = seq.audioTracks ? pickBestEmptyTrack(seq.audioTracks, startSec, probeEndSec, opts.preferTargetedTrack) : null;
            var audOffset = pickedA ? pickedA.index : 0;
            var trackItem = seq.importMGT(nativeFsPath, startTicks, vidOffset, audOffset);
            if (!trackItem && audOffset !== 0) {
                trackItem = seq.importMGT(nativeFsPath, startTicks, vidOffset, 0);
            }
            if (!trackItem && playheadTime) {
                trackItem = seq.importMGT(nativeFsPath, playheadTime, vidOffset, 0);
            }
            if (!trackItem) {
                return errResult("MOGRT_IMPORT_FAILED", "Premiere Pro could not place MOGRT \"" + trimString(filePath) + "\".");
            }
            var targetTrack = seq.videoTracks && seq.videoTracks[vidOffset] ? seq.videoTracks[vidOffset] : null;
            var trackName = resolveTrackName(targetTrack, "V", vidOffset);
            var durSec = getTimelineClipDurationSec(trackItem);
            return okResult({
                clipName: String(trackItem.name || fsFile.displayName || "MOGRT"),
                mediaType: "mogrt",
                streamMode: "video",
                trackKind: "video",
                trackIndex: vidOffset,
                trackNumber: vidOffset + 1,
                trackName: trackName,
                seconds: startSec,
                timecode: formatTimecode(seq, playheadTime),
                durationSeconds: durSec,
                trimmed: false,
                imageDurationApplied: false,
                createdTrack: createdTrack,
                reusedProjectItem: false
            });
        } catch (eMgt) {
            return errResult("MOGRT_PLACE_FAILED", "Failed to place MOGRT on timeline: " + eMgt.toString());
        }
    }

    function placeMediaOnEmptyTrackImpl(filePath, optionsJson) {
        var appliedStillPref = false;
        try {
            var proj = app.project;
            if (!proj) {
                return errResult("NO_PROJECT", "Open a Premiere Pro project first.");
            }
            var seq = proj.activeSequence;
            if (!seq) {
                return errResult("NO_SEQUENCE", "Open a timeline sequence in Premiere Pro before placing media.");
            }

            var opts = parseOptions(optionsJson);
            if (opts.mediaType === "mogrt" || /\.mogrt$/i.test(String(filePath || ""))) {
                return placeMogrtOnTrackImpl(proj, seq, filePath, opts);
            }
            var isImage = opts.mediaType === "image";
            var applyCustomImageDuration = isImage && opts.imageDurationSec > 0;
            if (applyCustomImageDuration) {
                appliedStillPref = saveAndApplyStillImageDurationPref(opts.imageDurationSec, seq);
            }

            var resolved = findOrImportMediaItem(proj, filePath, opts.binName, opts.binPath);
            if (!resolved.item) {
                return errResult(resolved.errorCode, resolved.errorMessage);
            }

            var projectItem = resolved.item;
            var hasVideo = projectItemHasVideoStream(projectItem, opts.mediaType);
            var hasAudio = !isImage && projectItemHasAudioStream(projectItem, opts.mediaType);
            var streamMode = isImage ? "video" : (hasVideo ? opts.streamMode : "audio");
            var placeOnVideo = hasVideo && (isImage || streamMode !== "audio");
            var rangeInfo = applyProjectItemRange(
                projectItem,
                applyCustomImageDuration ? 0 : (isImage ? null : opts.inSeconds),
                applyCustomImageDuration ? opts.imageDurationSec : (isImage ? null : opts.outSeconds),
                placeOnVideo,
                applyCustomImageDuration,
                opts.assetDurationSec
            );
            var playheadTime = seq.getPlayerPosition();
            var startSec = playheadTime ? playheadTime.seconds : 0;
            var startTicks = playheadTime && playheadTime.ticks !== undefined ? playheadTime.ticks : "0";
            var durSec = applyCustomImageDuration
                ? Math.max(opts.imageDurationSec, rangeInfo.durationSeconds)
                : rangeInfo.durationSeconds;
            var endSec = startSec + durSec;

            var targetTracks = placeOnVideo ? seq.videoTracks : seq.audioTracks;
            var trackKind = placeOnVideo ? "V" : "A";
            var trackWord = placeOnVideo ? "video" : "audio";
            if (!targetTracks) {
                return errResult("NO_FREE_TRACK", "No " + trackWord + " tracks are available in the active sequence.");
            }

            var needsLinkedAudioTrack = placeOnVideo && !isImage && streamMode === "both" && hasAudio && Boolean(seq.audioTracks);
            var picked = needsLinkedAudioTrack
                ? pickBestEmptyPairedTracks(seq, startSec, endSec, opts.preferTargetedTrack)
                : pickBestEmptyTrack(targetTracks, startSec, endSec, opts.preferTargetedTrack);
            var createdTrack = false;

            if (!picked && opts.createTrackIfOccupied) {
                if (needsLinkedAudioTrack) {
                    var freeV = pickBestEmptyTrack(seq.videoTracks, startSec, endSec, opts.preferTargetedTrack);
                    var freeA = pickBestEmptyTrack(seq.audioTracks, startSec, endSec, opts.preferTargetedTrack);
                    if (!freeV) {
                        var beforeV = seq.videoTracks.numTracks;
                        if (appendTrackViaQE(true, beforeV)) {
                            seq = proj.activeSequence;
                            if (seq && seq.videoTracks && seq.videoTracks.numTracks > beforeV) {
                                createdTrack = true;
                                var newVIdx = seq.videoTracks.numTracks - 1;
                                freeV = { index: newVIdx, track: seq.videoTracks[newVIdx] };
                            }
                        }
                    }
                    if (!freeA && seq && seq.audioTracks) {
                        var beforeA = seq.audioTracks.numTracks;
                        if (appendTrackViaQE(false, beforeA)) {
                            seq = proj.activeSequence;
                            if (seq && seq.audioTracks && seq.audioTracks.numTracks > beforeA) {
                                createdTrack = true;
                                var newAIdx = seq.audioTracks.numTracks - 1;
                                freeA = { index: newAIdx, track: seq.audioTracks[newAIdx] };
                            }
                        }
                    }
                    if (freeV && freeA) {
                        picked = { index: freeV.index, track: freeV.track, audioIndex: freeA.index, audioTrack: freeA.track };
                    }
                } else {
                    var beforeCount = targetTracks.numTracks;
                    if (appendTrackViaQE(placeOnVideo, beforeCount)) {
                        seq = proj.activeSequence;
                        targetTracks = seq ? (placeOnVideo ? seq.videoTracks : seq.audioTracks) : null;
                        if (targetTracks && targetTracks.numTracks > beforeCount) {
                            createdTrack = true;
                            var newIndex = targetTracks.numTracks - 1;
                            picked = { index: newIndex, track: targetTracks[newIndex] };
                        }
                    }
                }
            }

            if (!picked) {
                return errResult(
                    "NO_FREE_TRACK",
                    "All " + trackWord + " tracks are locked or occupied at the playhead. Unlock or add a " + trackWord + " track and try again."
                );
            }

            var preAudioCounts = {};
            var preVideoCounts = {};
            var normTarget = resolveNormalizedPath(filePath);
            var wantsVideoOnly = !isImage && hasVideo && streamMode === "video";
            var wantsAudioOnly = !isImage && hasVideo && streamMode === "audio";
            var needsAudioBaseline =
                !isImage &&
                seq.audioTracks &&
                (wantsVideoOnly || (placeOnVideo && opts.gainDb !== null && opts.gainDb !== 0));
            var needsVideoBaseline =
                seq.videoTracks && (applyCustomImageDuration || wantsAudioOnly);

            if (needsAudioBaseline) {
                scanTrackCollectionCounts(seq.audioTracks, "A", normTarget, preAudioCounts);
            }
            if (needsVideoBaseline) {
                scanTrackCollectionCounts(seq.videoTracks, "V", normTarget, preVideoCounts);
            }

            var savedAudioLocks = null;
            var savedVideoLocks = null;
            var placed = false;
            try {
                if (wantsVideoOnly && seq.audioTracks) {
                    savedAudioLocks = saveAndLockTracks(seq.audioTracks);
                } else if (wantsAudioOnly && seq.videoTracks) {
                    savedVideoLocks = saveAndLockTracks(seq.videoTracks);
                } else if (needsLinkedAudioTrack && seq.audioTracks) {
                    savedAudioLocks = saveAndLockTracks(seq.audioTracks, function (tr) {
                        return !isTrackFreeInRange(tr, startSec, endSec);
                    });
                }
                placed = picked.track.overwriteClip(projectItem, startTicks);
            } finally {
                if (savedAudioLocks) {
                    restoreTrackLocks(savedAudioLocks);
                }
                if (savedVideoLocks) {
                    restoreTrackLocks(savedVideoLocks);
                }
            }

            if (placed === false) {
                return errResult(
                    "OVERWRITE_FAILED",
                    "Premiere Pro could not place \"" + projectItem.name + "\" on track " + trackKind + (picked.index + 1) + "."
                );
            }

            if (wantsVideoOnly && seq.audioTracks) {
                var unexpectedAudio = collectNewlyLandedClips(seq.audioTracks, "A", normTarget, preAudioCounts);
                if (unexpectedAudio.length) {
                    removeTrackClips(unexpectedAudio);
                }
            }
            if (wantsAudioOnly && seq.videoTracks) {
                var unexpectedVideo = collectNewlyLandedClips(seq.videoTracks, "V", normTarget, preVideoCounts);
                if (unexpectedVideo.length) {
                    removeTrackClips(unexpectedVideo);
                }
            }

            if (!isImage && !wantsVideoOnly && opts.gainDb !== null && opts.gainDb !== 0) {
                if (placeOnVideo) {
                    if (seq.audioTracks) {
                        var newLinkedAudio = collectNewlyLandedClips(seq.audioTracks, "A", normTarget, preAudioCounts);
                        var appliedLinked = false;
                        for (var na = 0; na < newLinkedAudio.length; na++) {
                            var nc = newLinkedAudio[na].clip;
                            var ncStartSec = nc && nc.start ? Number(nc.start.seconds) : -9999;
                            var ncTicks = nc && nc.start && nc.start.ticks !== undefined ? String(nc.start.ticks) : "";
                            if ((startTicks !== "" && ncTicks === String(startTicks)) || Math.abs(ncStartSec - startSec) <= 0.25) {
                                if (setTrackItemGainDb(nc, opts.gainDb)) {
                                    appliedLinked = true;
                                }
                            }
                        }
                        if (!appliedLinked) {
                            for (var at = 0; at < seq.audioTracks.numTracks; at++) {
                                if (applyGainOnTrackAtStart(seq.audioTracks[at], startSec, filePath, opts.gainDb, startTicks)) {
                                    break;
                                }
                            }
                        }
                    }
                } else {
                    applyGainOnTrackAtStart(picked.track, startSec, filePath, opts.gainDb, startTicks);
                }
            }

            var imageDurationApplied = false;
            if (applyCustomImageDuration) {
                var imageDurTolerance = Math.min(0.05, opts.imageDurationSec * 0.2);
                if (seq.videoTracks) {
                    var newImageClips = collectNewlyLandedClips(seq.videoTracks, "V", normTarget, preVideoCounts);
                    for (var ni = 0; ni < newImageClips.length; ni++) {
                        var imgClip = newImageClips[ni].clip;
                        var imgStartSec = imgClip && imgClip.start ? Number(imgClip.start.seconds) : -9999;
                        var imgTicks = imgClip && imgClip.start && imgClip.start.ticks !== undefined ? String(imgClip.start.ticks) : "";
                        if ((startTicks !== "" && imgTicks === String(startTicks)) || Math.abs(imgStartSec - startSec) <= 0.25) {
                            var landedDurSec = getTimelineClipDurationSec(imgClip);
                            if (landedDurSec > 0 && Math.abs(landedDurSec - opts.imageDurationSec) <= imageDurTolerance) {
                                imageDurationApplied = true;
                            } else if (applyStillImageDuration(imgClip, opts.imageDurationSec)) {
                                imageDurationApplied = true;
                            }
                        }
                    }
                }
                if (!imageDurationApplied) {
                    var fallbackImgClip = findClipOnTrackAtStart(picked.track, startSec, filePath, startTicks);
                    if (fallbackImgClip) {
                        var fallbackDurSec = getTimelineClipDurationSec(fallbackImgClip);
                        if (fallbackDurSec > 0 && Math.abs(fallbackDurSec - opts.imageDurationSec) <= imageDurTolerance) {
                            imageDurationApplied = true;
                        } else if (applyStillImageDuration(fallbackImgClip, opts.imageDurationSec)) {
                            imageDurationApplied = true;
                        }
                    }
                }
            }

            var trackName = resolveTrackName(picked.track, trackKind, picked.index);

            return okResult({
                clipName: String(projectItem.name || ""),
                mediaType: isImage ? "image" : (hasVideo ? "video" : "audio"),
                streamMode: streamMode,
                trackKind: trackWord,
                trackIndex: picked.index,
                trackNumber: picked.index + 1,
                trackName: trackName,
                seconds: startSec,
                timecode: formatTimecode(seq, playheadTime),
                durationSeconds: imageDurationApplied ? opts.imageDurationSec : rangeInfo.durationSeconds,
                trimmed: rangeInfo.trimmed,
                imageDurationApplied: imageDurationApplied,
                createdTrack: createdTrack,
                reusedProjectItem: Boolean(resolved.reused)
            });
        } catch (e) {
            return errResult("PLACE_FAILED", "Failed to place media on timeline: " + e.toString());
        } finally {
            if (appliedStillPref) {
                restoreStillImageDurationPref();
            }
        }
    }

    function applyDroppedMediaOptionsImpl(filePath, optionsJson) {
        try {
            var proj = app.project;
            var seq = proj ? proj.activeSequence : null;
            if (!proj || !seq || (!seq.audioTracks && !seq.videoTracks)) {
                return okResult({ applied: false, reason: "NO_SEQUENCE" });
            }

            var opts = parseOptions(optionsJson);
            var isImage = opts.mediaType === "image";
            var streamMode = isImage ? "both" : opts.streamMode;
            var wantsVideoOnly = !isImage && streamMode === "video";
            var wantsAudioOnly = !isImage && streamMode === "audio";
            var hasGain = !isImage && !wantsVideoOnly && opts.gainDb !== null && opts.gainDb !== 0;
            var hasTrim = !isImage && opts.inSeconds !== null && opts.outSeconds !== null && opts.outSeconds > opts.inSeconds;
            var hasImageDuration = isImage && opts.imageDurationSec > 0;
            if (!hasGain && !hasTrim && !hasImageDuration && !wantsVideoOnly && !wantsAudioOnly) {
                return okResult({ applied: false, reason: "ZERO_GAIN" });
            }

            var normTarget = resolveNormalizedPath(filePath);
            var newVideoClips = [];
            var newAudioClips = [];

            if (opts.hasBaseline) {
                var knownCounts = opts.knownClipCounts || {};
                newVideoClips = collectNewlyLandedClips(seq.videoTracks, "V", normTarget, knownCounts);
                newAudioClips = collectNewlyLandedClips(seq.audioTracks, "A", normTarget, knownCounts);
                if (!newVideoClips.length && !newAudioClips.length) {
                    return okResult({ applied: false, reason: "NOT_FOUND_YET" });
                }
            } else {
                var latestVideo = findLatestMatchingClip(seq.videoTracks, "V", normTarget);
                var latestAudio = findLatestMatchingClip(seq.audioTracks, "A", normTarget);
                if (latestVideo) {
                    newVideoClips.push(latestVideo);
                }
                if (latestAudio) {
                    newAudioClips.push(latestAudio);
                }
                if (!newVideoClips.length && !newAudioClips.length) {
                    return okResult({ applied: false, reason: "NOT_FOUND_YET" });
                }
            }

            var removedAudioCount = 0;
            var removedVideoCount = 0;
            var keptVideoClips = newVideoClips;
            var keptAudioClips = newAudioClips;

            if (wantsVideoOnly) {
                if (newAudioClips.length) {
                    removedAudioCount = removeTrackClips(newAudioClips);
                }
                keptAudioClips = [];
            } else if (wantsAudioOnly) {
                if (newVideoClips.length) {
                    removedVideoCount = removeTrackClips(newVideoClips);
                }
                keptVideoClips = [];
            }

            var trimmedCount = 0;
            var imageDurationCount = 0;
            if (hasTrim) {
                for (var vi = 0; vi < keptVideoClips.length; vi++) {
                    if (applyTimelineClipTrim(keptVideoClips[vi].clip, opts.inSeconds, opts.outSeconds, true)) {
                        trimmedCount++;
                    }
                }
                for (var ai = 0; ai < keptAudioClips.length; ai++) {
                    if (applyTimelineClipTrim(keptAudioClips[ai].clip, opts.inSeconds, opts.outSeconds, false)) {
                        trimmedCount++;
                    }
                }
            } else if (hasImageDuration) {
                for (var si = 0; si < keptVideoClips.length; si++) {
                    if (applyStillImageDuration(keptVideoClips[si].clip, opts.imageDurationSec)) {
                        imageDurationCount++;
                    }
                }
            }

            var gainAppliedCount = 0;
            if (hasGain) {
                for (var gi = 0; gi < keptAudioClips.length; gi++) {
                    if (setTrackItemGainDb(keptAudioClips[gi].clip, opts.gainDb)) {
                        gainAppliedCount++;
                    }
                }
            }

            var videoTrackName = keptVideoClips.length ? keptVideoClips[0].trackName : "";
            var audioTrackName = keptAudioClips.length ? keptAudioClips[0].trackName : "";
            var primaryTrackName = videoTrackName && audioTrackName
                ? videoTrackName + "+" + audioTrackName
                : (audioTrackName || videoTrackName);

            var streamSatisfied =
                (wantsVideoOnly && (removedAudioCount > 0 || keptVideoClips.length > 0)) ||
                (wantsAudioOnly && (removedVideoCount > 0 || keptAudioClips.length > 0));
            var appliedAny = trimmedCount > 0 || gainAppliedCount > 0 || imageDurationCount > 0 || streamSatisfied;
            if (!appliedAny && hasGain && !hasTrim && !hasImageDuration && keptVideoClips.length > 0 && !keptAudioClips.length) {
                return okResult({
                    applied: false,
                    reason: "NO_AUDIO_STREAM",
                    trackName: primaryTrackName,
                    videoTrackName: videoTrackName
                });
            }

            var payload = {
                applied: appliedAny,
                streamModeApplied: wantsVideoOnly ? "video" : (wantsAudioOnly ? "audio" : "both"),
                removedAudioCount: removedAudioCount,
                removedVideoCount: removedVideoCount,
                trimmed: trimmedCount > 0,
                trimmedCount: trimmedCount,
                imageDurationApplied: imageDurationCount > 0,
                imageDurationCount: imageDurationCount,
                gainDb: opts.gainDb,
                gainApplied: gainAppliedCount > 0,
                gainAppliedCount: gainAppliedCount,
                trackName: primaryTrackName,
                videoTrackName: videoTrackName,
                audioTrackName: audioTrackName
            };
            if (hasTrim) {
                payload.durationSeconds = Math.max(0, opts.outSeconds - opts.inSeconds);
            } else if (imageDurationCount > 0) {
                payload.durationSeconds = opts.imageDurationSec;
            }
            return okResult(payload);
        } catch (e) {
            return errResult("GAIN_ERROR", "Failed updating dropped clip: " + e.toString());
        }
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
                var videoTrackCount = 0;

                if (seq) {
                    var pos = seq.getPlayerPosition();
                    playheadSec = pos ? pos.seconds : 0;
                    timecode = formatTimecode(seq, pos);
                    audioTrackCount = seq.audioTracks ? seq.audioTracks.numTracks : 0;
                    videoTrackCount = seq.videoTracks ? seq.videoTracks.numTracks : 0;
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
                    audioTrackCount: audioTrackCount,
                    videoTrackCount: videoTrackCount
                });
            } catch (e) {
                return errResult("PING_FAILED", "Could not read Premiere Pro status: " + e.toString());
            }
        },

        importMediaFiles: importMediaFilesImpl,
        importAudioFiles: importMediaFilesImpl,

        placeMediaOnEmptyTrack: placeMediaOnEmptyTrackImpl,
        placeAudioOnEmptyTrack: placeMediaOnEmptyTrackImpl,

        /**
         * Replaces a dragged temporary trimmed slice clip (audio or video) on the active sequence
         * with the original full-length ProjectItem trimmed via In/Out points,
         * so timeline edges remain extendable across the entire source media without cutting neighbor clips.
         */
        upgradeDroppedSliceToFullHandles: function (slicePath, originalPath, optionsJson) {
            try {
                var proj = app.project;
                var seq = proj ? proj.activeSequence : null;
                if (!proj || !seq || (!seq.audioTracks && !seq.videoTracks)) {
                    return okResult({ upgraded: false, reason: "NO_SEQUENCE" });
                }

                var normSlice = resolveNormalizedPath(slicePath);
                var opts = parseOptions(optionsJson);
                var matchedVideo = findLatestMatchingClip(seq.videoTracks, "V", normSlice);
                var matchedAudio = findLatestMatchingClip(seq.audioTracks, "A", normSlice);
                if (!matchedVideo && !matchedAudio) {
                    return okResult({ upgraded: false, reason: "NOT_FOUND_YET" });
                }

                var anchor = matchedVideo || matchedAudio;
                var droppedStartTime = anchor.clip.start;
                var droppedStartTicks = droppedStartTime ? droppedStartTime.ticks : "0";
                var droppedStartSec = droppedStartTime ? Number(droppedStartTime.seconds) : 0;
                var tempSliceItem = anchor.clip.projectItem;

                var hasTrim = opts.inSeconds !== null && opts.outSeconds !== null && opts.outSeconds > opts.inSeconds;
                var expectedDur = hasTrim
                    ? (opts.outSeconds - opts.inSeconds)
                    : getTimelineClipDurationSec(anchor.clip);
                var isVideoMedia = opts.mediaType === "video" || Boolean(matchedVideo);
                var streamMode = isVideoMedia ? opts.streamMode : "audio";
                var wantsVideoOnly = isVideoMedia && streamMode === "video";
                var wantsAudioOnly = isVideoMedia && streamMode === "audio";

                var resolved = findOrImportMediaItem(proj, originalPath, opts.binName, opts.binPath);
                if (!resolved.item) {
                    return errResult(resolved.errorCode, resolved.errorMessage);
                }

                var fullItem = resolved.item;
                var rangeInfo = { trimmed: false, durationSeconds: expectedDur };
                if (hasTrim) {
                    rangeInfo = applyProjectItemRange(
                        fullItem,
                        opts.inSeconds,
                        opts.outSeconds,
                        isVideoMedia && !wantsAudioOnly,
                        false,
                        opts.assetDurationSec
                    );
                    if (!rangeInfo.trimmed || !isFinite(rangeInfo.durationSeconds) || Math.abs(rangeInfo.durationSeconds - expectedDur) > 0.35) {
                        return okResult({ upgraded: false, reason: "TRIM_VERIFY_FAILED" });
                    }
                } else {
                    try {
                        if (typeof fullItem.clearInPoint === "function") fullItem.clearInPoint();
                        if (typeof fullItem.clearOutPoint === "function") fullItem.clearOutPoint();
                    } catch (eClr) {}
                }

                var targetTrack = (!wantsAudioOnly && matchedVideo)
                    ? matchedVideo.track
                    : (matchedAudio ? matchedAudio.track : anchor.track);
                var targetKind = (!wantsAudioOnly && matchedVideo) ? "V" : "A";
                var targetIndex = (!wantsAudioOnly && matchedVideo)
                    ? matchedVideo.trackIndex
                    : (matchedAudio ? matchedAudio.trackIndex : anchor.trackIndex);

                var spanEndSec = droppedStartSec + Math.max(0.05, rangeInfo.durationSeconds || expectedDur || 0.05);
                var sliceClipsToRemove = [];
                if (matchedVideo) sliceClipsToRemove.push(matchedVideo);
                if (matchedAudio) sliceClipsToRemove.push(matchedAudio);

                var savedVideoLocks = null;
                var savedAudioLocks = null;
                var preVideoCounts = {};
                var preAudioCounts = {};
                var normOrig = resolveNormalizedPath(originalPath);
                if (seq.videoTracks) scanTrackCollectionCounts(seq.videoTracks, "V", normOrig, preVideoCounts);
                if (seq.audioTracks) scanTrackCollectionCounts(seq.audioTracks, "A", normOrig, preAudioCounts);

                var replaced = false;
                try {
                    if (wantsVideoOnly && seq.audioTracks) {
                        savedAudioLocks = saveAndLockTracks(seq.audioTracks);
                    } else if (wantsAudioOnly && seq.videoTracks) {
                        savedVideoLocks = saveAndLockTracks(seq.videoTracks);
                    } else if (seq.audioTracks && !wantsVideoOnly) {
                        var keepAudioIdx = matchedAudio ? matchedAudio.trackIndex : -1;
                        savedAudioLocks = saveAndLockTracks(seq.audioTracks, function (tr, idx) {
                            if (keepAudioIdx >= 0 && idx === keepAudioIdx) {
                                return false;
                            }
                            return !isTrackFreeInRange(tr, droppedStartSec, spanEndSec);
                        });
                    }
                    removeTrackClips(sliceClipsToRemove);
                    replaced = targetTrack.overwriteClip(fullItem, droppedStartTicks);
                } finally {
                    if (savedAudioLocks) {
                        restoreTrackLocks(savedAudioLocks);
                    }
                    if (savedVideoLocks) {
                        restoreTrackLocks(savedVideoLocks);
                    }
                }

                if (replaced === false) {
                    return errResult("UPGRADE_FAILED", "Could not replace dropped slice with full source handles.");
                }

                if (wantsVideoOnly && seq.audioTracks) {
                    var extraAudio = collectNewlyLandedClips(seq.audioTracks, "A", normOrig, preAudioCounts);
                    if (extraAudio.length) removeTrackClips(extraAudio);
                }
                if (wantsAudioOnly && seq.videoTracks) {
                    var extraVideo = collectNewlyLandedClips(seq.videoTracks, "V", normOrig, preVideoCounts);
                    if (extraVideo.length) removeTrackClips(extraVideo);
                }

                if (hasTrim) {
                    var landedV = !wantsAudioOnly && seq.videoTracks ? collectNewlyLandedClips(seq.videoTracks, "V", normOrig, preVideoCounts) : [];
                    var landedA = !wantsVideoOnly && seq.audioTracks ? collectNewlyLandedClips(seq.audioTracks, "A", normOrig, preAudioCounts) : [];
                    for (var lv = 0; lv < landedV.length; lv++) {
                        applyTimelineClipTrim(landedV[lv].clip, opts.inSeconds, opts.outSeconds, true);
                    }
                    for (var la = 0; la < landedA.length; la++) {
                        applyTimelineClipTrim(landedA[la].clip, opts.inSeconds, opts.outSeconds, false);
                    }
                }

                if (!wantsVideoOnly && opts.gainDb !== null && opts.gainDb !== 0 && seq.audioTracks) {
                    var landedAudioGain = collectNewlyLandedClips(seq.audioTracks, "A", normOrig, preAudioCounts);
                    var appliedGain = false;
                    for (var ga = 0; ga < landedAudioGain.length; ga++) {
                        if (setTrackItemGainDb(landedAudioGain[ga].clip, opts.gainDb)) {
                            appliedGain = true;
                        }
                    }
                    if (!appliedGain) {
                        for (var at = 0; at < seq.audioTracks.numTracks; at++) {
                            if (applyGainOnTrackAtStart(seq.audioTracks[at], droppedStartSec, originalPath, opts.gainDb, droppedStartTicks)) {
                                break;
                            }
                        }
                    }
                }

                removeTempProjectItem(proj, tempSliceItem);

                var trackName = resolveTrackName(targetTrack, targetKind, targetIndex);

                return okResult({
                    upgraded: true,
                    clipName: String(fullItem.name || ""),
                    trackName: trackName,
                    streamModeApplied: streamMode,
                    timecode: formatTimecode(seq, droppedStartTime),
                    durationSeconds: rangeInfo.durationSeconds
                });
            } catch (e) {
                return errResult("UPGRADE_ERROR", "Failed restoring source handles: " + e.toString());
            }
        },

        prepareImageDragDuration: function (filePath, durationSec) {
            try {
                var dur = Number(durationSec);
                var proj = app.project;
                var seq = proj ? proj.activeSequence : null;
                var prefApplied = false;
                if (isFinite(dur) && dur > 0) {
                    prefApplied = saveAndApplyStillImageDurationPref(dur, seq);
                }
                return okResult({ prepared: prefApplied });
            } catch (e) {
                return okResult({ prepared: false });
            }
        },

        restoreImageDragDuration: function () {
            try {
                return okResult({ restored: restoreStillImageDurationPref() });
            } catch (e) {
                return okResult({ restored: false });
            }
        },

        projectUsage: function () {
            try {
                var project = app.project;
                if (!project || !project.sequences) return errResult("NO_PROJECT", "Open a Premiere project.");
                var paths = [], seen = {};
                function scan(tracks) {
                    if (!tracks) return;
                    for (var t = 0; t < tracks.numTracks; t++) {
                        var clips = tracks[t].clips;
                        for (var c = 0; c < clips.numItems; c++) {
                            try {
                                var item = clips[c].projectItem;
                                if (!item || !item.getMediaPath) continue;
                                var path = item.getMediaPath();
                                if (path && !seen["_" + path]) {
                                    seen["_" + path] = true;
                                    paths.push(path);
                                }
                            } catch (unsupported) {}
                        }
                    }
                }
                for (var i = 0; i < project.sequences.numSequences; i++) {
                    var seq = project.sequences[i];
                    scan(seq.audioTracks);
                    scan(seq.videoTracks);
                }
                return okResult({ paths: paths, name: project.name || "Current project" });
            } catch (e) {
                return errResult("USAGE_ERROR", String(e));
            }
        },

        snapshotSequenceClips: function (filePath) {
            try {
                var proj = app.project;
                var seq = proj ? proj.activeSequence : null;
                var counts = {};
                var totalMatched = 0;
                if (!proj || !seq || (!seq.audioTracks && !seq.videoTracks)) {
                    return okResult({ hasSequence: false, counts: counts, totalMatched: 0 });
                }
                var normTarget = resolveNormalizedPath(filePath);
                totalMatched += scanTrackCollectionCounts(seq.videoTracks, "V", normTarget, counts);
                totalMatched += scanTrackCollectionCounts(seq.audioTracks, "A", normTarget, counts);
                return okResult({
                    hasSequence: Boolean(seq),
                    counts: counts,
                    totalMatched: totalMatched
                });
            } catch (e) {
                return errResult("SNAPSHOT_ERROR", "Failed snapshotting sequence clips: " + e.toString());
            }
        },

        pickBackupSavePath: function (defaultName) {
            try {
                var fileTitle = String(defaultName || "openImport-backup.json");
                var seedFile = new File(fileTitle);
                var picked = typeof seedFile.saveDlg === "function"
                    ? seedFile.saveDlg("Export openImport Backup", "JSON Files:*.json")
                    : File.saveDialog("Export openImport Backup", "JSON Files:*.json");
                if (!picked) {
                    return okResult({ cancelled: true, path: "" });
                }
                return okResult({ cancelled: false, path: String(picked.fsName || "") });
            } catch (e) {
                return errResult("SAVE_DIALOG_ERROR", "Could not open backup save dialog: " + e.toString());
            }
        },

        pickBackupOpenPath: function () {
            try {
                var picked = File.openDialog("Import openImport Backup", "JSON Files:*.json;All Files:*.*", false);
                if (!picked) {
                    return okResult({ cancelled: true, path: "" });
                }
                var target = picked instanceof Array ? picked[0] : picked;
                return okResult({
                    cancelled: !target,
                    path: target ? String(target.fsName || "") : ""
                });
            } catch (e) {
                return errResult("OPEN_DIALOG_ERROR", "Could not open backup import dialog: " + e.toString());
            }
        },

        applyGainToDroppedClip: applyDroppedMediaOptionsImpl,
        applyDroppedMediaOptions: applyDroppedMediaOptionsImpl,

        upgradeDroppedMogrtToTimeline: function (slicePath, mogrtPath, optionsJson) {
            try {
                var proj = app.project;
                var seq = proj ? proj.activeSequence : null;
                if (!proj || !seq || !seq.videoTracks) {
                    return okResult({ upgraded: false, reason: "NO_SEQUENCE" });
                }
                if (typeof seq.importMGT !== "function") {
                    return errResult("MOGRT_UNSUPPORTED", "This Premiere Pro version does not support scripting importMGT.");
                }
                var normSlice = resolveNormalizedPath(slicePath);
                var matchedVideo = findLatestMatchingClip(seq.videoTracks, "V", normSlice);
                if (!matchedVideo) {
                    return okResult({ upgraded: false, reason: "NOT_FOUND_YET" });
                }
                var fsFile = new File(mogrtPath);
                if (!fsFile.exists) {
                    return errResult("FILE_MISSING", "MOGRT file does not exist on disk: " + mogrtPath);
                }
                var nativeMogrtPath = String(fsFile.fsName || mogrtPath);
                if (File.fs === "Windows") {
                    nativeMogrtPath = nativeMogrtPath.replace(/\//g, "\\");
                }
                var droppedStartTime = matchedVideo.clip.start;
                var droppedStartTicks = droppedStartTime ? droppedStartTime.ticks : "0";
                var droppedStartSec = droppedStartTime ? Number(droppedStartTime.seconds) : 0;
                var vidOffset = matchedVideo.trackIndex;
                var tempSliceItem = matchedVideo.clip.projectItem;
                var pickedA = seq.audioTracks ? pickBestEmptyTrack(seq.audioTracks, droppedStartSec, droppedStartSec + 4, false) : null;
                var audOffset = pickedA ? pickedA.index : 0;

                removeTrackClips([matchedVideo]);
                var mgtItem = seq.importMGT(nativeMogrtPath, droppedStartTicks, vidOffset, audOffset);
                if (!mgtItem && audOffset !== 0) {
                    mgtItem = seq.importMGT(nativeMogrtPath, droppedStartTicks, vidOffset, 0);
                }
                if (!mgtItem && droppedStartTime) {
                    mgtItem = seq.importMGT(nativeMogrtPath, droppedStartTime, vidOffset, 0);
                }
                removeTempProjectItem(proj, tempSliceItem);
                if (!mgtItem) {
                    return errResult("MOGRT_IMPORT_FAILED", "Premiere Pro could not place MOGRT onto timeline.");
                }
                var targetTrack = seq.videoTracks && seq.videoTracks[vidOffset] ? seq.videoTracks[vidOffset] : matchedVideo.track;
                var trackName = resolveTrackName(targetTrack, "V", vidOffset);
                return okResult({
                    upgraded: true,
                    clipName: String(mgtItem.name || fsFile.displayName || "MOGRT"),
                    trackName: trackName,
                    timecode: formatTimecode(seq, droppedStartTime),
                    durationSeconds: getTimelineClipDurationSec(mgtItem)
                });
            } catch (eUpgradeMgt) {
                return errResult("MOGRT_UPGRADE_ERROR", "Failed placing dropped MOGRT: " + eUpgradeMgt.toString());
            }
        }
    };
})();
