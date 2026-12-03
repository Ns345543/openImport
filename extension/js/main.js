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
    var importLoadingEl = document.getElementById("import-loading-overlay");
    var importLoadingTitleEl = document.getElementById("import-loading-title");
    var importLoadingSubEl = document.getElementById("import-loading-sub");

    var searchInput = document.getElementById("sfx-search");
    var clearSearchBtn = document.getElementById("btn-clear-search");
    var catToggleBtn = document.getElementById("btn-toggle-categories");
    var catDrawerEl = document.getElementById("category-drawer");
    var catChipsEl = document.getElementById("category-chips");
    var activeCategory = "all";
    var lastChipsSignature = "";
    var lastChipIdsSignature = "";
    var lastActiveChip = "all";
    var chipRefreshTimer = null;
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
    var fallbackBackupInput = document.getElementById("fallback-backup-input");

    var selectedAssetId = null;
    var isInternalDragOut = false;
    var pendingDropJobs = [];
    var dropJobSeq = 0;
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
      if (kind !== "error" && store.getPrefs().showToasts === false) {
        statusToastEl.hidden = true;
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

    function setImportLoading(active, titleText, subText) {
      if (!importLoadingEl) {
        return;
      }
      if (!active) {
        importLoadingEl.hidden = true;
        return;
      }
      if (importLoadingTitleEl) {
        importLoadingTitleEl.textContent = titleText || "Importing SFX...";
      }
      if (importLoadingSubEl) {
        importLoadingSubEl.textContent = subText || "Scanning audio files...";
      }
      importLoadingEl.hidden = false;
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
        setImportLoading(true, "Importing SFX...", "Adding " + nativeRes.paths.length + " file(s)...");
        return manualProvider.importFilePaths(nativeRes.paths).then(
          function (res) {
            setImportLoading(false);
            var summary = formatImportStatus(res);
            setStatus(summary.text, summary.kind);
          },
          function () {
            setImportLoading(false);
          }
        );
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
        setImportLoading(true, "Importing Folder...", "Scanning audio files...");
        var results = [];
        return nativeRes.paths
          .reduce(function (chain, dir) {
            return chain.then(function () {
              return folderWatcher.addFolderSource(dir, { watch: Config.sources.watchAddedFolders }).then(function (res) {
                results.push(res);
              });
            });
          }, Promise.resolve())
          .then(
            function () {
              setImportLoading(false);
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
            },
            function () {
              setImportLoading(false);
            }
          );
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

    function getEffectiveGainDb(asset) {
      if (asset && typeof asset.gainDb === "number" && isFinite(asset.gainDb)) {
        return asset.gainDb;
      }
      var p = store.getPrefs();
      return typeof p.defaultGainDb === "number" && isFinite(p.defaultGainDb) ? p.defaultGainDb : 0;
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
      var gainDb = getEffectiveGainDb(asset);
      store.updateAssetMetadata(asset.id, { lastUsedAt: Date.now() });
      renderCategoryChips();
      bridge.placeAudioOnEmptyTrack(asset.path, {
        inSeconds: trim.inSeconds,
        outSeconds: trim.outSeconds,
        gainDb: gainDb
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
        if (asset) {
          selectedAssetId = asset.id;
          virtualList.setSelectedId(asset.id);
        }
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
        var effGain = getEffectiveGainDb(asset);
        if (dragInfo && dragInfo.ok) {
          store.updateAssetMetadata(asset.id, { lastUsedAt: Date.now() });
          renderCategoryChips();
        }
        var dropJob = null;
        if (dragInfo && dragInfo.ok) {
          var trim = dragInfo.usedSlice ? getAssetTrimSeconds(asset) : { hasTrim: false };
          if (dragInfo.usedSlice && trim.hasTrim) {
            dropJob = {
              id: ++dropJobSeq,
              type: "trim",
              slicePath: dragInfo.slicePath,
              originalPath: dragInfo.originalPath,
              assetName: asset.name,
              inSeconds: trim.inSeconds,
              outSeconds: trim.outSeconds,
              gainDb: effGain,
              started: false,
              snapshotPromise: null
            };
          } else if (effGain !== 0) {
            dropJob = {
              id: ++dropJobSeq,
              type: "gain",
              filePath: dragInfo.usedSlice ? dragInfo.slicePath : asset.path,
              assetName: asset.name,
              gainDb: effGain,
              started: false,
              snapshotPromise: null
            };
          }
        }
        if (dropJob) {
          var snapshotTargetPath = dropJob.type === "trim" ? dropJob.originalPath : dropJob.filePath;
          dropJob.snapshotPromise = captureDropBaseline(snapshotTargetPath);
          pendingDropJobs.push(dropJob);
        }
      },
      onRangeChange: handleRangeChange,
      onSeekAsset: function (asset, ratio) {
        if (asset) {
          audition.seekAssetAtRatio(asset, ratio);
        }
      },
      getDefaultGainDb: function () {
        var p = store.getPrefs();
        return typeof p.defaultGainDb === "number" && isFinite(p.defaultGainDb) ? p.defaultGainDb : 0;
      },
      onEditGain: function (asset) {
        openGainDialog(asset);
      },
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

    function applyUiScale(scale) {
      var clamped = typeof scale === "number" && isFinite(scale)
        ? Math.max(0.75, Math.min(1.15, Math.round(scale * 100) / 100))
        : 1;
      document.documentElement.style.zoom = "";
      document.documentElement.style.fontSize = clamped === 1 ? "" : (16 * clamped).toFixed(2) + "px";
      document.documentElement.style.setProperty("--oi-scale", String(clamped));
      if (virtualList && typeof virtualList.setUiScale === "function") {
        virtualList.setUiScale(clamped);
      }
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

    function applyAppearanceOptions(patch) {
      var cur = store.getPrefs();
      var merged = Object.assign(
        {
          themePreset: cur.themePreset || "premiere",
          uiDensity: cur.uiDensity || "normal",
          uiRadius: cur.uiRadius || "rounded"
        },
        patch || {}
      );
      if (OpenImport.Theme && typeof OpenImport.Theme.applyUiAppearance === "function") {
        merged = OpenImport.Theme.applyUiAppearance(merged, { persist: true });
      }
      store.updatePrefs(merged);
      if (virtualList && typeof virtualList.setDensity === "function") {
        virtualList.setDensity(merged.uiDensity);
      }
      virtualList.scheduleCanvasRedraw();
    }

    function exportBackupFile() {
      var payload = store.exportBackup();
      var json = JSON.stringify(payload, null, 2);
      var fsMod = Env.getNodeModule("fs");
      var cep = Env.getCepRuntime();
      if (fsMod && cep && cep.fs && typeof cep.fs.showSaveDialogEx === "function") {
        var res = cep.fs.showSaveDialogEx("Export openImport Backup", "", ["json"], "openImport-backup.json");
        if (res && res.err === 0 && res.data) {
          try {
            fsMod.writeFileSync(Paths.toOsNativePath(res.data), json, "utf8");
            setStatus("Exported backup (" + payload.assets.length + " SFX).", "success");
          } catch (eWr) {
            setStatus("Failed to save backup file.", "error");
          }
          return;
        }
      }
      var blob = new Blob([json], { type: "application/json" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "openImport-backup.json";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 1000);
      setStatus("Exported backup (" + payload.assets.length + " SFX).", "success");
    }

    function handleBackupJsonText(text) {
      try {
        var parsed = JSON.parse(text);
        var res = store.importBackup(parsed);
        if (res && res.ok) {
          sourcesDialog.render();
          setStatus("Restored backup (" + res.restoredAssets + " SFX).", "success");
        } else {
          setStatus((res && res.error) || "Invalid backup JSON file.", "error");
        }
      } catch (eParse) {
        setStatus("Could not parse backup JSON file.", "error");
      }
    }

    function importBackupFile() {
      var fsMod = Env.getNodeModule("fs");
      var cep = Env.getCepRuntime();
      if (fsMod && cep && cep.fs && typeof cep.fs.showOpenDialogEx === "function") {
        var res = cep.fs.showOpenDialogEx(false, false, "Import openImport Backup", "", ["json"]);
        if (res && res.err === 0 && Array.isArray(res.data) && res.data.length) {
          try {
            var content = fsMod.readFileSync(Paths.toOsNativePath(res.data[0]), "utf8");
            handleBackupJsonText(content);
          } catch (eRd) {
            setStatus("Could not read selected backup file.", "error");
          }
        }
        return;
      }
      if (fallbackBackupInput) {
        fallbackBackupInput.value = "";
        fallbackBackupInput.click();
      }
    }

    function updateFilterControls() {
      var currentSort = store.getPrefs().sortBy === "name-desc" ? "name-desc" : "name-asc";
      sortSelect.setValue(currentSort, true);

      var prevSource = sourceFilterEl.getValue();
      var sources = store.getSources().filter(function (src) {
        return src.kind !== "manual" || (src.assetCount || 0) > 0;
      });
      var labelCounts = Object.create(null);
      for (var c = 0; c < sources.length; c++) {
        var labelKey = String(sources[c].label || "").toLowerCase();
        labelCounts[labelKey] = (labelCounts[labelKey] || 0) + 1;
      }

      var opts = [{ value: "all", label: "All sources" }];
      for (var s = 0; s < sources.length; s++) {
        var src = sources[s];
        var baseLabel = src.label || "Source";
        var displayLabel = baseLabel;
        if (labelCounts[String(baseLabel).toLowerCase()] > 1 && src.rootPath) {
          var parentDirName = Paths.getBasename(Paths.getDirname(src.rootPath));
          if (parentDirName) {
            displayLabel = baseLabel + " (" + parentDirName + ")";
          }
        }
        opts.push({ value: src.id, label: displayLabel, title: src.rootPath || displayLabel });
      }
      var nextVal =
        prevSource !== "all" && sources.some(function (src) { return src.id === prevSource; })
          ? prevSource
          : "all";
      sourceFilterEl.setOptions(opts, nextVal);
      sourceFilterEl.setHidden(sources.length <= 1);
    }

    var lastFilterSignature = "";

    function syncSearchClearBtn() {
      if (clearSearchBtn && searchInput) {
        clearSearchBtn.hidden = !searchInput.value;
      }
    }

    function refreshLibraryView() {
      syncSearchClearBtn();
      var stats = store.getLibraryStats();
      var allCount = stats.totalCount;
      var hasAny = allCount > 0;

      emptyStateEl.hidden = hasAny;
      filterBarEl.hidden = !hasAny;

      if (!hasAny) {
        lastFilterSignature = "";
        libraryCountEl.hidden = true;
        libraryCountEl.textContent = "";
        libraryCountEl.title = "";
        filteredEmptyEl.hidden = true;
        listViewportEl.hidden = true;
        virtualList.setItems([]);
        return { items: [], hiddenDuplicates: 0, totalUniqueInScope: 0 };
      }

      var curSearch = searchInput.value;
      var curSource = sourceFilterEl.getValue();
      var curSort = sortSelect.getValue();
      var filterSig = [curSearch.trim().toLowerCase(), curSource, activeCategory, curSort].join("\x00");
      var filtersChanged = filterSig !== lastFilterSignature;
      lastFilterSignature = filterSig;

      var queryRes = store.queryAssetsWithStats({
        search: curSearch,
        sourceId: curSource,
        category: activeCategory,
        sortBy: curSort
      });
      var filtered = queryRes.items;
      renderCategoryChips();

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
        var query = curSearch.trim();
        filteredEmptyTextEl.textContent = query
          ? 'No SFX match "' + query + '".'
          : activeCategory !== "all"
            ? "No SFX match the selected category."
            : "No SFX match the selected source.";
      }

      if (filtersChanged && listViewportEl) {
        listViewportEl.scrollTop = 0;
      }
      virtualList.setItems(filtered);
      return queryRes;
    }

    function scheduleLibraryRefresh() {
      syncSearchClearBtn();
      if (searchRefreshTimer) {
        clearTimeout(searchRefreshTimer);
      }
      var hasQuery = Boolean(searchInput.value.trim());
      if (!hasQuery) {
        searchRefreshTimer = null;
        refreshLibraryView();
        return;
      }
      var stats = store.getLibraryStats();
      var delay = stats.uniqueCount <= 400 ? 25 : Config.ui.searchDebounceMs || 90;
      searchRefreshTimer = setTimeout(function () {
        searchRefreshTimer = null;
        refreshLibraryView();
      }, delay);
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
      defaultGainSliderEl: document.getElementById("default-gain-slider"),
      defaultGainInputEl: document.getElementById("default-gain-input"),
      resetDefaultGainBtn: document.getElementById("btn-reset-default-gain"),
      uiScaleSliderEl: document.getElementById("ui-scale-slider"),
      uiScaleValueEl: document.getElementById("ui-scale-value"),
      resetUiScaleBtn: document.getElementById("btn-reset-ui-scale"),
      showToastsToggleEl: document.getElementById("toggle-show-toasts"),
      updateVersionEl: document.getElementById("update-version-label"),
      checkUpdatesBtn: document.getElementById("btn-check-updates"),
      updateStatusEl: document.getElementById("update-check-status"),
      updateDownloadBtn: document.getElementById("btn-settings-download-update"),
      showGuideBtn: document.getElementById("btn-show-guide"),
      cleanMissingBtn: document.getElementById("btn-clean-missing"),
      exportBackupBtn: document.getElementById("btn-export-backup"),
      importBackupBtn: document.getElementById("btn-import-backup"),
      themePresetGroupEl: document.getElementById("theme-preset-group"),
      uiDensityGroupEl: document.getElementById("ui-density-group"),
      uiRadiusGroupEl: document.getElementById("ui-radius-group"),
      categoryOrderListEl: document.getElementById("category-order-list"),
      resetCategoryOrderBtn: document.getElementById("btn-reset-category-order"),
      store: store,
      folderWatcher: folderWatcher,
      onImportFiles: promptImportFiles,
      onAddFolder: promptImportFolder,
      onAccentPreview: previewAccentColor,
      onAccentChange: applyAccentAndRepaint,
      onAppearanceOptionChange: applyAppearanceOptions,
      onCleanMissing: function () {
        var removed = store.pruneMissingAssets();
        setStatus(
          removed > 0
            ? "Removed " + removed + " missing SFX file" + (removed === 1 ? "" : "s") + "."
            : "No missing files to clean.",
          removed > 0 ? "success" : ""
        );
      },
      onExportBackup: exportBackupFile,
      onImportBackup: importBackupFile,
      onDefaultGainChange: function (db) {
        store.updatePrefs({ defaultGainDb: db });
        virtualList.render();
      },
      onUiScaleChange: function (scale) {
        applyUiScale(scale);
        store.updatePrefs({ uiScale: scale });
      },
      onShowToastsChange: function (enabled) {
        store.updatePrefs({ showToasts: Boolean(enabled) });
        if (!enabled) {
          setStatus("", "");
        }
      },
      onCategoryOrderChange: function (nextOrder) {
        store.updatePrefs({ categoryOrder: nextOrder });
        renderCategoryChips();
      },
      onCheckUpdates: function () {
        var updateCfg = Config.updates;
        if (!updateCfg || !OpenImport.Updater) {
          return Promise.resolve({ available: false });
        }
        return OpenImport.Updater.checkForUpdate(updateCfg.repo, Config.version).then(function (info) {
          if (info && info.available) {
            showUpdateBanner(info);
          }
          return info;
        });
      },
      onOpenUpdateUrl: function (url) {
        bridge.openExternalUrl(url);
      },
      onShowGuide: function () {
        onboardingGuide.open(0);
      },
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
    function setCategoryDrawerOpen(open, persist) {
      var isOpen = Boolean(open);
      if (catDrawerEl) {
        catDrawerEl.classList.toggle("is-open", isOpen);
        catDrawerEl.setAttribute("aria-hidden", isOpen ? "false" : "true");
      }
      if (catToggleBtn) {
        catToggleBtn.classList.toggle("is-open", isOpen);
        catToggleBtn.setAttribute("aria-expanded", isOpen ? "true" : "false");
      }
      if (persist) {
        store.updatePrefs({ showCategoryBar: isOpen });
      }
    }

    function renderCategoryChips() {
      if (!catChipsEl || !OpenImport.Categories) {
        return;
      }
      if (chipRefreshTimer) {
        clearTimeout(chipRefreshTimer);
        chipRefreshTimer = null;
      }
      var curSource = sourceFilterEl ? sourceFilterEl.getValue() : "all";
      var curSort = sortSelect ? sortSelect.getValue() : "name-asc";
      var scopedAssets = store.queryAssetsWithStats({
        search: "",
        sourceId: curSource,
        category: "all",
        sortBy: curSort
      }).items;
      var chips = OpenImport.Categories.collectAvailableChips(scopedAssets, {
        activeCategory: activeCategory,
        order: store.getPrefs().categoryOrder
      });

      if (catToggleBtn) {
        catToggleBtn.classList.toggle("has-active-filter", activeCategory !== "all");
      }

      var sigParts = new Array(chips.length);
      var idParts = new Array(chips.length);
      for (var s = 0; s < chips.length; s++) {
        sigParts[s] = chips[s].id + ":" + chips[s].label + ":" + chips[s].count;
        idParts[s] = chips[s].id;
      }
      var sig = sigParts.join("|");
      var idSig = idParts.join("|");

      if (sig === lastChipsSignature && activeCategory === lastActiveChip) {
        return;
      }

      if (idSig === lastChipIdsSignature && catChipsEl.children.length === chips.length) {
        lastChipsSignature = sig;
        lastActiveChip = activeCategory;
        var existing = catChipsEl.children;
        for (var j = 0; j < existing.length; j++) {
          var el = existing[j];
          var chipItem = chips[j];
          var isAct = chipItem.id === activeCategory;
          var nextText = chipItem.label + " (" + chipItem.count + ")";
          if (el.textContent !== nextText) {
            el.textContent = nextText;
          }
          el.classList.toggle("is-active", isAct);
          el.setAttribute("aria-selected", isAct ? "true" : "false");
        }
        return;
      }

      lastChipsSignature = sig;
      lastChipIdsSignature = idSig;
      lastActiveChip = activeCategory;

      var frag = document.createDocumentFragment();
      for (var i = 0; i < chips.length; i++) {
        var chip = chips[i];
        var btn = document.createElement("button");
        var active = chip.id === activeCategory;
        btn.type = "button";
        btn.className = "category-chip" + (active ? " is-active" : "");
        btn.dataset.category = chip.id;
        btn.setAttribute("role", "tab");
        btn.setAttribute("aria-selected", active ? "true" : "false");
        btn.textContent = chip.label + " (" + chip.count + ")";
        frag.appendChild(btn);
      }
      catChipsEl.textContent = "";
      catChipsEl.appendChild(frag);
    }

    if (catToggleBtn) {
      catToggleBtn.addEventListener("click", function () {
        var currentlyOpen = catDrawerEl && catDrawerEl.classList.contains("is-open");
        setCategoryDrawerOpen(!currentlyOpen, true);
      });
    }

    if (catChipsEl) {
      catChipsEl.addEventListener("click", function (e) {
        var btn = e.target.closest(".category-chip");
        if (!btn) {
          return;
        }
        var nextCat = btn.dataset.category || "all";
        activeCategory = activeCategory === nextCat && nextCat !== "all" ? "all" : nextCat;
        refreshLibraryView();
      });
    }

    document.getElementById("btn-clear-filters").addEventListener("click", function () {
      searchInput.value = "";
      activeCategory = "all";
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
          setImportLoading(true, "Importing Folder...", "Scanning audio files...");
          folderWatcher.addFolderSource(dir, { watch: Config.sources.watchAddedFolders }).then(
            function (res) {
              setImportLoading(false);
              var summary = formatImportStatus(res, { folders: 1 });
              setStatus(summary.text, summary.kind);
            },
            function () {
              setImportLoading(false);
            }
          );
        } else {
          var res = manualProvider.importBrowserFileObjects(fallbackFolderInput.files);
          var summary = formatImportStatus(res);
          setStatus(summary.text, summary.kind);
        }
      }
    });

    if (fallbackBackupInput) {
      fallbackBackupInput.addEventListener("change", function () {
        var file = fallbackBackupInput.files && fallbackBackupInput.files[0];
        if (!file) {
          return;
        }
        var reader = new FileReader();
        reader.onload = function () {
          handleBackupJsonText(String(reader.result || ""));
        };
        reader.readAsText(file);
      });
    }

    function clearSearchInput(keepFocus) {
      if (searchRefreshTimer) {
        clearTimeout(searchRefreshTimer);
        searchRefreshTimer = null;
      }
      searchInput.value = "";
      syncSearchClearBtn();
      refreshLibraryView();
      if (keepFocus) {
        searchInput.focus();
      }
    }

    if (clearSearchBtn) {
      clearSearchBtn.addEventListener("click", function () {
        clearSearchInput(true);
      });
    }

    searchInput.addEventListener("input", scheduleLibraryRefresh);
    searchInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        if (searchRefreshTimer) {
          clearTimeout(searchRefreshTimer);
          searchRefreshTimer = null;
        }
        refreshLibraryView();
      } else if (e.key === "Escape") {
        if (searchInput.value) {
          e.preventDefault();
          e.stopPropagation();
          clearSearchInput(true);
        } else {
          searchInput.blur();
        }
      }
    });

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

    var DROP_POLL_DELAYS_MS = [90, 220, 420, 750, 1150, 1600, 2200];

    function captureDropBaseline(filePath) {
      var fallback = { hasBaseline: false, knownClipCounts: null };
      if (!bridge.isAvailable()) {
        return Promise.resolve(fallback);
      }
      return new Promise(function (resolve) {
        var settled = false;
        var timer = setTimeout(function () {
          if (!settled) {
            settled = true;
            resolve(fallback);
          }
        }, 1500);
        bridge.snapshotSequenceClips(filePath || "").then(
          function (res) {
            if (settled) {
              return;
            }
            settled = true;
            clearTimeout(timer);
            if (res && res.ok && res.hasSequence && res.counts && typeof res.counts === "object") {
              resolve({ hasBaseline: true, knownClipCounts: res.counts });
            } else {
              resolve(fallback);
            }
          },
          function () {
            if (settled) {
              return;
            }
            settled = true;
            clearTimeout(timer);
            resolve(fallback);
          }
        );
      });
    }

    function runPollWithBackoff(delays, pollFn) {
      var attempt = 0;

      function step() {
        if (attempt >= delays.length) {
          return;
        }
        var waitMs = delays[attempt++];
        setTimeout(function () {
          Promise.resolve(pollFn()).then(function (shouldRetry) {
            if (shouldRetry) {
              step();
            }
          });
        }, waitMs);
      }

      step();
    }

    function scheduleTrimHandleUpgrade(dragMeta) {
      if (!dragMeta || !bridge.isAvailable()) {
        return;
      }
      var waitBaseline = dragMeta.snapshotPromise || Promise.resolve({ hasBaseline: false, knownClipCounts: null });
      waitBaseline.then(function () {
        runPollWithBackoff(DROP_POLL_DELAYS_MS, function () {
          return bridge
            .upgradeDroppedSliceToFullHandles(dragMeta.slicePath, dragMeta.originalPath, {
              inSeconds: dragMeta.inSeconds,
              outSeconds: dragMeta.outSeconds,
              gainDb: dragMeta.gainDb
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
                return false;
              }
              return Boolean(res && res.ok && res.reason === "NOT_FOUND_YET");
            });
        });
      });
    }

    function scheduleDropGainApply(gainMeta) {
      if (!gainMeta || !bridge.isAvailable() || !gainMeta.gainDb) {
        return;
      }
      var waitBaseline = gainMeta.snapshotPromise || Promise.resolve({ hasBaseline: false, knownClipCounts: null });
      waitBaseline.then(function (baseline) {
        var hasBaseline = Boolean(baseline && baseline.hasBaseline);
        var knownClipCounts = baseline && baseline.knownClipCounts ? baseline.knownClipCounts : null;
        runPollWithBackoff(DROP_POLL_DELAYS_MS, function () {
          return bridge
            .applyGainToDroppedClip(gainMeta.filePath, {
              gainDb: gainMeta.gainDb,
              hasBaseline: hasBaseline,
              knownClipCounts: knownClipCounts
            })
            .then(function (res) {
              if (res && res.ok && res.applied) {
                return false;
              }
              return Boolean(res && res.ok && res.reason === "NOT_FOUND_YET");
            });
        });
      });
    }

    function flushPendingDropJobs() {
      isInternalDragOut = false;
      if (!pendingDropJobs.length) {
        return;
      }
      var jobsToRun = pendingDropJobs;
      pendingDropJobs = [];
      for (var i = 0; i < jobsToRun.length; i++) {
        var job = jobsToRun[i];
        if (!job || job.started) {
          continue;
        }
        job.started = true;
        if (job.type === "trim") {
          scheduleTrimHandleUpgrade(job);
        } else if (job.type === "gain") {
          scheduleDropGainApply(job);
        }
      }
    }

    function onDragReleaseRecovery(e) {
      if (!isInternalDragOut) {
        return;
      }
      if (e && typeof e.buttons === "number" && (e.buttons & 1) !== 0) {
        return;
      }
      flushPendingDropJobs();
    }

    document.addEventListener("dragend", flushPendingDropJobs);
    window.addEventListener("focus", function () {
      if (isInternalDragOut) {
        flushPendingDropJobs();
      }
    });
    window.addEventListener("pointermove", onDragReleaseRecovery);
    window.addEventListener("mousemove", onDragReleaseRecovery);
    document.addEventListener("pointerenter", onDragReleaseRecovery, true);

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
      setImportLoading(true, "Importing SFX...", "Scanning dropped files & folders...");
      manualProvider.handleDataTransferDrop(e.dataTransfer).then(
        function (res) {
          setImportLoading(false);
          var summary = formatImportStatus(res);
          setStatus(summary.text, summary.kind);
        },
        function () {
          setImportLoading(false);
        }
      );
    });

    window.addEventListener("blur", resetDropOverlay);

    // Per-SFX Audio Gain dialog
    var gainDialogEl = document.getElementById("gain-dialog");
    var gainAssetNameEl = document.getElementById("gain-asset-name");
    var gainSliderEl = document.getElementById("gain-slider");
    var gainDbInputEl = document.getElementById("gain-db-input");
    var gainSaveBtn = document.getElementById("btn-gain-save");
    var gainResetBtn = document.getElementById("btn-gain-reset");
    var gainCloseBtn = document.getElementById("btn-close-gain");
    var gainPresetBtns = gainDialogEl ? Array.prototype.slice.call(gainDialogEl.querySelectorAll(".gain-preset-btn")) : [];
    var editingGainAssetId = null;

    function syncGainDialogControls(val) {
      var num = Math.max(-48, Math.min(15, Math.round(Number(val) * 10) / 10));
      if (!isFinite(num)) {
        num = 0;
      }
      if (gainSliderEl) {
        gainSliderEl.value = String(Math.max(-36, Math.min(15, num)));
      }
      if (gainDbInputEl) {
        gainDbInputEl.value = String(num);
      }
      for (var i = 0; i < gainPresetBtns.length; i++) {
        var btn = gainPresetBtns[i];
        btn.classList.toggle("is-active", Number(btn.dataset.gain) === num);
      }
      return num;
    }

    function openGainDialog(asset) {
      if (!gainDialogEl || !asset) {
        return;
      }
      audition.stop();
      virtualList.setPreviewGain(null, null);
      editingGainAssetId = asset.id;
      if (gainAssetNameEl) {
        gainAssetNameEl.textContent = asset.name;
      }
      syncGainDialogControls(getEffectiveGainDb(asset));
      if (!gainDialogEl.open) {
        if (typeof gainDialogEl.showModal === "function") {
          gainDialogEl.showModal();
        } else {
          gainDialogEl.setAttribute("open", "open");
        }
      }
      if (gainDbInputEl) {
        gainDbInputEl.focus();
        gainDbInputEl.select();
      }
    }

    function closeGainDialog() {
      editingGainAssetId = null;
      virtualList.setPreviewGain(null, null);
      if (gainDialogEl && gainDialogEl.open) {
        gainDialogEl.close();
      }
    }

    function commitGainDialog() {
      if (!editingGainAssetId) {
        closeGainDialog();
        return;
      }
      var targetId = editingGainAssetId;
      var raw = gainDbInputEl ? Number(gainDbInputEl.value) : 0;
      var clamped = isFinite(raw) ? Math.max(-48, Math.min(15, Math.round(raw * 10) / 10)) : 0;
      closeGainDialog();
      var updated = store.updateAssetMetadata(targetId, { gainDb: clamped });
      if (updated) {
        setStatus('Saved gain ' + (clamped > 0 ? "+" : "") + clamped + ' dB for "' + updated.name + '".', "success");
      }
    }

    if (gainSliderEl) {
      gainSliderEl.addEventListener("input", function () {
        var num = syncGainDialogControls(gainSliderEl.value);
        if (editingGainAssetId) {
          virtualList.setPreviewGain(editingGainAssetId, num);
        }
      });
    }
    if (gainDbInputEl) {
      gainDbInputEl.addEventListener("input", function () {
        if (gainDbInputEl.value === "" || gainDbInputEl.value === "-") {
          return;
        }
        var num = Number(gainDbInputEl.value);
        if (isFinite(num)) {
          var clamped = Math.max(-48, Math.min(15, Math.round(num * 10) / 10));
          if (gainSliderEl) {
            gainSliderEl.value = String(Math.max(-36, Math.min(15, clamped)));
          }
          for (var i = 0; i < gainPresetBtns.length; i++) {
            gainPresetBtns[i].classList.toggle("is-active", Number(gainPresetBtns[i].dataset.gain) === clamped);
          }
          if (editingGainAssetId) {
            virtualList.setPreviewGain(editingGainAssetId, clamped);
          }
        }
      });
      gainDbInputEl.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          commitGainDialog();
        }
      });
    }
    for (var gp = 0; gp < gainPresetBtns.length; gp++) {
      gainPresetBtns[gp].addEventListener("click", function () {
        var num = syncGainDialogControls(this.dataset.gain);
        if (editingGainAssetId) {
          virtualList.setPreviewGain(editingGainAssetId, num);
        }
      });
    }
    if (gainSaveBtn) {
      gainSaveBtn.addEventListener("click", commitGainDialog);
    }
    if (gainResetBtn) {
      gainResetBtn.addEventListener("click", function () {
        var targetId = editingGainAssetId;
        closeGainDialog();
        if (targetId) {
          var updated = store.updateAssetMetadata(targetId, { gainDb: null });
          if (updated) {
            setStatus('Reset "' + updated.name + '" to default gain.', "");
          }
        }
      });
    }
    if (gainCloseBtn) {
      gainCloseBtn.addEventListener("click", closeGainDialog);
    }
    if (gainDialogEl) {
      gainDialogEl.addEventListener("close", function () {
        editingGainAssetId = null;
        virtualList.setPreviewGain(null, null);
      });
      gainDialogEl.addEventListener("click", function (e) {
        if (e.target === gainDialogEl) {
          closeGainDialog();
        }
      });
    }

    // Preview Volume popover & Mute toggle
    var volBtn = document.getElementById("btn-volume");
    var volPopover = document.getElementById("volume-popover");
    var volSlider = document.getElementById("preview-volume-slider");
    var volPctEl = document.getElementById("preview-volume-pct");
    var muteToggleBtn = document.getElementById("btn-mute-toggle");

    function syncVolumeControls() {
      var prefs = store.getPrefs();
      var pct = Math.round((typeof prefs.volume === "number" ? prefs.volume : 0.85) * 100);
      var muted = Boolean(prefs.muted) || pct === 0;
      if (volSlider) {
        volSlider.value = String(pct);
      }
      if (volPctEl) {
        volPctEl.textContent = muted ? "0%" : pct + "%";
      }
      if (volBtn) {
        volBtn.classList.toggle("is-muted", muted);
        volBtn.title = muted ? "Preview muted (click to adjust)" : "Preview volume: " + pct + "%";
      }
      if (muteToggleBtn) {
        muteToggleBtn.textContent = muted ? "Unmute" : "Mute";
      }
    }

    if (volBtn && volPopover) {
      volBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        var nextOpen = volPopover.hidden;
        volPopover.hidden = !nextOpen;
        volBtn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
        if (nextOpen) {
          syncVolumeControls();
        }
      });
      document.addEventListener("pointerdown", function (e) {
        if (!volPopover.hidden && !volPopover.contains(e.target) && !volBtn.contains(e.target)) {
          volPopover.hidden = true;
          volBtn.setAttribute("aria-expanded", "false");
        }
      });
    }

    if (volSlider) {
      volSlider.addEventListener("input", function () {
        var pct = Math.max(0, Math.min(100, Number(volSlider.value) || 0));
        audition.setVolume(pct / 100);
        syncVolumeControls();
      });
    }

    if (muteToggleBtn) {
      muteToggleBtn.addEventListener("click", function () {
        var prefs = store.getPrefs();
        audition.setMuted(!Boolean(prefs.muted));
        syncVolumeControls();
      });
    }

    function revealAssetInExplorer(asset) {
      if (!asset || !asset.path || /^browser:\/\//i.test(asset.path)) {
        setStatus("Reveal in Explorer runs inside Adobe Premiere Pro.", "");
        return;
      }
      var cp = Env.getNodeModule("child_process");
      if (!cp || typeof cp.spawn !== "function") {
        return;
      }
      var nativePath = Paths.toOsNativePath(asset.path);
      try {
        if (typeof process !== "undefined" && process.platform === "darwin") {
          cp.spawn("open", ["-R", nativePath], { detached: true, stdio: "ignore" }).unref();
        } else {
          cp.spawn("explorer.exe", ["/select," + nativePath], { detached: true, stdio: "ignore" }).unref();
        }
      } catch (eRev) {}
    }

    // Global keyboard shortcuts
    document.addEventListener("keydown", function (e) {
      var activeEl = document.activeElement;
      var isTyping =
        activeEl &&
        (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA" || activeEl.isContentEditable);

      if (e.code === "Space" && !isTyping && !e.ctrlKey && !e.metaKey && !e.altKey) {
        var anyDialogOpen = document.querySelector("dialog[open]");
        if (!anyDialogOpen) {
          var targetAsset = selectedAssetId ? store.getAsset(selectedAssetId) : null;
          if (!targetAsset) {
            var allVisible = store.queryAssets({
              search: searchInput.value,
              sourceId: sourceFilterEl.getValue(),
              category: activeCategory,
              sortBy: sortSelect.getValue()
            });
            targetAsset = allVisible[0] || null;
          }
          if (targetAsset) {
            e.preventDefault();
            audition.togglePlayPause(targetAsset);
          }
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "e") {
        if (!isTyping && selectedAssetId) {
          var revAsset = store.getAsset(selectedAssetId);
          if (revAsset) {
            e.preventDefault();
            revealAssetInExplorer(revAsset);
          }
        }
        return;
      }

      if ((e.key.toLowerCase() === "i" || e.key.toLowerCase() === "o") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (!isTyping && !document.querySelector("dialog[open]")) {
          var audioState = audition.getState();
          var ioAssetId = (audioState && audioState.isPlaying && audioState.assetId) || selectedAssetId;
          var ioAsset = ioAssetId ? store.getAsset(ioAssetId) : null;
          if (ioAsset && ioAsset.status !== "missing") {
            e.preventDefault();
            var ratio =
              audioState && audioState.assetId === ioAsset.id && typeof audioState.progress === "number"
                ? Math.max(0, Math.min(1, audioState.progress))
                : 0;
            if (e.key.toLowerCase() === "i") {
              var nextIn = Math.min(0.98, ratio);
              var curOut =
                typeof ioAsset.outRatio === "number" && ioAsset.outRatio > nextIn + 0.02
                  ? ioAsset.outRatio
                  : 1;
              handleRangeChange(ioAsset, nextIn, curOut);
            } else {
              var nextOut = ratio > 0.02 ? Math.min(1, ratio) : 1;
              var curIn =
                typeof ioAsset.inRatio === "number" && ioAsset.inRatio < nextOut - 0.02
                  ? ioAsset.inRatio
                  : 0;
              handleRangeChange(ioAsset, curIn, nextOut);
            }
          }
        }
        return;
      }

      if (e.key.toLowerCase() === "g" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (!isTyping && !document.querySelector("dialog[open]") && selectedAssetId) {
          var selAsset = store.getAsset(selectedAssetId);
          if (selAsset) {
            e.preventDefault();
            openGainDialog(selAsset);
          }
        }
        return;
      }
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
        return;
      }
      if (e.key === "BrowserBack" || e.key === "BrowserForward") {
        e.preventDefault();
      }
    });

    // Store & audio subscriptions
    bus.on("library:loaded", function () {
      var loadedPrefs = store.getPrefs();
      applyUiScale(loadedPrefs.uiScale);
      if (OpenImport.Theme && typeof OpenImport.Theme.applyUiAppearance === "function") {
        OpenImport.Theme.applyUiAppearance(
          {
            themePreset: loadedPrefs.themePreset || "premiere",
            uiDensity: loadedPrefs.uiDensity || "normal",
            uiRadius: loadedPrefs.uiRadius || "rounded"
          },
          { persist: true, force: false }
        );
      }
      if (virtualList && typeof virtualList.setDensity === "function") {
        virtualList.setDensity(loadedPrefs.uiDensity || "normal");
      }
      if (OpenImport.Theme && typeof OpenImport.Theme.applyAccentColor === "function") {
        OpenImport.Theme.applyAccentColor(loadedPrefs.accentColor || OpenImport.Theme.DEFAULT_ACCENT);
        sourcesDialog.syncAppearance(loadedPrefs.accentColor);
      }
      updateLayoutButtons();
      updateFilterControls();
      syncVolumeControls();
      setCategoryDrawerOpen(Boolean(loadedPrefs.showCategoryBar), false);
      sourcesDialog.render();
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

    bus.on("import:progress", function (payload) {
      if (importLoadingEl && !importLoadingEl.hidden && importLoadingSubEl && payload) {
        var count = payload.count || 0;
        var folder = payload.folder ? payload.folder + ": " : "";
        importLoadingSubEl.textContent = folder + count + " audio file" + (count === 1 ? "" : "s") + " found...";
      }
    });

    function scheduleChipRefresh() {
      if (chipRefreshTimer) {
        return;
      }
      chipRefreshTimer = setTimeout(function () {
        chipRefreshTimer = null;
        renderCategoryChips();
      }, 180);
    }

    bus.on("asset:updated", function (payload) {
      if (payload && payload.asset) {
        if (OpenImport.Categories && typeof OpenImport.Categories.invalidate === "function") {
          OpenImport.Categories.invalidate(payload.asset);
          scheduleChipRefresh();
        }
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

    // Suppress mouse Back/Forward buttons (XButton1 / XButton2) from navigating browser history
    function guardMouseHistoryNav(e) {
      if (e && (e.button === 3 || e.button === 4)) {
        e.preventDefault();
        return false;
      }
    }
    window.addEventListener("pointerdown", guardMouseHistoryNav, true);
    window.addEventListener("mousedown", guardMouseHistoryNav, true);
    window.addEventListener("mouseup", guardMouseHistoryNav, true);
    window.addEventListener("auxclick", guardMouseHistoryNav, true);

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
