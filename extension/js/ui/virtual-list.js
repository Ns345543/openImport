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
    var imagePreview = options.imagePreview || OpenImport.ImagePreview || null;
    var mogrtPreview = options.mogrtPreview || OpenImport.MogrtPreview || null;

    var baseListRowHeight = options.rowHeight || Config.ui.rowHeightPx || 46;
    var baseImageRowHeight = options.imageRowHeight || Config.ui.imageRowHeightPx || 68;
    var baseVideoRowHeight = options.videoRowHeight || Config.ui.videoRowHeightPx || 92;
    var baseWaveTileHeight = Config.ui.waveTileHeightPx || 82;
    var baseImageTileHeight = Config.ui.imageTileHeightPx || 144;
    var baseVideoTileHeight = Config.ui.videoTileHeightPx || 152;
    var baseWaveTileMinWidth = options.waveTileMinWidth || Config.ui.waveTileMinWidthPx || 142;
    var uiScale = 1;
    var densityMode = "normal";
    var DENSITY_FACTORS = { compact: 0.84, normal: 1, spacious: 1.18 };
    var listRowHeight = baseListRowHeight;
    var imageRowHeight = baseImageRowHeight;
    var videoRowHeight = baseVideoRowHeight;
    var waveTileHeight = baseWaveTileHeight;
    var imageTileHeight = baseImageTileHeight;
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
    var isScrolling = false;
    var scrollSettleTimer = null;
    var scrollSettleDelayMs =
      Config.ui && typeof Config.ui.scrollSettleDelayMs === "number" ? Config.ui.scrollSettleDelayMs : 120;
    var pendingVisibleQueue = null;
    var isHoverBusy = false;
    var isScrubBusy = false;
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
        cancelHoverPreview();
      });
    }
    if (global.document && typeof global.document.addEventListener === "function") {
      global.document.addEventListener("visibilitychange", function () {
        if (global.document.hidden) {
          cancelHoverPreview();
        }
      });
    }

    var onSelect = options.onSelect || function () {};
    var onDoubleClick = options.onDoubleClick || function () {};
    var onPlaceStream = typeof options.onPlaceStream === "function" ? options.onPlaceStream : onDoubleClick;
    var getDefaultVideoImportMode =
      typeof options.getDefaultVideoImportMode === "function"
        ? options.getDefaultVideoImportMode
        : function () { return "both"; };
    var onHoverStart = options.onHoverStart || function () {};
    var onHoverEnd = options.onHoverEnd || function () {};
    var onPointerPrep = typeof options.onPointerPrep === "function" ? options.onPointerPrep : function () {};
    var onDragStart = options.onDragStart || function () {};
    var onRangeChange = options.onRangeChange || function () {};
    var onSeekAsset = options.onSeekAsset || function () {};
    var onToggleFavorite = options.onToggleFavorite || function () {};
    var onEditGain = options.onEditGain || function () {};
    var getDefaultGainDb = options.getDefaultGainDb || function () { return 0; };
    var getWaveformStyle =
      typeof options.getWaveformStyle === "function"
        ? options.getWaveformStyle
        : function () { return "bars"; };
    var onRowVisible = options.onRowVisible || function () {};
    var onScrollStateChange =
      typeof options.onScrollStateChange === "function" ? options.onScrollStateChange : function () {};
    var onPreviewBusyChange =
      typeof options.onPreviewBusyChange === "function" ? options.onPreviewBusyChange : function () {};
    var getActiveMediaElement =
      typeof options.getActiveMediaElement === "function" ? options.getActiveMediaElement : function () { return null; };
    var onEmptyDoubleClick = options.onEmptyDoubleClick || function () {};
    var onRemoveItem = options.onRemoveItem || function () {};
    var onRenameAsset = options.onRenameAsset || function () { return { ok: false }; };
    var onBackButtonZoom = typeof options.onBackButtonZoom === "function" ? options.onBackButtonZoom : function () {};

    function syncPreviewBusy() {
      onPreviewBusyChange(Boolean(isHoverBusy || isScrubBusy));
    }

    function clearHoverTimer() {
      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
    }

    function cancelHoverPreview(assetHint, refsHint) {
      clearHoverTimer();
      var hadHover = hoveredId !== null || isHoverBusy;
      hoveredId = null;
      isHoverBusy = false;
      syncPreviewBusy();
      if (hadHover) {
        onHoverEnd(assetHint || null, refsHint || null);
      }
    }

    function isVideoItem(item) {
      return Boolean(item && item.mediaType === "video");
    }

    function isImageItem(item) {
      return Boolean(item && item.mediaType === "image");
    }

    function isMogrtItem(item) {
      return Boolean(item && item.mediaType === "mogrt");
    }

    function isVisualCardItem(item) {
      return Boolean(item && (item.mediaType === "image" || item.mediaType === "mogrt"));
    }

    function getMediaLayoutKind(item) {
      if (isVideoItem(item)) {
        return "video";
      }
      if (isVisualCardItem(item)) {
        return "image";
      }
      return "audio";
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
        layoutCache.imageRowHeight === imageRowHeight &&
        layoutCache.videoRowHeight === videoRowHeight &&
        layoutCache.waveTileHeight === waveTileHeight &&
        layoutCache.imageTileHeight === imageTileHeight &&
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
        var uniformTileH = videoTileHeight;
        for (var r = 0; r < totalRows; r++) {
          rowHeights[r] = uniformTileH;
          rowTops[r + 1] = rowTops[r] + uniformTileH + (r < totalRows - 1 ? waveGap : wavePadding);
        }
      } else {
        rowTops[0] = 0;
        for (var i = 0; i < totalRows; i++) {
          var rowH = isVideoItem(items[i])
            ? videoRowHeight
            : isVisualCardItem(items[i])
              ? imageRowHeight
              : listRowHeight;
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
        imageRowHeight: imageRowHeight,
        videoRowHeight: videoRowHeight,
        waveTileHeight: waveTileHeight,
        imageTileHeight: imageTileHeight,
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

    function normalizeStreamMode(mode) {
      if (mode === "video" || mode === "audio" || mode === "both") {
        return mode;
      }
      var def = getDefaultVideoImportMode();
      return def === "video" || def === "audio" ? def : "both";
    }

    function resolveVideoZoneMode(target, refs) {
      if (!refs || !refs.item || !isVideoItem(refs.item)) {
        return undefined;
      }
      if (target && typeof target.closest === "function") {
        var streamBtn = target.closest(".sfx-stream-btn");
        if (streamBtn) {
          var btnMode = streamBtn.getAttribute("data-stream-mode");
          if (btnMode === "video" || btnMode === "audio" || btnMode === "both") {
            return btnMode;
          }
        }
        if (target.closest(".sfx-video-stage")) {
          return "video";
        }
        if (target.closest(".sfx-wave-wrap") && !target.closest(".sfx-zoom-btn")) {
          return "audio";
        }
      }
      return normalizeStreamMode(getDefaultVideoImportMode());
    }

    function streamIconSvg(mode) {
      if (mode === "video") {
        return '<svg class="sfx-stream-icon" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><rect x="1.2" y="2" width="7.6" height="6" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M4.2 3.7 6.8 5 4.2 6.3Z" fill="currentColor"/></svg>';
      }
      if (mode === "audio") {
        return '<svg class="sfx-stream-icon" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M1.8 4v2M4 2.2v5.6M6.2 3.2v3.6M8.4 4.2v1.6" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"/></svg>';
      }
      return '<svg class="sfx-stream-icon" viewBox="0 0 12 10" aria-hidden="true" focusable="false"><rect x="1" y="1.5" width="6.2" height="7" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M9 3v4M11 2v6" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>';
    }

    function createStreamHandleButton(mode, labelText, titleText) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sfx-stream-btn is-" + mode;
      btn.setAttribute("data-stream-mode", mode);
      btn.setAttribute("draggable", "true");
      btn.title = titleText;
      btn.innerHTML = streamIconSvg(mode) + '<span class="sfx-stream-label">' + labelText + "</span>";
      return btn;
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
      videoEl.preload = "none";
      videoEl.controls = false;
      videoEl.setAttribute("playsinline", "");
      videoEl.setAttribute("preload", "none");
      videoEl.setAttribute("draggable", "false");
      if (videoPreview && typeof videoPreview.configureVideoElement === "function") {
        videoPreview.configureVideoElement(videoEl, "none");
      }

      var posterImg = document.createElement("img");
      posterImg.className = "sfx-video-poster";
      posterImg.alt = "";
      posterImg.setAttribute("draggable", "false");
      posterImg.hidden = true;

      var videoFallback = document.createElement("div");
      videoFallback.className = "sfx-video-fallback";
      videoFallback.hidden = true;

      var videoFallbackFormat = document.createElement("span");
      videoFallbackFormat.className = "sfx-video-fallback-format";

      var videoFallbackHint = document.createElement("span");
      videoFallbackHint.className = "sfx-video-fallback-hint";
      videoFallbackHint.textContent = "Premiere Native";

      var audioUnsupportedBadge = document.createElement("span");
      audioUnsupportedBadge.className = "sfx-audio-unsupported-badge";
      audioUnsupportedBadge.textContent = "Panel audio Premiere-only";
      audioUnsupportedBadge.hidden = true;

      videoFallback.appendChild(videoFallbackFormat);
      videoFallback.appendChild(videoFallbackHint);
      videoStage.appendChild(videoEl);
      videoStage.appendChild(posterImg);
      videoStage.appendChild(videoFallback);
      videoStage.appendChild(audioUnsupportedBadge);

      var imageStage = document.createElement("div");
      imageStage.className = "sfx-image-stage";
      imageStage.hidden = true;

      var imageThumb = document.createElement("img");
      imageThumb.className = "sfx-image-thumb";
      imageThumb.alt = "";
      imageThumb.setAttribute("draggable", "false");
      imageThumb.hidden = true;

      var imageFallback = document.createElement("div");
      imageFallback.className = "sfx-image-fallback";
      imageFallback.hidden = true;

      var imageFallbackFormat = document.createElement("span");
      imageFallbackFormat.className = "sfx-image-fallback-format";

      var imageFallbackHint = document.createElement("span");
      imageFallbackHint.className = "sfx-image-fallback-hint";
      imageFallbackHint.textContent = "Premiere Native";

      var mogrtVideoEl = document.createElement("video");
      mogrtVideoEl.className = "sfx-image-video";
      mogrtVideoEl.muted = true;
      mogrtVideoEl.defaultMuted = true;
      mogrtVideoEl.loop = true;
      mogrtVideoEl.playsInline = true;
      mogrtVideoEl.preload = "none";
      mogrtVideoEl.setAttribute("playsinline", "");
      mogrtVideoEl.setAttribute("draggable", "false");
      mogrtVideoEl.setAttribute("aria-hidden", "true");
      mogrtVideoEl.hidden = true;

      imageFallback.appendChild(imageFallbackFormat);
      imageFallback.appendChild(imageFallbackHint);
      imageStage.appendChild(imageThumb);
      imageStage.appendChild(mogrtVideoEl);
      imageStage.appendChild(imageFallback);

      var meta = document.createElement("div");
      meta.className = "sfx-meta";

      var title = document.createElement("div");
      title.className = "sfx-name";

      var sub = document.createElement("div");
      sub.className = "sfx-sub";

      meta.appendChild(title);
      meta.appendChild(sub);

      var streamHandles = document.createElement("div");
      streamHandles.className = "sfx-stream-handles";
      streamHandles.setAttribute("role", "group");
      streamHandles.setAttribute("aria-label", "Video stream import handles");
      streamHandles.hidden = true;

      var streamBothBtn = createStreamHandleButton(
        "both",
        "V+A",
        "Drag to timeline or click to place Video + Audio"
      );
      var streamVideoBtn = createStreamHandleButton(
        "video",
        "V",
        "Drag to timeline or click to place Video Only (no audio)"
      );
      var streamAudioBtn = createStreamHandleButton(
        "audio",
        "A",
        "Drag to timeline or click to place Audio Only (no video)"
      );
      streamHandles.appendChild(streamBothBtn);
      streamHandles.appendChild(streamVideoBtn);
      streamHandles.appendChild(streamAudioBtn);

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
      node.appendChild(imageStage);
      node.appendChild(meta);
      node.appendChild(streamHandles);
      node.appendChild(waveWrap);
      node.appendChild(gainBtn);
      node.appendChild(duration);

      var refs = {
        node: node,
        favBtn: favBtn,
        videoStage: videoStage,
        videoEl: videoEl,
        posterImg: posterImg,
        videoFallback: videoFallback,
        videoFallbackFormat: videoFallbackFormat,
        audioUnsupportedBadge: audioUnsupportedBadge,
        imageStage: imageStage,
        imageThumb: imageThumb,
        mogrtVideoEl: mogrtVideoEl,
        imageFallback: imageFallback,
        imageFallbackFormat: imageFallbackFormat,
        imageFallbackHint: imageFallbackHint,
        title: title,
        sub: sub,
        streamHandles: streamHandles,
        streamBothBtn: streamBothBtn,
        streamVideoBtn: streamVideoBtn,
        streamAudioBtn: streamAudioBtn,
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
        renderedIsImage: false,
        renderedFallbackKey: "",
        renderedImageFallbackKey: "",
        renderedPosterUrl: "",
        renderedImageThumbUrl: "",
        renderedAudioUnsupported: false,
        renderedStreamKey: "",
        renderedTitle: null,
        renderedSub: null,
        renderedGainText: null,
        renderedGainCustom: null,
        renderedDurText: null,
        renderedDurTrimmed: null,
        renderedZoomText: null,
        renderedCanvasKey: "",
        renderedPeaksRef: null,
        notifiedAssetKey: null,
        isRenaming: false
      };

      function startInlineRename(ev) {
        if (ev) {
          ev.preventDefault();
          ev.stopPropagation();
        }
        if (!refs.item || refs.isRenaming) {
          return;
        }
        var renamingItem = refs.item;
        refs.isRenaming = true;
        cancelHoverPreview(renamingItem, refs);
        node.setAttribute("draggable", "false");
        title.classList.add("is-renaming");
        title.textContent = "";

        var input = document.createElement("input");
        input.type = "text";
        input.className = "sfx-rename-input";
        input.value = renamingItem.name || "";
        input.setAttribute("aria-label", "Rename " + (renamingItem.name || "clip"));
        input.setAttribute("spellcheck", "false");

        var finished = false;
        function cleanup(restoreText) {
          if (finished) {
            return;
          }
          finished = true;
          refs.isRenaming = false;
          title.classList.remove("is-renaming");
          if (input.parentNode === title) {
            input.remove();
          }
          if (refs.item && refs.item.status !== "missing") {
            node.setAttribute("draggable", "true");
          }
          if (restoreText) {
            var cur = refs.item && refs.item.id === renamingItem.id ? refs.item : renamingItem;
            title.textContent = cur.name || "";
            refs.renderedTitle = cur.name || "";
          }
        }

        function commit() {
          if (finished) {
            return;
          }
          var nextVal = input.value;
          cleanup(true);
          if (nextVal && nextVal.trim() && nextVal.trim() !== renamingItem.name) {
            onRenameAsset(renamingItem, nextVal.trim());
          }
        }

        input.addEventListener("pointerdown", function (pe) {
          pe.stopPropagation();
        });
        input.addEventListener("mousedown", function (me) {
          me.stopPropagation();
        });
        input.addEventListener("click", function (ce) {
          ce.stopPropagation();
        });
        input.addEventListener("dblclick", function (de) {
          de.stopPropagation();
        });
        input.addEventListener("keydown", function (ke) {
          ke.stopPropagation();
          if (ke.key === "Enter") {
            ke.preventDefault();
            commit();
          } else if (ke.key === "Escape") {
            ke.preventDefault();
            cleanup(true);
            node.focus({ preventScroll: true });
          }
        });
        input.addEventListener("blur", function () {
          commit();
        });

        title.appendChild(input);
        input.focus();
        input.select();
      }

      title.addEventListener("dblclick", startInlineRename);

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
          favBtn.classList.remove("is-popped");
          void favBtn.offsetWidth;
          favBtn.classList.add("is-popped");
          onToggleFavorite(refs.item);
        }
      });

      function bindStreamHandle(btn, mode) {
        var lastClickTs = 0;
        btn.addEventListener("pointerdown", function (e) {
          if (e.button === 3 || e.button === 4) {
            return;
          }
          e.stopPropagation();
          if (e.button === 0 && refs.item && refs.item.status !== "missing") {
            onPointerPrep(refs.item, mode);
          }
        });
        btn.addEventListener("click", function (e) {
          e.stopPropagation();
          if (!refs.item || refs.item.status === "missing") {
            return;
          }
          if (e.detail > 1) {
            return;
          }
          lastClickTs = Date.now();
          onSelect(refs.item);
          onPlaceStream(refs.item, mode);
        });
        btn.addEventListener("dblclick", function (e) {
          e.stopPropagation();
          if (!refs.item || refs.item.status === "missing") {
            return;
          }
          if (Date.now() - lastClickTs < 450) {
            return;
          }
          onSelect(refs.item);
          onPlaceStream(refs.item, mode);
        });
        btn.addEventListener("dragstart", function (e) {
          e.stopPropagation();
          if (isRightDragging || !refs.item || refs.item.status === "missing") {
            e.preventDefault();
            return;
          }
          clearHoverTimer();
          isHoverBusy = false;
          syncPreviewBusy();
          hoveredId = null;
          onHoverEnd(refs.item, refs);
          node.classList.add("is-dragging");
          onDragStart(e, refs.item, mode);
        });
        btn.addEventListener("dragend", function () {
          node.classList.remove("is-dragging");
        });
      }

      bindStreamHandle(streamBothBtn, "both");
      bindStreamHandle(streamVideoBtn, "video");
      bindStreamHandle(streamAudioBtn, "audio");

      var trimSession = null;
      var scrubSession = null;
      var trimRafId = null;
      var scrubRafId = null;
      var lastPointerZone = null;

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
          return;
        }
        if (e.button === 0 && refs.item && isVideoItem(refs.item) && !lastPointerZone) {
          lastPointerZone = resolveVideoZoneMode(e.target, refs);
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
          if (!refs.item || refs.item.status === "missing" || isImageItem(refs.item)) {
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
        if (e.button === 0) {
          lastPointerZone = isVideoItem(refs.item) ? resolveVideoZoneMode(e.target, refs) : null;
          onPointerPrep(
            refs.item,
            lastPointerZone || (isVideoItem(refs.item) ? normalizeStreamMode(getDefaultVideoImportMode()) : undefined)
          );
          return;
        }
        if (e.button === 1) {
          e.preventDefault();
          e.stopPropagation();
          if (isVisualCardItem(refs.item)) {
            onSelect(refs.item);
            return;
          }
          clearHoverTimer();
          isScrubBusy = true;
          syncPreviewBusy();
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
        if (isVisualCardItem(refs.item)) {
          return;
        }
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
                onSeekAsset(refs.item, scrubSession.lastRatio, refs, { isScrub: true });
              }
            });
          } else if (typeof global.requestAnimationFrame !== "function") {
            onSeekAsset(refs.item, nextScrub, refs, { isScrub: true });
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
        isScrubBusy = false;
        syncPreviewBusy();
        if (refs.item && refs.item.status !== "missing") {
          node.setAttribute("draggable", "true");
        }
        try {
          if (e && typeof node.releasePointerCapture === "function") {
            node.releasePointerCapture(e.pointerId);
          }
        } catch (eRelScrub) {}
        if (hoveredId === null || (e && typeof global.document.elementFromPoint === "function")) {
          var underPtr = null;
          try {
            underPtr = global.document.elementFromPoint(e.clientX, e.clientY);
          } catch (eHit) {}
          if (!underPtr || !node.contains(underPtr)) {
            cancelHoverPreview(refs.item, refs);
          }
        }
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
        if (e.button === 0) {
          lastPointerZone = null;
        }
        if (scrubSession) {
          finishScrub(e);
        }
        if (e.button === 2 || trimSession) {
          finishTrim(e, false);
        }
      });

      node.addEventListener("pointercancel", function (e) {
        lastPointerZone = null;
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
        if (hoveredId && hoveredId !== targetItem.id) {
          onHoverEnd(null, null);
        }
        hoveredId = targetItem.id;
        refs.hoveredAssetId = targetItem.id;
        isHoverBusy = true;
        syncPreviewBusy();
        clearHoverTimer();
        var baseDelay = Number(Config.ui.hoverPlayDelayMs || 0);
        var delay = isVideoItem(targetItem) ? Math.max(baseDelay, 75) : baseDelay;
        if (delay <= 0) {
          if (!isRightDragging && hoveredId === targetItem.id && !isScrolling) {
            onHoverStart(targetItem, refs);
          }
        } else {
          hoverTimer = setTimeout(function () {
            hoverTimer = null;
            if (
              !isRightDragging &&
              !isScrolling &&
              hoveredId === targetItem.id &&
              refs.item &&
              refs.item.id === targetItem.id &&
              node.isConnected
            ) {
              onHoverStart(targetItem, refs);
            }
          }, delay);
        }
      });

      node.addEventListener("pointerleave", function () {
        var leftId = refs.hoveredAssetId || (refs.item && refs.item.id) || null;
        refs.hoveredAssetId = null;
        clearHoverTimer();
        if (isRightDragging || scrubSession) {
          return;
        }
        if (hoveredId !== null && (!leftId || hoveredId === leftId)) {
          hoveredId = null;
          isHoverBusy = false;
          syncPreviewBusy();
          onHoverEnd(refs.item, refs);
        }
      });

      node.addEventListener("click", function (e) {
        lastPointerZone = null;
        if (e.detail > 1 || e.button !== 0) {
          return;
        }
        if (refs.item) {
          onSelect(refs.item);
        }
      });

      node.addEventListener("dblclick", function (e) {
        e.stopPropagation();
        if (refs.isRenaming || (e.target && e.target.closest && e.target.closest(".sfx-name"))) {
          return;
        }
        clearHoverTimer();
        lastPointerZone = null;
        if (refs.item) {
          var zoneMode = isVideoItem(refs.item) ? resolveVideoZoneMode(e.target, refs) : undefined;
          onDoubleClick(refs.item, zoneMode);
        }
      });

      node.addEventListener("dragstart", function (e) {
        if (isRightDragging) {
          e.preventDefault();
          return;
        }
        clearHoverTimer();
        isHoverBusy = false;
        syncPreviewBusy();
        if (refs.item) {
          hoveredId = null;
          onHoverEnd(refs.item, refs);
          node.classList.add("is-dragging");
          var dragStreamMode;
          if (isVideoItem(refs.item)) {
            if (e.target && e.target !== node) {
              dragStreamMode = resolveVideoZoneMode(e.target, refs);
            } else {
              dragStreamMode = lastPointerZone || normalizeStreamMode(getDefaultVideoImportMode());
            }
          }
          lastPointerZone = null;
          onDragStart(e, refs.item, dragStreamMode);
        }
      });

      node.addEventListener("dragend", function () {
        lastPointerZone = null;
        node.classList.remove("is-dragging");
      });

      node.addEventListener("keydown", function (e) {
        if (!refs.item) {
          return;
        }
        var metrics = computeRowLayout();
        if (e.key === "F2") {
          e.preventDefault();
          startInlineRename(e);
        } else if (e.key === "Enter") {
          e.preventDefault();
          var enterMode = isVideoItem(refs.item) ? normalizeStreamMode(getDefaultVideoImportMode()) : undefined;
          onDoubleClick(refs.item, enterMode);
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
      var rowH =
        metrics.rowHeights[rowIdx] ||
        (isVideoItem(items[index])
          ? videoRowHeight
          : isVisualCardItem(items[index])
            ? imageRowHeight
            : listRowHeight);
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

    function drawNodeWaveform(refs, item, progress, isActive, activeRange, layoutSizeKey) {
      if (!refs || !refs.wave || !item) {
        return;
      }
      var sizeKey = layoutSizeKey || (layoutMode + "|" + (isVideoItem(item) ? 1 : 0));
      if (!refs.cachedWaveW || !refs.cachedWaveH || refs.cachedWaveSizeKey !== sizeKey) {
        var cw = refs.wave.clientWidth;
        var ch = refs.wave.clientHeight;
        if (cw > 0 && ch > 0) {
          refs.cachedWaveW = cw;
          refs.cachedWaveH = ch;
          refs.cachedWaveSizeKey = sizeKey;
        }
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
        {
          isVideo: isVideoItem(item),
          waveformStyle: getWaveformStyle() || "bars",
          cssWidth: refs.cachedWaveW || 0,
          cssHeight: refs.cachedWaveH || 0
        }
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
      refs.renderedPosterUrl = "";
      refs.renderedAudioUnsupported = false;
      refs.renderedStreamKey = "";
      if (refs.streamHandles) {
        refs.streamHandles.hidden = true;
      }
      if (refs.videoStage) {
        refs.videoStage.hidden = true;
        refs.videoStage.classList.remove("is-unsupported", "has-poster", "has-decoded-frame");
      }
      if (refs.posterImg) {
        refs.posterImg.hidden = true;
        refs.posterImg.removeAttribute("src");
      }
      if (refs.videoFallback) {
        refs.videoFallback.hidden = true;
      }
      if (refs.audioUnsupportedBadge) {
        refs.audioUnsupportedBadge.hidden = true;
      }
      if (refs.videoEl) {
        refs.videoEl.hidden = false;
      }
    }

    function detachNodeImage(refs) {
      if (!refs) {
        return;
      }
      refs.renderedIsImage = false;
      refs.renderedImageFallbackKey = "";
      refs.renderedImageThumbUrl = "";
      if (refs.imageStage) {
        refs.imageStage.hidden = true;
        refs.imageStage.classList.remove("is-unsupported", "has-thumb");
      }
      if (refs.imageThumb) {
        refs.imageThumb.hidden = true;
        refs.imageThumb.removeAttribute("src");
      }
      if (refs.mogrtVideoEl) {
        if (typeof refs.mogrtVideoEl.pause === "function") {
          try { refs.mogrtVideoEl.pause(); } catch (eMP) {}
        }
        refs.mogrtVideoEl.hidden = true;
        refs.mogrtVideoEl.removeAttribute("src");
        if (typeof refs.mogrtVideoEl.load === "function") {
          try { refs.mogrtVideoEl.load(); } catch (eML) {}
        }
      }
      if (refs.imageFallback) {
        refs.imageFallback.hidden = true;
      }
    }

    function unmapNode(node, detachMedia) {
      var refs = node && node._refs;
      if (refs) {
        refs.isRenaming = false;
        if (detachMedia) {
          detachNodeVideo(refs);
          detachNodeImage(refs);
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
      var assetRecycled = Boolean(refs.mappedAssetId && refs.mappedAssetId !== item.id);
      if (assetRecycled && nodeByAssetId.get(refs.mappedAssetId) === node) {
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
      var isImage = isImageItem(item);
      var isMogrt = isMogrtItem(item);
      var isVisualCard = isImage || isMogrt;
      var activeRange = isVisualCard ? null : getActiveRangeFor(item, refs.draftRange);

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
      node.classList.toggle("is-image-item", isVisualCard);
      node.classList.toggle("is-image-row", layoutMode !== "waves" && isVisualCard);
      node.classList.toggle("is-image-tile", layoutMode === "waves" && isVisualCard);
      node.classList.toggle("is-mogrt-item", isMogrt);
      node.classList.toggle("is-selected", isSelected);
      node.classList.toggle("is-playing", !isVisualCard && isPlayingHere);
      node.classList.toggle("is-missing", isMissing);
      node.classList.toggle("is-trimmed", Boolean(activeRange));
      node.classList.toggle("is-favorite", isFav);
      var dragStr = isMissing ? "false" : "true";
      if (node.getAttribute("draggable") !== dragStr) {
        node.setAttribute("draggable", dragStr);
      }

      if (isVideo) {
        if (refs.renderedIsImage || !refs.imageStage.hidden) {
          detachNodeImage(refs);
        }
        if (refs.videoStage.hidden) {
          refs.videoStage.hidden = false;
        }
        refs.renderedIsVideo = true;
        var isUnsupported = Boolean(
          !isMissing &&
          videoPreview &&
          typeof videoPreview.isUnsupportedAsset === "function" &&
          videoPreview.isUnsupportedAsset(item)
        );
        var activeVidId =
          videoPreview && typeof videoPreview.getActiveAssetId === "function" ? videoPreview.getActiveAssetId() : null;
        var activeVidEl =
          videoPreview && typeof videoPreview.getActiveElement === "function" ? videoPreview.getActiveElement() : null;
        var activeAudEl = getActiveMediaElement();
        var isActiveHere =
          !isMissing &&
          !isUnsupported &&
          ((activeVidId === item.id && activeVidEl === refs.videoEl) ||
            (audioState.assetId === item.id && activeAudEl === refs.videoEl));

        var needsDetach =
          !isActiveHere &&
          (assetRecycled ||
            Boolean(refs.videoEl.src) ||
            (typeof refs.videoEl.getAttribute === "function" && refs.videoEl.getAttribute("src") !== null) ||
            refs.videoEl.preload !== "none" ||
            Boolean(refs.videoEl.dataset && refs.videoEl.dataset.unsupportedCodec));
        if (needsDetach && videoPreview && typeof videoPreview.detachVideo === "function") {
          videoPreview.detachVideo(refs.videoEl);
        }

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

        var posterUrl = "";
        if (!isMissing && !isUnsupported) {
          posterUrl =
            item.thumbnailUrl ||
            (videoPreview && typeof videoPreview.getCachedThumbnailUrl === "function"
              ? videoPreview.getCachedThumbnailUrl(item)
              : "");
        }
        if (posterUrl) {
          if (refs.renderedPosterUrl !== posterUrl) {
            refs.posterImg.src = posterUrl;
            refs.renderedPosterUrl = posterUrl;
          }
          if (refs.posterImg.hidden) {
            refs.posterImg.hidden = false;
          }
          refs.videoStage.classList.add("has-poster");
        } else {
          if (!refs.posterImg.hidden) {
            refs.posterImg.hidden = true;
          }
          if (refs.renderedPosterUrl) {
            refs.posterImg.removeAttribute("src");
            refs.renderedPosterUrl = "";
          }
          refs.videoStage.classList.remove("has-poster");
        }

        var showAudioBadge = Boolean(!isMissing && !isUnsupported && item.audioUnsupported);
        if (refs.renderedAudioUnsupported !== showAudioBadge) {
          refs.renderedAudioUnsupported = showAudioBadge;
          refs.audioUnsupportedBadge.hidden = !showAudioBadge;
          if (showAudioBadge) {
            refs.audioUnsupportedBadge.title = "Panel audio Premiere-only — Premiere Pro plays audio natively";
          }
        }

        if (refs.streamHandles.hidden) {
          refs.streamHandles.hidden = false;
        }
        var defStreamMode = normalizeStreamMode(getDefaultVideoImportMode());
        var streamKey = (isMissing ? "1" : "0") + "|" + defStreamMode + "|" + item.name;
        if (refs.renderedStreamKey !== streamKey) {
          refs.renderedStreamKey = streamKey;
          var streamDragStr = isMissing ? "false" : "true";
          var btns = [
            { el: refs.streamBothBtn, mode: "both", label: "Video and Audio" },
            { el: refs.streamVideoBtn, mode: "video", label: "Video Only" },
            { el: refs.streamAudioBtn, mode: "audio", label: "Audio Only" }
          ];
          for (var sb = 0; sb < btns.length; sb++) {
            var bInfo = btns[sb];
            bInfo.el.disabled = isMissing;
            bInfo.el.setAttribute("draggable", streamDragStr);
            bInfo.el.classList.toggle("is-default", bInfo.mode === defStreamMode);
            bInfo.el.setAttribute("aria-label", "Drag or click to place " + bInfo.label + " for " + item.name);
          }
        }
      } else if (refs.renderedIsVideo || !refs.videoStage.hidden || !refs.videoFallback.hidden || !refs.streamHandles.hidden) {
        detachNodeVideo(refs);
      }

      if (isVisualCard) {
        if (refs.imageStage.hidden) {
          refs.imageStage.hidden = false;
        }
        refs.renderedIsImage = true;
        var isUnsupportedImage = Boolean(
          !isMogrt &&
          !isMissing &&
          imagePreview &&
          typeof imagePreview.isUnsupportedAsset === "function" &&
          imagePreview.isUnsupportedAsset(item)
        );
        var imageThumbUrl = "";
        if (!isMissing && !isUnsupportedImage) {
          if (isMogrt) {
            imageThumbUrl =
              item.thumbnailUrl ||
              (mogrtPreview && typeof mogrtPreview.getCachedThumbnailUrl === "function"
                ? mogrtPreview.getCachedThumbnailUrl(item)
                : "");
          } else {
            imageThumbUrl =
              item.thumbnailUrl ||
              (imagePreview && typeof imagePreview.getCachedThumbnailUrl === "function"
                ? imagePreview.getCachedThumbnailUrl(item)
                : "");
          }
        }
        var showVisualFallback = isUnsupportedImage || (isMogrt && !imageThumbUrl);
        var imgFallbackLabel = isMogrt
          ? "MOGRT"
          : imagePreview && typeof imagePreview.getFallbackLabel === "function"
            ? imagePreview.getFallbackLabel(item)
            : item.ext
              ? item.ext.toUpperCase()
              : "IMG";
        var imgFallbackHintText = isMogrt ? "Motion Graphic" : "Premiere Native";
        var imgFallbackKey = (showVisualFallback ? "1|" : "0|") + imgFallbackLabel + "|" + imgFallbackHintText;
        if (refs.renderedImageFallbackKey !== imgFallbackKey) {
          refs.renderedImageFallbackKey = imgFallbackKey;
          refs.imageStage.classList.toggle("is-unsupported", showVisualFallback);
          refs.imageFallback.hidden = !showVisualFallback;
          refs.imageFallbackFormat.textContent = imgFallbackLabel;
          refs.imageFallbackHint.textContent = imgFallbackHintText;
        }
        if (imageThumbUrl) {
          if (refs.renderedImageThumbUrl !== imageThumbUrl) {
            refs.imageThumb.src = imageThumbUrl;
            refs.renderedImageThumbUrl = imageThumbUrl;
          }
          if (refs.imageThumb.hidden) {
            refs.imageThumb.hidden = false;
          }
          refs.imageStage.classList.add("has-thumb");
        } else {
          if (!refs.imageThumb.hidden) {
            refs.imageThumb.hidden = true;
          }
          if (refs.renderedImageThumbUrl) {
            refs.imageThumb.removeAttribute("src");
            refs.renderedImageThumbUrl = "";
          }
          refs.imageStage.classList.remove("has-thumb");
        }
      } else if (refs.renderedIsImage || !refs.imageStage.hidden || !refs.imageFallback.hidden) {
        detachNodeImage(refs);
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

      if (!refs.isRenaming && refs.renderedTitle !== item.name) {
        refs.title.textContent = item.name;
        refs.title.title = item.path || item.fileName;
        refs.renderedTitle = item.name;
      }

      if (options.assetLabel && !refs.isRenaming) {
        var label = options.assetLabel(item);
        if (refs.title.dataset.info !== label) refs.title.dataset.info = label;
        refs.title.title = (label ? label + " · " : "") + (item.path || item.fileName);
      }
      var subParts = [];
      if (isVisualCard) {
        if (isMissing) {
          subParts.push("Missing on disk");
        }
        if (item.videoWidth > 0 && item.videoHeight > 0) {
          subParts.push(Math.round(item.videoWidth) + "×" + Math.round(item.videoHeight));
        }
        if (item.ext) {
          subParts.push(item.ext.toUpperCase());
        }
        if (item.sizeBytes) {
          subParts.push(Paths.formatBytes(item.sizeBytes));
        }
        if (!isMissing && item.folder) {
          subParts.push(item.folder);
        }
      } else {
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
      }
      var subText = subParts.join(" · ");
      if (refs.renderedSub !== subText) {
        refs.sub.textContent = subText;
        refs.renderedSub = subText;
      }

      if (isVisualCard) {
        if (!refs.waveWrap.hidden) {
          refs.waveWrap.hidden = true;
        }
        if (!refs.gainBtn.hidden) {
          refs.gainBtn.hidden = true;
        }
        if (!refs.zoomBtn.hidden) {
          refs.zoomBtn.hidden = true;
        }
        node.classList.remove("is-zoomed");
        node.removeAttribute("data-zoom");
        refs.renderedZoomText = "";

        var imgBadgeText = isMogrt ? "MGT" : "IMG";
        var imgDimTitle = isMogrt
          ? "Motion Graphics Template (.mogrt)"
          : (item.videoWidth > 0 && item.videoHeight > 0
              ? Math.round(item.videoWidth) + "×" + Math.round(item.videoHeight) + " · "
              : "") + (item.ext ? item.ext.toUpperCase() : "Image");
        if (
          refs.renderedDurText !== imgBadgeText ||
          refs.renderedDurTrimmed !== false ||
          !refs.duration.classList.contains("is-image-badge") ||
          refs.renderedIsMogrtBadge !== isMogrt
        ) {
          refs.duration.textContent = imgBadgeText;
          refs.duration.title = imgDimTitle;
          refs.duration.classList.remove("is-trimmed");
          refs.duration.classList.add("is-image-badge");
          refs.duration.classList.toggle("is-mogrt-badge", isMogrt);
          refs.renderedDurText = imgBadgeText;
          refs.renderedDurTrimmed = false;
          refs.renderedIsMogrtBadge = isMogrt;
        }
        var imgAriaLabel = item.name + ", " + (item.ext ? item.ext.toUpperCase() + ", " : "") + (isMogrt ? "MOGRT" : "Image");
        if (node.getAttribute("aria-label") !== imgAriaLabel) {
          node.setAttribute("aria-label", imgAriaLabel);
        }
        refs.renderedCanvasKey = "";
        refs.renderedPeaksRef = null;
      } else {
        if (refs.waveWrap.hidden) {
          refs.waveWrap.hidden = false;
        }
        if (refs.gainBtn.hidden) {
          refs.gainBtn.hidden = false;
        }
        if (refs.duration.classList.contains("is-image-badge")) {
          refs.duration.classList.remove("is-image-badge");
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

        var nextAriaLabel = item.name + ", " + (item.ext ? item.ext.toUpperCase() + ", " : "") + durInfo.text;
        if (node.getAttribute("aria-label") !== nextAriaLabel) {
          node.setAttribute("aria-label", nextAriaLabel);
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
        var wfStyle = getWaveformStyle() || "bars";
        var canvasKey = [
          item.id,
          isVideo ? 1 : 0,
          item.peaks ? item.peaks.length : 0,
          isCurrentAudio ? 1 : 0,
          progBucket,
          isMissing ? 1 : 0,
          rangeKey,
          layoutMode,
          wfStyle,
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
            activeRange,
            layoutMode + "|" + (isVideo ? 1 : 0) + "|" + sizeKey
          );
          refs.renderedCanvasKey = canvasKey;
          refs.renderedPeaksRef = item.peaks;
        }
      }

      // Defer background queue notifications while scrolling; collect during render
      // and flush in overscan-first, top-visible-last order for LIFO stacks.
      var notifyKey = item.id + "|" + (item.modifiedMs || 0) + "|" + (item.sizeBytes || 0);
      if (!isScrolling && refs.notifiedAssetKey !== notifyKey) {
        refs.notifiedAssetKey = notifyKey;
        if (pendingVisibleQueue) {
          pendingVisibleQueue.push({ index: index, item: item });
        } else {
          onRowVisible(item);
        }
      }
    }

    function flushBatchVisibleItems(entries, firstVisIdx, lastVisIdx) {
      if (!entries || !entries.length) {
        return;
      }
      var overscanItems = [];
      var visibleItems = [];
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        if (entry.index >= firstVisIdx && entry.index <= lastVisIdx) {
          visibleItems.push(entry);
        } else {
          overscanItems.push(entry);
        }
      }
      for (var o = 0; o < overscanItems.length; o++) {
        onRowVisible(overscanItems[o].item);
      }
      // Push bottom-to-top so the topmost visible row sits at the top of LIFO queues
      visibleItems.sort(function (a, b) {
        return b.index - a.index;
      });
      for (var v = 0; v < visibleItems.length; v++) {
        onRowVisible(visibleItems[v].item);
      }
    }

    function flushSettledVisibleNotifications() {
      if (!items.length || !renderedByIndex.size) {
        return;
      }
      var metrics = computeRowLayout();
      var scrollTop = viewport.scrollTop - spacer.offsetTop;
      var viewHeight = viewport.clientHeight || 400;
      var firstVisRow = findFirstVisibleRow(metrics, scrollTop);
      var lastVisRow = findLastVisibleRow(metrics, scrollTop + viewHeight);
      var firstVisIdx = Math.max(0, firstVisRow) * metrics.cols;
      var lastVisIdx = Math.min(items.length - 1, (Math.max(0, lastVisRow) + 1) * metrics.cols - 1);
      var settled = [];

      renderedByIndex.forEach(function (node, idx) {
        var refs = node && node._refs;
        if (!refs || !refs.item || refs.item.status === "missing") {
          return;
        }
        var item = refs.item;
        var notifyKey = item.id + "|" + (item.modifiedMs || 0) + "|" + (item.sizeBytes || 0);
        var inViewport = idx >= firstVisIdx && idx <= lastVisIdx;
        var stillNeedsWork =
          inViewport &&
          (isImageItem(item)
            ? !item.thumbnailUrl &&
              !(imagePreview && typeof imagePreview.getCachedThumbnailUrl === "function" && imagePreview.getCachedThumbnailUrl(item)) &&
              !(imagePreview && typeof imagePreview.isUnsupportedAsset === "function" && imagePreview.isUnsupportedAsset(item))
            : isVideoItem(item)
              ? !item.thumbnailUrl &&
                !(videoPreview && typeof videoPreview.getCachedThumbnailUrl === "function" && videoPreview.getCachedThumbnailUrl(item)) &&
                !(videoPreview && typeof videoPreview.isUnsupportedAsset === "function" && videoPreview.isUnsupportedAsset(item))
              : !Array.isArray(item.peaks) || item.peaks.length < 640);
        if (refs.notifiedAssetKey !== notifyKey || stillNeedsWork) {
          refs.notifiedAssetKey = notifyKey;
          settled.push({ index: idx, item: item });
        }
      });

      flushBatchVisibleItems(settled, firstVisIdx, lastVisIdx);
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

      var scrollTop = viewport.scrollTop - spacer.offsetTop;
      var viewHeight = viewport.clientHeight || 400;
      var firstVisRow = findFirstVisibleRow(metrics, scrollTop);
      var lastVisRow = findLastVisibleRow(metrics, scrollTop + viewHeight);
      var startRow = Math.max(0, Math.min(metrics.totalRows - 1, firstVisRow) - overscan);
      var endRow = Math.min(metrics.totalRows - 1, Math.max(0, lastVisRow) + overscan);

      var startIdx = startRow * metrics.cols;
      var endIdx = Math.min(total - 1, (endRow + 1) * metrics.cols - 1);
      var firstVisIdx = Math.max(0, firstVisRow) * metrics.cols;
      var lastVisIdx = Math.min(total - 1, (Math.max(0, lastVisRow) + 1) * metrics.cols - 1);

      var recycled = [];
      renderedByIndex.forEach(function (node, idx) {
        if (idx < startIdx || idx > endIdx) {
          unmapNode(node, false);
          recycled.push(node);
          renderedByIndex.delete(idx);
        }
      });

      pendingVisibleQueue = !isScrolling ? [] : null;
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
      var batchToFlush = pendingVisibleQueue;
      pendingVisibleQueue = null;

      while (recycled.length) {
        var orphan = recycled.pop();
        unmapNode(orphan, true);
        orphan.remove();
      }

      if (batchToFlush && batchToFlush.length) {
        flushBatchVisibleItems(batchToFlush, firstVisIdx, lastVisIdx);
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
      var top = spacer.offsetTop + (metrics.rowTops[rowIdx] || 0);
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
      imageRowHeight = Math.max(48, Math.round(baseImageRowHeight * uiScale * dFactor));
      videoRowHeight = Math.max(64, Math.round(baseVideoRowHeight * uiScale * dFactor));
      waveTileHeight = Math.max(54, Math.round(baseWaveTileHeight * uiScale * dFactor));
      imageTileHeight = Math.max(96, Math.round(baseImageTileHeight * uiScale * dFactor));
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
      cancelHoverPreview();
      layoutMode = normalized;
      layoutCache = null;
      viewport.scrollTop = 0;
      renderVisibleWindow();
    }

    function setItems(nextItems) {
      var nextList = Array.isArray(nextItems) ? nextItems : [];
      if (hoverTimer) {
        clearHoverTimer();
      }
      if (hoveredId !== null && !nextList.some(function (a) { return a.id === hoveredId; })) {
        cancelHoverPreview();
      }
      items = nextList;
      layoutCache = null;
      if (selectedId && !items.some(function (a) { return a.id === selectedId; })) {
        selectedId = null;
      }
      renderVisibleWindow();
    }

    function applyNodeSelectionState(node, isSel, fallbackFirst) {
      if (!node) {
        return;
      }
      var selStr = isSel ? "true" : "false";
      if (node.getAttribute("aria-selected") !== selStr) {
        node.setAttribute("aria-selected", selStr);
      }
      var tabStr = isSel || fallbackFirst ? "0" : "-1";
      if (node.getAttribute("tabindex") !== tabStr) {
        node.setAttribute("tabindex", tabStr);
      }
      node.classList.toggle("is-selected", isSel);
    }

    function setSelectedId(id) {
      var nextId = id || null;
      if (selectedId === nextId) {
        return;
      }
      var prevId = selectedId;
      selectedId = nextId;

      if (prevId) {
        applyNodeSelectionState(nodeByAssetId.get(prevId), false, false);
      } else if (items.length && items[0]) {
        var firstNode = nodeByAssetId.get(items[0].id);
        if (firstNode && firstNode._refs && firstNode._refs.index === 0) {
          applyNodeSelectionState(firstNode, nextId === items[0].id, false);
        }
      }

      if (nextId) {
        applyNodeSelectionState(nodeByAssetId.get(nextId), true, false);
      } else if (items.length && items[0]) {
        var zeroNode = nodeByAssetId.get(items[0].id);
        if (zeroNode && zeroNode._refs && zeroNode._refs.index === 0) {
          applyNodeSelectionState(zeroNode, false, true);
        }
      }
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
        var prevKind = getMediaLayoutKind(items[idx]);
        items[idx] = asset;
        if (prevKind !== getMediaLayoutKind(asset)) {
          layoutCache = null;
          renderVisibleWindow();
          return;
        }
        updateItemNode(node, asset, idx, computeRowLayout());
      } else {
        for (var i = 0; i < items.length; i++) {
          if (items[i] && items[i].id === asset.id) {
            var oldKind = getMediaLayoutKind(items[i]);
            items[i] = asset;
            if (oldKind !== getMediaLayoutKind(asset)) {
              layoutCache = null;
              renderVisibleWindow();
            }
            break;
          }
        }
      }
    }

    function getNodeForAsset(assetId) {
      if (!assetId) {
        return null;
      }
      return nodeByAssetId.get(assetId) || null;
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

    function handleViewportScroll() {
      if (!isRightDragging && !isScrubBusy) {
        cancelHoverPreview();
      }
      if (!isScrolling) {
        isScrolling = true;
        viewport.classList.add("is-scrolling");
        onScrollStateChange(true);
      }
      scheduleRender();
      if (scrollSettleTimer) {
        clearTimeout(scrollSettleTimer);
      }
      scrollSettleTimer = setTimeout(function () {
        scrollSettleTimer = null;
        isScrolling = false;
        viewport.classList.remove("is-scrolling");
        onScrollStateChange(false);
        flushSettledVisibleNotifications();
      }, scrollSettleDelayMs);
    }

    viewport.addEventListener("scroll", handleViewportScroll, { passive: true });
    viewport.addEventListener("mouseleave", function () {
      if (isRightDragging || isScrubBusy) {
        return;
      }
      cancelHoverPreview();
    });
    viewport.addEventListener("dblclick", function (e) {
      if (!e.target.closest(".sfx-item, .bin-card")) {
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
      getNodeForAsset: getNodeForAsset,
      getMediaElementForAsset: getMediaElementForAsset,
      redrawCanvases: redrawCanvases,
      scheduleCanvasRedraw: scheduleCanvasRedraw,
      cancelHover: cancelHoverPreview,
      focusIndex: focusIndex,
      render: renderVisibleWindow
    };
  }

  OpenImport.createVirtualList = createVirtualList;
})(window);
