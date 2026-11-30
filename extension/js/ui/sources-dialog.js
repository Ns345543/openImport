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
    var uiScaleSliderEl = options.uiScaleSliderEl;
    var uiScaleValueEl = options.uiScaleValueEl;
    var resetUiScaleBtn = options.resetUiScaleBtn;
    var showToastsToggleEl = options.showToastsToggleEl;
    var updateVersionEl = options.updateVersionEl;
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

    var store = options.store;
    var folderWatcher = options.folderWatcher;
    var onImportFiles = options.onImportFiles || function () { return Promise.resolve(); };
    var onAddFolder = options.onAddFolder || function () { return Promise.resolve(); };
    var onAccentPreview = options.onAccentPreview || options.onAccentChange || function () {};
    var onAccentCommit = options.onAccentChange || function () {};
    var onAppearanceOptionChange = options.onAppearanceOptionChange || function () {};
    var onDefaultGainChange = options.onDefaultGainChange || function () {};
    var onUiScaleChange = options.onUiScaleChange || function () {};
    var onShowToastsChange = options.onShowToastsChange || function () {};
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
      if (defaultGainSliderEl) {
        defaultGainSliderEl.value = String(Math.max(-36, Math.min(15, gain)));
      }
      if (defaultGainInputEl) {
        defaultGainInputEl.value = String(gain);
      }
      if (resetDefaultGainBtn) {
        resetDefaultGainBtn.disabled = gain === 0;
      }
    }

    function syncUiScaleControls() {
      var prefs = store && typeof store.getPrefs === "function" ? store.getPrefs() : {};
      var scale = typeof prefs.uiScale === "number" && isFinite(prefs.uiScale) ? prefs.uiScale : 1;
      var pct = Math.round(scale * 100);
      if (uiScaleSliderEl) {
        uiScaleSliderEl.value = String(Math.max(75, Math.min(115, pct)));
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

    function syncThemeGroups() {
      var prefs = store && typeof store.getPrefs === "function" ? store.getPrefs() : {};
      var preset = prefs.themePreset || "premiere";
      var density = prefs.uiDensity || "normal";
      var radius = prefs.uiRadius || "rounded";

      if (themePresetGroupEl) {
        Array.prototype.forEach.call(themePresetGroupEl.querySelectorAll("[data-theme-preset]"), function (b) {
          b.classList.toggle("is-active", b.dataset.themePreset === preset);
        });
      }
      if (uiDensityGroupEl) {
        Array.prototype.forEach.call(uiDensityGroupEl.querySelectorAll("[data-density]"), function (b) {
          b.classList.toggle("is-active", b.dataset.density === density);
        });
      }
      if (uiRadiusGroupEl) {
        Array.prototype.forEach.call(uiRadiusGroupEl.querySelectorAll("[data-radius]"), function (b) {
          b.classList.toggle("is-active", b.dataset.radius === radius);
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

    function render() {
      syncAppearanceControls();
      syncThemeGroups();
      syncDefaultGainControls();
      syncUiScaleControls();
      syncShowToastsControl();
      syncCleanMissingButton();
      if (updateVersionEl) {
        updateVersionEl.textContent = "v" + ((OpenImport.Config && OpenImport.Config.version) || "");
      }

      var sources = store.getSources();
      listEl.innerHTML = "";

      if (!sources.length) {
        var empty = document.createElement("p");
        empty.className = "dialog-empty";
        empty.textContent = "No folders or audio sources imported yet.";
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
      var metaParts = [source.assetCount + (source.assetCount === 1 ? " file" : " files")];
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
      render();
      if (typeof dialog.showModal === "function") {
        dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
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
          defaultGainSliderEl.value = String(Math.max(-36, Math.min(15, clamped)));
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

    if (uiScaleSliderEl) {
      uiScaleSliderEl.addEventListener("input", function () {
        var pct = Math.max(75, Math.min(115, Number(uiScaleSliderEl.value) || 100));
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
      syncAppearance: syncAppearanceControls
    };
  }

  OpenImport.createSourcesDialog = createSourcesDialog;
})(window);
