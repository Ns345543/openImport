(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Config = OpenImport.Config;
  var Paths = OpenImport.Paths;
  var WaveformRenderer = OpenImport.WaveformRenderer;

  /**
   * Dual-layout virtualized audio & video browser:
   * - "list": variable-height rows (46px audio / 92px video with 16:9 stage + timeline strip)
   * - "waves": responsive grid (82px audio wave tiles / 152px video preview + timeline tiles)
   *
   * Interaction model:
   * - Hover enters -> plays media preview (respects In/Out range if set; stops on leave or dragstart)
   * - Right-drag on timeline/waveform -> sets In/Out range; single right-click clears In/Out range
   * - Left-drag -> sends file (or trimmed WAV slice) to Premiere Pro Timeline / Project panel
   * - Double-click (or Enter) -> places media (or In/Out selection) on first empty track at playhead
   */
  function createVirtualList(options) {
    var viewport = options.viewport;
    var spacer = options.spacer;
    var layer = options.layer;
    var videoPreview = options.videoPreview || OpenImport.VideoPreview || null;

    var baseListRowHeight = options.rowHeight || Config.ui.rowHeightPx || 46;
    var baseVideoRowHeight = options.videoRowHeight || Config.ui.videoRowHeightPx || 92;
    var baseWaveTileHeight = Config.ui.waveTileHeightPx || 82;
    var baseVideoTileHeight = Config.ui.videoTileHeightPx || 152;
    var baseWaveTileMinWidth = options.waveTileMinWidth || Config.ui.waveTileMinWidthPx || 142;
    var uiScale = 1;
    var densityMode = "normal";
    var DENSITY_FACTORS = { compact: 0.84, normal: 1, spacious: 1.18 };
    var listRowHeight = baseListRowHeight;
    var videoRowHeight = baseVideoRowHeight;
    var waveTileHeight = baseWaveTileHeight;
    var videoTileHeight = baseVideoTileHeight;
    var waveTileMinWidth = baseWaveTileMinWidth;
    var wavePadding = 8;
    var waveGap = 6;
    var overscan = options.overscan || Config.ui.overscanRows || 6;

    var layoutMode = options.layoutMode === "waves" ? "waves" : "list";
    var items = [];
    var layoutCache = null;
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
    var previewGainAssetId = null;
    var previewGainDb = null;
    var gainPreviewRafId = null;
    var pendingPreviewGainIds = new Set();
    var zoomByAssetId = new Map();
    var isBackButtonHeld = false;

    if (typeof global.addEventListener === "function") {
      global.addEventListener(
        "pointerdown",
        function (e) {
          if (e && e.button === 3) {
            isBackButtonHeld = true;
          }
        },
        true
      );
      global.addEventListener(
        "mousedown",
        function (e) {
          if (e && e.button === 3) {
            isBackButtonHeld = true;
          }
        },
        true
      );
      global.addEventListener(
        "pointerup",
        function (e) {
          if (e && e.button === 3) {
            isBackButtonHeld = false;
          }
        },
        true
      );
      global.addEventListener(
        "mouseup",
        function (e) {
          if (e && e.button === 3) {
            isBackButtonHeld = false;
          }
        },
        true
      );
      global.addEventListener(
        "pointercancel",
        function (e) {
          if (e && e.button === 3) {
            isBackButtonHeld = false;
          }
        },
        true
      );
      global.addEventListener(
        "pointermove",
        function (e) {
          if (e && e.isTrusted && isBackButtonHeld && typeof e.buttons === "number" && (e.buttons & 8) === 0) {
            isBackButtonHeld = false;
          }
        },
        true
      );
      global.addEventListener("blur", function () {
        isBackButtonHeld = false;
      });
    }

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
    var onBackButtonZoom = typeof options.onBackButtonZoom === "function" ? options.onBackButtonZoom : function () {};

    function clearHoverTimer() {
      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
    }

    function isVideoItem(item) {
      return Boolean(item && item.mediaType === "video");
    }

    function createOffsetArray(length) {
      return typeof Float64Array === "function" ? new Float64Array(length) : new Array(length);
    }

    function computeRowLayout() {
      var viewW = viewport.clientWidth || 340;
      if (
        layoutCache &&
        layoutCache.viewWidth === viewW &&
        layoutCache.layoutMode === layoutMode &&
        layoutCache.itemsRef === items &&
        layoutCache.itemCount === items.length &&
        layoutCache.listRowHeight === listRowHeight &&
        layoutCache.videoRowHeight === videoRowHeight &&
        layoutCache.waveTileHeight === waveTileHeight &&
        layoutCache.videoTileHeight === videoTileHeight
      ) {
        return layoutCache;
      }

      var total = items.length;
      var cols = 1;
      var itemWidth = viewW;
      if (layoutMode === "waves") {
        var usableW = Math.max(120, viewW - wavePadding * 2);
        cols = Math.max(1, Math.floor((usableW + waveGap) / (waveTileMinWidth + waveGap)));
        itemWidth = (usableW - waveGap * (cols - 1)) / cols;
      }

      var totalRows = total ? Math.ceil(total / cols) : 0;
      var rowTops = createOffsetArray(totalRows + 1);
      var rowHeights = createOffsetArray(totalRows);

      if (layoutMode === "waves") {
        rowTops[0] = totalRows > 0 ? wavePadding : 0;
        for (var r = 0; r < totalRows; r++) {
          var rowStart = r * cols;
          var rowEnd = Math.min(total, rowStart + cols);
          var hasVideo = false;
          for (var c = rowStart; c < rowEnd; c++) {
            if (isVideoItem(items[c])) {
              hasVideo = true;
              break;
            }
          }
          var tileH = hasVideo ? videoTileHeight : waveTileHeight;
          rowHeights[r] = tileH;
          rowTops[r + 1] = rowTops[r] + tileH + (r < totalRows - 1 ? waveGap : wavePadding);
        }
      } else {
        rowTops[0] = 0;
        for (var i = 0; i < totalRows; i++) {
          var rowH = isVideoItem(items[i]) ? videoRowHeight : listRowHeight;
          rowHeights[i] = rowH;
          rowTops[i + 1] = rowTops[i] + rowH;
        }
      }

      layoutCache = {
        viewWidth: viewW,
        layoutMode: layoutMode,
        itemsRef: items,
        itemCount: total,
        listRowHeight: listRowHeight,
        videoRowHeight: videoRowHeight,
        waveTileHeight: waveTileHeight,
        videoTileHeight: videoTileHeight,
        cols: cols,
        itemWidth: itemWidth,
        totalRows: totalRows,
        rowTops: rowTops,
        rowHeights: rowHeights,
        totalHeight: totalRows > 0 ? rowTops[totalRows] : 0
      };
      return layoutCache;
    }

    function findFirstVisibleRow(layout, scrollTop) {
      var lo = 0;
      var hi = layout.totalRows - 1;
      var ans = layout.totalRows;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        if (layout.rowTops[mid] + layout.rowHeights[mid] > scrollTop) {
          ans = mid;
          hi = mid - 1;
        } else {
          lo = mid + 1;
        }
      }
      return ans;
    }

    function findLastVisibleRow(layout, scrollBottom) {
      var lo = 0;
      var hi = layout.totalRows - 1;
      var ans = -1;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        if (layout.rowTops[mid] < scrollBottom) {
          ans = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return ans;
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

    function getViewWindowFor(assetId) {
      if (!assetId || !zoomByAssetId.has(assetId)) {
        return { zoom: 1, startRatio: 0, endRatio: 1 };
      }
      var entry = zoomByAssetId.get(assetId);
      var zoom =
        entry && typeof entry.zoom === "number" && isFinite(entry.zoom)
          ? Math.max(1, Math.min(24, entry.zoom))
          : 1;
      if (zoom <= 1.03) {
        return { zoom: 1, startRatio: 0, endRatio: 1 };
      }
      var span = 1 / zoom;
      var startRatio =
        entry && typeof entry.startRatio === "number" && isFinite(entry.startRatio)
          ? Math.max(0, Math.min(1 - span, entry.startRatio))
          : 0;
      return {
        zoom: zoom,
        startRatio: startRatio,
        endRatio: Math.min(1, startRatio + span)
      };
    }

    function waveClientXToAudioRatio(clientX, waveCanvas, viewWindow) {
      var localRatio = clientXToWaveRatio(clientX, waveCanvas);
      var win = viewWindow || { startRatio: 0, endRatio: 1 };
      var span = Math.max(0.0001, win.endRatio - win.startRatio);
      return Math.max(0, Math.min(1, win.startRatio + localRatio * span));
    }

    function resetAssetZoom(assetId) {
      if (!assetId || !zoomByAssetId.has(assetId)) {
        return;
      }
      zoomByAssetId.delete(assetId);
      var targetNode = nodeByAssetId.get(assetId);
      if (targetNode && targetNode._refs && targetNode._refs.item) {
        updateItemNode(targetNode, targetNode._refs.item, targetNode._refs.index, computeRowLayout());
      }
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

      var videoStage = document.createElement("div");
      videoStage.className = "sfx-video-stage";
      videoStage.hidden = true;

      var videoEl = document.createElement("video");
      videoEl.className = "sfx-video-el";
      videoEl.muted = true;
      videoEl.defaultMuted = true;
      videoEl.playsInline = true;
      videoEl.preload = "metadata";
      videoEl.controls = false;
      videoEl.setAttribute("muted", "");
      videoEl.setAttribute("playsinline", "");
      videoEl.setAttribute("preload", "metadata");
      videoEl.setAttribute("draggable", "false");
      if (videoPreview && typeof videoPreview.configureVideoElement === "function") {
        videoPreview.configureVideoElement(videoEl);
      }

      var videoFallback = document.createElement("div");
      videoFallback.className = "sfx-video-fallback";
      videoFallback.hidden = true;

      var videoFallbackFormat = document.createElement("span");
      videoFallbackFormat.className = "sfx-video-fallback-format";

      var videoFallbackHint = document.createElement("span");
      videoFallbackHint.className = "sfx-video-fallback-hint";
      videoFallbackHint.textContent = "Premiere Native";

      videoFallback.appendChild(videoFallbackFormat);
      videoFallback.appendChild(videoFallbackHint);
      videoStage.appendChild(videoEl);
      videoStage.appendChild(videoFallback);

      var meta = document.createElement("div");
      meta.className = "sfx-meta";

      var title = document.createElement("div");
      title.className = "sfx-name";

      var sub = document.createElement("div");
      sub.className = "sfx-sub";

      meta.appendChild(title);
      meta.appendChild(sub);

      var waveWrap = document.createElement("div");
      waveWrap.className = "sfx-wave-wrap";

      var wave = document.createElement("canvas");
      wave.className = "sfx-wave";
      wave.setAttribute("aria-hidden", "true");

      var zoomBtn = document.createElement("button");
      zoomBtn.type = "button";
      zoomBtn.className = "sfx-zoom-btn";
      zoomBtn.setAttribute("draggable", "false");
      zoomBtn.hidden = true;

      waveWrap.appendChild(wave);
      waveWrap.appendChild(zoomBtn);

      var duration = document.createElement("span");
      duration.className = "sfx-duration";

      var gainBtn = document.createElement("button");
      gainBtn.type = "button";
      gainBtn.className = "sfx-gain-btn";
      gainBtn.setAttribute("draggable", "false");

      node.appendChild(favBtn);
      node.appendChild(videoStage);
      node.appendChild(meta);
      node.appendChild(waveWrap);
      node.appendChild(gainBtn);
      node.appendChild(duration);

      var refs = {
        node: node,
        favBtn: favBtn,
        videoStage: videoStage,
        videoEl: videoEl,
        videoFallback: videoFallback,
        videoFallbackFormat: videoFallbackFormat,
        title: title,
        sub: sub,
        waveWrap: waveWrap,
        wave: wave,
        zoomBtn: zoomBtn,
        gainBtn: gainBtn,
        duration: duration,
        item: null,
        mappedAssetId: null,
        index: -1,
        draftRange: null,
        renderedFav: null,
        renderedIsVideo: false,
        renderedFallbackKey: "",
        renderedTitle: null,
        renderedSub: null,
        renderedGainText: null,
        renderedGainCustom: null,
        renderedDurText: null,
        renderedDurTrimmed: null,
        renderedZoomText: null,
        renderedCanvasKey: "",
        renderedPeaksRef: null,
        notifiedAssetKey: null
      };

      zoomBtn.addEventListener("pointerdown", function (e) {
        if (e.button !== 3 && e.button !== 4) {
          e.stopPropagation();
        }
      });
      zoomBtn.addEventListener("dblclick", function (e) {
        e.stopPropagation();
      });
      zoomBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        if (refs.item) {
          resetAssetZoom(refs.item.id);
        }
      });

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
        if (e.button === 1 || e.button === 3 || e.button === 4) {
          e.preventDefault();
          e.stopPropagation();
        }
      });

      node.addEventListener("mousedown", function (e) {
        if (e.button === 1 || e.button === 3 || e.button === 4) {
          e.preventDefault();
          if (e.button === 3) {
            isBackButtonHeld = true;
          }
          if (e.button === 3 || e.button === 4) {
            e.stopPropagation();
          }
        }
      });

      node.addEventListener("mouseup", function (e) {
        if (e.button === 3 || e.button === 4) {
          e.preventDefault();
          e.stopPropagation();
          if (e.button === 3) {
            isBackButtonHeld = false;
          }
        }
      });

      node.addEventListener(
        "wheel",
        function (e) {
          if (!refs.item || refs.item.status === "missing") {
            return;
          }
          var dy = Number(e.deltaY) || 0;
          var dx = Number(e.deltaX) || 0;
          if (e.deltaMode === 1) {
            dy *= 32;
            dx *= 32;
          } else if (e.deltaMode === 2) {
            dy *= 240;
            dx *= 240;
          }

          var backHeld = (typeof e.buttons === "number" && (e.buttons & 8) !== 0) || isBackButtonHeld;
          var altFallback = Boolean(e.altKey && !e.ctrlKey && !e.metaKey);
          var prevWin = getViewWindowFor(refs.item.id);

          if (backHeld || altFallback) {
            if (dy === 0) {
              return;
            }
            e.preventDefault();
            e.stopPropagation();
            if (backHeld) {
              onBackButtonZoom(refs.item);
            }
            var localXRatio = clientXToWaveRatio(e.clientX, refs.wave);
            var prevSpan = 1 / prevWin.zoom;
            var anchor = prevWin.startRatio + localXRatio * prevSpan;
            var nextZoom = Math.max(1, Math.min(24, prevWin.zoom * Math.exp(-dy * 0.0022)));
            if (nextZoom <= 1.03) {
              zoomByAssetId.delete(refs.item.id);
            } else {
              var nextSpan = 1 / nextZoom;
              var nextStart = Math.max(0, Math.min(1 - nextSpan, anchor - localXRatio * nextSpan));
              zoomByAssetId.set(refs.item.id, {
                zoom: nextZoom,
                startRatio: nextStart
              });
            }
            updateItemNode(node, refs.item, refs.index, computeRowLayout());
            return;
          }

          if (prevWin.zoom > 1.01) {
            var hasHorizTrackpad = Math.abs(dx) > 0 && Math.abs(dx) >= Math.abs(dy);
            var wantsPan = Boolean(((e.ctrlKey || e.shiftKey) && (dy !== 0 || dx !== 0)) || hasHorizTrackpad);
            if (wantsPan) {
              e.preventDefault();
              e.stopPropagation();
              var panDelta = Math.abs(dx) >= Math.abs(dy) && dx !== 0 ? dx : dy;
              var winSpan = 1 / prevWin.zoom;
              var maxStart = Math.max(0, 1 - winSpan);
              var nextPanStart = Math.max(0, Math.min(maxStart, prevWin.startRatio + (panDelta / 300) * winSpan));
              zoomByAssetId.set(refs.item.id, {
                zoom: prevWin.zoom,
                startRatio: nextPanStart
              });
              updateItemNode(node, refs.item, refs.index, computeRowLayout());
            }
          }
        },
        { passive: false }
      );

      node.addEventListener("pointerdown", function (e) {
        if (e.button === 3 || e.button === 4) {
          e.preventDefault();
          e.stopPropagation();
          if (e.button === 3) {
            isBackButtonHeld = true;
          }
          return;
        }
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
          var sWin = getViewWindowFor(refs.item.id);
          var sRatio = waveClientXToAudioRatio(e.clientX, refs.wave, sWin);
          scrubSession = {
            pointerId: e.pointerId,
            waveLeft: sRect ? sRect.left : 0,
            waveWidth: sRect && sRect.width > 0 ? sRect.width : 1,
            viewStart: sWin.startRatio,
            viewSpan: sWin.endRatio - sWin.startRatio,
            lastRatio: sRatio
          };
          onSelect(refs.item);
          onSeekAsset(refs.item, sRatio, refs);
          return;
        }
        if (e.button !== 2) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        clearHoverTimer();
        onHoverEnd(refs.item, refs);

        isRightDragging = true;
        node.classList.add("is-trimming");
        node.setAttribute("draggable", "false");
        try {
          if (typeof node.setPointerCapture === "function") {
            node.setPointerCapture(e.pointerId);
          }
        } catch (eCap) {}

        var waveRect = refs.wave.getBoundingClientRect();
        var tWin = getViewWindowFor(refs.item.id);
        var startRatio = waveClientXToAudioRatio(e.clientX, refs.wave, tWin);
        trimSession = {
          pointerId: e.pointerId,
          startX: e.clientX,
          waveLeft: waveRect ? waveRect.left : 0,
          waveWidth: waveRect && waveRect.width > 0 ? waveRect.width : 1,
          viewStart: tWin.startRatio,
          viewSpan: tWin.endRatio - tWin.startRatio,
          startRatio: startRatio,
          inRatio: startRatio,
          outRatio: startRatio,
          hasDragged: false
        };
      });

      node.addEventListener("pointermove", function (e) {
        if (scrubSession && e.pointerId === scrubSession.pointerId && refs.item) {
          var localScrub = Math.max(0, Math.min(1, (e.clientX - scrubSession.waveLeft) / scrubSession.waveWidth));
          var nextScrub = Math.max(0, Math.min(1, scrubSession.viewStart + localScrub * scrubSession.viewSpan));
          scrubSession.lastRatio = nextScrub;
          if (!scrubRafId && typeof global.requestAnimationFrame === "function") {
            scrubRafId = global.requestAnimationFrame(function () {
              scrubRafId = null;
              if (scrubSession && refs.item) {
                onSeekAsset(refs.item, scrubSession.lastRatio, refs);
              }
            });
          } else if (typeof global.requestAnimationFrame !== "function") {
            onSeekAsset(refs.item, nextScrub, refs);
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
        var curLocal = Math.max(0, Math.min(1, (e.clientX - trimSession.waveLeft) / trimSession.waveWidth));
        var curRatio = Math.max(0, Math.min(1, trimSession.viewStart + curLocal * trimSession.viewSpan));
        var lo = Math.min(trimSession.startRatio, curRatio);
        var hi = Math.max(trimSession.startRatio, curRatio);
        var minSpan = Math.max(0.001, 0.02 * trimSession.viewSpan);
        if (hi - lo < minSpan) {
          if (curRatio >= trimSession.startRatio) {
            hi = Math.min(1, lo + minSpan);
          } else {
            lo = Math.max(0, hi - minSpan);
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
              drawNodeWaveform(refs, refs.item, 0, false, refs.draftRange);
            }
          });
        } else if (typeof global.requestAnimationFrame !== "function") {
          drawNodeWaveform(refs, refs.item, 0, false, refs.draftRange);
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
            updateItemNode(node, refs.item, refs.index, computeRowLayout());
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
        if (e.button === 3 || e.button === 4) {
          e.preventDefault();
          e.stopPropagation();
          if (e.button === 3) {
            isBackButtonHeld = false;
          }
          return;
        }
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
          onHoverStart(targetItem, refs);
        } else {
          hoverTimer = setTimeout(function () {
            hoverTimer = null;
            if (!isRightDragging && hoveredId === targetItem.id) {
              onHoverStart(targetItem, refs);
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
          onHoverEnd(refs.item, refs);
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
          onHoverEnd(refs.item, refs);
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
        var metrics = computeRowLayout();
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
      var rowIdx = layoutMode === "waves" ? Math.floor(index / metrics.cols) : index;
      var rowH = metrics.rowHeights[rowIdx] || (isVideoItem(items[index]) ? videoRowHeight : listRowHeight);
      var rowY = metrics.rowTops[rowIdx] || 0;
      if (layoutMode === "waves") {
        var colIdx = index % metrics.cols;
        var x = wavePadding + colIdx * (metrics.itemWidth + waveGap);
        width = Math.round(metrics.itemWidth) + "px";
        height = Math.round(rowH) + "px";
        transform = "translate3d(" + Math.round(x) + "px," + Math.round(rowY) + "px,0)";
      } else {
        width = "";
        height = Math.round(rowH) + "px";
        transform = "translate3d(0," + Math.round(rowY) + "px,0)";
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

    function getEffectiveGainFor(item) {
      if (
        item &&
        previewGainAssetId &&
        item.id === previewGainAssetId &&
        typeof previewGainDb === "number" &&
        isFinite(previewGainDb)
      ) {
        return previewGainDb;
      }
      if (item && typeof item.gainDb === "number" && isFinite(item.gainDb)) {
        return item.gainDb;
      }
      var def = Number(getDefaultGainDb());
      return isFinite(def) ? def : 0;
    }

    function drawNodeWaveform(refs, item, progress, isActive, activeRange) {
      if (!refs || !refs.wave || !item) {
        return;
      }
      var viewWindow = getViewWindowFor(item.id);
      WaveformRenderer.drawWaveform(
        refs.wave,
        item.peaks,
        progress || 0,
        Boolean(isActive),
        item.status === "missing",
        activeRange || null,
        getEffectiveGainFor(item),
        viewWindow,
        { isVideo: isVideoItem(item) }
      );
    }

    function redrawNodeForCurrentAudio(refs) {
      if (!refs || !refs.item) {
        return;
      }
      var item = refs.item;
      var isCurrent = audioState.assetId === item.id;
      refs.renderedCanvasKey = "";
      drawNodeWaveform(
        refs,
        item,
        isCurrent ? audioState.progress : 0,
        isCurrent,
        getActiveRangeFor(item, refs.draftRange)
      );
    }

    function detachNodeVideo(refs) {
      if (!refs) {
        return;
      }
      if (refs.renderedIsVideo && videoPreview && typeof videoPreview.detachVideo === "function") {
        videoPreview.detachVideo(refs.videoEl);
      }
      refs.renderedIsVideo = false;
      refs.renderedFallbackKey = "";
      if (refs.videoStage) {
        refs.videoStage.hidden = true;
        refs.videoStage.classList.remove("is-unsupported");
      }
      if (refs.videoFallback) {
        refs.videoFallback.hidden = true;
      }
      if (refs.videoEl) {
        refs.videoEl.hidden = false;
      }
    }

    function unmapNode(node, detachMedia) {
      var refs = node && node._refs;
      if (refs) {
        if (detachMedia) {
          detachNodeVideo(refs);
        }
        if (refs.mappedAssetId) {
          if (nodeByAssetId.get(refs.mappedAssetId) === node) {
            nodeByAssetId.delete(refs.mappedAssetId);
          }
          refs.mappedAssetId = null;
        }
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
      var isVideo = isVideoItem(item);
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
      node.classList.toggle("is-video-item", isVideo);
      node.classList.toggle("is-video-row", layoutMode !== "waves" && isVideo);
      node.classList.toggle("is-video-tile", layoutMode === "waves" && isVideo);
      node.classList.toggle("is-selected", isSelected);
      node.classList.toggle("is-playing", isPlayingHere);
      node.classList.toggle("is-missing", isMissing);
      node.classList.toggle("is-trimmed", Boolean(activeRange));
      node.classList.toggle("is-favorite", isFav);
      var dragStr = isMissing ? "false" : "true";
      if (node.getAttribute("draggable") !== dragStr) {
        node.setAttribute("draggable", dragStr);
      }

      if (isVideo) {
        if (refs.videoStage.hidden) {
          refs.videoStage.hidden = false;
        }
        refs.renderedIsVideo = true;
        if (videoPreview) {
          if (isMissing && typeof videoPreview.detachVideo === "function") {
            videoPreview.detachVideo(refs.videoEl);
          } else if (!isMissing && typeof videoPreview.attachVideo === "function") {
            videoPreview.attachVideo(refs.videoEl, item, { silentCachedUnsupported: true });
          }
        }
        var isUnsupported = Boolean(
          !isMissing &&
          videoPreview &&
          typeof videoPreview.isUnsupportedAsset === "function" &&
          videoPreview.isUnsupportedAsset(item)
        );
        var fallbackLabel =
          isUnsupported && videoPreview && typeof videoPreview.getFallbackLabel === "function"
            ? videoPreview.getFallbackLabel(item)
            : "";
        var fallbackKey = isUnsupported ? "1|" + fallbackLabel : "0";
        if (refs.renderedFallbackKey !== fallbackKey) {
          refs.renderedFallbackKey = fallbackKey;
          refs.videoStage.classList.toggle("is-unsupported", isUnsupported);
          refs.videoEl.hidden = isUnsupported || isMissing;
          refs.videoFallback.hidden = !isUnsupported;
          refs.videoFallbackFormat.textContent = fallbackLabel;
        } else if (isMissing && !refs.videoEl.hidden) {
          refs.videoEl.hidden = true;
        }
      } else if (refs.renderedIsVideo || !refs.videoStage.hidden || !refs.videoFallback.hidden) {
        detachNodeVideo(refs);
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
      if (isVideo && item.videoWidth > 0 && item.videoHeight > 0) {
        subParts.push(Math.round(item.videoWidth) + "×" + Math.round(item.videoHeight));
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
      var durChanged = refs.renderedDurText !== durInfo.text;
      if (durChanged || refs.renderedDurTrimmed !== durInfo.trimmed) {
        refs.duration.textContent = durInfo.text;
        refs.duration.title = durInfo.title;
        refs.duration.classList.toggle("is-trimmed", durInfo.trimmed);
        refs.renderedDurText = durInfo.text;
        refs.renderedDurTrimmed = durInfo.trimmed;
      }

      var hasCustomGain = typeof item.gainDb === "number" && isFinite(item.gainDb);
      var savedGain = hasCustomGain ? item.gainDb : Number(getDefaultGainDb()) || 0;
      var savedRoundedGain = Math.round(savedGain * 10) / 10;
      var gainText = (savedRoundedGain > 0 ? "+" : "") + savedRoundedGain + "dB";
      var isGainHighlighted = hasCustomGain || savedRoundedGain !== 0;
      if (refs.renderedGainText !== gainText || refs.renderedGainCustom !== isGainHighlighted) {
        refs.gainBtn.textContent = gainText;
        refs.gainBtn.classList.toggle("is-custom", isGainHighlighted);
        refs.gainBtn.title = "Audio gain: " + gainText + " (click or double-click to set)";
        refs.gainBtn.setAttribute("aria-label", "Set audio gain for " + item.name + ", currently " + gainText);
        refs.renderedGainText = gainText;
        refs.renderedGainCustom = isGainHighlighted;
      }

      if (durChanged || refs.renderedTitle !== item.name || !node.hasAttribute("aria-label")) {
        node.setAttribute(
          "aria-label",
          item.name + ", " + (item.ext ? item.ext.toUpperCase() + ", " : "") + durInfo.text
        );
      }

      var accentHex = OpenImport.Theme ? OpenImport.Theme.getAccent().hex : "";
      lastAccentHex = accentHex;
      var viewWindow = getViewWindowFor(item.id);
      var isZoomed = viewWindow.zoom > 1.01;
      var zoomLabel = isZoomed ? viewWindow.zoom.toFixed(1) + "x" : "";
      if (refs.renderedZoomText !== zoomLabel) {
        refs.renderedZoomText = zoomLabel;
        node.classList.toggle("is-zoomed", isZoomed);
        if (isZoomed) {
          node.setAttribute("data-zoom", viewWindow.zoom.toFixed(2));
          refs.zoomBtn.hidden = false;
          refs.zoomBtn.textContent = zoomLabel;
          refs.zoomBtn.title = "Zoom " + zoomLabel + " — click to reset 1x (Ctrl+Wheel or Shift+Wheel to pan)";
          refs.zoomBtn.setAttribute("aria-label", "Reset waveform zoom (" + zoomLabel + ") for " + item.name);
        } else {
          node.removeAttribute("data-zoom");
          refs.zoomBtn.hidden = true;
          refs.zoomBtn.textContent = "";
          refs.zoomBtn.title = "";
          refs.zoomBtn.removeAttribute("aria-label");
        }
      }

      var progBucket = isCurrentAudio
        ? Math.round((audioState.progress || 0) * (isZoomed ? Math.max(1000, Math.round(1000 * viewWindow.zoom)) : 1000))
        : 0;
      var rangeKey = activeRange ? activeRange.inRatio + "," + activeRange.outRatio : "";
      var rowIdx = layoutMode === "waves" ? Math.floor(index / metrics.cols) : index;
      var itemHeight = metrics.rowHeights[rowIdx] || (isVideo ? videoRowHeight : listRowHeight);
      var sizeKey = Math.round(metrics.itemWidth) + "x" + Math.round(itemHeight);
      var effectiveGain = getEffectiveGainFor(item);
      var roundedGain = Math.round(effectiveGain * 10) / 10;
      var zoomKey = isZoomed ? viewWindow.zoom.toFixed(3) + "@" + viewWindow.startRatio.toFixed(4) : "1";
      var canvasKey = [
        item.id,
        isVideo ? 1 : 0,
        item.peaks ? item.peaks.length : 0,
        isCurrentAudio ? 1 : 0,
        progBucket,
        isMissing ? 1 : 0,
        rangeKey,
        layoutMode,
        sizeKey,
        accentHex,
        roundedGain,
        zoomKey
      ].join("|");

      if (previewGainAssetId !== item.id) {
        pendingPreviewGainIds.delete(item.id);
      }

      if (refs.renderedCanvasKey !== canvasKey || refs.renderedPeaksRef !== item.peaks) {
        drawNodeWaveform(
          refs,
          item,
          isCurrentAudio ? audioState.progress : 0,
          isCurrentAudio,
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
          unmapNode(node, true);
          node.remove();
        });
        renderedByIndex.clear();
        nodeByAssetId.clear();
        return;
      }

      var metrics = computeRowLayout();
      spacer.style.height = Math.max(0, Math.round(metrics.totalHeight)) + "px";
      if (layoutMode === "waves" && viewport.clientWidth && viewport.clientWidth !== metrics.viewWidth) {
        layoutCache = null;
        metrics = computeRowLayout();
        spacer.style.height = Math.max(0, Math.round(metrics.totalHeight)) + "px";
      }

      var scrollTop = viewport.scrollTop;
      var viewHeight = viewport.clientHeight || 400;
      var firstVisRow = findFirstVisibleRow(metrics, scrollTop);
      var lastVisRow = findLastVisibleRow(metrics, scrollTop + viewHeight);
      var startRow = Math.max(0, Math.min(metrics.totalRows - 1, firstVisRow) - overscan);
      var endRow = Math.min(metrics.totalRows - 1, Math.max(0, lastVisRow) + overscan);

      var startIdx = startRow * metrics.cols;
      var endIdx = Math.min(total - 1, (endRow + 1) * metrics.cols - 1);

      var recycled = [];
      renderedByIndex.forEach(function (node, idx) {
        if (idx < startIdx || idx > endIdx) {
          unmapNode(node, false);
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
        unmapNode(orphan, true);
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

      var metrics = computeRowLayout();
      var rowIdx = layoutMode === "waves" ? Math.floor(clamped / metrics.cols) : clamped;
      var top = metrics.rowTops[rowIdx] || 0;
      var bottom = top + (metrics.rowHeights[rowIdx] || listRowHeight);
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
      videoRowHeight = Math.max(64, Math.round(baseVideoRowHeight * uiScale * dFactor));
      waveTileHeight = Math.max(54, Math.round(baseWaveTileHeight * uiScale * dFactor));
      videoTileHeight = Math.max(108, Math.round(baseVideoTileHeight * uiScale * dFactor));
      waveTileMinWidth = Math.max(106, Math.round(baseWaveTileMinWidth * uiScale));
      layoutCache = null;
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
      layoutCache = null;
      viewport.scrollTop = 0;
      renderVisibleWindow();
    }

    function setItems(nextItems) {
      items = Array.isArray(nextItems) ? nextItems : [];
      layoutCache = null;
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
      redrawNodeForCurrentAudio(refs);
    }

    function flushPreviewGainRedraw() {
      gainPreviewRafId = null;
      if (!pendingPreviewGainIds.size) {
        return;
      }
      pendingPreviewGainIds.forEach(function (id) {
        var node = nodeByAssetId.get(id);
        if (node && node._refs) {
          redrawNodeForCurrentAudio(node._refs);
        }
      });
      pendingPreviewGainIds.clear();
    }

    function setPreviewGain(assetId, gainDb) {
      var normalizedId = assetId || null;
      var parsed = gainDb === null || gainDb === undefined ? NaN : Number(gainDb);
      var normalizedDb =
        normalizedId && isFinite(parsed)
          ? Math.max(-48, Math.min(15, Math.round(parsed * 10) / 10))
          : null;
      if (normalizedDb === null) {
        normalizedId = null;
      }
      if (previewGainAssetId === normalizedId && previewGainDb === normalizedDb) {
        return;
      }
      if (previewGainAssetId) {
        pendingPreviewGainIds.add(previewGainAssetId);
      }
      if (normalizedId) {
        pendingPreviewGainIds.add(normalizedId);
      }
      previewGainAssetId = normalizedId;
      previewGainDb = normalizedDb;

      if (typeof global.requestAnimationFrame === "function") {
        if (gainPreviewRafId === null) {
          gainPreviewRafId = global.requestAnimationFrame(flushPreviewGainRedraw);
        }
      } else {
        flushPreviewGainRedraw();
      }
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
      var activeWin = nextId ? getViewWindowFor(nextId) : { zoom: 1 };
      var minProgressDelta = activeWin.zoom > 1.01 ? 0.004 / activeWin.zoom : 0.004;

      if (prevId === nextId && prevPlaying === nextPlaying && Math.abs(nextProgress - prevProgress) < minProgressDelta) {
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
        redrawNodeForCurrentAudio(node._refs);
      });
    }

    function refreshAsset(asset) {
      if (!asset) {
        return;
      }
      var node = nodeByAssetId.get(asset.id);
      if (node && node._refs) {
        var idx = node._refs.index;
        var prevIsVideo = isVideoItem(items[idx]);
        items[idx] = asset;
        if (prevIsVideo !== isVideoItem(asset)) {
          layoutCache = null;
          renderVisibleWindow();
          return;
        }
        updateItemNode(node, asset, idx, computeRowLayout());
      } else {
        for (var i = 0; i < items.length; i++) {
          if (items[i] && items[i].id === asset.id) {
            var oldVid = isVideoItem(items[i]);
            items[i] = asset;
            if (oldVid !== isVideoItem(asset)) {
              layoutCache = null;
              renderVisibleWindow();
            }
            break;
          }
        }
      }
    }

    function getMediaElementForAsset(assetId) {
      if (!assetId) {
        return null;
      }
      var node = nodeByAssetId.get(assetId);
      if (!node || !node._refs || !node._refs.item || !isVideoItem(node._refs.item)) {
        return null;
      }
      return node._refs.videoEl || null;
    }

    viewport.addEventListener("scroll", scheduleRender, { passive: true });
    viewport.addEventListener("mouseleave", function () {
      if (isRightDragging) {
        return;
      }
      clearHoverTimer();
      if (hoveredId !== null) {
        hoveredId = null;
        onHoverEnd(null, null);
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
      setPreviewGain: setPreviewGain,
      refreshAsset: refreshAsset,
      getMediaElementForAsset: getMediaElementForAsset,
      redrawCanvases: redrawCanvases,
      scheduleCanvasRedraw: scheduleCanvasRedraw,
      focusIndex: focusIndex,
      render: renderVisibleWindow
    };
  }

  OpenImport.createVirtualList = createVirtualList;
})(window);
