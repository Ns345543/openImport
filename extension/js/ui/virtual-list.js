(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Config = OpenImport.Config;
  var Paths = OpenImport.Paths;
  var WaveformRenderer = OpenImport.WaveformRenderer;

  /**
   * Dual-layout virtualized SFX browser:
   * - "list": compact rows showing SFX title, folder/format metadata, waveform, and duration
   * - "waves": waveform-first responsive grid showing SFX waveforms with minimal label + duration
   *
   * Interaction model:
   * - Hover enters -> plays SFX preview (respects In/Out range if set; stops on leave or dragstart)
   * - Right-drag on waveform -> sets In/Out range; single right-click clears In/Out range
   * - Left-drag -> sends file (or trimmed WAV slice) to Premiere Pro Timeline / Project panel
   * - Double-click (or Enter) -> places SFX (or In/Out selection) on first empty audio track at playhead
   */
  function createVirtualList(options) {
    var viewport = options.viewport;
    var spacer = options.spacer;
    var layer = options.layer;

    var baseListRowHeight = options.rowHeight || Config.ui.rowHeightPx || 46;
    var baseWaveTileHeight = Config.ui.waveTileHeightPx || 74;
    var baseWaveTileMinWidth = options.waveTileMinWidth || Config.ui.waveTileMinWidthPx || 148;
    var uiScale = 1;
    var densityMode = "normal";
    var DENSITY_FACTORS = { compact: 0.84, normal: 1, spacious: 1.18 };
    var listRowHeight = baseListRowHeight;
    var waveTileHeight = baseWaveTileHeight;
    var waveTileMinWidth = baseWaveTileMinWidth;
    var wavePadding = 8;
    var waveGap = 6;
    var overscan = options.overscan || Config.ui.overscanRows || 6;

    var layoutMode = options.layoutMode === "waves" ? "waves" : "list";
    var items = [];
    var selectedId = null;
    var hoveredId = null;
    var hoverTimer = null;
    var isRightDragging = false;
    var audioState = { assetId: null, isPlaying: false, progress: 0 };
    var renderedByIndex = new Map();
    var nodeByAssetId = new Map();
    var scrollRafId = null;
    var canvasRafId = null;
    var lastAccentHex = OpenImport.Theme ? OpenImport.Theme.getAccent().hex : "";

    var onSelect = options.onSelect || function () {};
    var onDoubleClick = options.onDoubleClick || function () {};
    var onHoverStart = options.onHoverStart || function () {};
    var onHoverEnd = options.onHoverEnd || function () {};
    var onDragStart = options.onDragStart || function () {};
    var onRangeChange = options.onRangeChange || function () {};
    var onSeekAsset = options.onSeekAsset || function () {};
    var onToggleFavorite = options.onToggleFavorite || function () {};
    var onEditGain = options.onEditGain || function () {};
    var getDefaultGainDb = options.getDefaultGainDb || function () { return 0; };
    var onRowVisible = options.onRowVisible || function () {};
    var onEmptyDoubleClick = options.onEmptyDoubleClick || function () {};
    var onRemoveItem = options.onRemoveItem || function () {};

    function clearHoverTimer() {
      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
    }

    function computeGridMetrics() {
      var viewW = viewport.clientWidth || 340;
      if (layoutMode !== "waves") {
        return {
          cols: 1,
          rowStride: listRowHeight,
          itemWidth: viewW,
          itemHeight: listRowHeight
        };
      }
      var usableW = Math.max(120, viewW - wavePadding * 2);
      var cols = Math.max(1, Math.floor((usableW + waveGap) / (waveTileMinWidth + waveGap)));
      var tileW = (usableW - waveGap * (cols - 1)) / cols;
      return {
        cols: cols,
        rowStride: waveTileHeight + waveGap,
        itemWidth: tileW,
        itemHeight: waveTileHeight
      };
    }

    function hasTrimRange(item) {
      return (
        item &&
        typeof item.inRatio === "number" &&
        typeof item.outRatio === "number" &&
        item.outRatio > item.inRatio
      );
    }

    function formatDisplayDuration(item, draftRange) {
      if (typeof item.durationSec !== "number" || !isFinite(item.durationSec)) {
        return { text: "--:--", trimmed: false, title: "" };
      }
      var r = draftRange || (hasTrimRange(item) ? { inRatio: item.inRatio, outRatio: item.outRatio } : null);
      if (r && r.outRatio > r.inRatio) {
        var sliceSec = Math.max(0.05, (r.outRatio - r.inRatio) * item.durationSec);
        return {
          text: Paths.formatDuration(sliceSec),
          trimmed: true,
          title:
            "Selected range: " +
            Paths.formatDuration(sliceSec) +
            " (Full: " +
            Paths.formatDuration(item.durationSec) +
            ")"
        };
      }
      return {
        text: Paths.formatDuration(item.durationSec),
        trimmed: false,
        title: ""
      };
    }

    function clientXToWaveRatio(clientX, waveCanvas) {
      var rect = waveCanvas.getBoundingClientRect();
      if (!rect || rect.width <= 0) {
        return 0;
      }
      var raw = (clientX - rect.left) / rect.width;
      return Math.max(0, Math.min(1, raw));
    }

    function starIconSvg(isFav) {
      return isFav
        ? '<svg class="icon-star" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 1.6 9.9 5.5l4.3.6-3.1 3 .7 4.3L8 11.4l-3.8 2 .7-4.3-3.1-3 4.3-.6L8 1.6Z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/></svg>'
        : '<svg class="icon-star" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 1.8 9.8 5.5l4.1.6-3 2.9.7 4.1L8 11.2l-3.6 1.9.7-4.1-3-2.9 4.1-.6L8 1.8Z" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/></svg>';
    }

    function buildItemNode() {
      var node = document.createElement("div");
      node.className = "sfx-item";
      node.setAttribute("role", "option");
      node.setAttribute("tabindex", "-1");
      node.setAttribute("draggable", "true");
      node.setAttribute("aria-selected", "false");

      var favBtn = document.createElement("button");
      favBtn.type = "button";
      favBtn.className = "sfx-fav-btn";
      favBtn.setAttribute("draggable", "false");
      favBtn.setAttribute("aria-pressed", "false");
      favBtn.innerHTML = starIconSvg(false);

      var meta = document.createElement("div");
      meta.className = "sfx-meta";

      var title = document.createElement("div");
      title.className = "sfx-name";

      var sub = document.createElement("div");
      sub.className = "sfx-sub";

      meta.appendChild(title);
      meta.appendChild(sub);

      var wave = document.createElement("canvas");
      wave.className = "sfx-wave";
      wave.setAttribute("aria-hidden", "true");

      var duration = document.createElement("span");
      duration.className = "sfx-duration";

      var gainBtn = document.createElement("button");
      gainBtn.type = "button";
      gainBtn.className = "sfx-gain-btn";
      gainBtn.setAttribute("draggable", "false");

      node.appendChild(favBtn);
      node.appendChild(meta);
      node.appendChild(wave);
      node.appendChild(gainBtn);
      node.appendChild(duration);

      var refs = {
        node: node,
        favBtn: favBtn,
        title: title,
        sub: sub,
        wave: wave,
        gainBtn: gainBtn,
        duration: duration,
        item: null,
        mappedAssetId: null,
        index: -1,
        draftRange: null,
        renderedFav: null,
        renderedTitle: null,
        renderedSub: null,
        renderedGainText: null,
        renderedGainCustom: null,
        renderedDurText: null,
        renderedDurTrimmed: null,
        renderedCanvasKey: "",
        renderedPeaksRef: null,
        notifiedAssetKey: null
      };

      gainBtn.addEventListener("pointerdown", function (e) {
        e.stopPropagation();
      });
      gainBtn.addEventListener("dblclick", function (e) {
        e.stopPropagation();
        if (refs.item) {
          onEditGain(refs.item);
        }
      });
      gainBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        if (refs.item) {
          onEditGain(refs.item);
        }
      });

      favBtn.addEventListener("pointerdown", function (e) {
        e.stopPropagation();
      });
      favBtn.addEventListener("dblclick", function (e) {
        e.stopPropagation();
      });
      favBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        if (refs.item) {
          onToggleFavorite(refs.item);
        }
      });

      var trimSession = null;
      var scrubSession = null;
      var trimRafId = null;
      var scrubRafId = null;

      node.addEventListener("contextmenu", function (e) {
        e.preventDefault();
      });

      node.addEventListener("auxclick", function (e) {
        if (e.button === 1) {
          e.preventDefault();
          e.stopPropagation();
        }
      });

      node.addEventListener("mousedown", function (e) {
        if (e.button === 1) {
          e.preventDefault();
        }
      });

      node.addEventListener("pointerdown", function (e) {
        if (!refs.item || refs.item.status === "missing") {
          return;
        }
        if (e.button === 1) {
          e.preventDefault();
          e.stopPropagation();
          clearHoverTimer();
          node.setAttribute("draggable", "false");
          try {
            if (typeof node.setPointerCapture === "function") {
              node.setPointerCapture(e.pointerId);
            }
          } catch (eCapScrub) {}
          var sRect = refs.wave.getBoundingClientRect();
          var sRatio = clientXToWaveRatio(e.clientX, refs.wave);
          scrubSession = {
            pointerId: e.pointerId,
            waveLeft: sRect ? sRect.left : 0,
            waveWidth: sRect && sRect.width > 0 ? sRect.width : 1,
            lastRatio: sRatio
          };
          onSelect(refs.item);
          onSeekAsset(refs.item, sRatio);
          return;
        }
        if (e.button !== 2) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        clearHoverTimer();
        onHoverEnd(refs.item);

        isRightDragging = true;
        node.classList.add("is-trimming");
        node.setAttribute("draggable", "false");
        try {
          if (typeof node.setPointerCapture === "function") {
            node.setPointerCapture(e.pointerId);
          }
        } catch (eCap) {}

        var waveRect = refs.wave.getBoundingClientRect();
        var startRatio = clientXToWaveRatio(e.clientX, refs.wave);
        trimSession = {
          pointerId: e.pointerId,
          startX: e.clientX,
          waveLeft: waveRect ? waveRect.left : 0,
          waveWidth: waveRect && waveRect.width > 0 ? waveRect.width : 1,
          startRatio: startRatio,
          inRatio: startRatio,
          outRatio: startRatio,
          hasDragged: false
        };
      });

      node.addEventListener("pointermove", function (e) {
        if (scrubSession && e.pointerId === scrubSession.pointerId && refs.item) {
          var nextScrub = Math.max(0, Math.min(1, (e.clientX - scrubSession.waveLeft) / scrubSession.waveWidth));
          scrubSession.lastRatio = nextScrub;
          if (!scrubRafId && typeof global.requestAnimationFrame === "function") {
            scrubRafId = global.requestAnimationFrame(function () {
              scrubRafId = null;
              if (scrubSession && refs.item) {
                onSeekAsset(refs.item, scrubSession.lastRatio);
              }
            });
          } else if (typeof global.requestAnimationFrame !== "function") {
            onSeekAsset(refs.item, nextScrub);
          }
          return;
        }
        if (!trimSession || e.pointerId !== trimSession.pointerId || !refs.item) {
          return;
        }
        if (Math.abs(e.clientX - trimSession.startX) >= 4) {
          trimSession.hasDragged = true;
        }
        if (!trimSession.hasDragged) {
          return;
        }
        var curRatio = Math.max(0, Math.min(1, (e.clientX - trimSession.waveLeft) / trimSession.waveWidth));
        var lo = Math.min(trimSession.startRatio, curRatio);
        var hi = Math.max(trimSession.startRatio, curRatio);
        if (hi - lo < 0.02) {
          if (curRatio >= trimSession.startRatio) {
            hi = Math.min(1, lo + 0.02);
          } else {
            lo = Math.max(0, hi - 0.02);
          }
        }
        trimSession.inRatio = lo;
        trimSession.outRatio = hi;
        refs.draftRange = { inRatio: lo, outRatio: hi };

        var durInfo = formatDisplayDuration(refs.item, refs.draftRange);
        refs.duration.textContent = durInfo.text;
        refs.duration.classList.toggle("is-trimmed", durInfo.trimmed);

        if (!trimRafId && typeof global.requestAnimationFrame === "function") {
          trimRafId = global.requestAnimationFrame(function () {
            trimRafId = null;
            if (refs.item && refs.draftRange) {
              WaveformRenderer.drawWaveform(refs.wave, refs.item.peaks, 0, false, false, refs.draftRange);
            }
          });
        } else if (typeof global.requestAnimationFrame !== "function") {
          WaveformRenderer.drawWaveform(refs.wave, refs.item.peaks, 0, false, false, refs.draftRange);
        }
      });

      function finishScrub(e) {
        if (!scrubSession || (e && e.pointerId !== scrubSession.pointerId)) {
          return;
        }
        if (scrubRafId && typeof global.cancelAnimationFrame === "function") {
          global.cancelAnimationFrame(scrubRafId);
          scrubRafId = null;
        }
        scrubSession = null;
        if (refs.item && refs.item.status !== "missing") {
          node.setAttribute("draggable", "true");
        }
        try {
          if (e && typeof node.releasePointerCapture === "function") {
            node.releasePointerCapture(e.pointerId);
          }
        } catch (eRelScrub) {}
      }

      function finishTrim(e, cancelled) {
        if (!trimSession || (e && e.pointerId !== trimSession.pointerId)) {
          return;
        }
        if (trimRafId && typeof global.cancelAnimationFrame === "function") {
          global.cancelAnimationFrame(trimRafId);
          trimRafId = null;
        }
        var session = trimSession;
        trimSession = null;
        isRightDragging = false;
        refs.draftRange = null;
        node.classList.remove("is-trimming");
        if (refs.item && refs.item.status !== "missing") {
          node.setAttribute("draggable", "true");
        }
        try {
          if (e && typeof node.releasePointerCapture === "function") {
            node.releasePointerCapture(e.pointerId);
          }
        } catch (eRel) {}

        if (cancelled || !refs.item) {
          if (refs.item) {
            updateItemNode(node, refs.item, refs.index, computeGridMetrics());
          }
          return;
        }

        if (!session.hasDragged) {
          if (hasTrimRange(refs.item)) {
            onRangeChange(refs.item, null, null);
          }
          return;
        }

        onRangeChange(refs.item, session.inRatio, session.outRatio);
      }

      node.addEventListener("pointerup", function (e) {
        if (scrubSession) {
          finishScrub(e);
        }
        if (e.button === 2 || trimSession) {
          finishTrim(e, false);
        }
      });

      node.addEventListener("pointercancel", function (e) {
        if (scrubSession) {
          finishScrub(e);
        }
        finishTrim(e, true);
      });

      node.addEventListener("pointerenter", function () {
        if (isRightDragging || !refs.item || refs.item.status === "missing") {
          return;
        }
        var targetItem = refs.item;
        hoveredId = targetItem.id;
        clearHoverTimer();
        var delay = Number(Config.ui.hoverPlayDelayMs || 0);
        if (delay <= 0) {
          onHoverStart(targetItem);
        } else {
          hoverTimer = setTimeout(function () {
            hoverTimer = null;
            if (!isRightDragging && hoveredId === targetItem.id) {
              onHoverStart(targetItem);
            }
          }, delay);
        }
      });

      node.addEventListener("pointerleave", function () {
        if (isRightDragging) {
          return;
        }
        clearHoverTimer();
        if (refs.item && hoveredId === refs.item.id) {
          hoveredId = null;
          onHoverEnd(refs.item);
        }
      });

      node.addEventListener("click", function (e) {
        if (e.detail > 1 || e.button !== 0) {
          return;
        }
        if (refs.item) {
          onSelect(refs.item);
        }
      });

      node.addEventListener("dblclick", function (e) {
        e.stopPropagation();
        clearHoverTimer();
        if (refs.item) {
          onDoubleClick(refs.item);
        }
      });

      node.addEventListener("dragstart", function (e) {
        if (isRightDragging) {
          e.preventDefault();
          return;
        }
        clearHoverTimer();
        if (refs.item) {
          hoveredId = null;
          onHoverEnd(refs.item);
          node.classList.add("is-dragging");
          onDragStart(e, refs.item);
        }
      });

      node.addEventListener("dragend", function () {
        node.classList.remove("is-dragging");
      });

      node.addEventListener("keydown", function (e) {
        if (!refs.item) {
          return;
        }
        var metrics = computeGridMetrics();
        if (e.key === "Enter") {
          e.preventDefault();
          onDoubleClick(refs.item);
        } else if (e.key.toLowerCase() === "f" && !e.ctrlKey && !e.metaKey) {
          e.preventDefault();
          onToggleFavorite(refs.item);
        } else if (e.key === "Escape" && hasTrimRange(refs.item)) {
          e.preventDefault();
          onRangeChange(refs.item, null, null);
        } else if (e.key === "Delete" || e.key === "Backspace") {
          e.preventDefault();
          onRemoveItem(refs.item);
        } else if (e.key === "ArrowRight" && metrics.cols > 1) {
          e.preventDefault();
          focusIndex(refs.index + 1);
        } else if (e.key === "ArrowLeft" && metrics.cols > 1) {
          e.preventDefault();
          focusIndex(refs.index - 1);
        } else if (e.key === "ArrowDown") {
          e.preventDefault();
          focusIndex(refs.index + metrics.cols);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          focusIndex(refs.index - metrics.cols);
        }
      });

      node._refs = refs;
      return node;
    }

    function positionItemNode(node, index, metrics) {
      var width;
      var height;
      var transform;
      if (layoutMode === "waves") {
        var rowIdx = Math.floor(index / metrics.cols);
        var colIdx = index % metrics.cols;
        var x = wavePadding + colIdx * (metrics.itemWidth + waveGap);
        var y = wavePadding + rowIdx * metrics.rowStride;
        width = Math.round(metrics.itemWidth) + "px";
        height = Math.round(metrics.itemHeight) + "px";
        transform = "translate3d(" + Math.round(x) + "px," + Math.round(y) + "px,0)";
      } else {
        width = "";
        height = listRowHeight + "px";
        transform = "translate3d(0," + index * listRowHeight + "px,0)";
      }

      // Avoid redundant inline-style writes during scrolling. Each write can
      // force style recalculation in CEP's older Chromium builds.
      var posKey = width + "|" + height + "|" + transform;
      if (node._posKey === posKey) {
        return;
      }
      node._posKey = posKey;
      node.style.width = width;
      node.style.height = height;
      node.style.transform = transform;
    }

    function getActiveRangeFor(item, draftRange) {
      if (draftRange) {
        return draftRange;
      }
      if (hasTrimRange(item)) {
        return { inRatio: item.inRatio, outRatio: item.outRatio };
      }
      return null;
    }

    function unmapNode(node) {
      var refs = node && node._refs;
      if (refs && refs.mappedAssetId) {
        if (nodeByAssetId.get(refs.mappedAssetId) === node) {
          nodeByAssetId.delete(refs.mappedAssetId);
        }
        refs.mappedAssetId = null;
      }
    }

    function updateItemNode(node, item, index, metrics) {
      var refs = node._refs;
      if (refs.mappedAssetId && refs.mappedAssetId !== item.id && nodeByAssetId.get(refs.mappedAssetId) === node) {
        nodeByAssetId.delete(refs.mappedAssetId);
      }
      refs.item = item;
      refs.index = index;
      refs.mappedAssetId = item.id;
      nodeByAssetId.set(item.id, node);

      var isSelected = item.id === selectedId;
      var isCurrentAudio = audioState.assetId === item.id;
      var isPlayingHere = isCurrentAudio && audioState.isPlaying;
      var isMissing = item.status === "missing";
      var isFav = Boolean(item.favorite);
      var activeRange = getActiveRangeFor(item, refs.draftRange);

      positionItemNode(node, index, metrics);

      if (node.getAttribute("data-asset-id") !== item.id) {
        node.setAttribute("data-asset-id", item.id);
      }
      var selStr = isSelected ? "true" : "false";
      if (node.getAttribute("aria-selected") !== selStr) {
        node.setAttribute("aria-selected", selStr);
      }
      var tabStr = isSelected || (selectedId === null && index === 0) ? "0" : "-1";
      if (node.getAttribute("tabindex") !== tabStr) {
        node.setAttribute("tabindex", tabStr);
      }

      node.classList.toggle("is-wave-tile", layoutMode === "waves");
      node.classList.toggle("is-list-row", layoutMode !== "waves");
      node.classList.toggle("is-selected", isSelected);
      node.classList.toggle("is-playing", isPlayingHere);
      node.classList.toggle("is-missing", isMissing);
      node.classList.toggle("is-trimmed", Boolean(activeRange));
      node.classList.toggle("is-favorite", isFav);
      var dragStr = isMissing ? "false" : "true";
      if (node.getAttribute("draggable") !== dragStr) {
        node.setAttribute("draggable", dragStr);
      }

      if (refs.renderedFav !== isFav || refs.renderedTitle !== item.name) {
        if (refs.renderedFav !== isFav) {
          refs.favBtn.innerHTML = starIconSvg(isFav);
          refs.favBtn.classList.toggle("is-active", isFav);
          refs.favBtn.setAttribute("aria-pressed", isFav ? "true" : "false");
          refs.favBtn.title = isFav ? "Remove from favorites (F)" : "Favorite — pin to top (F)";
        }
        refs.favBtn.setAttribute("aria-label", (isFav ? "Unfavorite " : "Favorite ") + item.name);
        refs.renderedFav = isFav;
      }

      if (refs.renderedTitle !== item.name) {
        refs.title.textContent = item.name;
        refs.title.title = item.path || item.fileName;
        refs.renderedTitle = item.name;
      }

      var subParts = [];
      if (isMissing) {
        subParts.push("Missing on disk");
      } else if (item.folder) {
        subParts.push(item.folder);
      }
      if (item.ext) {
        subParts.push(item.ext.toUpperCase());
      }
      if (item.sizeBytes) {
        subParts.push(Paths.formatBytes(item.sizeBytes));
      }
      var subText = subParts.join(" · ");
      if (refs.renderedSub !== subText) {
        refs.sub.textContent = subText;
        refs.renderedSub = subText;
      }

      var durInfo = formatDisplayDuration(item, refs.draftRange);
      if (refs.renderedDurText !== durInfo.text || refs.renderedDurTrimmed !== durInfo.trimmed) {
        refs.duration.textContent = durInfo.text;
        refs.duration.title = durInfo.title;
        refs.duration.classList.toggle("is-trimmed", durInfo.trimmed);
        refs.renderedDurText = durInfo.text;
        refs.renderedDurTrimmed = durInfo.trimmed;
      }

      var hasCustomGain = typeof item.gainDb === "number" && isFinite(item.gainDb);
      var effGain = hasCustomGain ? item.gainDb : Number(getDefaultGainDb()) || 0;
      var roundedGain = Math.round(effGain * 10) / 10;
      var gainText = (roundedGain > 0 ? "+" : "") + roundedGain + "dB";
      var isGainHighlighted = hasCustomGain || roundedGain !== 0;
      if (refs.renderedGainText !== gainText || refs.renderedGainCustom !== isGainHighlighted) {
        refs.gainBtn.textContent = gainText;
        refs.gainBtn.classList.toggle("is-custom", isGainHighlighted);
        refs.gainBtn.title = "Audio gain: " + gainText + " (click or double-click to set)";
        refs.gainBtn.setAttribute("aria-label", "Set audio gain for " + item.name + ", currently " + gainText);
        refs.renderedGainText = gainText;
        refs.renderedGainCustom = isGainHighlighted;
      }

      var durChanged = refs.renderedDurText !== durInfo.text;
      if (durChanged || refs.renderedTitle !== item.name) {
        node.setAttribute(
          "aria-label",
          item.name + ", " + (item.ext ? item.ext.toUpperCase() + ", " : "") + durInfo.text
        );
      } else if (!node.hasAttribute("aria-label")) {
        node.setAttribute(
          "aria-label",
          item.name + ", " + (item.ext ? item.ext.toUpperCase() + ", " : "") + durInfo.text
        );
      }

      var accentHex = OpenImport.Theme ? OpenImport.Theme.getAccent().hex : "";
      lastAccentHex = accentHex;
      var progBucket = isCurrentAudio ? Math.round((audioState.progress || 0) * 1000) : 0;
      var rangeKey = activeRange ? activeRange.inRatio + "," + activeRange.outRatio : "";
      var sizeKey = Math.round(metrics.itemWidth) + "x" + Math.round(metrics.itemHeight);
      var canvasKey = [
        item.id,
        item.peaks ? item.peaks.length : 0,
        isCurrentAudio ? 1 : 0,
        progBucket,
        isMissing ? 1 : 0,
        rangeKey,
        layoutMode,
        sizeKey,
        accentHex
      ].join("|");

      if (refs.renderedCanvasKey !== canvasKey || refs.renderedPeaksRef !== item.peaks) {
        WaveformRenderer.drawWaveform(
          refs.wave,
          item.peaks,
          isCurrentAudio ? audioState.progress : 0,
          isCurrentAudio,
          isMissing,
          activeRange
        );
        refs.renderedCanvasKey = canvasKey;
        refs.renderedPeaksRef = item.peaks;
      }

      // Decoding is already de-duplicated by the audio engine, but notifying
      // on every scroll frame still adds avoidable work on slow machines.
      // The key changes when the file changes, so edited files re-decode.
      var notifyKey = item.id + "|" + (item.modifiedMs || 0) + "|" + (item.sizeBytes || 0);
      if (refs.notifiedAssetKey !== notifyKey) {
        refs.notifiedAssetKey = notifyKey;
        onRowVisible(item);
      }
    }

    function renderVisibleWindow() {
      var total = items.length;
      viewport.classList.toggle("is-waves-mode", layoutMode === "waves");

      if (!total) {
        spacer.style.height = "0px";
        renderedByIndex.forEach(function (node) {
          unmapNode(node);
          node.remove();
        });
        renderedByIndex.clear();
        nodeByAssetId.clear();
        return;
      }

      var metrics = computeGridMetrics();
      var totalRows = Math.ceil(total / metrics.cols);
      var totalHeight =
        layoutMode === "waves"
          ? wavePadding * 2 + totalRows * metrics.rowStride - waveGap
          : totalRows * listRowHeight;

      spacer.style.height = Math.max(0, totalHeight) + "px";

      var scrollTop = viewport.scrollTop;
      var viewHeight = viewport.clientHeight || 400;
      var startRow = Math.max(0, Math.floor(scrollTop / metrics.rowStride) - overscan);
      var endRow = Math.min(totalRows - 1, Math.ceil((scrollTop + viewHeight) / metrics.rowStride) + overscan);

      var startIdx = startRow * metrics.cols;
      var endIdx = Math.min(total - 1, (endRow + 1) * metrics.cols - 1);

      var recycled = [];
      renderedByIndex.forEach(function (node, idx) {
        if (idx < startIdx || idx > endIdx) {
          unmapNode(node);
          recycled.push(node);
          renderedByIndex.delete(idx);
        }
      });

      for (var i = startIdx; i <= endIdx; i++) {
        var existing = renderedByIndex.get(i);
        if (!existing) {
          existing = recycled.pop() || buildItemNode();
          if (!existing.parentNode) {
            layer.appendChild(existing);
          }
          renderedByIndex.set(i, existing);
        }
        updateItemNode(existing, items[i], i, metrics);
      }

      while (recycled.length) {
        var orphan = recycled.pop();
        unmapNode(orphan);
        orphan.remove();
      }
    }

    function scheduleRender() {
      if (scrollRafId !== null) {
        return;
      }
      if (typeof global.requestAnimationFrame === "function") {
        scrollRafId = global.requestAnimationFrame(function () {
          scrollRafId = null;
          renderVisibleWindow();
        });
      } else {
        renderVisibleWindow();
      }
    }

    function focusIndex(nextIndex) {
      if (!items.length) {
        return;
      }
      var clamped = Math.max(0, Math.min(items.length - 1, nextIndex));
      var targetItem = items[clamped];
      selectedId = targetItem.id;
      onSelect(targetItem);

      var metrics = computeGridMetrics();
      var rowIdx = Math.floor(clamped / metrics.cols);
      var top = (layoutMode === "waves" ? wavePadding : 0) + rowIdx * metrics.rowStride;
      var bottom = top + metrics.itemHeight;
      if (top < viewport.scrollTop) {
        viewport.scrollTop = Math.max(0, top - 4);
      } else if (bottom > viewport.scrollTop + viewport.clientHeight) {
        viewport.scrollTop = bottom - viewport.clientHeight + 4;
      }
      renderVisibleWindow();

      var node = renderedByIndex.get(clamped);
      if (node) {
        node.focus({ preventScroll: true });
      }
    }

    function recomputeSizes() {
      var dFactor = DENSITY_FACTORS[densityMode] || 1;
      listRowHeight = Math.max(30, Math.round(baseListRowHeight * uiScale * dFactor));
      waveTileHeight = Math.max(54, Math.round(baseWaveTileHeight * uiScale * dFactor));
      waveTileMinWidth = Math.max(106, Math.round(baseWaveTileMinWidth * uiScale));
      renderVisibleWindow();
    }

    function setUiScale(nextScale) {
      var s = typeof nextScale === "number" && isFinite(nextScale)
        ? Math.max(0.75, Math.min(1.15, nextScale))
        : 1;
      if (s === uiScale) {
        return;
      }
      uiScale = s;
      recomputeSizes();
    }

    function setDensity(nextDensity) {
      var norm = nextDensity === "compact" || nextDensity === "spacious" ? nextDensity : "normal";
      if (norm === densityMode) {
        return;
      }
      densityMode = norm;
      recomputeSizes();
    }

    function setLayoutMode(nextMode) {
      var normalized = nextMode === "waves" ? "waves" : "list";
      if (layoutMode === normalized) {
        return;
      }
      layoutMode = normalized;
      viewport.scrollTop = 0;
      renderVisibleWindow();
    }

    function setItems(nextItems) {
      items = Array.isArray(nextItems) ? nextItems : [];
      if (selectedId && !items.some(function (a) { return a.id === selectedId; })) {
        selectedId = null;
      }
      renderVisibleWindow();
    }

    function setSelectedId(id) {
      selectedId = id;
      renderVisibleWindow();
    }

    function refreshAudioNode(targetId) {
      if (!targetId) {
        return;
      }
      var node = nodeByAssetId.get(targetId);
      if (!node || !node._refs || !node._refs.item) {
        return;
      }
      var refs = node._refs;
      var item = refs.item;
      var isCurrent = audioState.assetId === item.id;
      var isPlayingHere = isCurrent && audioState.isPlaying;
      node.classList.toggle("is-playing", isPlayingHere);
      refs.renderedCanvasKey = "";
      WaveformRenderer.drawWaveform(
        refs.wave,
        item.peaks,
        isCurrent ? audioState.progress : 0,
        isCurrent,
        item.status === "missing",
        getActiveRangeFor(item, refs.draftRange)
      );
    }

    function setAudioState(nextAudioState) {
      var prevId = audioState.assetId;
      var prevPlaying = audioState.isPlaying;
      var prevProgress = audioState.progress || 0;
      var normalized = nextAudioState || { assetId: null, isPlaying: false, progress: 0 };
      audioState = normalized;

      var nextId = normalized.assetId;
      var nextPlaying = Boolean(normalized.isPlaying);
      var nextProgress = normalized.progress || 0;

      if (prevId === nextId && prevPlaying === nextPlaying && Math.abs(nextProgress - prevProgress) < 0.004) {
        return;
      }
      if (prevId && prevId !== nextId) {
        refreshAudioNode(prevId);
      }
      if (nextId) {
        refreshAudioNode(nextId);
      }
    }

    function scheduleCanvasRedraw() {
      if (canvasRafId !== null) {
        return;
      }
      if (typeof global.requestAnimationFrame === "function") {
        canvasRafId = global.requestAnimationFrame(function () {
          canvasRafId = null;
          redrawCanvases();
        });
      } else {
        redrawCanvases();
      }
    }

    function redrawCanvases() {
      var currentHex = OpenImport.Theme ? OpenImport.Theme.getAccent().hex : "";
      if (currentHex === lastAccentHex) {
        return;
      }
      lastAccentHex = currentHex;
      renderedByIndex.forEach(function (node) {
        var refs = node._refs;
        if (!refs || !refs.item) {
          return;
        }
        var item = refs.item;
        var isCurrent = audioState.assetId === item.id;
        refs.renderedCanvasKey = "";
        WaveformRenderer.drawWaveform(
          refs.wave,
          item.peaks,
          isCurrent ? audioState.progress : 0,
          isCurrent,
          item.status === "missing",
          getActiveRangeFor(item, refs.draftRange)
        );
      });
    }

    function refreshAsset(asset) {
      if (!asset) {
        return;
      }
      var node = nodeByAssetId.get(asset.id);
      if (node && node._refs) {
        var metrics = computeGridMetrics();
        items[node._refs.index] = asset;
        updateItemNode(node, asset, node._refs.index, metrics);
      }
    }

    viewport.addEventListener("scroll", scheduleRender, { passive: true });
    viewport.addEventListener("mouseleave", function () {
      if (isRightDragging) {
        return;
      }
      clearHoverTimer();
      if (hoveredId !== null) {
        hoveredId = null;
        onHoverEnd(null);
      }
    });
    viewport.addEventListener("dblclick", function (e) {
      if (!e.target.closest(".sfx-item")) {
        onEmptyDoubleClick();
      }
    });

    if (typeof global.ResizeObserver === "function") {
      var ro = new global.ResizeObserver(scheduleRender);
      ro.observe(viewport);
    }

    return {
      setItems: setItems,
      setLayoutMode: setLayoutMode,
      setUiScale: setUiScale,
      setDensity: setDensity,
      setSelectedId: setSelectedId,
      setAudioState: setAudioState,
      refreshAsset: refreshAsset,
      redrawCanvases: redrawCanvases,
      scheduleCanvasRedraw: scheduleCanvasRedraw,
      focusIndex: focusIndex,
      render: renderVisibleWindow
    };
  }

  OpenImport.createVirtualList = createVirtualList;
})(window);
