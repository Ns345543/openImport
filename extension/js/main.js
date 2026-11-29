(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Config = OpenImport.Config;
  var Paths = OpenImport.Paths;

  function boot() {
    var bus = OpenImport.createEventBus();
    var store = OpenImport.createLibraryStore(bus);
    var bridge = OpenImport.createPremiereBridge();

    var folderWatcher = OpenImport.createFolderWatcherProvider({
      store: store,
      bus: bus
    });

    var manualProvider = OpenImport.createManualProvider({
      store: store,
      folderWatcher: folderWatcher,
      bus: bus
    });

    var registry = OpenImport.createProviderRegistry({
      store: store,
      bus: bus,
      config: Config
    });
    registry.register(manualProvider);
    registry.register(folderWatcher);

    var audition = OpenImport.createAuditionEngine({
      bus: bus,
      store: store
    });
    var wavSlicer = OpenImport.createWavSlicer();
    wavSlicer.pruneOldSlices();

    // DOM refs
    var workspaceEl = document.getElementById("workspace");
    var emptyStateEl = document.getElementById("empty-state");
    var filteredEmptyEl = document.getElementById("filtered-empty");
    var filteredEmptyTextEl = document.getElementById("filtered-empty-text");
    var filterBarEl = document.getElementById("filter-bar");
    var libraryCountEl = document.getElementById("library-count");

    var listViewportEl = document.getElementById("sfx-list-viewport");
    var listSpacerEl = document.getElementById("sfx-list-spacer");
    var listLayerEl = document.getElementById("sfx-list-layer");
    var dropOverlayEl = document.getElementById("drop-overlay");

    var searchInput = document.getElementById("sfx-search");
    var sortSelectMount = document.getElementById("sort-select-mount");
    var sourceSelectMount = document.getElementById("source-select-mount");
    var layoutListBtn = document.getElementById("btn-layout-list");
    var layoutWavesBtn = document.getElementById("btn-layout-waves");
    var settingsBtn = document.getElementById("btn-settings");
    var statusToastEl = document.getElementById("status-toast");

    var sortSelect = OpenImport.createCustomSelect({
      id: "sort-select",
      mount: sortSelectMount,
      ariaLabel: "Sort SFX order",
      options: [
        { value: "name-asc", label: "A → Z", title: "Sort ascending A to Z" },
        { value: "name-desc", label: "Z → A", title: "Sort descending Z to A" }
      ],
      value: store.getPrefs().sortBy === "name-desc" ? "name-desc" : "name-asc",
      onChange: function (nextSort) {
        var normalized = nextSort === "name-desc" ? "name-desc" : "name-asc";
        store.updatePrefs({ sortBy: normalized });
        refreshLibraryView();
      }
    });

    var sourceFilterEl = OpenImport.createCustomSelect({
      id: "source-filter",
      mount: sourceSelectMount,
      ariaLabel: "Filter by source folder",
      options: [{ value: "all", label: "All sources" }],
      value: "all",
      onChange: function () {
        refreshLibraryView();
      }
    });

    var fallbackFileInput = document.getElementById("fallback-file-input");
    var fallbackFolderInput = document.getElementById("fallback-folder-input");

    var selectedAssetId = null;
    var isInternalDragOut = false;
    var pendingTrimDrag = null;
    var dragDepth = 0;
    var toastTimer = null;
    var searchRefreshTimer = null;

    function setStatus(message, kind) {
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      if (!message) {
        statusToastEl.textContent = "";
        statusToastEl.hidden = true;
        statusToastEl.className = "status-toast";
        return;
      }
      statusToastEl.textContent = message;
      statusToastEl.title = message;
      statusToastEl.className = "status-toast" + (kind ? " is-" + kind : "");
      statusToastEl.hidden = false;

      var ttl = kind === "error" ? 5500 : 3800;
      toastTimer = setTimeout(function () {
        toastTimer = null;
        statusToastEl.hidden = true;
      }, ttl);
    }

    function formatImportStatus(res, opts) {
      var o = opts || {};
      var added = res.added || 0;
      var dupes = res.duplicates || 0;
      var skipped = res.skipped || 0;
      var folders = o.folders || res.foldersAdded || 0;

      var detailParts = [];
      if (dupes > 0) {
        detailParts.push(dupes + " duplicate" + (dupes === 1 ? "" : "s") + " skipped");
      }
      if (skipped > 0) {
        detailParts.push(skipped + " unsupported skipped");
      }
      var suffix = detailParts.length ? " (" + detailParts.join(", ") + ")" : "";

      if (added > 0) {
        var folderNote = folders > 0 ? " from " + folders + " folder" + (folders === 1 ? "" : "s") : "";
        return {
          text: "Imported " + added + " SFX" + folderNote + suffix + ".",
          kind: "success"
        };
      }
      if (dupes > 0) {
        return {
          text: "No new SFX imported (" + detailParts.join(", ") + ").",
          kind: ""
        };
      }
      if (skipped > 0) {
        return {
          text: "Skipped " + skipped + " unsupported file" + (skipped === 1 ? "" : "s") + ".",
          kind: "error"
        };
      }
      return { text: "No audio files found.", kind: "" };
    }

    function promptImportFiles() {
      var nativeRes = bridge.openNativeFileDialog();
      if (nativeRes.supported) {
        if (!nativeRes.paths.length) {
          return Promise.resolve();
        }
        return manualProvider.importFilePaths(nativeRes.paths).then(function (res) {
          var summary = formatImportStatus(res);
          setStatus(summary.text, summary.kind);
        });
      }
      fallbackFileInput.value = "";
      fallbackFileInput.click();
      return Promise.resolve();
    }

    function promptImportFolder() {
      var nativeRes = bridge.openNativeFolderDialog();
      if (nativeRes.supported) {
        if (!nativeRes.paths.length) {
          return Promise.resolve();
        }
        return Promise.all(
          nativeRes.paths.map(function (dir) {
            return folderWatcher.addFolderSource(dir, { watch: Config.sources.watchAddedFolders });
          })
        ).then(function (results) {
          var totalAdded = 0;
          var totalDupes = 0;
          for (var i = 0; i < results.length; i++) {
            totalAdded += results[i].added || 0;
            totalDupes += results[i].duplicates || 0;
          }
          var summary = formatImportStatus(
            { added: totalAdded, duplicates: totalDupes },
            { folders: results.length }
          );
          setStatus(summary.text, summary.kind);
        });
      }
      fallbackFolderInput.value = "";
      fallbackFolderInput.click();
      return Promise.resolve();
    }

    function getAssetTrimSeconds(asset) {
      if (
        !asset ||
        typeof asset.inRatio !== "number" ||
        typeof asset.outRatio !== "number" ||
        asset.outRatio <= asset.inRatio ||
        typeof asset.durationSec !== "number" ||
        asset.durationSec <= 0
      ) {
        return { hasTrim: false, inSeconds: null, outSeconds: null };
      }
      return {
        hasTrim: true,
        inSeconds: Number((asset.inRatio * asset.durationSec).toFixed(4)),
        outSeconds: Number((asset.outRatio * asset.durationSec).toFixed(4))
      };
    }

    function placeAssetOnTimeline(asset) {
      if (!asset) {
        return;
      }
      if (asset.status === "missing") {
        setStatus('Cannot place "' + asset.name + '" because the file is missing on disk.', "error");
        return;
      }
      if (/^browser:\/\//i.test(asset.path)) {
        setStatus("Double-click placement runs inside Adobe Premiere Pro.", "");
        return;
      }

      var trim = getAssetTrimSeconds(asset);
      bridge.placeAudioOnEmptyTrack(asset.path, {
        inSeconds: trim.inSeconds,
        outSeconds: trim.outSeconds
      }).then(function (res) {
        if (res && res.ok) {
          var trackNote = res.trackName + (res.createdTrack ? " (new track)" : "");
          var sliceNote = res.trimmed ? " (" + Paths.formatDuration(res.durationSeconds) + " slice)" : "";
          setStatus(
            'Placed "' + asset.name + '"' + sliceNote + " on " + trackNote + " at " + res.timecode + ".",
            "success"
          );
        } else {
          setStatus((res && res.message) || "Could not place SFX on timeline.", "error");
        }
      });
    }

    function handleRangeChange(asset, inRatio, outRatio) {
      if (!asset) {
        return;
      }
      if (inRatio === null || outRatio === null || outRatio <= inRatio) {
        store.updateAssetMetadata(asset.id, {
          inRatio: null,
          outRatio: null,
          trimmedSlicePath: ""
        });
        audition.stop();
        setStatus('Cleared In/Out on "' + asset.name + '".', "");
        return;
      }

      var cleanIn = Number(inRatio.toFixed(4));
      var cleanOut = Number(outRatio.toFixed(4));
      var updated = store.updateAssetMetadata(asset.id, {
        inRatio: cleanIn,
        outRatio: cleanOut,
        trimmedSlicePath: ""
      });

      if (updated) {
        audition.playAsset(updated);
        var trim = getAssetTrimSeconds(updated);
        if (trim.hasTrim) {
          setStatus(
            'Selected ' + Paths.formatDuration(trim.outSeconds - trim.inSeconds) + ' slice on "' + updated.name + '".',
            ""
          );
        }
        wavSlicer.createSliceFile(updated, cleanIn, cleanOut).then(function (slicePath) {
          var latest = store.getAsset(updated.id);
          if (
            slicePath &&
            latest &&
            latest.inRatio === cleanIn &&
            latest.outRatio === cleanOut
          ) {
            store.updateAssetMetadata(updated.id, { trimmedSlicePath: slicePath });
          }
        }).catch(function () {});
      }
    }

    var virtualList = OpenImport.createVirtualList({
      viewport: listViewportEl,
      spacer: listSpacerEl,
      layer: listLayerEl,
      layoutMode: store.getPrefs().layoutMode,
      rowHeight: Config.ui.rowHeightPx,
      overscan: Config.ui.overscanRows,
      onSelect: function (asset) {
        selectedAssetId = asset.id;
        virtualList.setSelectedId(asset.id);
      },
      onHoverStart: function (asset) {
        audition.playAsset(asset);
      },
      onHoverEnd: function () {
        audition.stop();
      },
      onDoubleClick: function (asset) {
        selectedAssetId = asset.id;
        virtualList.setSelectedId(asset.id);
        audition.stop();
        placeAssetOnTimeline(asset);
      },
      onDragStart: function (e, asset) {
        isInternalDragOut = true;
        audition.stop();
        var dragInfo = bridge.prepareTimelineDrag(e.dataTransfer, asset);
        if (dragInfo && dragInfo.usedSlice) {
          var trim = getAssetTrimSeconds(asset);
          pendingTrimDrag = trim.hasTrim
            ? {
                slicePath: dragInfo.slicePath,
                originalPath: dragInfo.originalPath,
                assetName: asset.name,
                inSeconds: trim.inSeconds,
                outSeconds: trim.outSeconds
              }
            : null;
        } else {
          pendingTrimDrag = null;
        }
      },
      onRangeChange: handleRangeChange,
      onToggleFavorite: function (asset) {
        if (!asset) {
          return;
        }
        var nextFav = !Boolean(asset.favorite);
        store.updateAssetMetadata(asset.id, { favorite: nextFav });
        setStatus(
          nextFav
            ? 'Pinned "' + asset.name + '" to top.'
            : 'Removed "' + asset.name + '" from favorites.',
          ""
        );
      },
      onRowVisible: function (asset) {
        audition.enqueueWaveform(asset);
      },
      onEmptyDoubleClick: function () {
        promptImportFiles();
      },
      onRemoveItem: function (asset) {
        if (store.removeAsset(asset.id)) {
          if (selectedAssetId === asset.id) {
            selectedAssetId = null;
          }
          audition.stop();
          setStatus('Removed "' + asset.name + '" from list (original file kept on disk).', "");
        }
      }
    });

    function updateLayoutButtons() {
      var mode = store.getPrefs().layoutMode === "waves" ? "waves" : "list";
      var isWaves = mode === "waves";
      layoutListBtn.classList.toggle("is-active", !isWaves);
      layoutListBtn.setAttribute("aria-pressed", !isWaves ? "true" : "false");
      layoutWavesBtn.classList.toggle("is-active", isWaves);
      layoutWavesBtn.setAttribute("aria-pressed", isWaves ? "true" : "false");
      virtualList.setLayoutMode(mode);
    }

    function setLayoutMode(nextMode) {
      var normalized = nextMode === "waves" ? "waves" : "list";
      store.updatePrefs({ layoutMode: normalized });
      updateLayoutButtons();
    }

    function previewAccentColor(hexColor) {
      if (OpenImport.Theme && typeof OpenImport.Theme.applyAccentColor === "function") {
        OpenImport.Theme.applyAccentColor(hexColor, { persist: false, live: true });
      }
    }

    function applyAccentAndRepaint(hexColor) {
      if (OpenImport.Theme && typeof OpenImport.Theme.applyAccentColor === "function") {
        var applied = OpenImport.Theme.applyAccentColor(hexColor, { persist: true, live: false });
        if (store.getPrefs().accentColor !== applied.hex) {
          store.updatePrefs({ accentColor: applied.hex });
        }
        // Always reconcile canvases with the committed accent. A preview may
        // have repainted them mid-drag, so skipping this when the pref is
        // unchanged can leave stale colors behind.
        virtualList.scheduleCanvasRedraw();
      }
    }

    function updateFilterControls() {
      var currentSort = store.getPrefs().sortBy === "name-desc" ? "name-desc" : "name-asc";
      sortSelect.setValue(currentSort, true);

      var prevSource = sourceFilterEl.getValue();
      var sources = store.getSources();
      var opts = [{ value: "all", label: "All sources" }];
      for (var s = 0; s < sources.length; s++) {
        opts.push({ value: sources[s].id, label: sources[s].label });
      }
      var nextVal = sources.some(function (src) { return src.id === prevSource; })
        ? prevSource
        : "all";
      sourceFilterEl.setOptions(opts, nextVal);
      sourceFilterEl.setHidden(sources.length <= 1);
    }

    function refreshLibraryView() {
      var stats = store.getLibraryStats();
      var allCount = stats.totalCount;
      var hasAny = allCount > 0;

      emptyStateEl.hidden = hasAny;
      filterBarEl.hidden = !hasAny;

      if (!hasAny) {
        libraryCountEl.hidden = true;
        libraryCountEl.textContent = "";
        libraryCountEl.title = "";
        filteredEmptyEl.hidden = true;
        listViewportEl.hidden = true;
        virtualList.setItems([]);
        return { items: [], hiddenDuplicates: 0, totalUniqueInScope: 0 };
      }

      var queryRes = store.queryAssetsWithStats({
        search: searchInput.value,
        sourceId: sourceFilterEl.getValue(),
        sortBy: sortSelect.getValue()
      });
      var filtered = queryRes.items;

      var visibleTotal = stats.uniqueCount;
      libraryCountEl.hidden = false;
      libraryCountEl.textContent = visibleTotal + (visibleTotal === 1 ? " file" : " files");
      libraryCountEl.title =
        stats.hiddenDuplicates > 0
          ? visibleTotal + " unique SFX (" + stats.hiddenDuplicates + " duplicate" + (stats.hiddenDuplicates === 1 ? "" : "s") + " hidden)"
          : allCount + " imported SFX";

      var isFilteredEmpty = filtered.length === 0;
      filteredEmptyEl.hidden = !isFilteredEmpty;
      listViewportEl.hidden = isFilteredEmpty;
      if (isFilteredEmpty) {
        var query = searchInput.value.trim();
        filteredEmptyTextEl.textContent = query
          ? 'No SFX match "' + query + '".'
          : "No SFX match the selected source.";
      }

      virtualList.setItems(filtered);
      return queryRes;
    }

    function scheduleLibraryRefresh() {
      if (searchRefreshTimer) {
        clearTimeout(searchRefreshTimer);
      }
      searchRefreshTimer = setTimeout(function () {
        searchRefreshTimer = null;
        refreshLibraryView();
      }, Config.ui.searchDebounceMs || 90);
    }

    var sourcesDialog = OpenImport.createSourcesDialog({
      dialog: document.getElementById("sources-dialog"),
      listEl: document.getElementById("sources-list"),
      closeBtn: document.getElementById("btn-close-sources"),
      importFilesBtn: document.getElementById("btn-dialog-import-files"),
      addFolderBtn: document.getElementById("btn-dialog-add-folder"),
      syncAllBtn: document.getElementById("btn-dialog-sync-all"),
      repoStatusEl: document.getElementById("repo-hook-status"),
      presetsEl: document.getElementById("accent-presets"),
      colorPickerEl: document.getElementById("accent-color-picker"),
      hexInputEl: document.getElementById("accent-hex-input"),
      resetAccentBtn: document.getElementById("btn-reset-accent"),
      store: store,
      folderWatcher: folderWatcher,
      onImportFiles: promptImportFiles,
      onAddFolder: promptImportFolder,
      onAccentPreview: previewAccentColor,
      onAccentChange: applyAccentAndRepaint,
      onStatus: setStatus
    });

    // Event wiring
    document.getElementById("btn-empty-import-files").addEventListener("click", function (e) {
      e.stopPropagation();
      promptImportFiles();
    });
    document.getElementById("btn-empty-import-folder").addEventListener("click", function (e) {
      e.stopPropagation();
      promptImportFolder();
    });
    settingsBtn.addEventListener("click", function () {
      audition.stop();
      sourcesDialog.open();
    });
    document.getElementById("btn-clear-filters").addEventListener("click", function () {
      searchInput.value = "";
      sourceFilterEl.setValue("all", true);
      refreshLibraryView();
    });

    layoutListBtn.addEventListener("click", function () {
      setLayoutMode("list");
    });
    layoutWavesBtn.addEventListener("click", function () {
      setLayoutMode("waves");
    });

    emptyStateEl.addEventListener("dblclick", function (e) {
      if (!e.target.closest("button")) {
        promptImportFiles();
      }
    });

    fallbackFileInput.addEventListener("change", function () {
      if (fallbackFileInput.files && fallbackFileInput.files.length) {
        var res = manualProvider.importBrowserFileObjects(fallbackFileInput.files);
        var summary = formatImportStatus(res);
        setStatus(summary.text, summary.kind);
      }
    });

    fallbackFolderInput.addEventListener("change", function () {
      if (fallbackFolderInput.files && fallbackFolderInput.files.length) {
        var first = fallbackFolderInput.files[0];
        if (first && first.path) {
          var dir = Paths.getDirname(first.path);
          folderWatcher.addFolderSource(dir, { watch: Config.sources.watchAddedFolders }).then(function (res) {
            var summary = formatImportStatus(res, { folders: 1 });
            setStatus(summary.text, summary.kind);
          });
        } else {
          var res = manualProvider.importBrowserFileObjects(fallbackFolderInput.files);
          var summary = formatImportStatus(res);
          setStatus(summary.text, summary.kind);
        }
      }
    });

    searchInput.addEventListener("input", scheduleLibraryRefresh);

    // External OS drag-and-drop into the panel to import files or folders
    function isExternalFileDrop(e) {
      if (isInternalDragOut) {
        return false;
      }
      var dt = e.dataTransfer;
      if (!dt || !dt.types) {
        return false;
      }
      for (var i = 0; i < dt.types.length; i++) {
        if (dt.types[i] === "Files") {
          return true;
        }
      }
      return false;
    }

    function scheduleTrimHandleUpgrade(dragMeta) {
      if (!dragMeta || !bridge.isAvailable()) {
        return;
      }
      var delays = [90, 240, 520, 950];
      var attempt = 0;

      function tryUpgrade() {
        if (attempt >= delays.length) {
          return;
        }
        var waitMs = delays[attempt++];
        setTimeout(function () {
          bridge
            .upgradeDroppedSliceToFullHandles(dragMeta.slicePath, dragMeta.originalPath, {
              inSeconds: dragMeta.inSeconds,
              outSeconds: dragMeta.outSeconds
            })
            .then(function (res) {
              if (res && res.ok && res.upgraded) {
                setStatus(
                  'Placed "' +
                    dragMeta.assetName +
                    '" (' +
                    Paths.formatDuration(res.durationSeconds) +
                    " with handles) on " +
                    res.trackName +
                    " at " +
                    res.timecode +
                    ".",
                  "success"
                );
                return;
              }
              if (res && res.ok && res.reason === "NOT_FOUND_YET") {
                tryUpgrade();
              }
            });
        }, waitMs);
      }

      tryUpgrade();
    }

    document.addEventListener("dragend", function () {
      isInternalDragOut = false;
      if (pendingTrimDrag) {
        var meta = pendingTrimDrag;
        pendingTrimDrag = null;
        scheduleTrimHandleUpgrade(meta);
      }
    });

    function resetDropOverlay() {
      dragDepth = 0;
      dropOverlayEl.hidden = true;
    }

    document.addEventListener("dragenter", function (e) {
      if (!isExternalFileDrop(e)) {
        return;
      }
      e.preventDefault();
      dragDepth++;
      dropOverlayEl.hidden = false;
    });

    document.addEventListener("dragover", function (e) {
      if (!isExternalFileDrop(e)) {
        if (!isInternalDragOut) {
          e.preventDefault();
        }
        return;
      }
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = "copy";
      }
      if (dropOverlayEl.hidden) {
        dropOverlayEl.hidden = false;
      }
    });

    document.addEventListener("dragleave", function (e) {
      if (!isExternalFileDrop(e)) {
        return;
      }
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0 || (e.relatedTarget === null && e.target === document.documentElement)) {
        resetDropOverlay();
      }
    });

    document.addEventListener("drop", function (e) {
      if (!isExternalFileDrop(e)) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      resetDropOverlay();
      manualProvider.handleDataTransferDrop(e.dataTransfer).then(function (res) {
        var summary = formatImportStatus(res);
        setStatus(summary.text, summary.kind);
      });
    });

    window.addEventListener("blur", resetDropOverlay);

    // Global keyboard shortcuts
    document.addEventListener("keydown", function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        if (!filterBarEl.hidden) {
          searchInput.focus();
          searchInput.select();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "i") {
        e.preventDefault();
        promptImportFiles();
      }
    });

    // Store & audio subscriptions
    bus.on("library:loaded", function () {
      var loadedPrefs = store.getPrefs();
      if (OpenImport.Theme && typeof OpenImport.Theme.applyAccentColor === "function") {
        OpenImport.Theme.applyAccentColor(loadedPrefs.accentColor || OpenImport.Theme.DEFAULT_ACCENT);
        sourcesDialog.syncAppearance(loadedPrefs.accentColor);
      }
      updateLayoutButtons();
      updateFilterControls();
      refreshLibraryView();
      store.verifyLocalFiles();
    });

    bus.on("library:changed", function () {
      updateFilterControls();
      refreshLibraryView();
    });

    bus.on("sources:changed", function () {
      updateFilterControls();
    });

    bus.on("asset:updated", function (payload) {
      if (payload && payload.asset) {
        virtualList.refreshAsset(payload.asset);
      }
    });

    bus.on("audio:state", function (state) {
      virtualList.setAudioState(state);
    });
    bus.on("audio:progress", function (state) {
      virtualList.setAudioState(state);
    });
    bus.on("audio:error", function (payload) {
      if (payload && payload.message) {
        setStatus(payload.message, "error");
      }
    });

    // Suppress native browser/CEF right-click menu globally across the panel
    window.addEventListener(
      "contextmenu",
      function (e) {
        e.preventDefault();
        e.stopPropagation();
        return false;
      },
      true
    );
    bridge.disableContextMenu();

    // Persist pending changes synchronously when panel closes/unloads
    window.addEventListener("beforeunload", function () {
      store.flushSave();
    });

    var onboardingGuide = OpenImport.createOnboardingGuide({
      dialog: document.getElementById("onboarding-dialog"),
      stageEl: document.getElementById("guide-stage"),
      titleEl: document.getElementById("guide-step-title"),
      descEl: document.getElementById("guide-step-desc"),
      counterEl: document.getElementById("guide-step-counter"),
      dotsEl: document.getElementById("guide-dots"),
      prevBtn: document.getElementById("btn-guide-prev"),
      nextBtn: document.getElementById("btn-guide-next"),
      skipBtn: document.getElementById("btn-guide-skip"),
      store: store
    });

    var updateBannerEl = document.getElementById("update-banner");
    var updateBannerTextEl = document.getElementById("update-banner-text");
    var updateDownloadBtn = document.getElementById("btn-update-download");
    var updateDismissBtn = document.getElementById("btn-update-dismiss");
    var pendingUpdateDownloadUrl = "";

    function showUpdateBanner(info) {
      if (!updateBannerEl || !info || !info.available) {
        return;
      }
      pendingUpdateDownloadUrl = info.downloadUrl || info.releaseUrl || "";
      updateBannerTextEl.textContent = "New update available: v" + info.version;
      updateBannerEl.hidden = false;
    }

    if (updateDownloadBtn) {
      updateDownloadBtn.addEventListener("click", function () {
        if (pendingUpdateDownloadUrl) {
          bridge.openExternalUrl(pendingUpdateDownloadUrl);
        }
      });
    }

    if (updateDismissBtn && updateBannerEl) {
      updateDismissBtn.addEventListener("click", function () {
        updateBannerEl.hidden = true;
      });
    }

    function runUpdateCheck() {
      var updateCfg = Config.updates;
      if (!updateCfg || !updateCfg.enabled || !OpenImport.Updater) {
        return;
      }
      OpenImport.Updater.checkForUpdate(updateCfg.repo, Config.version).then(function (info) {
        if (info && info.available) {
          showUpdateBanner(info);
        }
      });
    }

    // Boot sequence
    store.load();
    if (typeof global.requestAnimationFrame === "function") {
      global.requestAnimationFrame(function () {
        onboardingGuide.showIfFirstTime();
      });
    } else {
      onboardingGuide.showIfFirstTime();
    }
    setTimeout(runUpdateCheck, (Config.updates && Config.updates.startupDelayMs) || 1200);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})(window);
