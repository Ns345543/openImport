(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});

  function getAccentStyle() {
    if (OpenImport.Theme && typeof OpenImport.Theme.getAccent === "function") {
      return OpenImport.Theme.getAccent();
    }
    return {
      hex: "#e58e26",
      softRgba: "rgba(229, 142, 38, 0.14)",
      barPlayedRgba: "rgba(229, 142, 38, 0.96)",
      barActiveWashRgba: "rgba(229, 142, 38, 0.36)",
      barRangeActiveRgba: "rgba(229, 142, 38, 0.54)"
    };
  }

  /**
   * Draws detailed real-audio waveforms (or crisp video timeline strips when peaks are absent)
   * on a row or tile's <canvas> with center zero-axis line, playhead sweep,
   * Premiere-style [In, Out] brackets, dB gain scaling with headroom clip-cap highlights,
   * and zoomed [startRatio, endRatio] windowing.
   */
  function drawWaveform(canvas, peaks, progressRatio, isActive, isMissing, range, gainDb, viewWindow, drawOptions) {
    if (!canvas) {
      return;
    }
    var ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }

    var accent = getAccentStyle();
    var dpr = Math.min(2, global.devicePixelRatio || 1);
    var cssWidth = canvas.clientWidth || 120;
    var cssHeight = canvas.clientHeight || 28;
    var targetW = Math.max(1, Math.floor(cssWidth * dpr));
    var targetH = Math.max(1, Math.floor(cssHeight * dpr));

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.clearRect(0, 0, targetW, targetH);

    var viewStart = 0;
    var viewEnd = 1;
    if (
      viewWindow &&
      typeof viewWindow.startRatio === "number" &&
      typeof viewWindow.endRatio === "number" &&
      isFinite(viewWindow.startRatio) &&
      isFinite(viewWindow.endRatio) &&
      viewWindow.endRatio > viewWindow.startRatio
    ) {
      viewStart = Math.max(0, Math.min(0.9999, viewWindow.startRatio));
      viewEnd = Math.max(viewStart + 0.0001, Math.min(1, viewWindow.endRatio));
    }
    var viewSpan = viewEnd - viewStart;

    function toViewNorm(ratio) {
      return (ratio - viewStart) / viewSpan;
    }

    var gainDbNum = typeof gainDb === "number" && isFinite(gainDb) ? Math.max(-48, Math.min(15, gainDb)) : 0;
    var gainLinear = gainDbNum <= -96 ? 0 : Math.pow(10, gainDbNum / 20);

    var hasRange =
      range &&
      typeof range.inRatio === "number" &&
      typeof range.outRatio === "number" &&
      range.outRatio > range.inRatio;

    var inRatio = hasRange ? Math.max(0, Math.min(1, range.inRatio)) : 0;
    var outRatio = hasRange ? Math.max(0, Math.min(1, range.outRatio)) : 1;

    if (hasRange) {
      var visIn = Math.max(viewStart, inRatio);
      var visOut = Math.min(viewEnd, outRatio);
      if (visOut > visIn) {
        var visInNorm = toViewNorm(visIn);
        var visOutNorm = toViewNorm(visOut);
        var rx = visInNorm * targetW;
        var rw = Math.max(2 * dpr, (visOutNorm - visInNorm) * targetW);
        ctx.fillStyle = accent.softRgba;
        ctx.fillRect(rx, 0, rw, targetH);
      }
    }

    var midY = targetH / 2;
    // Subtle Premiere-style zero-crossing center reference line
    ctx.fillStyle = isMissing ? "rgba(217, 83, 79, 0.25)" : "rgba(255, 255, 255, 0.12)";
    ctx.fillRect(0, Math.floor(midY), targetW, Math.max(1, Math.round(dpr * 0.6)));

    if (Array.isArray(peaks) && peaks.length) {
      var count = peaks.length;
      // Downsample evenly only if canvas pixels are tighter than visible peak count
      var maxBars = Math.max(24, Math.floor(cssWidth * 1.15));
      var visiblePeakCount = Math.max(1, Math.round(viewSpan * count));
      var renderCount =
        viewSpan < 0.9999
          ? Math.min(count, Math.max(Math.min(count, 24), Math.min(visiblePeakCount, maxBars)))
          : Math.min(count, maxBars);
      var slotW = targetW / renderCount;
      var barW = Math.max(1, Math.min(2 * dpr, slotW * 0.78));
      var maxHalfH = Math.max(2 * dpr, (targetH - 4 * dpr) / 2);
      var clampedProgress = Math.max(0, Math.min(1, progressRatio || 0));
      var playedLimit = isActive ? toViewNorm(clampedProgress) * renderCount : -1;
      var prevFill = "";
      var clippedBars = [];

      for (var i = 0; i < renderCount; i++) {
        var f0 = viewStart + (i / renderCount) * viewSpan;
        var f1 = viewStart + ((i + 1) / renderCount) * viewSpan;
        var srcStart = Math.max(0, Math.min(count - 1, Math.floor(f0 * count)));
        var srcEnd = Math.max(srcStart + 1, Math.min(count, Math.floor(f1 * count)));
        var peak = 0;
        for (var s = srcStart; s < srcEnd; s++) {
          if (peaks[s] > peak) {
            peak = peaks[s];
          }
        }
        var scaledPeak = peak * gainLinear;
        var isClipped = gainDbNum > 0 && scaledPeak > 1;
        var amp = Math.max(0.015, Math.min(1, scaledPeak));
        var halfH = Math.max(1, amp * maxHalfH);
        var x = i * slotW + (slotW - barW) * 0.5;
        var y = midY - halfH;
        var barCenterRatio = viewStart + ((i + 0.5) / renderCount) * viewSpan;
        var insideRange = !hasRange || (barCenterRatio >= inRatio && barCenterRatio <= outRatio);

        var nextFill;
        if (isMissing) {
          nextFill = "rgba(217, 83, 79, 0.45)";
        } else if (isActive && i <= playedLimit && insideRange) {
          nextFill = accent.barPlayedRgba;
        } else if (hasRange && insideRange) {
          nextFill = isActive ? accent.barRangeActiveRgba : "rgba(235, 238, 244, 0.85)";
        } else if (hasRange && !insideRange) {
          nextFill = "rgba(205, 210, 218, 0.16)";
        } else if (isActive) {
          nextFill = accent.barActiveWashRgba;
        } else {
          nextFill = "rgba(216, 220, 226, 0.56)";
        }

        if (nextFill !== prevFill) {
          ctx.fillStyle = nextFill;
          prevFill = nextFill;
        }
        ctx.fillRect(x, y, barW, halfH * 2);

        if (isClipped && !isMissing) {
          clippedBars.push({
            x: x,
            y: y,
            w: barW,
            h: halfH * 2,
            inside: insideRange
          });
        }
      }

      if (clippedBars.length) {
        var clipCapPx = Math.max(1, Math.min(2, Math.round(dpr)));
        var lastCapFill = "";
        for (var c = 0; c < clippedBars.length; c++) {
          var cb = clippedBars[c];
          var capHeight = Math.min(clipCapPx, cb.h * 0.5);
          var capFill = cb.inside ? "rgba(255, 110, 92, 0.92)" : "rgba(255, 110, 92, 0.38)";
          if (capFill !== lastCapFill) {
            ctx.fillStyle = capFill;
            lastCapFill = capFill;
          }
          ctx.fillRect(cb.x, cb.y, cb.w, capHeight);
          ctx.fillRect(cb.x, cb.y + cb.h - capHeight, cb.w, capHeight);
        }
      }
    } else if (drawOptions && drawOptions.isVideo) {
      var trackH = Math.max(6 * dpr, Math.round(targetH * 0.34));
      var trackY = Math.round((targetH - trackH) * 0.5);
      ctx.fillStyle = isMissing ? "rgba(217, 83, 79, 0.12)" : "rgba(255, 255, 255, 0.06)";
      ctx.fillRect(0, trackY, targetW, trackH);

      if (hasRange) {
        var rangeVisIn = Math.max(viewStart, inRatio);
        var rangeVisOut = Math.min(viewEnd, outRatio);
        if (rangeVisOut > rangeVisIn && !isMissing) {
          var rangeBarX = toViewNorm(rangeVisIn) * targetW;
          var rangeBarW = Math.max(2 * dpr, (toViewNorm(rangeVisOut) - toViewNorm(rangeVisIn)) * targetW);
          ctx.fillStyle = isActive ? accent.barActiveWashRgba : "rgba(235, 238, 244, 0.14)";
          ctx.fillRect(rangeBarX, trackY, rangeBarW, trackH);
        }
      }

      var clampedVidProg = Math.max(0, Math.min(1, progressRatio || 0));
      if (isActive && !isMissing && clampedVidProg > viewStart) {
        var sweepStart = Math.max(viewStart, hasRange ? inRatio : viewStart);
        var sweepEnd = Math.min(viewEnd, hasRange ? Math.min(outRatio, clampedVidProg) : clampedVidProg);
        if (sweepEnd > sweepStart) {
          var sweepX = toViewNorm(sweepStart) * targetW;
          var sweepW = Math.max(1.5 * dpr, (toViewNorm(sweepEnd) - toViewNorm(sweepStart)) * targetW);
          ctx.fillStyle = accent.barActiveWashRgba;
          ctx.fillRect(sweepX, trackY, sweepW, trackH);
        }
      }

      var stepCount = 32;
      while (stepCount * viewSpan < 18 && stepCount < 512) {
        stepCount *= 2;
      }
      var tickW = Math.max(1, Math.round(1.15 * dpr));
      var kStart = Math.max(0, Math.floor(viewStart * stepCount));
      var kEnd = Math.min(stepCount, Math.ceil(viewEnd * stepCount));
      var prevTickFill = "";
      for (var k = kStart; k <= kEnd; k++) {
        var tickRatio = k / stepCount;
        var normX = toViewNorm(tickRatio);
        if (normX < -0.02 || normX > 1.02) {
          continue;
        }
        var tx = Math.max(0, Math.min(targetW - tickW, Math.round(normX * (targetW - tickW))));
        var isMajor = k % 4 === 0;
        var tickH = Math.max(2 * dpr, Math.round(targetH * (isMajor ? 0.56 : 0.28)));
        var ty = Math.round((targetH - tickH) * 0.5);
        var insideVidRange = !hasRange || (tickRatio >= inRatio && tickRatio <= outRatio);
        var tickFill;
        if (isMissing) {
          tickFill = "rgba(217, 83, 79, 0.45)";
        } else if (isActive && tickRatio <= clampedVidProg && insideVidRange) {
          tickFill = accent.barPlayedRgba;
        } else if (hasRange && insideVidRange) {
          tickFill = isActive ? accent.barRangeActiveRgba : "rgba(235, 238, 244, 0.72)";
        } else if (hasRange && !insideVidRange) {
          tickFill = "rgba(205, 210, 218, 0.16)";
        } else if (isActive) {
          tickFill = accent.barActiveWashRgba;
        } else {
          tickFill = isMajor ? "rgba(216, 220, 226, 0.44)" : "rgba(216, 220, 226, 0.22)";
        }
        if (tickFill !== prevTickFill) {
          ctx.fillStyle = tickFill;
          prevTickFill = tickFill;
        }
        ctx.fillRect(tx, ty, tickW, tickH);
      }
    }

    if (
      isActive &&
      typeof progressRatio === "number" &&
      progressRatio >= viewStart &&
      progressRatio <= viewEnd &&
      !isMissing
    ) {
      var headNorm = toViewNorm(progressRatio);
      var headW = Math.max(1.5, Math.round(1.5 * dpr));
      var headX = Math.max(0, Math.min(targetW - headW, Math.round(headNorm * targetW)));
      ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
      ctx.fillRect(headX, 1, headW, Math.max(1, targetH - 2));
    }

    if (hasRange) {
      var lineW = Math.max(1.5, Math.round(1.5 * dpr));
      var capH = Math.max(1.5, Math.round(1.5 * dpr));
      var inVisible = inRatio >= viewStart && inRatio <= viewEnd;
      var outVisible = outRatio >= viewStart && outRatio <= viewEnd;
      var extendsLeft = inRatio < viewStart && outRatio > viewStart;
      var extendsRight = outRatio > viewEnd && inRatio < viewEnd;

      var visRangePx = Math.max(0, (Math.min(viewEnd, outRatio) - Math.max(viewStart, inRatio)) / viewSpan) * targetW;
      var capW = Math.min(5 * dpr, Math.max(3 * dpr, visRangePx * 0.22));

      var xIn = inVisible ? Math.max(0, Math.min(targetW - lineW, Math.round(toViewNorm(inRatio) * targetW))) : 0;
      var xOut = outVisible ? Math.max(0, Math.min(targetW - lineW, Math.round(toViewNorm(outRatio) * targetW))) : 0;
      if (inVisible && outVisible) {
        xOut = Math.max(xIn + lineW, Math.min(targetW - lineW, xOut));
      }

      if (inVisible || outVisible) {
        ctx.fillStyle = accent.hex;
        if (inVisible) {
          var inCapW = Math.min(capW, Math.max(lineW, targetW - xIn));
          ctx.fillRect(xIn, 0, lineW, targetH);
          ctx.fillRect(xIn, 0, inCapW, capH);
          ctx.fillRect(xIn, targetH - capH, inCapW, capH);
        }
        if (outVisible) {
          var outCapX = Math.max(0, xOut + lineW - capW);
          var outCapW = Math.min(capW, xOut + lineW);
          ctx.fillRect(xOut, 0, lineW, targetH);
          ctx.fillRect(outCapX, 0, outCapW, capH);
          ctx.fillRect(outCapX, targetH - capH, outCapW, capH);
        }
      }

      if (extendsLeft || extendsRight) {
        var edgeW = Math.max(2, Math.round(2 * dpr));
        ctx.fillStyle = accent.barRangeActiveRgba;
        if (extendsLeft) {
          ctx.fillRect(0, 0, edgeW, targetH);
        }
        if (extendsRight) {
          ctx.fillRect(Math.max(0, targetW - edgeW), 0, edgeW, targetH);
        }
      }
    }
  }

  OpenImport.WaveformRenderer = {
    drawWaveform: drawWaveform
  };
})(window);
