(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});

  var CATEGORY_DEFS = [
    {
      id: "cinematic",
      label: "Cinematic",
      audioOnly: true,
      pattern: /\b(cinematic|cine|trailer|epic|braam|horn|dramatic|stinger|orchestral|boom)\b/i
    },
    {
      id: "impact",
      label: "Impact",
      audioOnly: true,
      pattern: /\b(impact|hit|slam|punch|boom|thud|thump|smash|crash|bang|kick|stomp)\b/i
    },
    {
      id: "whoosh",
      label: "Whoosh",
      audioOnly: true,
      pattern: /\b(whoosh|woosh|whooosh|swoosh|swish|whip|passby|flyby|sweep)\b/i
    },
    {
      id: "riser",
      label: "Riser",
      audioOnly: true,
      pattern: /\b(riser|rise|swell|build|buildup|tension|reverse|upward)\b/i
    },
    {
      id: "ui",
      label: "UI",
      audioOnly: true,
      pattern: /\b(ui|click|pop|blip|beep|tick|tap|hover|select|notify|notification|switch|coin|button|chime)\b/i
    },
    {
      id: "transition",
      label: "Transition",
      audioOnly: true,
      pattern: /\b(transition|trans|glitch|stutter|zap|warp|flash)\b/i
    },
    {
      id: "foley",
      label: "Foley",
      audioOnly: true,
      pattern: /\b(foley|footstep|step|cloth|door|paper|glass|metal|wood|creak|key|type|typing|shutter|camera|zip)\b/i
    },
    {
      id: "ambience",
      label: "Ambience",
      audioOnly: true,
      pattern: /\b(ambience|ambient|atmos|atmosphere|room|wind|rain|crowd|drone|pad|texture|nature|city|traffic)\b/i
    },
    {
      id: "bass",
      label: "Bass",
      audioOnly: true,
      pattern: /\b(sub|bass|drop|808|low|rumble|downer)\b/i
    },
    {
      id: "vocal",
      label: "Vocal",
      audioOnly: true,
      pattern: /\b(vocal|voice|laugh|scream|breath|gasp|sigh|chant|hey|yeah)\b/i
    },
    {
      id: "music",
      label: "Music",
      pattern: /\b(music|bgm|soundtrack|score|song|instrumental|lofi|lo\s*fi|synthwave|hip\s*hop|edm|jingle|backing\s*track)\b/i
    },
    {
      id: "overlay",
      label: "Overlay",
      pattern: /\b(overlay|overlays|light\s*leak|lightleak|light\s*leaks|bokeh|lens\s*flare|lensflare|film\s*burn|filmburn|film\s*grain|filmgrain|vignette)\b/i,
      videoPattern: /\b(overlay|overlays|light\s*leak|lightleak|leak|leaks|bokeh|flare|flares|grain|dust|spark|sparks|particle|particles|smoke|fog|matte|scratches|burn|burns|glow|prism|hud|swirl|alpha)\b/i
    },
    {
      id: "video-transition",
      label: "Video Transition",
      pattern: /\b(video\s*transition|video\s*transitions|video\s*trans|vfx\s*transition|motion\s*transition)\b/i,
      videoPattern: /\b(video\s*transition|transition|transitions|trans|wipe|dissolve|luma|whip\s*pan|zoom|glitch|flash|spin|slide|push|reveal|stinger)\b/i
    },
    {
      id: "green-screen",
      label: "Green Screen",
      pattern: /\b(green\s*screen|greenscreen|chroma\s*key|chromakey|chroma|blue\s*screen|bluescreen|keying)\b/i,
      videoPattern: /\b(green\s*screen|greenscreen|chroma\s*key|chromakey|chroma|blue\s*screen|bluescreen|keying|keyed)\b/i
    },
    {
      id: "loop",
      label: "Loop",
      pattern: /\b(loop|loops|looping|loopable|looped|repeat|repeating|continuous|tileable|endless)\b/i
    },
    {
      id: "footage",
      label: "Footage",
      pattern: /\b(footage|b\s*roll|broll|stock\s*video|raw\s*video|video\s*clip)\b/i,
      videoPattern: /\b(footage|b\s*roll|broll|stock|clip|clips|camera|cam|raw|aerial|timelapse|time\s*lapse|slow\s*mo|slowmo|slomo|vlog|shot|scene|4k|1080p|uhd|video)\b/i,
      videoFallback: true
    },
    {
      id: "graphic",
      label: "Graphic",
      imageOnly: true,
      pattern: /\b(graphic|graphics|gfx|vector|svg|logo|badge|title|lower\s*third|lowerthird|overlay|frame|border|callout|mockup|ui\s*kit|banner|poster|sticker|illustration)\b/i
    },
    {
      id: "texture",
      label: "Texture",
      imageOnly: true,
      pattern: /\b(texture|textures|grunge|grain|paper|fabric|wood|metal|concrete|marble|noise|scratch|scratches|overlay|bokeh|flare|dust|smoke|lut)\b/i
    },
    {
      id: "background",
      label: "Background",
      imageOnly: true,
      pattern: /\b(background|backgrounds|bg|backdrop|wallpaper|gradient|matte|sky|studio|canvas|pattern|tile)\b/i
    },
    {
      id: "photo",
      label: "Photo",
      imageOnly: true,
      pattern: /\b(photo|photos|photograph|portrait|landscape|dsc|img_\d+|pxl|raw|camera|shot|still|stills|scene)\b/i
    },
    {
      id: "icon",
      label: "Icon",
      imageOnly: true,
      pattern: /\b(icon|icons|ico|glyph|emoji|symbol|cursor|pointer|arrow|btn|button)\b/i
    },
    {
      id: "image",
      label: "Image",
      imageOnly: true,
      pattern: /\b(image|images|pic|pics|picture|pictures|artwork|render)\b/i,
      imageFallback: true
    },
    {
      id: "mogrt",
      label: "MOGRT",
      mogrtOnly: true,
      pattern: /.*/i
    }
  ];

  var cacheByAsset = typeof WeakMap === "function" ? new WeakMap() : null;

  function analyzeWaveform(peaks, durationSec) {
    if (!Array.isArray(peaks) || peaks.length < 8) {
      return null;
    }
    var n = peaks.length;
    var maxPeak = 0;
    var maxIndex = 0;
    var sum = 0;
    var earlyEnd = Math.max(1, Math.floor(n * 0.25));
    var lateStart = Math.min(n - 1, Math.floor(n * 0.72));
    var earlySum = 0;
    var midSum = 0;
    var lateSum = 0;

    for (var i = 0; i < n; i++) {
      var v = Math.abs(Number(peaks[i]) || 0);
      sum += v;
      if (v > maxPeak) {
        maxPeak = v;
        maxIndex = i;
      }
      if (i < earlyEnd) {
        earlySum += v;
      } else if (i >= lateStart) {
        lateSum += v;
      } else {
        midSum += v;
      }
    }

    if (maxPeak <= 0.001) {
      return null;
    }

    var avg = sum / n;
    var earlyAvg = earlySum / earlyEnd;
    var midCount = Math.max(1, lateStart - earlyEnd);
    var midAvg = midSum / midCount;
    var lateAvg = lateSum / Math.max(1, n - lateStart);

    return {
      durationSec: Number(durationSec) || 0,
      maxPeak: maxPeak,
      peakRatio: maxIndex / Math.max(1, n - 1),
      crest: maxPeak / (avg + 0.001),
      earlyAvg: earlyAvg,
      midAvg: midAvg,
      lateAvg: lateAvg
    };
  }

  function scoreWaveform(wf) {
    var scores = Object.create(null);
    if (!wf) {
      return scores;
    }

    // Impact: sharp transient near the start + decay tail
    if (wf.peakRatio <= 0.28 && wf.crest >= 2.0 && wf.earlyAvg > wf.lateAvg * 1.6) {
      scores.impact = 3.2;
    } else if (wf.peakRatio <= 0.35 && wf.earlyAvg > wf.lateAvg * 1.4) {
      scores.impact = 2.2;
    }

    // Riser: energy builds steadily toward the end
    if (wf.peakRatio >= 0.65 && wf.lateAvg > wf.earlyAvg * 1.75) {
      scores.riser = 3.4;
    } else if (wf.peakRatio >= 0.58 && wf.lateAvg > wf.earlyAvg * 1.45) {
      scores.riser = 2.2;
    }

    // Whoosh: symmetric bell/diamond swell peaking in the middle
    if (
      wf.peakRatio >= 0.25 &&
      wf.peakRatio <= 0.72 &&
      wf.midAvg > wf.earlyAvg * 1.35 &&
      wf.midAvg > wf.lateAvg * 1.35
    ) {
      scores.whoosh = 3.0;
    }

    // UI: very short & spiky
    if (wf.durationSec > 0 && wf.durationSec <= 0.65 && wf.crest >= 2.1) {
      scores.ui = 2.6;
    }

    // Cinematic: longer dramatic body with strong energy
    if (wf.durationSec >= 1.5 && wf.maxPeak >= 0.5 && wf.midAvg >= 0.2) {
      scores.cinematic = 2.2;
    }

    // Ambience: long, steady, low-crest sustained texture
    if (wf.durationSec >= 4.0 && wf.crest < 2.2 && wf.earlyAvg > 0.14 && wf.lateAvg > 0.14) {
      scores.ambience = 2.8;
    }

    return scores;
  }

  function buildCacheKey(asset) {
    var peaks = asset.peaks;
    var peakSig = "";
    if (Array.isArray(peaks) && peaks.length > 0) {
      var len = peaks.length;
      peakSig =
        len +
        ":" +
        peaks[0] +
        ":" +
        peaks[len >> 2] +
        ":" +
        peaks[len >> 1] +
        ":" +
        peaks[(len * 3) >> 2] +
        ":" +
        peaks[len - 1];
    }
    var mediaTag =
      asset.mediaType === "image"
        ? "image"
        : asset.mediaType === "video"
          ? "video"
          : "audio";
    return (
      mediaTag +
      "\x00" +
      (asset.name || "") +
      "\x00" +
      (asset.folder || "") +
      "\x00" +
      (Number(asset.durationSec) || 0) +
      "\x00" +
      peakSig
    );
  }

  function defineHiddenProp(obj, prop, val) {
    try {
      if (!Object.prototype.hasOwnProperty.call(obj, prop)) {
        Object.defineProperty(obj, prop, {
          value: val,
          writable: true,
          enumerable: false,
          configurable: true
        });
      } else {
        obj[prop] = val;
      }
    } catch (e) {
      // Ignore frozen/non-extensible asset objects; WeakMap still caches them
    }
  }

  function getCachedIds(asset, key) {
    if (cacheByAsset && cacheByAsset.has(asset)) {
      var entry = cacheByAsset.get(asset);
      if (!entry || entry.key !== key || entry.peaksRef !== asset.peaks) {
        return null;
      }
      return Array.isArray(entry.ids) ? entry.ids : null;
    }
    if (asset._catKey === key && Array.isArray(asset._catIds)) {
      return asset._catIds;
    }
    return null;
  }

  function setCachedIds(asset, key, matched) {
    if (cacheByAsset) {
      cacheByAsset.set(asset, { key: key, peaksRef: asset.peaks, ids: matched });
    }
    defineHiddenProp(asset, "_catKey", key);
    defineHiddenProp(asset, "_catIds", matched);
  }

  function detectForAsset(asset) {
    if (!asset) {
      return [];
    }
    var key = buildCacheKey(asset);
    var cached = getCachedIds(asset, key);
    if (cached) {
      if (asset._catKey !== key || asset._catIds !== cached) {
        defineHiddenProp(asset, "_catKey", key);
        defineHiddenProp(asset, "_catIds", cached);
      }
      return cached;
    }

    var mediaType =
      asset.mediaType === "mogrt"
        ? "mogrt"
        : asset.mediaType === "image"
          ? "image"
          : asset.mediaType === "video"
            ? "video"
            : "audio";
    var isMogrt = mediaType === "mogrt";
    var isVideo = mediaType === "video";
    var isImage = mediaType === "image";
    var isAudio = mediaType === "audio";
    var text = ((asset.name || "") + " " + (asset.folder || ""))
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[_\-./\\]+/g, " ")
      .trim();
    var wf = isAudio ? analyzeWaveform(asset.peaks, asset.durationSec) : null;
    var wfScores = scoreWaveform(wf);
    var matched = [];
    var matchedMap = Object.create(null);

    for (var i = 0; i < CATEGORY_DEFS.length; i++) {
      var def = CATEGORY_DEFS[i];
      if (def.audioOnly && !isAudio) {
        continue;
      }
      if (def.imageOnly && !isImage) {
        continue;
      }
      if (def.mogrtOnly && !isMogrt) {
        continue;
      }
      if ((isImage && !def.imageOnly) || (isMogrt && !def.mogrtOnly)) {
        continue;
      }
      var nameMatched = def.pattern.test(text);
      var videoMatched = isVideo && def.videoPattern ? def.videoPattern.test(text) : false;
      var wfScore = isAudio ? wfScores[def.id] || 0 : 0;
      var fallbackVideoMatch = false;
      if (isVideo && def.videoFallback && !nameMatched && !videoMatched) {
        fallbackVideoMatch =
          !matchedMap["music"] &&
          !matchedMap["overlay"] &&
          !matchedMap["video-transition"] &&
          !matchedMap["green-screen"] &&
          !matchedMap["loop"];
      }
      var fallbackImageMatch = false;
      if (isImage && def.imageFallback && !nameMatched) {
        fallbackImageMatch =
          !matchedMap["graphic"] &&
          !matchedMap["texture"] &&
          !matchedMap["background"] &&
          !matchedMap["photo"] &&
          !matchedMap["icon"];
      }

      // Keep keyword/name matches stable regardless of decoded waveform shape;
      // waveform heuristics only add matching categories for audio when peaks exist.
      if (nameMatched || videoMatched || fallbackVideoMatch || fallbackImageMatch || wfScore >= 2.5) {
        matched.push(def.id);
        matchedMap[def.id] = true;
      }
    }

    setCachedIds(asset, key, matched);
    return matched;
  }

  function invalidate(asset) {
    if (!asset) {
      return;
    }
    if (cacheByAsset) {
      cacheByAsset.delete(asset);
    }
    try {
      if (Object.prototype.hasOwnProperty.call(asset, "_catKey")) {
        asset._catKey = undefined;
      }
      if (Object.prototype.hasOwnProperty.call(asset, "_catIds")) {
        asset._catIds = undefined;
      }
    } catch (e) {
      // Ignore frozen/non-extensible asset objects
    }
  }

  function getCategoryLabel(categoryId) {
    if (!categoryId || categoryId === "all") {
      return "All";
    }
    if (categoryId === "favorites") {
      return "★ Fav";
    }
    if (categoryId === "recent") {
      return "Recent";
    }
    for (var i = 0; i < CATEGORY_DEFS.length; i++) {
      if (CATEGORY_DEFS[i].id === categoryId) {
        return CATEGORY_DEFS[i].label;
      }
    }
    return categoryId;
  }

  function matches(asset, categoryId) {
    if (!categoryId || categoryId === "all") {
      return true;
    }
    if (categoryId === "favorites") {
      return Boolean(asset && asset.favorite);
    }
    if (categoryId === "recent") {
      return Boolean(asset && asset.lastUsedAt > 0);
    }
    return detectForAsset(asset).indexOf(categoryId) !== -1;
  }

  function getDefaultOrder() {
    var order = ["favorites", "recent"];
    for (var i = 0; i < CATEGORY_DEFS.length; i++) {
      order.push(CATEGORY_DEFS[i].id);
    }
    return order;
  }

  function normalizeOrder(rawOrder) {
    var defaults = getDefaultOrder();
    var validSet = Object.create(null);
    for (var i = 0; i < defaults.length; i++) {
      validSet[defaults[i]] = true;
    }

    var result = [];
    var seen = Object.create(null);
    if (Array.isArray(rawOrder)) {
      for (var j = 0; j < rawOrder.length; j++) {
        if (typeof rawOrder[j] !== "string") {
          continue;
        }
        var id = rawOrder[j].trim().toLowerCase();
        if (id && validSet[id] && !seen[id]) {
          seen[id] = true;
          result.push(id);
        }
      }
    }

    for (var k = 0; k < defaults.length; k++) {
      if (!seen[defaults[k]]) {
        seen[defaults[k]] = true;
        result.push(defaults[k]);
      }
    }
    return result;
  }

  /**
   * Returns ordered chip descriptors for categories present in `assets`.
   * Honors `options.order` (anchoring "all" first) and optionally preserves
   * `options.activeCategory` with count 0 if absent.
   */
  function collectAvailableChips(assets, options) {
    var list = Array.isArray(assets) ? assets : [];
    var activeCat = options && options.activeCategory ? String(options.activeCategory) : "all";
    var orderedIds = normalizeOrder(options && options.order);
    var counts = Object.create(null);
    var favCount = 0;
    var recentCount = 0;

    for (var i = 0; i < list.length; i++) {
      var asset = list[i];
      if (asset.favorite) {
        favCount++;
      }
      if (asset.lastUsedAt > 0) {
        recentCount++;
      }
      var cats = detectForAsset(asset);
      for (var j = 0; j < cats.length; j++) {
        counts[cats[j]] = (counts[cats[j]] || 0) + 1;
      }
    }

    var activeIncluded = activeCat === "all";
    var chips = [{ id: "all", label: "All", count: list.length }];

    for (var k = 0; k < orderedIds.length; k++) {
      var id = orderedIds[k];
      var count = id === "favorites" ? favCount : id === "recent" ? recentCount : counts[id] || 0;
      if (count > 0 || activeCat === id) {
        chips.push({ id: id, label: getCategoryLabel(id), count: count });
        if (activeCat === id) {
          activeIncluded = true;
        }
      }
    }

    if (!activeIncluded) {
      chips.push({ id: activeCat, label: getCategoryLabel(activeCat), count: counts[activeCat] || 0 });
    }
    return chips;
  }

  OpenImport.Categories = {
    DEFS: CATEGORY_DEFS,
    analyzeWaveform: analyzeWaveform,
    detectForAsset: detectForAsset,
    invalidate: invalidate,
    getLabel: getCategoryLabel,
    getDefaultOrder: getDefaultOrder,
    normalizeOrder: normalizeOrder,
    matches: matches,
    collectAvailableChips: collectAvailableChips
  };
})(window);
