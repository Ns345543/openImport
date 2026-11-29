(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});

  var CATEGORY_DEFS = [
    {
      id: "cinematic",
      label: "Cinematic",
      pattern: /\b(cinematic|cine|trailer|epic|braam|horn|dramatic|stinger|orchestral|boom)\b/i
    },
    {
      id: "impact",
      label: "Impact",
      pattern: /\b(impact|hit|slam|punch|boom|thud|thump|smash|crash|bang|kick|stomp)\b/i
    },
    {
      id: "whoosh",
      label: "Whoosh",
      pattern: /\b(whoosh|woosh|whooosh|swoosh|swish|whip|passby|flyby|sweep)\b/i
    },
    {
      id: "riser",
      label: "Riser",
      pattern: /\b(riser|rise|swell|build|buildup|tension|reverse|upward)\b/i
    },
    {
      id: "ui",
      label: "UI",
      pattern: /\b(ui|click|pop|blip|beep|tick|tap|hover|select|notify|notification|switch|coin|button|chime)\b/i
    },
    {
      id: "transition",
      label: "Transition",
      pattern: /\b(transition|trans|glitch|stutter|zap|warp|flash)\b/i
    },
    {
      id: "foley",
      label: "Foley",
      pattern: /\b(foley|footstep|step|cloth|door|paper|glass|metal|wood|creak|key|type|typing|shutter|camera|zip)\b/i
    },
    {
      id: "ambience",
      label: "Ambience",
      pattern: /\b(ambience|ambient|atmos|atmosphere|room|wind|rain|crowd|drone|pad|texture|nature|city|traffic)\b/i
    },
    {
      id: "bass",
      label: "Bass",
      pattern: /\b(sub|bass|drop|808|low|rumble|downer)\b/i
    },
    {
      id: "vocal",
      label: "Vocal",
      pattern: /\b(vocal|voice|laugh|scream|breath|gasp|sigh|chant|hey|yeah)\b/i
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

  function detectForAsset(asset) {
    if (!asset) {
      return [];
    }
    if (cacheByAsset && cacheByAsset.has(asset)) {
      return cacheByAsset.get(asset);
    }

    var text = ((asset.name || "") + " " + (asset.folder || ""))
      .replace(/[_\-.]+/g, " ")
      .trim();
    var wf = analyzeWaveform(asset.peaks, asset.durationSec);
    var wfScores = scoreWaveform(wf);
    var matched = [];

    for (var i = 0; i < CATEGORY_DEFS.length; i++) {
      var def = CATEGORY_DEFS[i];
      var nameMatched = def.pattern.test(text);
      var wfScore = wfScores[def.id] || 0;

      // Guard against mis-tagged risers when waveform is clearly front-loaded impact
      if (def.id === "riser" && nameMatched && wf && wf.peakRatio <= 0.26 && wf.earlyAvg > wf.lateAvg * 1.7) {
        nameMatched = false;
      }

      if (nameMatched || wfScore >= 2.5) {
        matched.push(def.id);
      }
    }

    if (cacheByAsset) {
      cacheByAsset.set(asset, matched);
    }
    return matched;
  }

  function invalidate(asset) {
    if (cacheByAsset && asset) {
      cacheByAsset.delete(asset);
    }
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

  /**
   * Returns ordered chip descriptors for categories present in `assets`.
   */
  function collectAvailableChips(assets) {
    var list = Array.isArray(assets) ? assets : [];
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

    var chips = [{ id: "all", label: "All", count: list.length }];
    if (favCount > 0) {
      chips.push({ id: "favorites", label: "★ Fav", count: favCount });
    }
    if (recentCount > 0) {
      chips.push({ id: "recent", label: "Recent", count: recentCount });
    }
    for (var k = 0; k < CATEGORY_DEFS.length; k++) {
      var def = CATEGORY_DEFS[k];
      if (counts[def.id]) {
        chips.push({ id: def.id, label: def.label, count: counts[def.id] });
      }
    }
    return chips;
  }

  OpenImport.Categories = {
    DEFS: CATEGORY_DEFS,
    analyzeWaveform: analyzeWaveform,
    detectForAsset: detectForAsset,
    invalidate: invalidate,
    matches: matches,
    collectAvailableChips: collectAvailableChips
  };
})(window);
