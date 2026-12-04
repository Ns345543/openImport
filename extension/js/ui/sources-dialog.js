(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});

  /**
   * Native <dialog> Settings panel containing Import SFX, Import Folder,
   * zero-lag live-preview UI Accent Color picker/presets, Imported Sources
   * management, and PC repository auto-detection status.
   */
  function createSourcesDialog(options) {
    var dialog = options.dialog;
    var listEl = options.listEl;
    var closeBtn = options.closeBtn;
    var importFilesBtn = options.importFilesBtn;
    var addFolderBtn = options.addFolderBtn;
    var syncAllBtn = options.syncAllBtn;
    var repoStatusEl = options.repoStatusEl;

    var presetsEl = options.presetsEl;
    var colorPickerEl = options.colorPickerEl;
    var hexInputEl = options.hexInputEl;
    var resetAccentBtn = options.resetAccentBtn;
    var defaultGainSliderEl = options.defaultGainSliderEl;
    var defaultGainInputEl = options.defaultGainInputEl;
    var resetDefaultGainBtn = options.resetDefaultGainBtn;
    var imageDurationGroupEl = options.imageDurationGroupEl;
    var imageDurationHintEl = options.imageDurationHintEl;
    var videoImportModeGroupEl = options.videoImportModeGroupEl;
    var videoImportModeHintEl = options.videoImportModeHintEl;
    var uiScaleSliderEl = options.uiScaleSliderEl;
    var uiScaleValueEl = options.uiScaleValueEl;
    var resetUiScaleBtn = options.resetUiScaleBtn;
    var showToastsToggleEl = options.showToastsToggleEl;
    var deleteFromDiskToggleEl = options.deleteFromDiskToggleEl;
    var restoreHiddenBtn = options.restoreHiddenBtn;
    var updateVersionEl = options.updateVersionEl;
    var settingsVersionPillEl = options.settingsVersionPillEl;
    var navStripEl = options.navStripEl;
    var checkUpdatesBtn = options.checkUpdatesBtn;
    var updateStatusEl = options.updateStatusEl;
    var updateDownloadBtn = options.updateDownloadBtn;
    var showGuideBtn = options.showGuideBtn;
    var cleanMissingBtn = options.cleanMissingBtn;
    var exportBackupBtn = options.exportBackupBtn;
    var importBackupBtn = options.importBackupBtn;
    var themePresetGroupEl = options.themePresetGroupEl;
    var uiDensityGroupEl = options.uiDensityGroupEl;
    var uiRadiusGroupEl = options.uiRadiusGroupEl;
    var categoryOrderListEl = options.categoryOrderListEl;
    var resetCategoryOrderBtn = options.resetCategoryOrderBtn;

    var store = options.store;
    var folderWatcher = options.folderWatcher;
    var onImportFiles = options.onImportFiles || function () { return Promise.resolve(); };
    var onAddFolder = options.onAddFolder || function () { return Promise.resolve(); };
    var onAccentPreview = options.onAccentPreview || options.onAccentChange || function () {};
    var onAccentCommit = options.onAccentChange || function () {};
    var onAppearanceOptionChange = options.onAppearanceOptionChange || function () {};
    var onDefaultGainChange = options.onDefaultGainChange || function () {};
    var onImageDurationChange = options.onImageDurationChange || function () {};
    var onVideoImportModeChange = options.onVideoImportModeChange || function () {};
    var onUiScaleChange = options.onUiScaleChange || function () {};
    var onShowToastsChange = options.onShowToastsChange || function () {};
    var onDeleteFromDiskChange = options.onDeleteFromDiskChange || function () {};
    var onRestoreHidden = options.onRestoreHidden || function () { return Promise.resolve(); };
    var onCategoryOrderChange = options.onCategoryOrderChange || function () {};
    var onCheckUpdates = options.onCheckUpdates || function () { return Promise.resolve({ available: false }); };
    var onOpenUpdateUrl = options.onOpenUpdateUrl || function () {};
    var onShowGuide = options.onShowGuide || function () {};
    var onCleanMissing = options.onCleanMissing || function () {};
    var onExportBackup = options.onExportBackup || function () {};
    var onImportBackup = options.onImportBackup || function () {};
    var pendingSettingsUpdateUrl = "";
    var onStatus = options.onStatus || function () {};

    var Theme = OpenImport.Theme;
    var presetButtons = [];
    var previewRafId = null;
    var queuedPreviewHex = "";
    var commitDebounceTimer = null;
    var uncommittedHex = "";
    var COLOR_PICKER_COMMIT_MS = 700;
    var HEX_INPUT_COMMIT_MS = 160;
    var draggingCatId = "";
    var dragTargetCatId = "";
    var activeSettingsTab = "style";

    function updateSliderFill(sliderEl, valueNum) {
      if (!sliderEl || !sliderEl.style) {
        return;
      }
      var min = Number(sliderEl.min);
      var max = Number(sliderEl.max);
      if (!isFinite(min)) min = 0;
      if (!isFinite(max) || max <= min) max = min + 100;
      var val = isFinite(Number(valueNum)) ? Number(valueNum) : Number(sliderEl.value) || min;
      var pct = Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100));
      sliderEl.style.setProperty("--slider-pct", pct.toFixed(1) + "%");
    }

    function applySettingsTab(nextTab, resetScroll) {
      var tab =
        nextTab === "media" || nextTab === "sources" || nextTab === "system"
          ? nextTab
          : "style";
      activeSettingsTab = tab;

      if (navStripEl) {
        var pills = navStripEl.querySelectorAll("[data-settings-tab]");
        for (var i = 0; i < pills.length; i++) {
          var isAct = pills[i].getAttribute("data-settings-tab") === tab;
          pills[i].classList.toggle("is-active", isAct);
          pills[i].setAttribute("aria-selected", isAct ? "true" : "false");
        }
      }

      if (dialog) {
        var clusters = dialog.querySelectorAll("[data-settings-group]");
        for (var j = 0; j < clusters.length; j++) {
          var group = clusters[j].getAttribute("data-settings-group");
          var visible = group === tab;
          clusters[j].hidden = !visible;
          clusters[j].classList.toggle("is-tab-focused", visible);
        }
        if (resetScroll) {
          var bodyEl = dialog.querySelector(".settings-dialog-body, .dialog-body");
          if (bodyEl) {
            bodyEl.scrollTop = 0;
          }
        }
      }
    }

    function getCurrentAccentHex() {
      if (uncommittedHex) {
        return uncommittedHex;
      }
      var prefs = store.getPrefs ? store.getPrefs() : {};
      if (Theme && typeof Theme.normalizeHex === "function") {
        return Theme.normalizeHex(prefs.accentColor || Theme.DEFAULT_ACCENT);
      }
      return prefs.accentColor || "#e58e26";
    }

    function buildPresetSwatches() {
      if (!presetsEl || !Theme || !Array.isArray(Theme.PRESETS)) {
        return;
      }
      presetsEl.innerHTML = "";
      presetButtons = [];
      for (var i = 0; i < Theme.PRESETS.length; i++) {
        (function (preset) {
          var btn = document.createElement("button");
          btn.type = "button";
          btn.className = "color-swatch";
          btn.style.backgroundColor = preset.hex;
          btn.setAttribute("data-hex", preset.hex.toLowerCase());
          btn.setAttribute("aria-label", preset.name + " (" + preset.hex + ")");
          btn.setAttribute("aria-pressed", "false");
          btn.title = preset.name;
          btn.addEventListener("click", function () {
            commitAccent(preset.hex);
          });
          presetsEl.appendChild(btn);
          presetButtons.push(btn);
        })(Theme.PRESETS[i]);
      }
    }

    function syncAppearanceControls(activeHex) {
      var hex = Theme ? Theme.normalizeHex(activeHex || getCurrentAccentHex()) : activeHex || "#e58e26";
      var defaultHex = Theme ? Theme.DEFAULT_ACCENT : "#e58e26";

      var anyPresetMatched = false;
      for (var i = 0; i < presetButtons.length; i++) {
        var b = presetButtons[i];
        var matched = b.getAttribute("data-hex") === hex;
        if (matched) {
          anyPresetMatched = true;
        }
        b.classList.toggle("is-active", matched);
        b.setAttribute("aria-pressed", matched ? "true" : "false");
      }

      if (colorPickerEl) {
        if (colorPickerEl.value !== hex) {
          colorPickerEl.value = hex;
        }
        if (colorPickerEl.parentElement) {
          colorPickerEl.parentElement.classList.toggle("is-active", !anyPresetMatched);
        }
      }
      if (hexInputEl && document.activeElement !== hexInputEl) {
        hexInputEl.value = hex.toUpperCase();
      }
      if (resetAccentBtn) {
        resetAccentBtn.disabled = hex === defaultHex;
      }
    }

    function flushPreviewFrame() {
      previewRafId = null;
      if (!queuedPreviewHex) {
        return;
      }
      var hex = queuedPreviewHex;
      queuedPreviewHex = "";
      onAccentPreview(hex);
      syncAppearanceControls(hex);
    }

    function scheduleAccentPreview(nextHex, commitDelayMs) {
      var normalized = Theme ? Theme.normalizeHex(nextHex) : nextHex;
      if (normalized === uncommittedHex && !previewRafId) {
        return;
      }
      uncommittedHex = normalized;
      queuedPreviewHex = normalized;

      if (Theme && typeof Theme.setLivePreview === "function") {
        Theme.setLivePreview(true);
      }

      if (!previewRafId && typeof global.requestAnimationFrame === "function") {
        previewRafId = global.requestAnimationFrame(flushPreviewFrame);
      } else if (!previewRafId) {
        flushPreviewFrame();
      }

      if (commitDebounceTimer) {
        clearTimeout(commitDebounceTimer);
      }
      commitDebounceTimer = setTimeout(function () {
        commitDebounceTimer = null;
        if (uncommittedHex) {
          commitAccent(uncommittedHex);
        }
      }, commitDelayMs || HEX_INPUT_COMMIT_MS);
    }

    function commitAccent(nextHex) {
      if (previewRafId && typeof global.cancelAnimationFrame === "function") {
        global.cancelAnimationFrame(previewRafId);
        previewRafId = null;
      }
      queuedPreviewHex = "";
      if (commitDebounceTimer) {
        clearTimeout(commitDebounceTimer);
        commitDebounceTimer = null;
      }
      var normalized = Theme ? Theme.normalizeHex(nextHex) : nextHex;
      uncommittedHex = "";
      if (Theme && typeof Theme.setLivePreview === "function") {
        Theme.setLivePreview(false);
      }
      onAccentCommit(normalized);
      syncAppearanceControls(normalized);
    }

    function flushPendingAccent() {
      if (previewRafId && typeof global.cancelAnimationFrame === "function") {
        global.cancelAnimationFrame(previewRafId);
        previewRafId = null;
      }
      var target = queuedPreviewHex || uncommittedHex;
      queuedPreviewHex = "";
      if (commitDebounceTimer) {
        clearTimeout(commitDebounceTimer);
        commitDebounceTimer = null;
      }
      if (target) {
        uncommittedHex = "";
        onAccentCommit(target);
        syncAppearanceControls(target);
      }
      if (Theme && typeof Theme.setLivePreview === "function") {
        Theme.setLivePreview(false);
      }
    }

    function formatSyncTime(ts) {
      if (!ts) {
        return "Never";
      }
      try {
        return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      } catch (e) {
        return "Synced";
      }
    }

    function syncDefaultGainControls() {
      var prefs = store && typeof store.getPrefs === "function" ? store.getPrefs() : {};
      var gain = typeof prefs.defaultGainDb === "number" && isFinite(prefs.defaultGainDb) ? prefs.defaultGainDb : 0;
      var clampedSlider = Math.max(-36, Math.min(15, gain));
      if (defaultGainSliderEl) {
        defaultGainSliderEl.value = String(clampedSlider);
        updateSliderFill(defaultGainSliderEl, clampedSlider);
      }
      if (defaultGainInputEl) {
        defaultGainInputEl.value = String(gain);
      }
      if (resetDefaultGainBtn) {
        resetDefaultGainBtn.disabled = gain === 0;
      }
    }

    function syncImageDurationControls() {
      var prefs = store && typeof store.getPrefs === "function" ? store.getPrefs() : {};
      var durSec =
        typeof prefs.imageDurationSec === "number" && isFinite(prefs.imageDurationSec) && prefs.imageDurationSec > 0
          ? prefs.imageDurationSec
          : 0;
      if (imageDurationHintEl) {
        imageDurationHintEl.textContent = durSec > 0 ? durSec + "s" : "Default";
      }
      if (imageDurationGroupEl) {
        var btns = imageDurationGroupEl.querySelectorAll("[data-image-duration]");
        for (var i = 0; i < btns.length; i++) {
          var val = Number(btns[i].getAttribute("data-image-duration")) || 0;
          var active = Math.abs(val - durSec) < 0.01;
          btns[i].classList.toggle("is-active", active);
          btns[i].setAttribute("aria-pressed", active ? "true" : "false");
        }
      }
    }

    function syncVideoImportModeControls() {
      var prefs = store && typeof store.getPrefs === "function" ? store.getPrefs() : {};
      var mode =
        prefs.defaultVideoImportMode === "video" || prefs.defaultVideoImportMode === "audio"
          ? prefs.defaultVideoImportMode
          : "both";
      if (videoImportModeHintEl) {
        videoImportModeHintEl.textContent = mode === "video" ? "V Only" : mode === "audio" ? "A Only" : "V+A";
      }
      if (videoImportModeGroupEl) {
        var btns = videoImportModeGroupEl.querySelectorAll("[data-video-import-mode]");
        for (var i = 0; i < btns.length; i++) {
          var val = btns[i].getAttribute("data-video-import-mode");
          var active = val === mode;
          btns[i].classList.toggle("is-active", active);
          btns[i].setAttribute("aria-pressed", active ? "true" : "false");
        }
      }
    }

    function syncUiScaleControls() {
      var prefs = store && typeof store.getPrefs === "function" ? store.getPrefs() : {};
      var scale = typeof prefs.uiScale === "number" && isFinite(prefs.uiScale) ? prefs.uiScale : 1;
      var pct = Math.max(75, Math.min(115, Math.round(scale * 100)));
      if (uiScaleSliderEl) {
        uiScaleSliderEl.value = String(pct);
        updateSliderFill(uiScaleSliderEl, pct);
      }
      if (uiScaleValueEl) {
        uiScaleValueEl.textContent = pct + "%";
      }
      if (resetUiScaleBtn) {
        resetUiScaleBtn.disabled = pct === 100;
      }
    }

    function syncShowToastsControl() {
      var prefs = store && typeof store.getPrefs === "function" ? store.getPrefs() : {};
      if (showToastsToggleEl) {
        showToastsToggleEl.checked = prefs.showToasts !== false;
      }
    }

    function syncDeleteFromDiskControl() {
      var prefs = store && typeof store.getPrefs === "function" ? store.getPrefs() : {};
      if (deleteFromDiskToggleEl) {
        deleteFromDiskToggleEl.checked = Boolean(prefs.deleteFromDisk);
      }
    }

    function syncRestoreHiddenButton() {
      if (!restoreHiddenBtn || !store || typeof store.getExcludedPathsCount !== "function") {
        return;
      }
      var count = store.getExcludedPathsCount();
      restoreHiddenBtn.disabled = count === 0;
      restoreHiddenBtn.textContent = count > 0 ? "Restore Hidden (" + count + ")" : "Restore Hidden";
    }

    function syncThemeGroups() {
      var prefs = store && typeof store.getPrefs === "function" ? store.getPrefs() : {};
      var preset = prefs.themePreset || "premiere";
      var density = prefs.uiDensity || "normal";
      var radius = prefs.uiRadius || "rounded";

      if (themePresetGroupEl) {
        Array.prototype.forEach.call(themePresetGroupEl.querySelectorAll("[data-theme-preset]"), function (b) {
          var active = b.dataset.themePreset === preset;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-pressed", active ? "true" : "false");
        });
      }
      if (uiDensityGroupEl) {
        Array.prototype.forEach.call(uiDensityGroupEl.querySelectorAll("[data-density]"), function (b) {
          var active = b.dataset.density === density;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-pressed", active ? "true" : "false");
        });
      }
      if (uiRadiusGroupEl) {
        Array.prototype.forEach.call(uiRadiusGroupEl.querySelectorAll("[data-radius]"), function (b) {
          var active = b.dataset.radius === radius;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-pressed", active ? "true" : "false");
        });
      }
    }

    function syncCleanMissingButton() {
      if (!cleanMissingBtn || !store || typeof store.getLibraryStats !== "function") {
        return;
      }
      var stats = store.getLibraryStats();
      var count = stats && typeof stats.missingCount === "number" ? stats.missingCount : 0;
      cleanMissingBtn.disabled = count === 0;
      cleanMissingBtn.textContent = count > 0 ? "Clean Missing (" + count + ")" : "Clean Missing";
    }

    function getNormalizedCategoryOrder() {
      var prefs = store && typeof store.getPrefs === "function" ? store.getPrefs() : {};
      var Cats = OpenImport.Categories;
      if (Cats && typeof Cats.normalizeOrder === "function") {
        return Cats.normalizeOrder(prefs.categoryOrder);
      }
      return Array.isArray(prefs.categoryOrder) ? prefs.categoryOrder.slice() : [];
    }

    function isDefaultCategoryOrder(order) {
      var Cats = OpenImport.Categories;
      if (!Cats || typeof Cats.getDefaultOrder !== "function") {
        return true;
      }
      var def = Cats.getDefaultOrder();
      if (!Array.isArray(order) || order.length !== def.length) {
        return false;
      }
      for (var i = 0; i < def.length; i++) {
        if (order[i] !== def[i]) {
          return false;
        }
      }
      return true;
    }

    function createGripIcon() {
      var svgNS = "http://www.w3.org/2000/svg";
      var svg = document.createElementNS(svgNS, "svg");
      svg.setAttribute("class", "category-order-grip-icon");
      svg.setAttribute("viewBox", "0 0 10 14");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
      var coords = [
        [3, 3], [7, 3],
        [3, 7], [7, 7],
        [3, 11], [7, 11]
      ];
      for (var i = 0; i < coords.length; i++) {
        var dot = document.createElementNS(svgNS, "circle");
        dot.setAttribute("cx", String(coords[i][0]));
        dot.setAttribute("cy", String(coords[i][1]));
        dot.setAttribute("r", "1.1");
        dot.setAttribute("fill", "currentColor");
        svg.appendChild(dot);
      }
      return svg;
    }

    function syncCategoryOrderList(focusState) {
      var order = getNormalizedCategoryOrder();
      if (resetCategoryOrderBtn) {
        resetCategoryOrderBtn.disabled = isDefaultCategoryOrder(order);
      }
      if (!categoryOrderListEl) {
        return;
      }
      var Cats = OpenImport.Categories;
      var frag = document.createDocumentFragment();
      for (var i = 0; i < order.length; i++) {
        var catId = order[i];
        var labelText = Cats && typeof Cats.getLabel === "function" ? Cats.getLabel(catId) : catId;

        var row = document.createElement("div");
        row.className = "category-order-item";
        row.setAttribute("role", "listitem");
        row.setAttribute("draggable", "true");
        row.dataset.category = catId;

        var grip = document.createElement("span");
        grip.className = "category-order-grip";
        grip.setAttribute("aria-hidden", "true");
        grip.appendChild(createGripIcon());

        var labelEl = document.createElement("span");
        labelEl.className = "category-order-label";
        labelEl.textContent = labelText;

        var actions = document.createElement("div");
        actions.className = "category-order-actions";

        var upBtn = document.createElement("button");
        upBtn.type = "button";
        upBtn.className = "category-order-btn";
        upBtn.dataset.action = "up";
        upBtn.dataset.category = catId;
        upBtn.textContent = "↑";
        upBtn.disabled = i === 0;
        upBtn.setAttribute("aria-label", "Move " + labelText + " up");
        upBtn.title = "Move up (Shift+Click for top)";

        var downBtn = document.createElement("button");
        downBtn.type = "button";
        downBtn.className = "category-order-btn";
        downBtn.dataset.action = "down";
        downBtn.dataset.category = catId;
        downBtn.textContent = "↓";
        downBtn.disabled = i === order.length - 1;
        downBtn.setAttribute("aria-label", "Move " + labelText + " down");
        downBtn.title = "Move down (Shift+Click for bottom)";

        actions.appendChild(upBtn);
        actions.appendChild(downBtn);
        row.appendChild(grip);
        row.appendChild(labelEl);
        row.appendChild(actions);
        frag.appendChild(row);
      }
      categoryOrderListEl.textContent = "";
      categoryOrderListEl.appendChild(frag);

      if (focusState && focusState.catId) {
        var btns = categoryOrderListEl.querySelectorAll(".category-order-btn");
        var primaryMatch = null;
        var fallbackMatch = null;
        for (var b = 0; b < btns.length; b++) {
          if (btns[b].dataset.category === focusState.catId) {
            if (btns[b].dataset.action === focusState.action) {
              primaryMatch = btns[b];
            } else {
              fallbackMatch = btns[b];
            }
          }
        }
        var targetFocusBtn = primaryMatch && !primaryMatch.disabled ? primaryMatch : fallbackMatch;
        if (targetFocusBtn && !targetFocusBtn.disabled && typeof targetFocusBtn.focus === "function") {
          targetFocusBtn.focus({ preventScroll: true });
        }
      }
    }

    function commitCategoryOrder(nextOrder, focusState) {
      var Cats = OpenImport.Categories;
      var normalized =
        Cats && typeof Cats.normalizeOrder === "function" ? Cats.normalizeOrder(nextOrder) : nextOrder.slice();
      onCategoryOrderChange(normalized);
      syncCategoryOrderList(focusState);
    }

    function moveCategory(catId, direction, jumpToEdge, focusAction) {
      var order = getNormalizedCategoryOrder();
      var idx = order.indexOf(catId);
      if (idx === -1) {
        return;
      }
      var targetIdx = idx;
      if (direction < 0) {
        targetIdx = jumpToEdge ? 0 : Math.max(0, idx - 1);
      } else if (direction > 0) {
        targetIdx = jumpToEdge ? order.length - 1 : Math.min(order.length - 1, idx + 1);
      }
      if (targetIdx === idx) {
        return;
      }
      order.splice(idx, 1);
      order.splice(targetIdx, 0, catId);
      commitCategoryOrder(order, focusAction ? { catId: catId, action: focusAction } : null);
    }

    function reorderCategoryToTarget(sourceId, targetId) {
      if (!sourceId || !targetId || sourceId === targetId) {
        return;
      }
      var order = getNormalizedCategoryOrder();
      var fromIdx = order.indexOf(sourceId);
      var toIdx = order.indexOf(targetId);
      if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) {
        return;
      }
      order.splice(fromIdx, 1);
      order.splice(toIdx, 0, sourceId);
      commitCategoryOrder(order, null);
    }

    function render() {
      syncAppearanceControls();
      syncThemeGroups();
      syncDefaultGainControls();
      syncImageDurationControls();
      syncVideoImportModeControls();
      syncUiScaleControls();
      syncShowToastsControl();
      syncDeleteFromDiskControl();
      syncRestoreHiddenButton();
      syncCleanMissingButton();
      syncCategoryOrderList();
      var verLabel = "v" + ((OpenImport.Config && OpenImport.Config.version) || "");
      if (updateVersionEl) {
        updateVersionEl.textContent = verLabel;
      }
      if (settingsVersionPillEl) {
        settingsVersionPillEl.textContent = verLabel;
      }

      var sources = store.getSources();
      if (navStripEl) {
        var sourcesTab = navStripEl.querySelector('[data-settings-tab="sources"]');
        if (sourcesTab) {
          sourcesTab.textContent = sources.length > 0 ? "Folders (" + sources.length + ")" : "Folders";
        }
      }
      listEl.innerHTML = "";

      if (!sources.length) {
        var empty = document.createElement("p");
        empty.className = "dialog-empty";
        empty.textContent = "No folders or media sources imported yet.";
        listEl.appendChild(empty);
      } else {
        for (var i = 0; i < sources.length; i++) {
          listEl.appendChild(renderSourceItem(sources[i]));
        }
      }

      var cfg = OpenImport.Config.sources.repositoryDetector || {};
      if (repoStatusEl) {
        if (cfg.enabled && cfg.searchRoots && cfg.searchRoots.length) {
          repoStatusEl.textContent =
            "Auto-detect active across " + cfg.searchRoots.length + " configured folder root(s).";
        } else {
          repoStatusEl.textContent =
            "Watched folders sync disk changes automatically. Auto-detected repositories appear here when enabled.";
        }
      }
    }

    function renderSourceItem(source) {
      var item = document.createElement("div");
      item.className = "source-item";

      var info = document.createElement("div");
      info.className = "source-info";

      var title = document.createElement("div");
      title.className = "source-title";
      title.textContent = source.label;

      var pathLine = document.createElement("div");
      pathLine.className = "source-path";
      pathLine.textContent = source.rootPath || "Individual imported files";
      pathLine.title = source.rootPath || "";

      var meta = document.createElement("div");
      meta.className = "source-meta";
      var rootBin = store && typeof store.getSourceRootBin === "function" ? store.getSourceRootBin(source.id) : null;
      var binStats = rootBin && store && typeof store.getBinStats === "function" ? store.getBinStats(rootBin.id) : null;
      var metaParts = [source.assetCount + (source.assetCount === 1 ? " item" : " items")];
      if (binStats && binStats.subfolderCount > 0) {
        metaParts.push(binStats.subfolderCount + (binStats.subfolderCount === 1 ? " subfolder" : " subfolders"));
      }
      if (store && typeof store.getExcludedPathsCount === "function") {
        var hiddenCount = store.getExcludedPathsCount(source.id);
        if (hiddenCount > 0) {
          metaParts.push(hiddenCount + " hidden");
        }
      }
      if (source.watch) {
        metaParts.push("Watching");
      }
      if (source.autoDetected) {
        metaParts.push("Auto-detected");
      }
      metaParts.push("Updated " + formatSyncTime(source.lastSyncedAt));
      meta.textContent = metaParts.join(" · ");

      info.appendChild(title);
      info.appendChild(pathLine);
      info.appendChild(meta);

      if (source.lastError) {
        var err = document.createElement("div");
        err.className = "source-error";
        err.textContent = source.lastError;
        info.appendChild(err);
      }

      var actions = document.createElement("div");
      actions.className = "source-actions";

      if (source.rootPath) {
        var syncBtn = document.createElement("button");
        syncBtn.type = "button";
        syncBtn.className = "btn btn-quiet btn-xs";
        syncBtn.textContent = "Resync";
        syncBtn.addEventListener("click", function () {
          folderWatcher.syncSource(source.id).then(function (diff) {
            render();
            onStatus(
              'Synced "' + source.label + '" (+' + (diff.added || 0) + ", -" + (diff.removed || 0) + ").",
              "success"
            );
          });
        });
        actions.appendChild(syncBtn);
      }

      var removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "btn btn-danger btn-xs";
      removeBtn.textContent = "Remove";
      removeBtn.addEventListener("click", function () {
        folderWatcher.detachWatcher(source.id);
        store.removeSource(source.id);
        render();
      });
      actions.appendChild(removeBtn);

      item.appendChild(info);
      item.appendChild(actions);
      return item;
    }

    function open() {
      applySettingsTab("style", true);
      render();
      if (typeof dialog.showModal === "function") {
        dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
      }
      if (typeof dialog.focus === "function") {
        try {
          dialog.focus({ preventScroll: true });
        } catch (eDlgFocus) {}
      }
    }

    function close() {
      flushPendingAccent();
      if (typeof dialog.close === "function") {
        dialog.close();
      } else {
        dialog.removeAttribute("open");
      }
    }

    buildPresetSwatches();
    syncAppearanceControls();

    if (colorPickerEl) {
      colorPickerEl.addEventListener("input", function () {
        // The native picker fires many input events while dragging. Preview on
        // the next animation frame, but wait for "change" before committing so
        // the heavier canvas repaint/save happens only once.
        scheduleAccentPreview(colorPickerEl.value, COLOR_PICKER_COMMIT_MS);
      });
      colorPickerEl.addEventListener("change", function () {
        commitAccent(colorPickerEl.value);
      });
    }

    if (hexInputEl) {
      hexInputEl.addEventListener("input", function () {
        if (Theme && Theme.isValidHex(hexInputEl.value)) {
          scheduleAccentPreview(hexInputEl.value, HEX_INPUT_COMMIT_MS);
        }
      });
      hexInputEl.addEventListener("blur", function () {
        if (Theme && Theme.isValidHex(hexInputEl.value)) {
          commitAccent(hexInputEl.value);
        } else {
          hexInputEl.value = getCurrentAccentHex().toUpperCase();
        }
      });
      hexInputEl.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          if (Theme && Theme.isValidHex(hexInputEl.value)) {
            commitAccent(hexInputEl.value);
          }
          hexInputEl.blur();
        }
      });
    }

    if (resetAccentBtn) {
      resetAccentBtn.addEventListener("click", function () {
        var defaultHex = Theme ? Theme.DEFAULT_ACCENT : "#e58e26";
        commitAccent(defaultHex);
        onStatus("Reset UI color to default Amber.", "");
      });
    }

    if (defaultGainSliderEl) {
      defaultGainSliderEl.addEventListener("input", function () {
        var val = Math.round(Number(defaultGainSliderEl.value) * 10) / 10;
        updateSliderFill(defaultGainSliderEl, val);
        if (defaultGainInputEl) {
          defaultGainInputEl.value = String(val);
        }
        if (resetDefaultGainBtn) {
          resetDefaultGainBtn.disabled = val === 0;
        }
        onDefaultGainChange(val);
      });
    }

    if (defaultGainInputEl) {
      defaultGainInputEl.addEventListener("change", function () {
        var num = Number(defaultGainInputEl.value);
        if (!isFinite(num)) {
          syncDefaultGainControls();
          return;
        }
        var clamped = Math.max(-48, Math.min(15, Math.round(num * 10) / 10));
        defaultGainInputEl.value = String(clamped);
        if (defaultGainSliderEl) {
          var sliderVal = Math.max(-36, Math.min(15, clamped));
          defaultGainSliderEl.value = String(sliderVal);
          updateSliderFill(defaultGainSliderEl, sliderVal);
        }
        if (resetDefaultGainBtn) {
          resetDefaultGainBtn.disabled = clamped === 0;
        }
        onDefaultGainChange(clamped);
      });
    }

    if (resetDefaultGainBtn) {
      resetDefaultGainBtn.addEventListener("click", function () {
        onDefaultGainChange(0);
        syncDefaultGainControls();
        onStatus("Reset default audio gain to 0 dB.", "");
      });
    }

    if (imageDurationGroupEl) {
      imageDurationGroupEl.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-image-duration]");
        if (!btn) {
          return;
        }
        var parsed = Number(btn.getAttribute("data-image-duration"));
        var sec = isFinite(parsed) && parsed > 0 ? parsed : 0;
        onImageDurationChange(sec);
        syncImageDurationControls();
      });
    }

    if (videoImportModeGroupEl) {
      videoImportModeGroupEl.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-video-import-mode]");
        if (!btn) {
          return;
        }
        var rawMode = btn.getAttribute("data-video-import-mode");
        var mode = rawMode === "video" || rawMode === "audio" ? rawMode : "both";
        onVideoImportModeChange(mode);
        syncVideoImportModeControls();
      });
    }

    if (uiScaleSliderEl) {
      uiScaleSliderEl.addEventListener("input", function () {
        var pct = Math.max(75, Math.min(115, Number(uiScaleSliderEl.value) || 100));
        updateSliderFill(uiScaleSliderEl, pct);
        if (uiScaleValueEl) {
          uiScaleValueEl.textContent = pct + "%";
        }
        if (resetUiScaleBtn) {
          resetUiScaleBtn.disabled = pct === 100;
        }
        onUiScaleChange(pct / 100);
      });
    }

    if (resetUiScaleBtn) {
      resetUiScaleBtn.addEventListener("click", function () {
        onUiScaleChange(1);
        syncUiScaleControls();
        onStatus("Reset UI scale to 100%.", "");
      });
    }

    if (showToastsToggleEl) {
      showToastsToggleEl.addEventListener("change", function () {
        onShowToastsChange(Boolean(showToastsToggleEl.checked));
      });
    }

    if (deleteFromDiskToggleEl) {
      deleteFromDiskToggleEl.addEventListener("change", function () {
        onDeleteFromDiskChange(Boolean(deleteFromDiskToggleEl.checked));
      });
    }

    if (restoreHiddenBtn) {
      restoreHiddenBtn.addEventListener("click", function () {
        var restoredCount = store && typeof store.restoreExcludedPaths === "function" ? store.restoreExcludedPaths() : 0;
        restoreHiddenBtn.disabled = true;
        Promise.resolve(onRestoreHidden(restoredCount)).then(function () {
          render();
        });
      });
    }

    if (categoryOrderListEl) {
      function clearDragClasses() {
        draggingCatId = "";
        dragTargetCatId = "";
        var rows = categoryOrderListEl.querySelectorAll(".category-order-item");
        for (var i = 0; i < rows.length; i++) {
          rows[i].classList.remove("is-dragging", "is-drop-target");
        }
      }

      function setDropTargetRow(targetRow) {
        var nextId = targetRow ? targetRow.dataset.category : "";
        if (nextId === dragTargetCatId) {
          return;
        }
        dragTargetCatId = nextId;
        var rows = categoryOrderListEl.querySelectorAll(".category-order-item");
        for (var i = 0; i < rows.length; i++) {
          var isTarget = Boolean(targetRow && rows[i] === targetRow && rows[i].dataset.category !== draggingCatId);
          rows[i].classList.toggle("is-drop-target", isTarget);
        }
      }

      categoryOrderListEl.addEventListener("click", function (e) {
        var btn = e.target.closest(".category-order-btn");
        if (!btn) {
          return;
        }
        var catId = btn.dataset.category;
        var action = btn.dataset.action;
        var jump = Boolean(e.shiftKey);
        if (action === "up") {
          moveCategory(catId, -1, jump, "up");
        } else if (action === "down") {
          moveCategory(catId, 1, jump, "down");
        }
      });

      categoryOrderListEl.addEventListener("pointerdown", function (e) {
        e.stopPropagation();
      });

      categoryOrderListEl.addEventListener("dragstart", function (e) {
        e.stopPropagation();
        if (e.target && e.target.closest && e.target.closest(".category-order-btn")) {
          e.preventDefault();
          return;
        }
        var row = e.target.closest(".category-order-item");
        if (!row) {
          return;
        }
        draggingCatId = row.dataset.category || "";
        row.classList.add("is-dragging");
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = "move";
          if (typeof e.dataTransfer.setData === "function") {
            try {
              e.dataTransfer.setData("application/x-openimport-category", draggingCatId);
            } catch (errDt) {}
          }
        }
      });

      categoryOrderListEl.addEventListener("dragenter", function (e) {
        e.stopPropagation();
        e.preventDefault();
        var row = e.target.closest(".category-order-item");
        if (row) {
          setDropTargetRow(row);
        }
      });

      categoryOrderListEl.addEventListener("dragover", function (e) {
        e.stopPropagation();
        e.preventDefault();
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = "move";
        }
        var row = e.target.closest(".category-order-item");
        if (row) {
          setDropTargetRow(row);
        }
      });

      categoryOrderListEl.addEventListener("dragleave", function (e) {
        e.stopPropagation();
        if (!categoryOrderListEl.contains(e.relatedTarget)) {
          setDropTargetRow(null);
        }
      });

      categoryOrderListEl.addEventListener("drop", function (e) {
        e.stopPropagation();
        e.preventDefault();
        var dtId = "";
        if (e.dataTransfer && typeof e.dataTransfer.getData === "function") {
          try {
            dtId = e.dataTransfer.getData("application/x-openimport-category") || "";
          } catch (errGet) {}
        }
        var sourceId = draggingCatId || dtId;
        var targetRow = e.target.closest(".category-order-item");
        var targetId = targetRow ? targetRow.dataset.category : "";
        clearDragClasses();
        if (sourceId && targetId && sourceId !== targetId) {
          reorderCategoryToTarget(sourceId, targetId);
        }
      });

      categoryOrderListEl.addEventListener("dragend", function (e) {
        e.stopPropagation();
        clearDragClasses();
      });
    }

    if (resetCategoryOrderBtn) {
      resetCategoryOrderBtn.addEventListener("click", function () {
        var Cats = OpenImport.Categories;
        var def = Cats && typeof Cats.getDefaultOrder === "function" ? Cats.getDefaultOrder() : [];
        commitCategoryOrder(def, null);
        onStatus("Reset category tag order to default.", "");
      });
    }

    if (checkUpdatesBtn) {
      checkUpdatesBtn.addEventListener("click", function () {
        checkUpdatesBtn.disabled = true;
        checkUpdatesBtn.textContent = "Checking...";
        if (updateStatusEl) {
          updateStatusEl.classList.remove("is-available");
          updateStatusEl.textContent = "Checking GitHub releases...";
        }
        if (updateDownloadBtn) {
          updateDownloadBtn.hidden = true;
        }
        Promise.resolve(onCheckUpdates())
          .then(function (info) {
            if (info && info.available) {
              pendingSettingsUpdateUrl = info.downloadUrl || info.releaseUrl || "";
              if (updateStatusEl) {
                updateStatusEl.classList.add("is-available");
                updateStatusEl.textContent = "New update available: v" + info.version;
              }
              if (updateDownloadBtn && pendingSettingsUpdateUrl) {
                updateDownloadBtn.hidden = false;
              }
            } else if (info && info.error) {
              if (updateStatusEl) {
                updateStatusEl.textContent = "Update check failed (" + info.error + ")";
              }
            } else if (updateStatusEl) {
              updateStatusEl.textContent = "You are on the latest version.";
            }
          })
          .finally(function () {
            checkUpdatesBtn.disabled = false;
            checkUpdatesBtn.textContent = "Check Updates";
          });
      });
    }

    if (updateDownloadBtn) {
      updateDownloadBtn.addEventListener("click", function () {
        if (pendingSettingsUpdateUrl) {
          onOpenUpdateUrl(pendingSettingsUpdateUrl);
        }
      });
    }

    if (showGuideBtn) {
      showGuideBtn.addEventListener("click", function () {
        close();
        onShowGuide();
      });
    }

    if (cleanMissingBtn) {
      cleanMissingBtn.addEventListener("click", function () {
        onCleanMissing();
        render();
      });
    }

    if (exportBackupBtn) {
      exportBackupBtn.addEventListener("click", function () {
        onExportBackup();
      });
    }

    if (importBackupBtn) {
      importBackupBtn.addEventListener("click", function () {
        onImportBackup();
      });
    }

    if (themePresetGroupEl) {
      themePresetGroupEl.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-theme-preset]");
        if (!btn) {
          return;
        }
        onAppearanceOptionChange({ themePreset: btn.dataset.themePreset });
        syncThemeGroups();
      });
    }

    if (uiDensityGroupEl) {
      uiDensityGroupEl.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-density]");
        if (!btn) {
          return;
        }
        onAppearanceOptionChange({ uiDensity: btn.dataset.density });
        syncThemeGroups();
      });
    }

    if (uiRadiusGroupEl) {
      uiRadiusGroupEl.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-radius]");
        if (!btn) {
          return;
        }
        onAppearanceOptionChange({ uiRadius: btn.dataset.radius });
        syncThemeGroups();
      });
    }

    if (navStripEl) {
      navStripEl.addEventListener("click", function (e) {
        var pill = e.target.closest("[data-settings-tab]");
        if (!pill) {
          return;
        }
        applySettingsTab(pill.getAttribute("data-settings-tab"), true);
      });
    }

    closeBtn.addEventListener("click", close);
    dialog.addEventListener("close", flushPendingAccent);
    dialog.addEventListener("click", function (e) {
      if (e.target === dialog) {
        close();
      }
    });

    if (importFilesBtn) {
      importFilesBtn.addEventListener("click", function () {
        close();
        onImportFiles();
      });
    }

    addFolderBtn.addEventListener("click", function () {
      close();
      onAddFolder();
    });

    syncAllBtn.addEventListener("click", function () {
      folderWatcher.syncAll().then(function () {
        return folderWatcher.runRepositoryDetection();
      }).then(function () {
        render();
        onStatus("Resynced all watched folders.", "success");
      });
    });

    return {
      open: open,
      close: close,
      render: render,
      selectTab: applySettingsTab,
      syncAppearance: syncAppearanceControls
    };
  }

  OpenImport.createSourcesDialog = createSourcesDialog;
})(window);
