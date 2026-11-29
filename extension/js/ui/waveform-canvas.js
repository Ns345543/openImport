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
   * Draws detailed real-audio waveforms on a row or tile's <canvas>
   * with center zero-axis line, playhead sweep, and Premiere-style [In, Out] brackets.
   */
  function drawWaveform(canvas, peaks, progressRatio, isActive, isMissing, range) {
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

    var hasRange =
      range &&
      typeof range.inRatio === "number" &&
      typeof range.outRatio === "number" &&
      range.outRatio > range.inRatio;

    var inRatio = hasRange ? Math.max(0, Math.min(1, range.inRatio)) : 0;
    var outRatio = hasRange ? Math.max(0, Math.min(1, range.outRatio)) : 1;

    if (hasRange) {
      var rx = inRatio * targetW;
      var rw = Math.max(2 * dpr, (outRatio - inRatio) * targetW);
      ctx.fillStyle = accent.softRgba;
      ctx.fillRect(rx, 0, rw, targetH);
    }

    var midY = targetH / 2;
    // Subtle Premiere-style zero-crossing center reference line
    ctx.fillStyle = isMissing ? "rgba(217, 83, 79, 0.25)" : "rgba(255, 255, 255, 0.12)";
    ctx.fillRect(0, Math.floor(midY), targetW, Math.max(1, Math.round(dpr * 0.6)));

    if (Array.isArray(peaks) && peaks.length) {
      var count = peaks.length;
      // Downsample evenly only if canvas pixels are tighter than peak count
      var renderCount = Math.min(count, Math.max(24, Math.floor(cssWidth * 1.15)));
      var slotW = targetW / renderCount;
      var barW = Math.max(1, Math.min(2 * dpr, slotW * 0.78));
      var maxHalfH = Math.max(2 * dpr, (targetH - 4 * dpr) / 2);
      var clampedProgress = Math.max(0, Math.min(1, progressRatio || 0));
      var playedLimit = isActive ? clampedProgress * renderCount : -1;
      var prevFill = "";

      for (var i = 0; i < renderCount; i++) {
        var srcStart = Math.floor((i * count) / renderCount);
        var srcEnd = Math.max(srcStart + 1, Math.floor(((i + 1) * count) / renderCount));
        var peak = 0;
        for (var s = srcStart; s < srcEnd; s++) {
          if (peaks[s] > peak) {
            peak = peaks[s];
          }
        }
        var amp = Math.max(0.02, Math.min(1, peak));
        var halfH = Math.max(1, amp * maxHalfH);
        var x = i * slotW + (slotW - barW) * 0.5;
        var y = midY - halfH;
        var barCenterRatio = (i + 0.5) / renderCount;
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
      }
    }

    if (isActive && progressRatio >= 0 && progressRatio <= 1 && !isMissing) {
      var headW = Math.max(1.5, Math.round(1.5 * dpr));
      var headX = Math.max(0, Math.min(targetW - headW, Math.round(progressRatio * targetW)));
      ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
      ctx.fillRect(headX, 1, headW, Math.max(1, targetH - 2));
    }

    if (hasRange) {
      var lineW = Math.max(1.5, Math.round(1.5 * dpr));
      var xIn = Math.max(0, Math.min(targetW - lineW, Math.round(inRatio * targetW)));
      var xOut = Math.max(xIn + lineW, Math.min(targetW - lineW, Math.round(outRatio * targetW)));
      var capW = Math.min(5 * dpr, Math.max(3 * dpr, (xOut - xIn) * 0.22));
      var capH = Math.max(1.5, Math.round(1.5 * dpr));

      ctx.fillStyle = accent.hex;
      ctx.fillRect(xIn, 0, lineW, targetH);
      ctx.fillRect(xIn, 0, capW, capH);
      ctx.fillRect(xIn, targetH - capH, capW, capH);

      ctx.fillRect(xOut, 0, lineW, targetH);
      ctx.fillRect(xOut + lineW - capW, 0, capW, capH);
      ctx.fillRect(xOut + lineW - capW, targetH - capH, capW, capH);
    }
  }

  OpenImport.WaveformRenderer = {
    drawWaveform: drawWaveform
  };
})(window);
