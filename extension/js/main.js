(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Config = OpenImport.Config;
  var Paths = OpenImport.Paths;
  var Env = OpenImport.Env;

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
    var videoPreview =
      typeof OpenImport.createVideoPreview === "function"
        ? OpenImport.createVideoPreview({
            store: store,
            audition: audition,
            bus: bus,
            onMetadata: function (asset) {
              if (asset && virtualList) {
                virtualList.refreshAsset(asset);
              }
            },
            onThumbnail: function (asset) {
              if (asset && virtualList) {
                virtualList.refreshAsset(store.getAsset(asset.id) || asset);
              }
            },
            onAudioUnsupported: function (asset) {
              if (asset && virtualList) {
                virtualList.refreshAsset(store.getAsset(asset.id) || asset);
              }
            },
            onUnsupportedCodec: function (asset) {
              if (asset && virtualList) {
                virtualList.refreshAsset(store.getAsset(asset.id) || asset);
              }
            }
          })
        : null;
    var imagePreview =
      typeof OpenImport.createImagePreview === "function"
        ? OpenImport.createImagePreview({
            store: store,
            bus: bus,
            lightboxEl: document.getElementById("image-lightbox-preview"),
            onMetadata: function (asset) {
              if (asset && virtualList) {
                virtualList.refreshAsset(asset);
              }
            },
            onThumbnail: function (asset) {
              if (asset && virtualList) {
                virtualList.refreshAsset(store.getAsset(asset.id) || asset);
              }
            },
            onUnsupportedImage: function (asset) {
              if (asset && virtualList) {
                virtualList.refreshAsset(store.getAsset(asset.id) || asset);
              }
            }
          })
        : null;
    var mogrtPreview =
      typeof OpenImport.createMogrtPreview === "function"
        ? OpenImport.createMogrtPreview({
            store: store,
            onThumbnail: function (asset) {
              if (asset && virtualList) {
                virtualList.refreshAsset(store.getAsset(asset.id) || asset);
              }
            }
          })
        : null;

    // DOM refs
    var workspaceEl = document.getElementById("workspace");
    var emptyStateEl = document.getElementById("empty-state");
    var binNavBarEl = document.getElementById("bin-nav-bar");
    var navBackBtn = document.getElementById("btn-nav-back");
    var navForwardBtn = document.getElementById("btn-nav-forward");
    var navUpBtn = document.getElementById("btn-nav-up");
    var breadcrumbEl = document.getElementById("bin-breadcrumb");
    var allMediaBtn = document.getElementById("btn-all-media");
    var mediaFilterGroupEl = document.getElementById("media-type-filter");
    var workspaceEl = document.getElementById("workspace");
    var binHomeViewportEl = document.getElementById("bin-home-viewport");
    var binHomeGridEl = document.getElementById("bin-home-grid");
    var subbinsStripEl = document.getElementById("subbins-strip");
    var subbinsGridEl = document.getElementById("subbins-grid");
    var filteredEmptyEl = document.getElementById("filtered-empty");
    var filteredEmptyTextEl = document.getElementById("filtered-empty-text");
    var clearFiltersBtn = document.getElementById("btn-clear-filters");
    var filterBarEl = document.getElementById("filter-bar");
    var libraryCountEl = document.getElementById("library-count");
    var workspaceCtxMenuEl = document.getElementById("workspace-context-menu");
    var ctxNewFolderLabelEl = document.getElementById("ctx-new-folder-label");

    var listViewportEl = document.getElementById("sfx-list-viewport");
    var listSpacerEl = document.getElementById("sfx-list-spacer");
    var listLayerEl = document.getElementById("sfx-list-layer");
    var dropOverlayEl = document.getElementById("drop-overlay");
    var importLoadingEl = document.getElementById("import-loading-overlay");
    var importLoadingTitleEl = document.getElementById("import-loading-title");
    var importLoadingSubEl = document.getElementById("import-loading-sub");

    var searchInput = document.getElementById("sfx-search");
    var clearSearchBtn = document.getElementById("btn-clear-search");
    var favFilterBtn = document.getElementById("btn-filter-favorites");
    var catToggleBtn = document.getElementById("btn-toggle-categories");
    var catDrawerEl = document.getElementById("category-drawer");
    var catChipsEl = document.getElementById("category-chips");
    var activeCategory = "all";
    var activeMediaType = "all";
    var favoritesOnly = false;
    var navHistory = [{ mode: "home", binId: null }];
    var navIndex = 0;
    var tabBarEl = document.getElementById("tab-bar");
    var tabStripEl = document.getElementById("tab-strip");
    var newTabBtn = document.getElementById("btn-new-tab");
    var tabSeq = 0;
    var tabs = [];
    var activeTabId = null;
    var discovery, sessionTimer, sessionReady = false;
    var visibleAssets = [];
    function currentFilter() {
      var tab = getActiveTab();
      return tab && tab.discovery;
    }

    function persistSession() {
      if (!sessionReady) return;
      clearTimeout(sessionTimer);
      saveActiveTabSnapshot();
      discovery.save({ tabs: tabs, active: tabs.indexOf(getActiveTab()) });
    }

    function scheduleSession() {
      if (!sessionReady) return;
      clearTimeout(sessionTimer);
      sessionTimer = setTimeout(persistSession, 350);
    }

    function restoreTabs() {
      var saved = discovery.session();
      if (!saved || !Array.isArray(saved.tabs) || !saved.tabs.length ||
          (!store.getAllBins().length && !store.getAllAssets().length)) return;
      var restored = [];
      saved.tabs.slice(0,12).forEach(function(old) {
        if (!old || !Array.isArray(old.navHistory)) return;
        var tab = createTabState(null, old);
        tab.navHistory = old.navHistory.map(function(route) {
          if (route && (route.mode === "all" || (route.mode === "bin" && store.getBin(route.binId)))) return route;
          return {mode:"home", binId:null};
        });
        tab.navIndex = Number(old.navIndex) || 0;
        tab.scrollTop = Number(old.scrollTop) || 0;
        tab.selectedAssetId = store.getAsset(old.selectedAssetId) ? old.selectedAssetId : null;
        if (tab.discovery && tab.discovery.id && !store.getAsset(tab.discovery.id)) tab.discovery = null;
        restored.push(tab);
      });
      if (!restored.length) return;
      tabs = restored;
      activeTabId = null;
      activateTab((tabs[saved.active] || tabs[0]).id);
    }


    function createTabState(initialRoute, opts) {
      var o = opts || {};
      var routeObj =
        initialRoute && initialRoute.mode === "bin" && initialRoute.binId
          ? { mode: "bin", binId: String(initialRoute.binId) }
          : initialRoute && initialRoute.mode === "all"
            ? { mode: "all", binId: null }
            : { mode: "home", binId: null };
      var prefsNow = store.getPrefs();
      return {
        id: "tab_" + ++tabSeq,
        discovery: o.discovery || null,
        navHistory: [routeObj],
        navIndex: 0,
        searchQuery: typeof o.searchQuery === "string" ? o.searchQuery : "",
        activeCategory: o.activeCategory || "all",
        activeMediaType: o.activeMediaType || "all",
        favoritesOnly: Boolean(o.favoritesOnly),
        sortBy: o.sortBy || (prefsNow.sortBy === "name-desc" ? "name-desc" : "name-asc"),
        layoutMode: o.layoutMode || (prefsNow.layoutMode === "waves" ? "waves" : "list"),
        categoryDrawerOpen:
          typeof o.categoryDrawerOpen === "boolean" ? o.categoryDrawerOpen : Boolean(prefsNow.showCategoryBar),
        selectedAssetId: null,
        scrollTop: 0,
        lastAnimatedRouteKey: ""
      };
    }

    function getActiveTab() {
      for (var i = 0; i < tabs.length; i++) {
        if (tabs[i].id === activeTabId) {
          return tabs[i];
        }
      }
      return null;
    }

    function getTabDisplayInfo(tab) {
      if (!tab) {
        return { label: "Home", kind: "home" };
      }
      var idx = Math.max(0, Math.min(tab.navIndex || 0, (tab.navHistory && tab.navHistory.length ? tab.navHistory.length : 1) - 1));
      var r = (tab.navHistory && tab.navHistory[idx]) || { mode: "home", binId: null };
      if (tab.discovery && tab.discovery.type === "similar") {
        var seed = store.getAsset(tab.discovery.id);
        if (seed) return { label: "Similar · " + seed.name, kind: "all" };
      }
      var qTrim = String(tab.searchQuery || "").trim();
      if (r.mode === "bin" && r.binId) {
        var b = store.getBin(r.binId);
        if (b) {
          return { label: qTrim ? b.name + " · " + qTrim : b.name, kind: "bin" };
        }
      }
      if (r.mode === "all") {
        return { label: qTrim ? "All · " + qTrim : "All Media", kind: "all" };
      }
      return { label: qTrim ? 'Search: "' + qTrim + '"' : "Home", kind: "home" };
    }

    tabs = [createTabState({ mode: "home", binId: null })];
    activeTabId = tabs[0].id;
    var lastChipsSignature = "";
    var lastChipIdsSignature = "";
    var lastActiveChip = "all";
    var chipRefreshTimer = null;
    var chipsDirty = false;
    var sortSelectMount = document.getElementById("sort-select-mount");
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

    var fallbackFileInput = document.getElementById("fallback-file-input");
    var fallbackFolderInput = document.getElementById("fallback-folder-input");
    var fallbackBackupInput = document.getElementById("fallback-backup-input");

    function getActiveSupportedExtensions() {
      if (Config && typeof Config.getActiveSupportedExtensions === "function" && store && typeof store.getPrefs === "function") {
        return Config.getActiveSupportedExtensions(store.getPrefs().enabledAudioFormats);
      }
      return (Config && Array.isArray(Config.supportedExtensions)) ? Config.supportedExtensions : [];
    }

    function syncFallbackFileAcceptAttr() {
      if (!fallbackFileInput) {
        return;
      }
      var exts = getActiveSupportedExtensions();
      fallbackFileInput.accept =
        "audio/*,video/*,image/*," +
        exts
          .map(function (ext) {
            return "." + ext;
          })
          .join(",");
    }

    syncFallbackFileAcceptAttr();

    var selectedAssetId = null;
    var isInternalDragOut = false;
    var draggingAssetId = "";
    var pendingImportTargetBinId = null;
    var pendingDropJobs = [];
    var dropJobSeq = 0;
    var dragDepth = 0;
    var isHoveringBinDropTarget = false;
    var mouseBackHeld = false;
    var mouseForwardHeld = false;
    var mouseBackConsumedByZoom = false;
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
        importLoadingTitleEl.textContent = titleText || "Importing media...";
      }
      if (importLoadingSubEl) {
        importLoadingSubEl.textContent = subText || "Scanning audio, video & image files...";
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
          text: "Imported " + added + " item" + (added === 1 ? "" : "s") + folderNote + suffix + ".",
          kind: "success"
        };
      }
      if (dupes > 0) {
        return {
          text: "No new media imported (" + detailParts.join(", ") + ").",
          kind: ""
        };
      }
      if (skipped > 0) {
        return {
          text: "Skipped " + skipped + " unsupported file" + (skipped === 1 ? "" : "s") + ".",
          kind: "error"
        };
      }
      if (folders > 0) {
        return {
          text: "Imported " + folders + " empty folder" + (folders === 1 ? "" : "s") + ".",
          kind: "success"
        };
      }
      return { text: "No supported audio, video, or image files found.", kind: "" };
    }

    function resolveExplicitOrActiveBinId(explicitBinId) {
      if (explicitBinId !== undefined) {
        return explicitBinId || null;
      }
      var route = getCurrentRoute();
      return route.mode === "bin" && route.binId ? route.binId : null;
    }

    function promptImportFiles(explicitBinId) {
      var targetBinId = resolveExplicitOrActiveBinId(explicitBinId);
      var nativeRes = bridge.openNativeFileDialog(getActiveSupportedExtensions());
      if (nativeRes.supported) {
        if (!nativeRes.paths.length) {
          return Promise.resolve();
        }
        setImportLoading(true, "Importing media...", "Adding " + nativeRes.paths.length + " file(s)...");
        return manualProvider.importFilePaths(nativeRes.paths, { targetBinId: targetBinId }).then(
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
      pendingImportTargetBinId = targetBinId;
      fallbackFileInput.value = "";
      fallbackFileInput.click();
      return Promise.resolve();
    }

    function promptImportFolder(explicitBinId) {
      var targetBinId = resolveExplicitOrActiveBinId(explicitBinId);
      var nativeRes = bridge.openNativeFolderDialog();
      if (nativeRes.supported) {
        if (!nativeRes.paths.length) {
          return Promise.resolve();
        }
        setImportLoading(true, "Importing Folder...", "Scanning audio & video files...");
        var results = [];
        return nativeRes.paths
          .reduce(function (chain, dir) {
            return chain.then(function () {
              return folderWatcher
                .addFolderSource(dir, {
                  watch: Config.sources.watchAddedFolders,
                  parentBinId: targetBinId
                })
                .then(function (res) {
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
      pendingImportTargetBinId = targetBinId;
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

    function getAssetBinPath(asset) {
      if (!asset || !asset.binId || typeof store.getBinAncestors !== "function") {
        return [];
      }
      var ancestors = store.getBinAncestors(asset.binId);
      var parts = [];
      for (var i = 0; i < ancestors.length; i++) {
        var name = ancestors[i] && ancestors[i].name ? String(ancestors[i].name).trim() : "";
        if (name) {
          parts.push(name);
        }
      }
      return parts;
    }

    function getConfiguredImageDurationSec() {
      var p = store.getPrefs();
      var d = typeof p.imageDurationSec === "number" && isFinite(p.imageDurationSec) ? p.imageDurationSec : 0;
      if (d > 0) {
        return d;
      }
      var cfgDur =
        Config.premiere && typeof Config.premiere.imageDurationSec === "number" ? Config.premiere.imageDurationSec : 0;
      return isFinite(cfgDur) && cfgDur > 0 ? cfgDur : 0;
    }

    function normalizeVideoStreamMode(mode) {
      if (mode === "video" || mode === "audio" || mode === "both") {
        return mode;
      }
      return "both";
    }

    function getDefaultVideoImportMode() {
      var p = store.getPrefs();
      return normalizeVideoStreamMode(
        p.defaultVideoImportMode || (Config.premiere && Config.premiere.defaultVideoImportMode) || "both"
      );
    }

    function formatStreamModeTag(streamMode) {
      if (streamMode === "video") {
        return " (Video only)";
      }
      if (streamMode === "audio") {
        return " (Audio only)";
      }
      return "";
    }

    function placeAssetOnTimeline(asset, streamMode) {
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

      var mediaType =
        asset.mediaType === "mogrt"
          ? "mogrt"
          : asset.mediaType === "image"
            ? "image"
            : asset.mediaType === "video"
              ? "video"
              : "audio";
      var isImage = mediaType === "image";
      var isMogrt = mediaType === "mogrt";
      var isNonTimeMedia = isImage || isMogrt;
      var effectiveStreamMode =
        mediaType === "video"
          ? normalizeVideoStreamMode(streamMode || getDefaultVideoImportMode())
          : mediaType === "audio"
            ? "audio"
            : "video";
      var trim = isNonTimeMedia ? { hasTrim: false, inSeconds: null, outSeconds: null } : getAssetTrimSeconds(asset);
      var gainDb = isNonTimeMedia || effectiveStreamMode === "video" ? 0 : getEffectiveGainDb(asset);
      var imageDurationSec = isImage ? getConfiguredImageDurationSec() : 0;
      var binPath = getAssetBinPath(asset);
      store.updateAssetMetadata(asset.id, { lastUsedAt: Date.now() });
      bridge.placeMediaOnEmptyTrack(asset.path, {
        mediaType: mediaType,
        streamMode: effectiveStreamMode,
        binPath: binPath,
        inSeconds: trim.inSeconds,
        outSeconds: trim.outSeconds,
        gainDb: gainDb,
        imageDurationSec: imageDurationSec,
        assetDurationSec: typeof asset.durationSec === "number" && isFinite(asset.durationSec)
          ? asset.durationSec
          : (typeof asset.duration === "number" && isFinite(asset.duration) ? asset.duration : 0)
      }).then(function (res) {
        if (res && res.ok) {
          discovery.rescan();
          var trackNote = res.trackName + (res.createdTrack ? " (new track)" : "");
          var streamNote = mediaType === "video" ? formatStreamModeTag(effectiveStreamMode) : "";
          var sliceNote = isImage && res.imageDurationApplied
            ? " (" + res.durationSeconds + "s)"
            : res.trimmed
              ? " (" + Paths.formatDuration(res.durationSeconds) + " slice)"
              : "";
          setStatus(
            'Placed "' + asset.name + '"' + streamNote + sliceNote + " on " + trackNote + " at " + res.timecode + ".",
            "success"
          );
        } else {
          setStatus((res && res.message) || "Could not place media on timeline.", "error");
        }
      });
    }

    function startAssetPreview(asset, explicitVideoEl) {
      if (!asset || asset.status === "missing") {
        return;
      }
      var freshAsset = (asset.id && store.getAsset(asset.id)) || asset;
      if (freshAsset.mediaType === "image" || freshAsset.mediaType === "mogrt") {
        stopAssetPreview();
        return;
      }
      if (freshAsset.mediaType === "video") {
        var videoEl = explicitVideoEl || virtualList.getMediaElementForAsset(freshAsset.id);
        if (!videoEl) {
          return;
        }
        if (videoPreview) {
          videoPreview.startPreview(freshAsset, videoEl);
        } else if (typeof audition.playVideoElement === "function") {
          audition.playVideoElement(freshAsset, videoEl);
        }
        return;
      }
      audition.playAsset(freshAsset);
    }

    var activeMogrtHoverVideoEl = null;
    var mogrtHoverToken = 0;

    function stopMogrtHoverPreview() {
      mogrtHoverToken++;
      var el = activeMogrtHoverVideoEl;
      activeMogrtHoverVideoEl = null;
      if (!el) {
        return;
      }
      if (typeof el.pause === "function") {
        try {
          el.pause();
        } catch (ePauseM) {}
      }
      el.hidden = true;
      el.removeAttribute("src");
      if (typeof el.load === "function") {
        try {
          el.load();
        } catch (eLoadM) {}
      }
    }

    function startMogrtHoverPreview(asset, refs) {
      stopMogrtHoverPreview();
      if (!asset || asset.status === "missing" || asset.mediaType !== "mogrt") {
        return;
      }
      var token = mogrtHoverToken;
      var targetVideoEl = refs && refs.mogrtVideoEl ? refs.mogrtVideoEl : null;
      var fresh = (asset.id && store.getAsset(asset.id)) || asset;

      function playOrFallback(previewUrl) {
        if (token !== mogrtHoverToken) {
          return;
        }
        var currentAsset = (asset.id && store.getAsset(asset.id)) || fresh;
        if (previewUrl && targetVideoEl && targetVideoEl.isConnected) {
          if (imagePreview) {
            imagePreview.hideLightbox();
          }
          var prefsNow = store.getPrefs();
          targetVideoEl.muted = Boolean(prefsNow.muted);
          targetVideoEl.defaultMuted = Boolean(prefsNow.muted);
          targetVideoEl.volume = typeof prefsNow.volume === "number" && isFinite(prefsNow.volume)
            ? Math.max(0, Math.min(1, prefsNow.volume))
            : 0.85;
          targetVideoEl.loop = true;
          targetVideoEl.preload = "auto";
          targetVideoEl.src = previewUrl;
          targetVideoEl.hidden = false;
          activeMogrtHoverVideoEl = targetVideoEl;
          try {
            var p = targetVideoEl.play();
            if (p && typeof p.catch === "function") {
              p.catch(function () {
                // Retry muted if browser autoplay policy rejected unmuted video
                if (token === mogrtHoverToken && activeMogrtHoverVideoEl === targetVideoEl) {
                  targetVideoEl.muted = true;
                  targetVideoEl.play().catch(function () {});
                }
              });
            }
          } catch (ePlayM) {}
          return;
        }
        if (imagePreview) {
          imagePreview.showLightbox(currentAsset, refs && refs.node ? refs.node : null);
        }
      }

      if (fresh.previewUrl) {
        playOrFallback(fresh.previewUrl);
        return;
      }
      if (mogrtPreview && typeof mogrtPreview.ensurePreviewVideo === "function") {
        mogrtPreview.ensurePreviewVideo(fresh).then(playOrFallback, function () {
          playOrFallback("");
        });
      } else {
        playOrFallback("");
      }
    }

    function stopAssetPreview(asset, explicitVideoEl) {
      stopMogrtHoverPreview();
      if (videoPreview) {
        var targetVideoEl =
          explicitVideoEl ||
          (asset && asset.mediaType === "video" ? virtualList.getMediaElementForAsset(asset.id) : null);
        if (targetVideoEl) {
          videoPreview.stopPreview(targetVideoEl);
        } else {
          videoPreview.stopPreview();
        }
      }
      var curAudState = audition.getState();
      if (curAudState && (curAudState.assetId || curAudState.isPlaying)) {
        audition.stop();
      }
    }

    var imagePrefRestoreTimer = null;
    var hasActiveImagePrefOverride = false;
    var lastAppliedImagePrefSec = -1;

    function clearImagePrefRestoreTimer() {
      if (imagePrefRestoreTimer) {
        clearTimeout(imagePrefRestoreTimer);
        imagePrefRestoreTimer = null;
      }
    }

    function restoreImageDragPrefNow() {
      clearImagePrefRestoreTimer();
      if (!hasActiveImagePrefOverride) {
        return;
      }
      hasActiveImagePrefOverride = false;
      lastAppliedImagePrefSec = -1;
      bridge.restoreImageDragDuration();
    }

    function scheduleIdleImagePrefRestore(delayMs) {
      clearImagePrefRestoreTimer();
      imagePrefRestoreTimer = setTimeout(function () {
        imagePrefRestoreTimer = null;
        if (!isInternalDragOut && !pendingDropJobs.length) {
          restoreImageDragPrefNow();
        }
      }, delayMs || 1500);
    }

    function prepareImageDragPref(asset) {
      if (!asset || asset.mediaType !== "image" || !bridge.isAvailable()) {
        return;
      }
      var durSec = getConfiguredImageDurationSec();
      if (!(durSec > 0)) {
        return;
      }
      if (hasActiveImagePrefOverride && lastAppliedImagePrefSec === durSec) {
        scheduleIdleImagePrefRestore(1800);
        return;
      }
      hasActiveImagePrefOverride = true;
      lastAppliedImagePrefSec = durSec;
      bridge.prepareImageDragDuration(asset.path, durSec);
      scheduleIdleImagePrefRestore(1800);
    }

    function ensureSliceReady(asset, streamMode) {
      if (!asset || asset.mediaType === "image" || asset.status === "missing") {
        return;
      }
      var fresh = (asset.id && store.getAsset(asset.id)) || asset;
      var mode =
        fresh.mediaType === "mogrt"
          ? "video"
          : fresh.mediaType === "video"
            ? normalizeVideoStreamMode(streamMode || getDefaultVideoImportMode())
            : "audio";
      var hasTrim =
        typeof fresh.inRatio === "number" &&
        typeof fresh.outRatio === "number" &&
        fresh.outRatio > fresh.inRatio;
      if (fresh.mediaType === "audio" && !hasTrim) {
        return;
      }
      if (fresh.mediaType === "video" && !hasTrim && mode === "both") {
        return;
      }
      var inR = hasTrim ? fresh.inRatio : 0;
      var outR = hasTrim ? fresh.outRatio : 1;
      wavSlicer.createSliceFile(fresh, inR, outR, mode).then(function (slicePath) {
        if (!slicePath) {
          return;
        }
        var latest = store.getAsset(fresh.id);
        if (!latest) {
          return;
        }
        if (fresh.mediaType === "audio" && latest.inRatio === inR && latest.outRatio === outR) {
          store.updateAssetMetadata(fresh.id, { trimmedSlicePath: slicePath });
        }
      }).catch(function () {});
    }

    function handleRangeChange(asset, inRatio, outRatio) {
      if (!asset || asset.mediaType === "image" || asset.mediaType === "mogrt") {
        return;
      }
      if (inRatio === null || outRatio === null || outRatio <= inRatio) {
        store.updateAssetMetadata(asset.id, {
          inRatio: null,
          outRatio: null,
          trimmedSlicePath: ""
        });
        stopAssetPreview(asset);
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
        startAssetPreview(updated);
        var trim = getAssetTrimSeconds(updated);
        if (trim.hasTrim) {
          setStatus(
            'Selected ' + Paths.formatDuration(trim.outSeconds - trim.inSeconds) + ' slice on "' + updated.name + '".',
            ""
          );
        }
        ensureSliceReady(
          updated,
          updated.mediaType === "video" ? getDefaultVideoImportMode() : "audio"
        );
      }
    }

    var virtualList = OpenImport.createVirtualList({
      assetLabel: function(a) { return discovery ? discovery.label(a) : ""; },
      viewport: listViewportEl,
      spacer: listSpacerEl,
      layer: listLayerEl,
      videoPreview: videoPreview,
      imagePreview: imagePreview,
      mogrtPreview: mogrtPreview,
      layoutMode: store.getPrefs().layoutMode,
      rowHeight: Config.ui.rowHeightPx,
      imageRowHeight: Config.ui.imageRowHeightPx,
      videoRowHeight: Config.ui.videoRowHeightPx,
      overscan: Config.ui.overscanRows,
      onSelect: function (asset) {
        selectedAssetId = asset.id;
        virtualList.setSelectedId(asset.id);
        if (asset && (asset.mediaType === "video" || asset.mediaType === "audio") &&
            typeof asset.inRatio === "number" && typeof asset.outRatio === "number" && asset.outRatio > asset.inRatio) {
          ensureSliceReady(asset, asset.mediaType === "video" ? getDefaultVideoImportMode() : "audio");
        }
      },
      onHoverStart: function (asset, refs) {
        if (asset) {
          selectedAssetId = asset.id;
          virtualList.setSelectedId(asset.id);
        }
        if (asset && asset.mediaType === "mogrt") {
          stopAssetPreview();
          startMogrtHoverPreview(asset, refs);
          return;
        }
        if (asset && asset.mediaType === "image") {
          stopAssetPreview();
          if (imagePreview) {
            var freshImg = (asset.id && store.getAsset(asset.id)) || asset;
            imagePreview.showLightbox(freshImg, refs && refs.node ? refs.node : null);
          }
          return;
        }
        if (imagePreview) {
          imagePreview.hideLightbox();
        }
        startAssetPreview(asset, refs && refs.videoEl ? refs.videoEl : null);
      },
      onHoverEnd: function (asset, refs) {
        if (imagePreview) {
          imagePreview.hideLightbox();
        }
        stopAssetPreview(asset, refs && refs.videoEl ? refs.videoEl : null);
      },
      onPointerPrep: function (asset, streamMode) {
        if (!asset || asset.status === "missing") {
          return;
        }
        if (asset.mediaType === "image") {
          prepareImageDragPref(asset);
        } else if (asset.mediaType === "audio" || asset.mediaType === "video" || asset.mediaType === "mogrt") {
          ensureSliceReady(asset, asset.mediaType === "mogrt" ? "video" : streamMode);
        }
      },
      onDoubleClick: function (asset, streamMode) {
        selectedAssetId = asset.id;
        virtualList.setSelectedId(asset.id);
        if (imagePreview) {
          imagePreview.hideLightbox();
        }
        stopAssetPreview(asset);
        placeAssetOnTimeline(asset, streamMode);
      },
      onPlaceStream: function (asset, streamMode) {
        selectedAssetId = asset.id;
        virtualList.setSelectedId(asset.id);
        if (imagePreview) {
          imagePreview.hideLightbox();
        }
        stopAssetPreview(asset);
        placeAssetOnTimeline(asset, streamMode);
      },
      getDefaultVideoImportMode: getDefaultVideoImportMode,
      onDragStart: function (e, asset, streamMode) {
        isInternalDragOut = true;
        draggingAssetId = asset ? asset.id : "";
        if (imagePreview) {
          imagePreview.hideLightbox();
        }
        stopAssetPreview(asset);
        var mediaType =
          asset && asset.mediaType === "mogrt"
            ? "mogrt"
            : asset && asset.mediaType === "image"
              ? "image"
              : asset && asset.mediaType === "video"
                ? "video"
                : "audio";
        var effectiveStreamMode =
          mediaType === "video"
            ? normalizeVideoStreamMode(streamMode || getDefaultVideoImportMode())
            : mediaType === "audio"
              ? "audio"
              : "both";
        var dragAsset = (asset && asset.id && store.getAsset(asset.id)) || asset;
        var existingSlicePath = "";
        if (mediaType === "audio" || mediaType === "video" || mediaType === "mogrt") {
          var sliceMode = mediaType === "mogrt" ? "video" : effectiveStreamMode;
          var hasRange =
            mediaType !== "mogrt" &&
            dragAsset &&
            typeof dragAsset.inRatio === "number" &&
            typeof dragAsset.outRatio === "number" &&
            dragAsset.outRatio > dragAsset.inRatio;
          var inR = hasRange ? dragAsset.inRatio : 0;
          var outR = hasRange ? dragAsset.outRatio : 1;
          existingSlicePath =
            wavSlicer.getExistingSlicePath(dragAsset, inR, outR, sliceMode) ||
            (typeof wavSlicer.ensureSliceSync === "function"
              ? wavSlicer.ensureSliceSync(dragAsset, inR, outR, sliceMode)
              : "");
        }
        var dragInfo = bridge.prepareTimelineDrag(e.dataTransfer, dragAsset, effectiveStreamMode, existingSlicePath);
        if (e && e.dataTransfer && asset && asset.id) {
          try {
            e.dataTransfer.effectAllowed = "copyMove";
            if (typeof e.dataTransfer.setData === "function") {
              e.dataTransfer.setData("application/x-openimport-asset-id", asset.id);
              e.dataTransfer.setData("application/x-openimport-media-type", mediaType);
              e.dataTransfer.setData("application/x-openimport-stream-mode", effectiveStreamMode);
            }
          } catch (errInternalDt) {}
        }
        var effGain = mediaType === "image" || mediaType === "mogrt" || effectiveStreamMode === "video" ? 0 : getEffectiveGainDb(asset);
        if (dragInfo && dragInfo.ok) {
          store.updateAssetMetadata(asset.id, { lastUsedAt: Date.now() });
        }
        var dropJob = null;
        if (dragInfo && dragInfo.ok && mediaType === "mogrt" && dragInfo.usedSlice) {
          dropJob = {
            id: ++dropJobSeq,
            type: "mogrt",
            mediaType: "mogrt",
            slicePath: dragInfo.slicePath,
            originalPath: dragInfo.originalPath,
            binPath: getAssetBinPath(asset),
            assetName: asset.name,
            started: false,
            snapshotPromise: null
          };
        } else if (dragInfo && dragInfo.ok && mediaType !== "mogrt") {
          var assetTrim = mediaType === "image" ? { hasTrim: false, inSeconds: null, outSeconds: null } : getAssetTrimSeconds(asset);
          var binPath = getAssetBinPath(asset);
          var imageDurationSec = mediaType === "image" ? getConfiguredImageDurationSec() : 0;
          if (mediaType === "image" && imageDurationSec > 0) {
            clearImagePrefRestoreTimer();
            if (!hasActiveImagePrefOverride) {
              hasActiveImagePrefOverride = true;
              bridge.prepareImageDragDuration(asset.path, imageDurationSec);
            }
          }
          var needsStreamIsolation =
            mediaType === "video" && (effectiveStreamMode === "video" || effectiveStreamMode === "audio");
          if (dragInfo.usedSlice && (assetTrim.hasTrim || needsStreamIsolation)) {
            dropJob = {
              id: ++dropJobSeq,
              type: "trim",
              mediaType: mediaType,
              streamMode: effectiveStreamMode,
              slicePath: dragInfo.slicePath,
              originalPath: dragInfo.originalPath,
              binPath: binPath,
              assetName: asset.name,
              inSeconds: assetTrim.hasTrim ? assetTrim.inSeconds : null,
              outSeconds: assetTrim.hasTrim ? assetTrim.outSeconds : null,
              assetDurationSec: typeof asset.durationSec === "number" && isFinite(asset.durationSec)
                ? asset.durationSec
                : (typeof asset.duration === "number" && isFinite(asset.duration) ? asset.duration : 0),
              gainDb: effGain,
              started: false,
              snapshotPromise: null
            };
          } else if (mediaType === "image" && imageDurationSec > 0) {
            dropJob = {
              id: ++dropJobSeq,
              type: "media",
              mediaType: "image",
              streamMode: "both",
              filePath: asset.path,
              binPath: binPath,
              assetName: asset.name,
              inSeconds: null,
              outSeconds: null,
              gainDb: 0,
              imageDurationSec: imageDurationSec,
              restoreImagePref: true,
              started: false,
              snapshotPromise: null
            };
          } else if (assetTrim.hasTrim || effGain !== 0 || needsStreamIsolation) {
            dropJob = {
              id: ++dropJobSeq,
              type: needsStreamIsolation ? "media" : "gain",
              mediaType: mediaType,
              streamMode: effectiveStreamMode,
              filePath: dragInfo.usedSlice ? dragInfo.slicePath : asset.path,
              binPath: binPath,
              assetName: asset.name,
              inSeconds: assetTrim.hasTrim ? assetTrim.inSeconds : null,
              outSeconds: assetTrim.hasTrim ? assetTrim.outSeconds : null,
              gainDb: effGain,
              started: false,
              snapshotPromise: null
            };
          }
        }
        if (dropJob) {
          dropJob.snapshotPromise = Promise.resolve({ hasBaseline: false, knownClipCounts: null });
          pendingDropJobs.push(dropJob);
        }
      },
      onRangeChange: handleRangeChange,
      onSeekAsset: function (asset, ratio, refs, seekOpts) {
        if (!asset || asset.mediaType === "image" || asset.mediaType === "mogrt") {
          return;
        }
        var freshAsset = (asset.id && store.getAsset(asset.id)) || asset;
        if (freshAsset.mediaType === "video") {
          var videoEl = (refs && refs.videoEl) || virtualList.getMediaElementForAsset(freshAsset.id);
          if (!videoEl) {
            return;
          }
          if (videoPreview) {
            videoPreview.attachVideo(videoEl, freshAsset, { silentCachedUnsupported: true, preload: "auto" });
            if (videoPreview.isUnsupportedAsset(freshAsset)) {
              return;
            }
          }
          audition.seekAssetAtRatio(freshAsset, ratio, videoEl, seekOpts);
          return;
        }
        audition.seekAssetAtRatio(freshAsset, ratio, null, seekOpts);
      },
      onBackButtonZoom: function () {
        if (mouseBackHeld) {
          mouseBackConsumedByZoom = true;
        }
      },
      getDefaultGainDb: function () {
        var p = store.getPrefs();
        return typeof p.defaultGainDb === "number" && isFinite(p.defaultGainDb) ? p.defaultGainDb : 0;
      },
      getWaveformStyle: function () {
        return store.getPrefs().waveformStyle || "bars";
      },
      onEditGain: function (asset) {
        if (!asset || asset.mediaType === "image" || asset.mediaType === "mogrt") {
          return;
        }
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
        if (discovery) discovery.visible(asset);
        if (!asset || asset.status === "missing") {
          return;
        }
        if (asset.mediaType === "mogrt") {
          if (mogrtPreview && typeof mogrtPreview.enqueueThumbnail === "function") {
            mogrtPreview.enqueueThumbnail(asset);
          }
          return;
        }
        if (asset.mediaType === "image") {
          if (imagePreview && typeof imagePreview.enqueueThumbnail === "function") {
            imagePreview.enqueueThumbnail(asset);
          }
          return;
        }
        if (asset.mediaType === "video" && videoPreview && typeof videoPreview.enqueueThumbnail === "function") {
          videoPreview.enqueueThumbnail(asset);
        }
        audition.enqueueWaveform(asset);
      },
      onScrollStateChange: function (scrolling) {
        if (scrolling && imagePreview) {
          imagePreview.hideLightbox();
        }
        audition.setBackgroundPaused("scroll", scrolling);
        if (videoPreview && typeof videoPreview.setBackgroundPaused === "function") {
          videoPreview.setBackgroundPaused("scroll", scrolling);
        }
        if (imagePreview && typeof imagePreview.setBackgroundPaused === "function") {
          imagePreview.setBackgroundPaused("scroll", scrolling);
        }
        if (mogrtPreview && typeof mogrtPreview.setBackgroundPaused === "function") {
          mogrtPreview.setBackgroundPaused("scroll", scrolling);
        }
      },
      onPreviewBusyChange: function (busy) {
        audition.setBackgroundPaused("hover", busy);
        if (videoPreview && typeof videoPreview.setBackgroundPaused === "function") {
          videoPreview.setBackgroundPaused("hover", busy);
        }
        if (imagePreview && typeof imagePreview.setBackgroundPaused === "function") {
          imagePreview.setBackgroundPaused("hover", busy);
        }
        if (mogrtPreview && typeof mogrtPreview.setBackgroundPaused === "function") {
          mogrtPreview.setBackgroundPaused("hover", busy);
        }
      },
      getActiveMediaElement: function () {
        return audition && typeof audition.getActiveElement === "function" ? audition.getActiveElement() : null;
      },
      onEmptyDoubleClick: function () {
        promptImportFiles();
      },
      onRemoveItem: function (asset) {
        if (!asset) {
          return;
        }
        requestDeleteAsset(asset);
      },
      onRenameAsset: function (asset, nextName) {
        if (!asset || !nextName) {
          return;
        }
        var res = store.renameAsset(asset.id, nextName);
        if (!res || !res.ok) {
          if (res && res.error) {
            setStatus(res.error, "error");
          }
          return;
        }
        if (res.unchanged) {
          return;
        }
        setStatus(
          res.diskRenamed
            ? 'Renamed clip & PC file to "' + res.asset.fileName + '".'
            : 'Renamed "' + asset.name + '" to "' + res.asset.name + '".',
          "success"
        );
      }
    });

    function updateLayoutButtons() {
      var mode = store.getPrefs().layoutMode === "waves" ? "waves" : "list";
      var isWaves = mode === "waves";
      if (layoutListBtn) {
        layoutListBtn.classList.toggle("is-active", !isWaves);
        layoutListBtn.setAttribute("aria-pressed", !isWaves ? "true" : "false");
      }
      if (layoutWavesBtn) {
        layoutWavesBtn.classList.toggle("is-active", isWaves);
        layoutWavesBtn.setAttribute("aria-pressed", isWaves ? "true" : "false");
      }
      virtualList.setLayoutMode(mode);
    }

    function syncToolbarFeatureUi() {
      var p = store.getPrefs();
      var showMediaBar = Boolean(p.showMediaFilterBar);
      if (mediaFilterGroupEl) {
        mediaFilterGroupEl.hidden = !showMediaBar;
      }
      if (!showMediaBar && activeMediaType !== "all") {
        activeMediaType = "all";
      }

      var showTags = Boolean(p.showTagsFeature);
      if (catToggleBtn) {
        catToggleBtn.hidden = !showTags;
      }
      if (!showTags) {
        if (activeCategory !== "all") {
          activeCategory = "all";
        }
        setCategoryDrawerOpen(false, false);
      }

      var showFav = p.showFavoritesFeature !== false;
      if (!showFav && favoritesOnly) {
        favoritesOnly = false;
      }
      if (favFilterBtn) {
        favFilterBtn.hidden = !showFav;
        favFilterBtn.classList.toggle("is-active", showFav && favoritesOnly);
        favFilterBtn.setAttribute("aria-pressed", showFav && favoritesOnly ? "true" : "false");
      }
      updateMediaFilterButtons();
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
      if (tabStripEl) revealActiveTab();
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
          uiRadius: cur.uiRadius || "rounded",
          liquidGlass: cur.liquidGlass !== false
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

    function normalizeCepDialogPath(rawPath) {
      var s = String(rawPath || "").trim();
      if (/^file:\/\//i.test(s)) {
        try {
          s = decodeURI(s);
        } catch (eDec) {}
        s = s.replace(/^file:\/\/\/(?=[A-Za-z]:)/i, "").replace(/^file:\/\/localhost\//i, "").replace(/^file:\/\//i, "");
      }
      return Paths.toOsNativePath(s);
    }

    function exportBackupFile() {
      var payload = store.exportBackup();
      var json = JSON.stringify(payload, null, 2);
      var fsMod = Env.getNodeModule("fs");
      var cepFs = global.cep && global.cep.fs ? global.cep.fs : null;
      var hasCep = Boolean((bridge && typeof bridge.isAvailable === "function" && bridge.isAvailable()) || (cepFs && typeof cepFs.showSaveDialogEx === "function"));

      if (!hasCep) {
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
        setStatus("Exported backup (" + payload.assets.length + " items).", "success");
        return;
      }

      bridge.openSaveBackupDialog("openImport-backup.json").then(function (dlg) {
        if (!dlg || dlg.cancelled || !dlg.path) {
          return;
        }
        var targetPath = normalizeCepDialogPath(dlg.path);
        if (targetPath && !/\.json$/i.test(targetPath)) {
          targetPath += ".json";
        }
        try {
          if (fsMod && typeof fsMod.writeFileSync === "function") {
            fsMod.writeFileSync(targetPath, json, "utf8");
            setStatus("Exported backup (" + payload.assets.length + " items).", "success");
            return;
          }
          if (cepFs && typeof cepFs.writeFile === "function") {
            var wr = cepFs.writeFile(targetPath, json);
            if (!wr || wr.err === 0) {
              setStatus("Exported backup (" + payload.assets.length + " items).", "success");
              return;
            }
          }
          setStatus("Failed to save backup file.", "error");
        } catch (eWr) {
          setStatus("Failed to save backup file.", "error");
        }
      });
    }

    function handleBackupJsonText(text) {
      try {
        var cleaned = String(text || "").replace(/^\uFEFF/, "").trim();
        if (!cleaned) {
          setStatus("Backup file is empty.", "error");
          return;
        }
        var parsed = JSON.parse(cleaned);
        var res = store.importBackup(parsed);
        if (res && res.ok) {
          sourcesDialog.render();
          updateFilterControls();
          refreshLibraryView();
          setStatus("Restored backup (" + res.restoredAssets + " items).", "success");
        } else {
          setStatus((res && res.error) || "Invalid backup JSON file.", "error");
        }
      } catch (eParse) {
        setStatus("Could not parse backup JSON file.", "error");
      }
    }

    function importBackupFile() {
      var fsMod = Env.getNodeModule("fs");
      var cepFs = global.cep && global.cep.fs ? global.cep.fs : null;
      var hasCep = Boolean((bridge && typeof bridge.isAvailable === "function" && bridge.isAvailable()) || (cepFs && typeof cepFs.showOpenDialogEx === "function"));

      if (!hasCep) {
        if (fallbackBackupInput) {
          fallbackBackupInput.value = "";
          fallbackBackupInput.click();
        }
        return;
      }

      bridge.openImportBackupDialog().then(function (dlg) {
        if (!dlg || dlg.cancelled || !dlg.path) {
          return;
        }
        var targetPath = normalizeCepDialogPath(dlg.path);
        try {
          if (fsMod && typeof fsMod.readFileSync === "function") {
            var content = fsMod.readFileSync(targetPath, "utf8");
            handleBackupJsonText(content);
            return;
          }
          if (cepFs && typeof cepFs.readFile === "function") {
            var rd = cepFs.readFile(targetPath);
            if (rd && rd.err === 0 && typeof rd.data === "string") {
              handleBackupJsonText(rd.data);
              return;
            }
          }
          setStatus("Could not read selected backup file.", "error");
        } catch (eRd) {
          setStatus("Could not read selected backup file.", "error");
        }
      });
    }

    function updateFilterControls() {
      var currentSort = store.getPrefs().sortBy === "name-desc" ? "name-desc" : "name-asc";
      sortSelect.setValue(currentSort, true);

    }

    var lastFilterSignature = "";

    function syncSearchClearBtn() {
      if (clearSearchBtn && searchInput) {
        clearSearchBtn.hidden = !searchInput.value;
      }
    }

    function getCurrentRoute() {
      if (!navHistory.length) {
        navHistory = [{ mode: "home", binId: null }];
        navIndex = 0;
      }
      if (navIndex < 0) {
        navIndex = 0;
      } else if (navIndex >= navHistory.length) {
        navIndex = navHistory.length - 1;
      }
      var cur = navHistory[navIndex] || { mode: "home", binId: null };
      if (cur.mode === "bin") {
        if (!cur.binId || !store.getBin(cur.binId)) {
          cur = { mode: "home", binId: null };
          navHistory[navIndex] = cur;
        }
      } else if (cur.mode !== "all") {
        cur = { mode: "home", binId: null };
      }
      return cur;
    }

    function isFilteringActive() {
      var curSearch = searchInput ? searchInput.value.trim() : "";
      return Boolean(currentFilter() || curSearch || activeCategory !== "all" || activeMediaType !== "all" || favoritesOnly);
    }

    function canNavigateBack() {
      for (var i = navIndex - 1; i >= 0; i--) {
        var entry = navHistory[i];
        if (entry && (entry.mode !== "bin" || store.getBin(entry.binId))) {
          return true;
        }
      }
      return false;
    }

    function canNavigateForward() {
      for (var i = navIndex + 1; i < navHistory.length; i++) {
        var entry = navHistory[i];
        if (entry && (entry.mode !== "bin" || store.getBin(entry.binId))) {
          return true;
        }
      }
      return false;
    }

    function updateMediaFilterButtons() {
      if (!mediaFilterGroupEl) {
        return;
      }
      var btns = mediaFilterGroupEl.querySelectorAll("[data-media-filter]");
      for (var i = 0; i < btns.length; i++) {
        var isAct = btns[i].getAttribute("data-media-filter") === activeMediaType;
        btns[i].classList.toggle("is-active", isAct);
        btns[i].setAttribute("aria-pressed", isAct ? "true" : "false");
      }
    }

    function updateHorizontalScrollFade(el) {
      if (!el) {
        return;
      }
      el.classList.add("hscroll-fade");
      var maxScroll = el.scrollWidth - el.clientWidth;
      var hasLeft = el.scrollLeft > 2;
      var hasRight = maxScroll > 2 && el.scrollLeft < maxScroll - 2;
      el.classList.toggle("is-scroll-left", hasLeft);
      el.classList.toggle("is-scroll-right", hasRight);
    }

    function bindHorizontalScrollFade(el) {
      if (!el || el.dataset.hscrollBound === "1") {
        return;
      }
      el.dataset.hscrollBound = "1";
      el.classList.add("hscroll-fade");
      el.addEventListener(
        "scroll",
        function () {
          updateHorizontalScrollFade(el);
        },
        { passive: true }
      );
      window.addEventListener("resize", function () {
        updateHorizontalScrollFade(el);
      });
    }

    bindHorizontalScrollFade(breadcrumbEl);
    bindHorizontalScrollFade(catChipsEl);

    function renderBreadcrumb(route) {
      if (!breadcrumbEl) {
        return;
      }
      breadcrumbEl.textContent = "";
      var filtering = isFilteringActive();

      function appendSep() {
        var sep = document.createElement("span");
        sep.className = "breadcrumb-sep";
        sep.setAttribute("aria-hidden", "true");
        sep.textContent = "›";
        breadcrumbEl.appendChild(sep);
      }

      function appendHomeLink() {
        var homeBtn = document.createElement("button");
        homeBtn.type = "button";
        homeBtn.className = "breadcrumb-btn";
        homeBtn.setAttribute("data-route", "home");
        homeBtn.textContent = "Home";
        homeBtn.addEventListener("mousedown", function (e) {
          if (e.button === 1) {
            e.preventDefault();
          }
        });
        homeBtn.addEventListener("auxclick", function (e) {
          if (e.button === 1) {
            e.preventDefault();
            openNewTab({ mode: "home", binId: null });
          }
        });
        homeBtn.addEventListener("click", function (e) {
          if (e.ctrlKey || e.metaKey) {
            openNewTab({ mode: "home", binId: null });
            return;
          }
          if (route.mode === "home" && filtering) {
            clearAllFiltersAndSearch();
          } else {
            navigateTo("home", null);
          }
        });
        breadcrumbEl.appendChild(homeBtn);
      }

      if (route.mode === "home") {
        if (filtering) {
          appendHomeLink();
          appendSep();
          var searchCurrent = document.createElement("span");
          searchCurrent.className = "breadcrumb-current";
          searchCurrent.setAttribute("aria-current", "page");
          searchCurrent.textContent = searchInput && searchInput.value.trim() ? "Search" : "Filtered";
          breadcrumbEl.appendChild(searchCurrent);
        } else {
          var homeCurrent = document.createElement("span");
          homeCurrent.className = "breadcrumb-current";
          homeCurrent.setAttribute("aria-current", "page");
          homeCurrent.textContent = "Home";
          breadcrumbEl.appendChild(homeCurrent);
        }
      } else if (route.mode === "all") {
        appendHomeLink();
        appendSep();
        var allCurrent = document.createElement("span");
        allCurrent.className = "breadcrumb-current";
        allCurrent.setAttribute("aria-current", "page");
        allCurrent.textContent = "All Media";
        breadcrumbEl.appendChild(allCurrent);
      } else if (route.mode === "bin") {
        appendHomeLink();
        var ancestors = store.getBinAncestors(route.binId);
        for (var i = 0; i < ancestors.length; i++) {
          appendSep();
          var node = ancestors[i];
          if (i < ancestors.length - 1) {
            (function (targetBin) {
              var btn = document.createElement("button");
              btn.type = "button";
              btn.className = "breadcrumb-btn";
              btn.setAttribute("data-bin-id", targetBin.id);
              btn.textContent = targetBin.name;
              btn.title = targetBin.name + " (Middle-click or Ctrl+click for new tab)";
              btn.addEventListener("mousedown", function (e) {
                if (e.button === 1) {
                  e.preventDefault();
                }
              });
              btn.addEventListener("auxclick", function (e) {
                if (e.button === 1) {
                  e.preventDefault();
                  openNewTab({ mode: "bin", binId: targetBin.id });
                }
              });
              btn.addEventListener("click", function (e) {
                if (e.ctrlKey || e.metaKey) {
                  openNewTab({ mode: "bin", binId: targetBin.id });
                  return;
                }
                navigateTo("bin", targetBin.id);
              });
              breadcrumbEl.appendChild(btn);
            })(node);
          } else {
            var curEl = document.createElement("span");
            curEl.className = "breadcrumb-current";
            curEl.setAttribute("aria-current", "page");
            curEl.textContent = node.name;
            curEl.title = node.name;
            breadcrumbEl.appendChild(curEl);
          }
        }
      }
      breadcrumbEl.scrollLeft = breadcrumbEl.scrollWidth;
      updateHorizontalScrollFade(breadcrumbEl);
    }

    function updateNavControls(statsObj) {
      var route = getCurrentRoute();
      var stats = statsObj || store.getLibraryStats();
      if (navBackBtn) {
        navBackBtn.disabled = !canNavigateBack();
      }
      if (navForwardBtn) {
        navForwardBtn.disabled = !canNavigateForward();
      }
      if (navUpBtn) {
        navUpBtn.disabled = route.mode === "home";
      }
      if (allMediaBtn) {
        var isAllMode = route.mode === "all";
        allMediaBtn.textContent = "All (" + stats.uniqueCount + ")";
        allMediaBtn.classList.toggle("is-active", isAllMode);
        allMediaBtn.setAttribute("aria-pressed", isAllMode ? "true" : "false");
      }
      updateMediaFilterButtons();
      renderBreadcrumb(route);
    }

    function navigateTo(nextMode, nextBinId, opts) {
      var o = opts || {};
      var mode = nextMode === "bin" || nextMode === "all" ? nextMode : "home";
      var binId = mode === "bin" && nextBinId ? String(nextBinId) : null;
      if (mode === "bin" && (!binId || !store.getBin(binId))) {
        return;
      }
      if (o.clearSearch && getActiveTab()) getActiveTab().discovery = null;
      if (o.clearSearch && searchInput) {
        if (searchRefreshTimer) {
          clearTimeout(searchRefreshTimer);
          searchRefreshTimer = null;
        }
        searchInput.value = "";
      }
      var cur = getCurrentRoute();
      if (cur.mode === mode && cur.binId === binId) {
        updateFilterControls();
        refreshLibraryView();
        return;
      }
      navHistory = navHistory.slice(0, navIndex + 1);
      navHistory.push({ mode: mode, binId: binId });
      navIndex = navHistory.length - 1;
      if (imagePreview) {
        imagePreview.hideLightbox();
      }
      stopAssetPreview();
      if (listViewportEl) {
        listViewportEl.scrollTop = 0;
      }
      updateFilterControls();
      refreshLibraryView();
    }

    function navigateBack() {
      for (var i = navIndex - 1; i >= 0; i--) {
        var entry = navHistory[i];
        if (entry && (entry.mode !== "bin" || store.getBin(entry.binId))) {
          navIndex = i;
          if (imagePreview) {
            imagePreview.hideLightbox();
          }
          stopAssetPreview();
          if (listViewportEl) {
            listViewportEl.scrollTop = 0;
          }
          updateFilterControls();
          refreshLibraryView();
          return true;
        }
      }
      return false;
    }

    function navigateForward() {
      for (var i = navIndex + 1; i < navHistory.length; i++) {
        var entry = navHistory[i];
        if (entry && (entry.mode !== "bin" || store.getBin(entry.binId))) {
          navIndex = i;
          if (imagePreview) {
            imagePreview.hideLightbox();
          }
          stopAssetPreview();
          if (listViewportEl) {
            listViewportEl.scrollTop = 0;
          }
          updateFilterControls();
          refreshLibraryView();
          return true;
        }
      }
      return false;
    }

    function navigateUp() {
      var cur = getCurrentRoute();
      if (cur.mode === "home") {
        return false;
      }
      if (cur.mode === "all") {
        navigateTo("home", null);
        return true;
      }
      var curBin = cur.binId ? store.getBin(cur.binId) : null;
      if (curBin && curBin.parentId && store.getBin(curBin.parentId)) {
        navigateTo("bin", curBin.parentId);
      } else {
        navigateTo("home", null);
      }
      return true;
    }

    function binNameMatchesSearch(bin, rawQuery) {
      var q = String(rawQuery || "").trim().toLowerCase();
      if (!q || !bin || !bin.name) {
        return false;
      }
      var nameNorm = String(bin.name).toLowerCase().replace(/[_\-.\/\\]+/g, " ");
      var nameRaw = String(bin.name).toLowerCase();
      var tokens = q.split(/\s+/).filter(Boolean);
      for (var i = 0; i < tokens.length; i++) {
        var tok = tokens[i];
        if (nameRaw.indexOf(tok) === -1 && nameNorm.indexOf(tok) === -1) {
          return false;
        }
      }
      return true;
    }

    function getMatchingBinsForScope(rootBinId, rawQuery) {
      var q = String(rawQuery || "").trim();
      if (!q) {
        return [];
      }
      var candidates = store.getAllBins();
      var matches = [];
      for (var i = 0; i < candidates.length; i++) {
        var b = candidates[i];
        if (rootBinId) {
          if (b.id === rootBinId) {
            continue;
          }
          var ancestors = store.getBinAncestors(b.id);
          var insideRoot = false;
          for (var a = 0; a < ancestors.length; a++) {
            if (ancestors[a].id === rootBinId) {
              insideRoot = true;
              break;
            }
          }
          if (!insideRoot) {
            continue;
          }
        }
        if (binNameMatchesSearch(b, q)) {
          matches.push(b);
        }
      }
      return matches;
    }

    function clearAllFiltersAndSearch() {
      if (getActiveTab()) getActiveTab().discovery = null;
      if (searchRefreshTimer) {
        clearTimeout(searchRefreshTimer);
        searchRefreshTimer = null;
      }
      if (searchInput) {
        searchInput.value = "";
      }
      activeCategory = "all";
      activeMediaType = "all";
      favoritesOnly = false;
      syncToolbarFeatureUi();
      refreshLibraryView();
    }

    // Folder Name (Create / Rename) Dialog & Confirm Delete Dialog
    var folderDialogEl = document.getElementById("folder-name-dialog");
    var folderDialogTitleEl = document.getElementById("folder-dialog-title");
    var folderNameInputEl = document.getElementById("folder-name-input");
    var folderSwatchesEl = document.getElementById("folder-color-swatches");
    var folderSaveBtn = document.getElementById("btn-folder-save");
    var folderCancelBtn = document.getElementById("btn-folder-cancel");
    var folderCloseBtn = document.getElementById("btn-close-folder-dialog");
    var folderDialogState = null;

    var confirmDeleteDialogEl = document.getElementById("confirm-delete-dialog");
    var confirmDeleteTitleEl = document.getElementById("confirm-delete-title");
    var confirmDeleteMessageEl = document.getElementById("confirm-delete-message");
    var confirmDeleteWarningEl = document.getElementById("confirm-delete-warning");
    var confirmDeleteOkBtn = document.getElementById("btn-confirm-delete-ok");
    var confirmDeleteCancelBtn = document.getElementById("btn-confirm-delete-cancel");
    var confirmDeleteCloseBtn = document.getElementById("btn-close-confirm-delete");
    var pendingDeleteConfirmFn = null;

    function buildFolderColorSwatches(activeColor) {
      if (!folderSwatchesEl) {
        return;
      }
      var normalized = activeColor ? String(activeColor).trim().toLowerCase() : "";
      folderSwatchesEl.textContent = "";

      function addSwatch(hex, label) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className =
          "folder-color-swatch" +
          (!hex ? " is-default" : "") +
          (normalized === hex ? " is-active" : "");
        btn.setAttribute("data-color", hex);
        btn.setAttribute("aria-label", label);
        btn.title = label;
        if (hex) {
          btn.style.backgroundColor = hex;
        }
        btn.addEventListener("click", function () {
          if (folderDialogState) {
            folderDialogState.color = hex;
          }
          var allBtns = folderSwatchesEl.querySelectorAll(".folder-color-swatch");
          for (var i = 0; i < allBtns.length; i++) {
            allBtns[i].classList.toggle("is-active", allBtns[i].getAttribute("data-color") === hex);
          }
        });
        folderSwatchesEl.appendChild(btn);
      }

      addSwatch("", "Default accent");
      var presets = OpenImport.Theme && Array.isArray(OpenImport.Theme.PRESETS) ? OpenImport.Theme.PRESETS : [];
      for (var i = 0; i < presets.length; i++) {
        addSwatch(presets[i].hex.toLowerCase(), presets[i].name);
      }
    }

    function closeFolderDialog() {
      folderDialogState = null;
      if (folderDialogEl && folderDialogEl.open) {
        if (typeof folderDialogEl.close === "function") {
          folderDialogEl.close();
        } else {
          folderDialogEl.removeAttribute("open");
        }
      }
    }

    function openFolderDialog(opts) {
      if (!folderDialogEl || !folderNameInputEl) {
        return;
      }
      if (imagePreview) {
        imagePreview.hideLightbox();
      }
      stopAssetPreview();
      var o = opts || {};
      var isRename = o.mode === "rename" && o.bin;
      var parentId = isRename ? o.bin.parentId || null : o.parentId || null;
      folderDialogState = {
        mode: isRename ? "rename" : "create",
        parentId: parentId,
        binId: isRename ? o.bin.id : null,
        color: isRename && o.bin.color ? o.bin.color.toLowerCase() : ""
      };
      if (folderDialogTitleEl) {
        folderDialogTitleEl.textContent = isRename
          ? (parentId ? "Rename Folder" : "Rename Bin")
          : (parentId ? "New Folder" : "New Bin");
      }
      if (folderSaveBtn) {
        folderSaveBtn.textContent = isRename ? "Save" : (parentId ? "Create Folder" : "Create Bin");
      }
      folderNameInputEl.value = isRename ? o.bin.name : "";
      if (folderSaveBtn) {
        folderSaveBtn.disabled = !folderNameInputEl.value.trim();
      }
      buildFolderColorSwatches(folderDialogState.color);
      if (!folderDialogEl.open) {
        if (typeof folderDialogEl.showModal === "function") {
          folderDialogEl.showModal();
        } else {
          folderDialogEl.setAttribute("open", "open");
        }
      }
      folderNameInputEl.focus();
      folderNameInputEl.select();
    }

    function commitFolderDialog() {
      if (!folderDialogState || !folderNameInputEl) {
        closeFolderDialog();
        return;
      }
      var name = folderNameInputEl.value.trim();
      if (!name) {
        folderNameInputEl.focus();
        return;
      }
      var state = folderDialogState;
      closeFolderDialog();
      if (state.mode === "rename" && state.binId) {
        var renamed = store.renameBin(state.binId, name);
        store.setBinColor(state.binId, state.color || "");
        if (renamed) {
          setStatus('Renamed to "' + renamed.name + '".', "success");
        }
      } else {
        var created = store.createBin({
          name: name,
          parentId: state.parentId,
          isVirtual: true,
          color: state.color || ""
        });
        if (created) {
          setStatus('Created "' + created.name + '".', "success");
        }
      }
    }

    if (folderNameInputEl) {
      folderNameInputEl.addEventListener("input", function () {
        if (folderSaveBtn) {
          folderSaveBtn.disabled = !folderNameInputEl.value.trim();
        }
      });
      folderNameInputEl.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          commitFolderDialog();
        }
      });
    }
    if (folderSaveBtn) {
      folderSaveBtn.addEventListener("click", commitFolderDialog);
    }
    if (folderCancelBtn) {
      folderCancelBtn.addEventListener("click", closeFolderDialog);
    }
    if (folderCloseBtn) {
      folderCloseBtn.addEventListener("click", closeFolderDialog);
    }
    if (folderDialogEl) {
      folderDialogEl.addEventListener("close", function () {
        folderDialogState = null;
      });
      folderDialogEl.addEventListener("click", function (e) {
        if (e.target === folderDialogEl) {
          closeFolderDialog();
        }
      });
    }

    function closeConfirmDeleteDialog() {
      pendingDeleteConfirmFn = null;
      if (confirmDeleteDialogEl && confirmDeleteDialogEl.open) {
        if (typeof confirmDeleteDialogEl.close === "function") {
          confirmDeleteDialogEl.close();
        } else {
          confirmDeleteDialogEl.removeAttribute("open");
        }
      }
    }

    function openConfirmDeleteDialog(opts) {
      if (imagePreview) {
        imagePreview.hideLightbox();
      }
      if (!confirmDeleteDialogEl) {
        if (typeof opts.onConfirm === "function") {
          opts.onConfirm();
        }
        return;
      }
      stopAssetPreview();
      var o = opts || {};
      pendingDeleteConfirmFn = typeof o.onConfirm === "function" ? o.onConfirm : null;
      if (confirmDeleteTitleEl) {
        confirmDeleteTitleEl.textContent = o.title || "Confirm Delete";
      }
      if (confirmDeleteMessageEl) {
        confirmDeleteMessageEl.textContent = o.message || "";
      }
      if (confirmDeleteWarningEl) {
        if (o.warning) {
          confirmDeleteWarningEl.textContent = o.warning;
          confirmDeleteWarningEl.hidden = false;
        } else {
          confirmDeleteWarningEl.textContent = "";
          confirmDeleteWarningEl.hidden = true;
        }
      }
      if (confirmDeleteOkBtn) {
        confirmDeleteOkBtn.textContent = o.confirmLabel || "Delete";
      }
      if (!confirmDeleteDialogEl.open) {
        if (typeof confirmDeleteDialogEl.showModal === "function") {
          confirmDeleteDialogEl.showModal();
        } else {
          confirmDeleteDialogEl.setAttribute("open", "open");
        }
      }
      if (confirmDeleteCancelBtn) {
        confirmDeleteCancelBtn.focus();
      }
    }

    if (confirmDeleteOkBtn) {
      confirmDeleteOkBtn.addEventListener("click", function () {
        var fn = pendingDeleteConfirmFn;
        closeConfirmDeleteDialog();
        if (fn) {
          fn();
        }
      });
    }
    if (confirmDeleteCancelBtn) {
      confirmDeleteCancelBtn.addEventListener("click", closeConfirmDeleteDialog);
    }
    if (confirmDeleteCloseBtn) {
      confirmDeleteCloseBtn.addEventListener("click", closeConfirmDeleteDialog);
    }
    if (confirmDeleteDialogEl) {
      confirmDeleteDialogEl.addEventListener("close", function () {
        pendingDeleteConfirmFn = null;
      });
      confirmDeleteDialogEl.addEventListener("click", function (e) {
        if (e.target === confirmDeleteDialogEl) {
          closeConfirmDeleteDialog();
        }
      });
    }

    function collectBinDiskTargets(bin) {
      var targets = [];
      if (!bin) {
        return targets;
      }
      var queue = [bin];
      var seenBins = Object.create(null);
      while (queue.length) {
        var cur = queue.shift();
        if (!cur || seenBins[cur.id]) {
          continue;
        }
        seenBins[cur.id] = true;
        if (!cur.isVirtual && cur.rootPath) {
          targets.push(cur.rootPath);
        }
        var children = store.getChildBins(cur.id);
        for (var c = 0; c < children.length; c++) {
          queue.push(children[c]);
        }
      }
      var subtreeAssets = store.queryAssetsWithStats({
        binId: bin.id,
        includeSubfolders: true,
        hideDuplicates: false
      }).items;
      for (var i = 0; i < subtreeAssets.length; i++) {
        var p = subtreeAssets[i].path;
        if (p && !/^browser:\/\//i.test(p)) {
          targets.push(p);
        }
      }
      return targets;
    }

    function finalizeBinRemovalFromStore(bin, statusText, statusKind) {
      var route = getCurrentRoute();
      var fallbackParentId = null;
      var navigatingOut = false;
      if (route.mode === "bin" && route.binId) {
        var ancestors = store.getBinAncestors(route.binId);
        for (var i = 0; i < ancestors.length; i++) {
          if (ancestors[i].id === bin.id) {
            navigatingOut = true;
            break;
          }
        }
        if (navigatingOut) {
          fallbackParentId = bin.parentId && store.getBin(bin.parentId) ? bin.parentId : null;
        }
      }
      stopAssetPreview();
      store.deleteBin(bin.id);
      if (navigatingOut) {
        navigateTo(fallbackParentId ? "bin" : "home", fallbackParentId);
      }
      if (statusText) {
        setStatus(statusText, statusKind || "");
      }
    }

    function requestDeleteBin(bin) {
      if (!bin) {
        return;
      }
      var prefs = store.getPrefs();
      var deleteDisk = Boolean(prefs.deleteFromDisk);
      if (!deleteDisk) {
        finalizeBinRemovalFromStore(bin, 'Removed "' + bin.name + '" from openImport (files kept on PC).', "");
        return;
      }

      var stats = store.getBinStats(bin.id);
      var countParts = [];
      if (stats && stats.subfolderCount > 0) {
        countParts.push(stats.subfolderCount + (stats.subfolderCount === 1 ? " subfolder" : " subfolders"));
      }
      if (stats && stats.totalCount > 0) {
        countParts.push(stats.totalCount + (stats.totalCount === 1 ? " item" : " items"));
      }
      var countSummary = countParts.length ? " (" + countParts.join(", ") + ")" : "";
      var diskTargets = collectBinDiskTargets(bin);

      openConfirmDeleteDialog({
        title: "Delete from openImport & PC?",
        message: 'Delete "' + bin.name + '"' + countSummary + "?",
        warning: diskTargets.length
          ? "This will also move the folder/file(s) on your PC to the Recycle Bin / Trash."
          : "Delete from PC is enabled (this virtual folder has no disk paths).",
        confirmLabel: diskTargets.length ? "Move to Recycle Bin" : "Delete",
        onConfirm: function () {
          if (!diskTargets.length) {
            finalizeBinRemovalFromStore(bin, 'Deleted "' + bin.name + '".', "");
            return;
          }
          var hasNodeFs = Boolean(Env.getNodeModule("fs"));
          if (!hasNodeFs) {
            finalizeBinRemovalFromStore(
              bin,
              'Removed "' + bin.name + '" from library (PC disk deletion runs inside Premiere Pro CEP).',
              ""
            );
            return;
          }
          manualProvider.deletePathsFromDisk(diskTargets, { confirmed: true }).then(function (res) {
            if (res && res.ok) {
              finalizeBinRemovalFromStore(
                bin,
                'Moved "' + bin.name + '" to Recycle Bin / Trash.',
                "success"
              );
            } else {
              setStatus((res && res.error) || 'Could not move "' + bin.name + '" to Recycle Bin.', "error");
            }
          });
        }
      });
    }

    function finalizeAssetRemovalFromStore(asset, statusText, statusKind) {
      if (store.removeAsset(asset.id)) {
        if (selectedAssetId === asset.id) {
          selectedAssetId = null;
        }
        stopAssetPreview(asset);
        if (statusText) {
          setStatus(statusText, statusKind || "");
        }
      }
    }

    function requestDeleteAsset(asset) {
      if (!asset) {
        return;
      }
      var prefs = store.getPrefs();
      var deleteDisk = Boolean(prefs.deleteFromDisk);
      if (!deleteDisk) {
        finalizeAssetRemovalFromStore(
          asset,
          'Removed "' + asset.name + '" from list (original file kept on disk).',
          ""
        );
        return;
      }

      var hasDiskPath = Boolean(asset.path && !/^browser:\/\//i.test(asset.path));
      openConfirmDeleteDialog({
        title: "Delete from openImport & PC?",
        message: 'Delete "' + asset.name + '"?',
        warning: hasDiskPath
          ? "This will also move the file on your PC to the Recycle Bin / Trash."
          : "This item has no local disk path.",
        confirmLabel: hasDiskPath ? "Move to Recycle Bin" : "Delete",
        onConfirm: function () {
          if (!hasDiskPath || !Env.getNodeModule("fs")) {
            finalizeAssetRemovalFromStore(
              asset,
              hasDiskPath
                ? 'Removed "' + asset.name + '" from library (PC disk deletion runs inside Premiere Pro CEP).'
                : 'Removed "' + asset.name + '".',
              ""
            );
            return;
          }
          manualProvider.deletePathsFromDisk([asset.path], { confirmed: true }).then(function (res) {
            if (res && res.ok) {
              finalizeAssetRemovalFromStore(
                asset,
                'Moved "' + asset.name + '" to Recycle Bin / Trash.',
                "success"
              );
            } else {
              setStatus((res && res.error) || 'Could not move "' + asset.name + '" to Recycle Bin.', "error");
            }
          });
        }
      });
    }

    function handleDropFilesOnBin(bin, dataTransfer) {
      if (!bin || !dataTransfer) {
        return;
      }
      resetDropOverlay();
      setImportLoading(true, "Importing media...", 'Adding dropped items to "' + bin.name + '"...');
      manualProvider.handleDataTransferDrop(dataTransfer, { targetBinId: bin.id }).then(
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

    function handleMoveAssetToBin(bin, assetId) {
      isInternalDragOut = false;
      draggingAssetId = "";
      pendingDropJobs = [];
      if (!bin || !assetId) {
        return;
      }
      var moved = store.moveAssetToBin(assetId, bin.id);
      if (moved) {
        setStatus('Moved "' + moved.name + '" to "' + bin.name + '".', "success");
      }
    }

    var binGridSharedCallbacks = {
      store: store,
      getDraggingAssetId: function () {
        return draggingAssetId;
      },
      onOpenBin: function (bin, ev) {
        if (!bin) {
          return;
        }
        if (ev && (ev.button === 1 || ev.ctrlKey || ev.metaKey)) {
          openNewTab({ mode: "bin", binId: bin.id });
          return;
        }
        var curRoute = getCurrentRoute();
        var fromHomeSearch = curRoute.mode === "home" && Boolean(searchInput && searchInput.value.trim());
        navigateTo("bin", bin.id, { clearSearch: fromHomeSearch });
      },
      onRenameBin: function (bin) {
        openFolderDialog({ mode: "rename", bin: bin });
      },
      onDeleteBin: function (bin) {
        requestDeleteBin(bin);
      },
      onDropFilesToBin: handleDropFilesOnBin,
      onMoveAssetToBin: handleMoveAssetToBin,
      onBinDragStateChange: function (active) {
        isHoveringBinDropTarget = Boolean(active);
        if (dropOverlayEl && active) {
          dropOverlayEl.hidden = true;
        }
      }
    };

    var homeBinGrid = OpenImport.createBinGrid(
      Object.assign({ container: binHomeGridEl, compact: false }, binGridSharedCallbacks)
    );
    var subBinGrid = OpenImport.createBinGrid(
      Object.assign({ container: subbinsGridEl, compact: true }, binGridSharedCallbacks)
    );

    var lastAnimatedRouteKey = "";

    function saveActiveTabSnapshot() {
      var tab = getActiveTab();
      if (!tab) {
        return;
      }
      tab.navHistory = navHistory.slice();
      tab.navIndex = navIndex;
      tab.searchQuery = searchInput ? searchInput.value : "";
      tab.activeCategory = activeCategory;
      tab.activeMediaType = activeMediaType;
      tab.favoritesOnly = favoritesOnly;
      tab.sortBy = sortSelect ? sortSelect.getValue() : "name-asc";
      tab.layoutMode = store.getPrefs().layoutMode === "waves" ? "waves" : "list";
      tab.categoryDrawerOpen = Boolean(catDrawerEl && catDrawerEl.classList.contains("is-open"));
      tab.selectedAssetId = selectedAssetId;
      tab.lastAnimatedRouteKey = lastAnimatedRouteKey;
      tab.scrollTop = listViewportEl ? listViewportEl.scrollTop : 0;
    }

    var tabDrag = null;

    function updateTabEdges() {
      var strip = tabStripEl;
      strip.classList.toggle("has-left", strip.scrollLeft > 1);
      strip.classList.toggle("has-right", strip.scrollWidth - strip.clientWidth - strip.scrollLeft > 1);
    }

    function revealActiveTab() {
      var strip = tabStripEl;
      var active = strip.querySelector(".is-active");
      if (!active || !strip.clientWidth || tabDrag) return;
      var bounds = strip.getBoundingClientRect();
      var rect = active.getBoundingClientRect();
      if (rect.left < bounds.left + 10) strip.scrollLeft += rect.left - bounds.left - 10;
      else if (rect.right > bounds.right - 10) strip.scrollLeft += rect.right - bounds.right + 10;
      updateTabEdges();
    }

    if (tabStripEl) {
      tabStripEl.addEventListener("wheel", function (e) {
        var strip = tabStripEl;
        if (e.ctrlKey || e.metaKey || mouseBackHeld || tabDrag || strip.scrollWidth <= strip.clientWidth) return;
        var delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (!delta) return;
        e.preventDefault();
        var unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? strip.clientWidth : 1;
        strip.scrollLeft += delta * unit;
      }, { passive: false });
      tabStripEl.addEventListener("scroll", updateTabEdges, { passive: true });
      if (window.ResizeObserver) {
        var tabResize = new ResizeObserver(revealActiveTab);
        tabResize.observe(tabStripEl);
      } else window.addEventListener("resize", revealActiveTab);
    }

    function startTabDrag(e, tab, el) {
      if (tabDrag || tabs.length < 2 || e.button !== 0 || !e.isPrimary ||
          e.target.closest(".explorer-tab-close")) {
        return;
      }
      var from = tabs.indexOf(tab);
      var strip = tabStripEl;
      var startScroll = strip.scrollLeft;
      var drag = { x: e.clientX, start: e.clientX, to: from, moving: false, frame: 0 };
      tabDrag = drag;
      el.setPointerCapture(e.pointerId);

      function slide() {
        drag.frame = 0;
        var bounds = strip.getBoundingClientRect();
        var before = strip.scrollLeft;
        if (drag.x < bounds.left + 20) {
          strip.scrollLeft -= 8;
        } else if (drag.x > bounds.right - 20) {
          strip.scrollLeft += 8;
        }
        if (before !== strip.scrollLeft) {
          drag.frame = requestAnimationFrame(slide);
        }
        // Flex tabs share a width. Include the gap when crossing a slot midpoint.
        var step = (strip.lastElementChild.offsetLeft - strip.firstElementChild.offsetLeft) / (strip.children.length - 1);
        if (step <= 0) return;
        var dx = drag.x - drag.start + strip.scrollLeft - startScroll;
        dx = Math.max(-from * step, Math.min((tabs.length - 1 - from) * step, dx));
        drag.to = from + Math.round(dx / step);
        el.style.transform = "translateX(" + dx + "px)";
        for (var i = 0; i < strip.children.length; i++) {
          if (i === from) continue;
          var shift = i > from && i <= drag.to ? -step : i < from && i >= drag.to ? step : 0;
          strip.children[i].style.transform = shift ? "translateX(" + shift + "px)" : "";
        }
      }

      function move(ev) {
        if (ev.pointerId !== e.pointerId) return;
        drag.x = ev.clientX;
        if (!drag.moving && Math.abs(drag.x - drag.start) < 5) return;
        drag.moving = true;
        el.classList.add("is-dragging");
        if (!drag.frame) slide();
      }

      function finish(ev) {
        if (ev.type !== "blur" && ev.pointerId !== e.pointerId) return;
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", finish);
        document.removeEventListener("lostpointercapture", finish, true);
        window.removeEventListener("blur", finish);
        cancelAnimationFrame(drag.frame);
        tabDrag = null;
        if (!drag.moving) return;
        if (ev.type === "pointerup" && tabs[from] === tab) {
          tabs.splice(from, 1);
          tabs.splice(drag.to, 0, tab);
        }
        renderTabBar();
      }
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", finish);
      document.addEventListener("lostpointercapture", finish, true);
      window.addEventListener("blur", finish);
    }

    function renderTabBar() {
      scheduleSession();
      if (!tabBarEl || !tabStripEl || (tabDrag && tabDrag.moving)) {
        return;
      }
      var hasAny = Boolean(store.getLibraryStats().totalCount > 0 || store.getAllBins().length > 0);
      tabBarEl.hidden = !hasAny;
      if (!hasAny) {
        return;
      }
      var previousLeft = tabStripEl.scrollLeft;
      tabStripEl.textContent = "";
      for (var i = 0; i < tabs.length; i++) {
        (function (tab) {
          var isActive = tab.id === activeTabId;
          var info = getTabDisplayInfo(tab);
          var el = document.createElement("div");
          el.className = "explorer-tab" + (isActive ? " is-active" : "");
          el.setAttribute("role", "tab");
          el.setAttribute("tabindex", isActive ? "0" : "-1");
          el.setAttribute("aria-selected", isActive ? "true" : "false");
          el.title = info.label + (tabs.length > 1 ? " (drag to reorder)" : "");
          el.addEventListener("pointerdown", function (e) {
            startTabDrag(e, tab, el);
          });

          var iconSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
          iconSvg.setAttribute("class", "explorer-tab-icon");
          iconSvg.setAttribute("viewBox", "0 0 12 12");
          iconSvg.setAttribute("aria-hidden", "true");
          var pathEl = document.createElementNS("http://www.w3.org/2000/svg", "path");
          pathEl.setAttribute(
            "d",
            info.kind === "home"
              ? "M1.5 6 6 2l4.5 4M3 5.4V10h6V5.4"
              : info.kind === "all"
                ? "M2 3h8M2 6h8M2 9h8"
                : "M1.4 3.2A1 1 0 0 1 2.4 2.2h2.4l1 1h3.8a1 1 0 0 1 1 1v4.6a1 1 0 0 1-1 1H2.4a1 1 0 0 1-1-1V3.2Z"
          );
          pathEl.setAttribute("fill", "none");
          pathEl.setAttribute("stroke", "currentColor");
          pathEl.setAttribute("stroke-width", "1.2");
          pathEl.setAttribute("stroke-linecap", "round");
          pathEl.setAttribute("stroke-linejoin", "round");
          iconSvg.appendChild(pathEl);

          var titleSpan = document.createElement("span");
          titleSpan.className = "explorer-tab-title";
          titleSpan.textContent = info.label;

          el.appendChild(iconSvg);
          el.appendChild(titleSpan);

          var closeBtn = document.createElement("button");
          closeBtn.type = "button";
          closeBtn.className = "explorer-tab-close";
          closeBtn.title = tabs.length > 1 ? "Close tab" : "Reset tab to Home";
          closeBtn.setAttribute("aria-label", "Close tab " + info.label);
          closeBtn.innerHTML =
            '<svg class="icon-xs" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 2.5 7.5 7.5M7.5 2.5l-5 5" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/></svg>';
          closeBtn.addEventListener("mousedown", function (e) {
            e.stopPropagation();
          });
          closeBtn.addEventListener("click", function (e) {
            e.stopPropagation();
            closeTab(tab.id);
          });
          el.appendChild(closeBtn);

          el.addEventListener("mousedown", function (e) {
            if (e.button === 1) {
              e.preventDefault();
            }
          });
          el.addEventListener("auxclick", function (e) {
            if (e.button === 1) {
              e.preventDefault();
              e.stopPropagation();
              closeTab(tab.id);
            }
          });
          el.addEventListener("click", function () {
            activateTab(tab.id);
          });

          tabStripEl.appendChild(el);
        })(tabs[i]);
      }
      // Background library updates must not undo a manual wheel scroll.
      tabStripEl.scrollLeft = previousLeft;
      updateTabEdges();
      if (newTabBtn) {
        newTabBtn.disabled = tabs.length >= 12;
      }
    }

    function activateTab(tabId) {
      var target = null;
      for (var i = 0; i < tabs.length; i++) {
        if (tabs[i].id === tabId) {
          target = tabs[i];
          break;
        }
      }
      if (!target) {
        return;
      }
      if (target.id !== activeTabId) {
        saveActiveTabSnapshot();
      }
      if (typeof virtualList.cancelHover === "function") {
        virtualList.cancelHover();
      }
      stopAssetPreview();
      if (imagePreview) {
        imagePreview.hideLightbox();
      }
      if (searchRefreshTimer) {
        clearTimeout(searchRefreshTimer);
        searchRefreshTimer = null;
      }

      activeTabId = target.id;
      navHistory = target.navHistory && target.navHistory.length ? target.navHistory.slice() : [{ mode: "home", binId: null }];
      navIndex = Math.max(0, Math.min(target.navIndex || 0, navHistory.length - 1));
      if (searchInput) {
        searchInput.value = target.searchQuery || "";
      }
      activeCategory = target.activeCategory || "all";
      activeMediaType = target.activeMediaType || "all";
      favoritesOnly = Boolean(target.favoritesOnly);
      syncToolbarFeatureUi();
      if (sortSelect && target.sortBy) {
        sortSelect.setValue(target.sortBy, { silent: true });
      }
      selectedAssetId = target.selectedAssetId || null;
      virtualList.setSelectedId(selectedAssetId);
      setCategoryDrawerOpen(Boolean(target.categoryDrawerOpen), false);
      if (target.layoutMode) {
        store.updatePrefs({ layoutMode: target.layoutMode });
        updateLayoutButtons();
      }
      lastFilterSignature = "";
      lastAnimatedRouteKey = "";
      var savedScroll = target.scrollTop;
      refreshLibraryView();
      if (!listViewportEl.hidden) {
        listViewportEl.scrollTop = savedScroll;
      }
      revealActiveTab();
    }

    function openNewTab(initialRoute, opts) {
      if (tabs.length >= 12) {
        setStatus("Maximum 12 open tabs reached.", "");
        return;
      }
      saveActiveTabSnapshot();
      var newTab = createTabState(initialRoute || { mode: "home", binId: null }, opts);
      tabs.push(newTab);
      activateTab(newTab.id);
    }

    function closeTab(tabId) {
      var idx = -1;
      for (var i = 0; i < tabs.length; i++) {
        if (tabs[i].id === tabId) {
          idx = i;
          break;
        }
      }
      if (idx === -1) {
        return;
      }
      if (tabs.length <= 1) {
        activeCategory = "all";
        activeMediaType = "all";
        favoritesOnly = false;
        syncToolbarFeatureUi();
        navigateTo("home", null, { clearSearch: true });
        return;
      }
      tabs.splice(idx, 1);
      if (tabId === activeTabId) {
        var nextIdx = Math.min(idx, tabs.length - 1);
        activeTabId = null; // Skip saving deleted outgoing tab snapshot
        activateTab(tabs[nextIdx].id);
      } else {
        renderTabBar();
      }
    }

    function cycleTab(step) {
      if (tabs.length <= 1) {
        return;
      }
      var curIdx = 0;
      for (var i = 0; i < tabs.length; i++) {
        if (tabs[i].id === activeTabId) {
          curIdx = i;
          break;
        }
      }
      var nextIdx = (curIdx + step + tabs.length) % tabs.length;
      activateTab(tabs[nextIdx].id);
    }

    function triggerViewEnter(el) {
      if (!el) {
        return;
      }
      el.classList.remove("is-view-entering");
      void el.offsetWidth;
      el.classList.add("is-view-entering");
    }

    function refreshLibraryView() {
      syncSearchClearBtn();
      visibleAssets = [];
      document.getElementById("discovery-reset").hidden = true;
      var stats = store.getLibraryStats();
      var allBins = store.getAllBins();
      var allCount = stats.totalCount;
      var hasAny = allCount > 0 || allBins.length > 0;

      emptyStateEl.hidden = hasAny;
      if (allMediaBtn) {
        allMediaBtn.hidden = !hasAny;
      }
      if (binNavBarEl) {
        binNavBarEl.hidden = !hasAny;
      }
      filterBarEl.hidden = !hasAny;

      if (!hasAny) {
        lastFilterSignature = "";
        navHistory = [{ mode: "home", binId: null }];
        navIndex = 0;
        tabs = [createTabState({ mode: "home", binId: null })];
        activeTabId = tabs[0].id;
        renderTabBar();
        libraryCountEl.hidden = true;
        libraryCountEl.textContent = "";
        libraryCountEl.title = "";
        if (binHomeViewportEl) {
          binHomeViewportEl.hidden = true;
        }
        if (subbinsStripEl) {
          subbinsStripEl.hidden = true;
        }
        filteredEmptyEl.hidden = true;
        listViewportEl.hidden = true;
        virtualList.setItems([]);
        homeBinGrid.render([]);
        subBinGrid.render([]);
        return { items: [], hiddenDuplicates: 0, totalUniqueInScope: 0 };
      }

      var route = getCurrentRoute();
      updateNavControls(stats);
      saveActiveTabSnapshot();
      renderTabBar();

      var routeAnimKey = route.mode + ":" + (route.binId || "");
      var routeChangedForAnim = routeAnimKey !== lastAnimatedRouteKey;
      lastAnimatedRouteKey = routeAnimKey;

      var curSearch = searchInput.value;
      var trimmedQuery = curSearch.trim();
      var curSort = sortSelect.getValue();
      var filtering = isFilteringActive();
      var filterSig = [
        JSON.stringify(currentFilter()),
        route.mode,
        route.binId || "",
        trimmedQuery.toLowerCase(),
        activeCategory,
        activeMediaType,
        favoritesOnly ? 1 : 0,
        curSort
      ].join("\x00");
      var filtersChanged = filterSig !== lastFilterSignature;
      lastFilterSignature = filterSig;

      var visibleTotal = stats.uniqueCount;
      libraryCountEl.title =
        stats.hiddenDuplicates > 0
          ? visibleTotal + " unique media (" + stats.hiddenDuplicates + " duplicate" + (stats.hiddenDuplicates === 1 ? "" : "s") + " hidden)"
          : allCount + " imported media";

      // Home Screen (2-column BIN cards) when no global search or filter is active
      if (route.mode === "home" && !filtering) {
        var rootBins = store.getChildBins(null);
        libraryCountEl.hidden = false;
        libraryCountEl.textContent = rootBins.length + (rootBins.length === 1 ? " bin" : " bins");
        if (binHomeViewportEl) {
          binHomeViewportEl.hidden = false;
        }
        if (subbinsStripEl) {
          subbinsStripEl.hidden = true;
        }
        filteredEmptyEl.hidden = true;
        listViewportEl.hidden = false;
        if (filtersChanged) listViewportEl.scrollTop = 0;
        virtualList.setItems([]);
        subBinGrid.render([]);
        homeBinGrid.render(rootBins);
        if (routeChangedForAnim && binHomeViewportEl) {
          triggerViewEnter(listViewportEl);
        }
        renderCategoryChips();
        return { items: [], hiddenDuplicates: stats.hiddenDuplicates, totalUniqueInScope: visibleTotal };
      }

      if (binHomeViewportEl) {
        binHomeViewportEl.hidden = true;
      }
      homeBinGrid.render([]);

      var binsToShow = [];
      var queryOpts = {
        search: curSearch,
        mediaType: activeMediaType,
        category: activeCategory,
        favoritesOnly: favoritesOnly,
        sortBy: curSort
      };

      if (route.mode === "home") {
        queryOpts.binId = null;
        queryOpts.includeSubfolders = true;
        if (trimmedQuery) {
          binsToShow = getMatchingBinsForScope(null, trimmedQuery);
        }
      } else if (route.mode === "bin") {
        queryOpts.binId = route.binId;
        queryOpts.includeSubfolders = filtering;
        if (!filtering) {
          binsToShow = store.getChildBins(route.binId);
        } else if (trimmedQuery) {
          binsToShow = getMatchingBinsForScope(route.binId, trimmedQuery);
        }
      } else {
        queryOpts.binId = null;
        queryOpts.includeSubfolders = true;
      }

      var queryRes = store.queryAssetsWithStats(queryOpts);
      var filtered = discovery.filterList(queryRes.items, currentFilter());
      visibleAssets = filtered;
      if (currentFilter()) binsToShow = [];
      if (route.mode === "all" && !filtering) {
        libraryCountEl.hidden = true;
      } else {
        libraryCountEl.hidden = false;
        libraryCountEl.textContent = filtered.length + (filtered.length === 1 ? " item" : " items");
      }
      renderCategoryChips();

      var hasSubBins = binsToShow.length > 0;
      var hasMedia = filtered.length > 0;
      if (subbinsStripEl) {
        subbinsStripEl.hidden = !hasSubBins;
        subbinsStripEl.classList.toggle("is-solo", hasSubBins && !hasMedia);
      }
      subBinGrid.render(binsToShow);

      if (!hasMedia && !hasSubBins) {
        filteredEmptyEl.hidden = false;
        if (clearFiltersBtn) {
          clearFiltersBtn.hidden = !filtering;
        }
        if (currentFilter()) {
          filteredEmptyTextEl.textContent = discovery.emptyMessage();
        } else if (trimmedQuery) {
          filteredEmptyTextEl.textContent = 'No media match "' + trimmedQuery + '".';
        } else if (favoritesOnly) {
          filteredEmptyTextEl.textContent = "No favorite media match here.";
        } else if (activeMediaType !== "all") {
          filteredEmptyTextEl.textContent =
            activeMediaType === "image"
              ? "No image files match here."
              : activeMediaType === "mogrt"
                ? "No MOGRT templates match here."
                : "No " + activeMediaType + " clips match here.";
        } else if (activeCategory !== "all") {
          filteredEmptyTextEl.textContent = "No media match the selected category.";
        } else {
          filteredEmptyTextEl.textContent = "This folder is empty.";
        }
      } else {
        filteredEmptyEl.hidden = true;
      }

      if (filtersChanged && listViewportEl) {
        listViewportEl.scrollTop = 0;
      }
      listViewportEl.hidden = !(hasMedia || hasSubBins);
      virtualList.setItems(filtered);
      if (routeChangedForAnim) {
        if (listViewportEl && !listViewportEl.hidden) {
          triggerViewEnter(listViewportEl);
        }
      }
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
      var delay =
        stats.uniqueCount <= 400
          ? 25
          : stats.uniqueCount >= 2500
            ? 150
            : Config.ui.searchDebounceMs || 90;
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
      imageDurationGroupEl: document.getElementById("image-duration-group"),
      imageDurationHintEl: document.getElementById("image-duration-hint"),
      videoImportModeGroupEl: document.getElementById("video-import-mode-group"),
      videoImportModeHintEl: document.getElementById("video-import-mode-hint"),
      imagePreviewToggleEl: document.getElementById("toggle-image-preview"),
      imagePreviewSizeRowEl: document.getElementById("image-preview-size-row"),
      imagePreviewScaleSliderEl: document.getElementById("image-preview-scale-slider"),
      imagePreviewScaleValueEl: document.getElementById("image-preview-scale-value"),
      resetImagePreviewScaleBtn: document.getElementById("btn-reset-image-preview-scale"),
      uiScaleSliderEl: document.getElementById("ui-scale-slider"),
      uiScaleValueEl: document.getElementById("ui-scale-value"),
      resetUiScaleBtn: document.getElementById("btn-reset-ui-scale"),
      showToastsToggleEl: document.getElementById("toggle-show-toasts"),
      deleteFromDiskToggleEl: document.getElementById("toggle-delete-from-disk"),
      renameOnDiskToggleEl: document.getElementById("toggle-rename-on-disk"),
      restoreHiddenBtn: document.getElementById("btn-restore-hidden"),
      updateVersionEl: document.getElementById("update-version-label"),
      settingsVersionPillEl: document.getElementById("settings-version-pill"),
      navStripEl: document.getElementById("settings-nav-strip"),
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
      uiLayoutGroupEl: document.getElementById("ui-layout-group"),
      waveformStyleGroupEl: document.getElementById("waveform-style-group"),
      waveformStyleHintEl: document.getElementById("waveform-style-hint"),
      showMediaBarToggleEl: document.getElementById("toggle-show-media-bar"),
      showTagsToggleEl: document.getElementById("toggle-show-tags"),
      showFavoritesToggleEl: document.getElementById("toggle-show-favorites"),
      liquidGlassToggleEl: document.getElementById("toggle-liquid-glass"),
      store: store,
      folderWatcher: folderWatcher,
      onImportFiles: function () {
        promptImportFiles(null);
      },
      onAddFolder: function () {
        promptImportFolder(null);
      },
      onRemoveSource: function (source) {
        if (!source) {
          return;
        }
        stopAssetPreview();
        folderWatcher.detachWatcher(source.id);
        store.removeSource(source.id);
      },
      onAccentPreview: previewAccentColor,
      onAccentChange: applyAccentAndRepaint,
      onAppearanceOptionChange: applyAppearanceOptions,
      onLayoutModeChange: function (mode) {
        setLayoutMode(mode);
      },
      onWaveformStyleChange: function (style) {
        store.updatePrefs({ waveformStyle: style });
        virtualList.render();
      },
      onShowMediaBarChange: function (enabled) {
        store.updatePrefs({ showMediaFilterBar: Boolean(enabled) });
        syncToolbarFeatureUi();
        refreshLibraryView();
      },
      onShowTagsChange: function (enabled) {
        if (!enabled) {
          tabs.forEach(function (tab) {
            tab.categoryDrawerOpen = false;
            tab.activeCategory = "all";
          });
        }
        store.updatePrefs(enabled ? { showTagsFeature: true } : { showTagsFeature: false, showCategoryBar: false });
        syncToolbarFeatureUi();
        refreshLibraryView();
      },
      onShowFavoritesChange: function (enabled) {
        store.updatePrefs({ showFavoritesFeature: Boolean(enabled) });
        syncToolbarFeatureUi();
        refreshLibraryView();
      },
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
      onImageDurationChange: function (sec) {
        store.updatePrefs({ imageDurationSec: sec });
        setStatus(
          sec > 0
            ? "Still image timeline duration set to " + sec + "s."
            : "Still image timeline duration set to Premiere default.",
          ""
        );
      },
      onVideoImportModeChange: function (mode) {
        var normalized = normalizeVideoStreamMode(mode);
        store.updatePrefs({ defaultVideoImportMode: normalized });
        virtualList.render();
        setStatus(
          normalized === "video"
            ? "Default video card import set to Video Only (V)."
            : normalized === "audio"
              ? "Default video card import set to Audio Only (A)."
              : "Default video card import set to Video + Audio (V+A).",
          ""
        );
      },
      onImagePreviewEnabledChange: function (enabled) {
        var isOn = Boolean(enabled);
        store.updatePrefs({ imagePreviewEnabled: isOn });
        if (imagePreview && typeof imagePreview.setLightboxEnabled === "function") {
          imagePreview.setLightboxEnabled(isOn);
        }
        setStatus(isOn ? "Image hover preview enabled." : "Image hover preview turned off.", "");
      },
      onImagePreviewScaleChange: function (scale) {
        var clamped = Math.max(0.6, Math.min(1.6, Number(scale) || 1));
        store.updatePrefs({ imagePreviewScale: clamped });
        if (imagePreview && typeof imagePreview.setLightboxScale === "function") {
          imagePreview.setLightboxScale(clamped);
        }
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
      onDeleteFromDiskChange: function (enabled) {
        store.updatePrefs({ deleteFromDisk: Boolean(enabled) });
        setStatus(
          enabled
            ? "PC disk deletion enabled (Recycle Bin / Trash with confirmation)."
            : "PC disk deletion disabled (removals stay inside openImport).",
          ""
        );
      },
      onRenameOnDiskChange: function (enabled) {
        store.updatePrefs({ renameFilesOnDisk: Boolean(enabled) });
        setStatus(
          enabled
            ? "PC file rename enabled: double-click renames also rename files on disk."
            : "PC file rename disabled: renames stay inside openImport only.",
          ""
        );
      },
      onRestoreHidden: function (restoredCount) {
        return folderWatcher.syncAll().then(function () {
          refreshLibraryView();
          setStatus(
            restoredCount > 0
              ? "Restored " + restoredCount + " hidden item" + (restoredCount === 1 ? "" : "s") + "."
              : "No hidden items to restore.",
            restoredCount > 0 ? "success" : ""
          );
        });
      },
      onCheckUpdates: function () {
        var updateCfg = Config.updates;
        if (!updateCfg || !OpenImport.Updater) {
          return Promise.resolve({ available: false });
        }
        return OpenImport.Updater.checkForUpdate(updateCfg.repo, Config.version).then(function (info) {
          if (info && info.available) {
            showUpdateDialog(info, { force: true });
          }
          return info;
        });
      },
      onOpenUpdateUrl: function (url) {
        bridge.openExternalUrl(url);
      },
      onShowGuide: function () {
        if (typeof virtualList.cancelHover === "function") {
          virtualList.cancelHover();
        }
        stopAssetPreview();
        if (imagePreview) {
          imagePreview.hideLightbox();
        }
        onboardingGuide.open(0);
      },
      onStatus: setStatus
    });

    // Event wiring
    document.getElementById("btn-empty-import-files").addEventListener("click", function (e) {
      e.stopPropagation();
      promptImportFiles(null);
    });
    document.getElementById("btn-empty-import-folder").addEventListener("click", function (e) {
      e.stopPropagation();
      promptImportFolder(null);
    });
    if (navBackBtn) {
      navBackBtn.addEventListener("click", navigateBack);
    }
    if (navForwardBtn) {
      navForwardBtn.addEventListener("click", navigateForward);
    }
    if (navUpBtn) {
      navUpBtn.addEventListener("click", navigateUp);
    }
    if (newTabBtn) {
      newTabBtn.addEventListener("click", function () {
        openNewTab({ mode: "home", binId: null });
      });
    }
    if (allMediaBtn) {
      allMediaBtn.addEventListener("mousedown", function (e) {
        if (e.button === 1) {
          e.preventDefault();
        }
      });
      allMediaBtn.addEventListener("auxclick", function (e) {
        if (e.button === 1) {
          e.preventDefault();
          openNewTab({ mode: "all", binId: null });
        }
      });
      allMediaBtn.addEventListener("click", function (e) {
        if (e.ctrlKey || e.metaKey) {
          openNewTab({ mode: "all", binId: null });
          return;
        }
        var cur = getCurrentRoute();
        navigateTo(cur.mode === "all" ? "home" : "all", null);
      });
    }
    if (mediaFilterGroupEl) {
      mediaFilterGroupEl.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-media-filter]");
        if (!btn) {
          return;
        }
        var nextType = btn.getAttribute("data-media-filter") || "all";
        if (nextType !== "audio" && nextType !== "video" && nextType !== "image" && nextType !== "mogrt") {
          nextType = "all";
        }
        if (nextType !== activeMediaType) {
          activeMediaType = nextType;
          refreshLibraryView();
        }
      });
    }
    function closeWorkspaceContextMenu() {
      if (workspaceCtxMenuEl && !workspaceCtxMenuEl.hidden) {
        workspaceCtxMenuEl.hidden = true;
      }
    }

    function openWorkspaceContextMenu(clientX, clientY) {
      if (!workspaceCtxMenuEl) {
        return;
      }
      var route = getCurrentRoute();
      if (ctxNewFolderLabelEl) {
        ctxNewFolderLabelEl.textContent = route.mode === "home" ? "New Bin" : "New Folder";
      }
      workspaceCtxMenuEl.hidden = false;
      var rect = workspaceCtxMenuEl.getBoundingClientRect();
      var vw = window.innerWidth || document.documentElement.clientWidth || 360;
      var vh = window.innerHeight || document.documentElement.clientHeight || 480;
      var left = Math.max(6, Math.min(clientX, vw - rect.width - 8));
      var top = Math.max(6, Math.min(clientY, vh - rect.height - 8));
      workspaceCtxMenuEl.style.left = Math.round(left) + "px";
      workspaceCtxMenuEl.style.top = Math.round(top) + "px";
    }

    if (workspaceCtxMenuEl) {
      workspaceCtxMenuEl.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-ctx-action]");
        if (!btn) {
          return;
        }
        var action = btn.getAttribute("data-ctx-action");
        var route = getCurrentRoute();
        var targetBinId = route.mode === "bin" ? route.binId : null;
        closeWorkspaceContextMenu();
        if (action === "new-folder") {
          openFolderDialog({ mode: "create", parentId: targetBinId });
        } else if (action === "import-folder") {
          promptImportFolder(targetBinId);
        } else if (action === "import-files") {
          promptImportFiles(targetBinId);
        }
      });
    }

    if (workspaceEl) {
      // Some CEP hosts dispatch contextmenu before the mouse button is released.
      var workspacePress = null;
      function clearWorkspacePress() {
        workspacePress = null;
      }
      function isBlankWorkspace(target) {
        return workspaceEl.contains(target) && !document.querySelector("dialog[open]") &&
          !target.closest(".bin-card, .sfx-item, .floating-settings-btn, #workspace-context-menu, button, input, .oi-select, canvas");
      }
      workspaceEl.addEventListener("pointerdown", function (e) {
        clearWorkspacePress();
        if (e.button === 2 && isBlankWorkspace(e.target)) {
          workspacePress = { id: e.pointerId, x: e.clientX, y: e.clientY, time: e.timeStamp };
        }
      });
      function movedFromPress(e, press) {
        return Math.abs(e.clientX - press.x) > 5 || Math.abs(e.clientY - press.y) > 5;
      }
      window.addEventListener("pointermove", function (e) {
        if (workspacePress && movedFromPress(e, workspacePress)) clearWorkspacePress();
      }, true);
      window.addEventListener("pointerup", function (e) {
        var press = workspacePress;
        clearWorkspacePress();
        if (press && press.id === e.pointerId && e.button === 2 && e.timeStamp - press.time < 400 &&
            !movedFromPress(e, press) && isBlankWorkspace(e.target)) {
          openWorkspaceContextMenu(e.clientX, e.clientY);
        }
      }, true);
      window.addEventListener("pointercancel", clearWorkspacePress);
      window.addEventListener("blur", clearWorkspacePress);
      listViewportEl.addEventListener("scroll", clearWorkspacePress);

    }

    document.addEventListener(
      "pointerdown",
      function (e) {
        if (
          workspaceCtxMenuEl &&
          !workspaceCtxMenuEl.hidden &&
          !(e.target && e.target.closest && e.target.closest("#workspace-context-menu"))
        ) {
          closeWorkspaceContextMenu();
        }
      },
      true
    );

    if (listViewportEl) {
      listViewportEl.addEventListener("scroll", closeWorkspaceContextMenu, { passive: true });
    }
    if (binHomeViewportEl) {
      binHomeViewportEl.addEventListener("scroll", closeWorkspaceContextMenu, { passive: true });
    }

    if (favFilterBtn) {
      favFilterBtn.addEventListener("click", function () {
        favoritesOnly = !favoritesOnly;
        syncToolbarFeatureUi();
        refreshLibraryView();
      });
    }

    settingsBtn.addEventListener("click", function () {
      closeWorkspaceContextMenu();
      if (imagePreview) {
        imagePreview.hideLightbox();
      }
      stopAssetPreview();
      discovery.prepareSettings();
      sourcesDialog.open();
    });
    function setCategoryDrawerOpen(open, persist) {
      var isOpen = Boolean(open && store.getPrefs().showTagsFeature);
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
      if (isOpen) {
        if (chipsDirty) {
          renderCategoryChips();
        }
        updateHorizontalScrollFade(catChipsEl);
      }
    }

    function renderCategoryChips() {
      if (!catChipsEl || !OpenImport.Categories) {
        return;
      }
      var drawerOpen = Boolean(catDrawerEl && catDrawerEl.classList.contains("is-open"));
      if (!drawerOpen) {
        if (catToggleBtn) {
          catToggleBtn.classList.toggle("has-active-filter", activeCategory !== "all");
        }
        chipsDirty = true;
        return;
      }
      chipsDirty = false;
      if (chipRefreshTimer) {
        clearTimeout(chipRefreshTimer);
        chipRefreshTimer = null;
      }
      var route = getCurrentRoute();
      var curSort = sortSelect ? sortSelect.getValue() : "name-asc";
      var scopedBinId = route.mode === "bin" ? route.binId : null;
      var scopedAssets = store.queryAssetsWithStats({
        search: "",
        binId: scopedBinId,
        includeSubfolders: true,
        mediaType: activeMediaType,
        category: "all",
        sortBy: curSort
      }).items;
      var chips = OpenImport.Categories.collectAvailableChips(scopedAssets, {
        activeCategory: activeCategory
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
        updateHorizontalScrollFade(catChipsEl);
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
        updateHorizontalScrollFade(catChipsEl);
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
      updateHorizontalScrollFade(catChipsEl);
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
        if (typeof btn.scrollIntoView === "function") {
          btn.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
        refreshLibraryView();
      });

      catChipsEl.addEventListener(
        "wheel",
        function (e) {
          if (catChipsEl.scrollWidth <= catChipsEl.clientWidth) {
            return;
          }
          var delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
          if (delta !== 0) {
            e.preventDefault();
            catChipsEl.scrollLeft += delta;
          }
        },
        { passive: false }
      );
    }

    document.getElementById("btn-clear-filters").addEventListener("click", function () {
      clearAllFiltersAndSearch();
    });

    if (layoutListBtn) {
      layoutListBtn.addEventListener("click", function () {
        setLayoutMode("list");
      });
    }
    if (layoutWavesBtn) {
      layoutWavesBtn.addEventListener("click", function () {
        setLayoutMode("waves");
      });
    }

    emptyStateEl.addEventListener("dblclick", function (e) {
      if (!e.target.closest("button")) {
        promptImportFiles(null);
      }
    });

    fallbackFileInput.addEventListener("change", function () {
      if (fallbackFileInput.files && fallbackFileInput.files.length) {
        var targetBinId = pendingImportTargetBinId;
        pendingImportTargetBinId = null;
        var res = manualProvider.importBrowserFileObjects(fallbackFileInput.files, { targetBinId: targetBinId });
        var summary = formatImportStatus(res);
        setStatus(summary.text, summary.kind);
      } else {
        pendingImportTargetBinId = null;
      }
    });

    fallbackFolderInput.addEventListener("change", function () {
      var targetBinId = pendingImportTargetBinId;
      pendingImportTargetBinId = null;
      if (fallbackFolderInput.files && fallbackFolderInput.files.length) {
        var first = fallbackFolderInput.files[0];
        if (first && first.path) {
          var dir = Paths.getDirname(first.path);
          setImportLoading(true, "Importing Folder...", "Scanning audio & video files...");
          folderWatcher
            .addFolderSource(dir, {
              watch: Config.sources.watchAddedFolders,
              parentBinId: targetBinId
            })
            .then(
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
          var res = manualProvider.importBrowserFileObjects(fallbackFolderInput.files, { targetBinId: targetBinId });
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
      var hasFiles = false;
      for (var i = 0; i < dt.types.length; i++) {
        if (dt.types[i] === "application/x-openimport-asset-id") {
          return false;
        }
        if (dt.types[i] === "Files") {
          hasFiles = true;
        }
      }
      return hasFiles;
    }

    var DROP_POLL_DELAYS_MS = [15, 35, 70, 120, 220, 420, 750, 1200, 1800];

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

    function runPollWithBackoff(delays, pollFn, onDone) {
      var attempt = 0;

      function finishPoll() {
        if (typeof onDone === "function") {
          onDone();
        }
      }

      function step() {
        if (attempt >= delays.length) {
          finishPoll();
          return;
        }
        var waitMs = delays[attempt++];
        setTimeout(function () {
          Promise.resolve(pollFn()).then(
            function (shouldRetry) {
              if (shouldRetry) {
                step();
              } else {
                finishPoll();
              }
            },
            finishPoll
          );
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
              mediaType: dragMeta.mediaType || "audio",
              streamMode: dragMeta.streamMode || "both",
              binPath: dragMeta.binPath || [],
              inSeconds: dragMeta.inSeconds,
              outSeconds: dragMeta.outSeconds,
              assetDurationSec: dragMeta.assetDurationSec || 0,
              gainDb: dragMeta.gainDb
            })
            .then(function (res) {
              if (res && res.ok && res.upgraded) {
                var streamTag = dragMeta.mediaType === "video" ? formatStreamModeTag(res.streamModeApplied) : "";
                setStatus(
                  'Placed "' +
                    dragMeta.assetName +
                    '"' +
                    streamTag +
                    " (" +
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

    function scheduleDropMediaApply(mediaMeta) {
      var streamMode =
        mediaMeta && mediaMeta.mediaType === "video"
          ? normalizeVideoStreamMode(mediaMeta.streamMode)
          : "both";
      var hasStreamIsolation =
        Boolean(mediaMeta && mediaMeta.mediaType === "video" && (streamMode === "video" || streamMode === "audio"));
      var hasTrim =
        mediaMeta &&
        mediaMeta.mediaType !== "image" &&
        typeof mediaMeta.inSeconds === "number" &&
        typeof mediaMeta.outSeconds === "number" &&
        mediaMeta.outSeconds > mediaMeta.inSeconds;
      var hasGain =
        mediaMeta &&
        mediaMeta.mediaType !== "image" &&
        streamMode !== "video" &&
        typeof mediaMeta.gainDb === "number" &&
        isFinite(mediaMeta.gainDb) &&
        mediaMeta.gainDb !== 0;
      var hasImageDuration =
        mediaMeta &&
        mediaMeta.mediaType === "image" &&
        typeof mediaMeta.imageDurationSec === "number" &&
        isFinite(mediaMeta.imageDurationSec) &&
        mediaMeta.imageDurationSec > 0;
      if (!mediaMeta || !bridge.isAvailable() || (!hasTrim && !hasGain && !hasImageDuration && !hasStreamIsolation)) {
        return;
      }
      var waitBaseline = mediaMeta.snapshotPromise || Promise.resolve({ hasBaseline: false, knownClipCounts: null });
      waitBaseline.then(function (baseline) {
        var hasBaseline = Boolean(baseline && baseline.hasBaseline);
        var knownClipCounts = baseline && baseline.knownClipCounts ? baseline.knownClipCounts : null;
        runPollWithBackoff(
          DROP_POLL_DELAYS_MS,
          function () {
            return bridge
              .applyDroppedMediaOptions(mediaMeta.filePath, {
                mediaType: mediaMeta.mediaType || "audio",
                streamMode: streamMode,
                binPath: mediaMeta.binPath || [],
                inSeconds: hasTrim ? mediaMeta.inSeconds : null,
                outSeconds: hasTrim ? mediaMeta.outSeconds : null,
                gainDb: hasGain ? mediaMeta.gainDb : 0,
                imageDurationSec: hasImageDuration ? mediaMeta.imageDurationSec : 0,
                hasBaseline: hasBaseline,
                knownClipCounts: knownClipCounts
              })
              .then(function (res) {
                if (res && res.ok && res.applied) {
                  var trackSuffix = res.trackName ? " on " + res.trackName : "";
                  if (res.imageDurationApplied) {
                    setStatus(
                      'Placed "' +
                        mediaMeta.assetName +
                        '" (' +
                        (typeof res.durationSeconds === "number" ? res.durationSeconds : mediaMeta.imageDurationSec) +
                        "s)" +
                        trackSuffix +
                        ".",
                      "success"
                    );
                  } else if (res.trimmed) {
                    var durText = typeof res.durationSeconds === "number" ? Paths.formatDuration(res.durationSeconds) : "";
                    var streamTag = mediaMeta.mediaType === "video" ? formatStreamModeTag(res.streamModeApplied) : "";
                    setStatus(
                      'Trimmed "' +
                        mediaMeta.assetName +
                        '"' +
                        streamTag +
                        (durText ? " (" + durText + ")" : "") +
                        trackSuffix +
                        ".",
                      "success"
                    );
                  } else if (res.streamModeApplied === "video" || res.streamModeApplied === "audio") {
                    setStatus(
                      'Placed "' +
                        mediaMeta.assetName +
                        '"' +
                        formatStreamModeTag(res.streamModeApplied) +
                        trackSuffix +
                        ".",
                      "success"
                    );
                  }
                  return false;
                }
                return Boolean(res && res.ok && res.reason === "NOT_FOUND_YET");
              });
          },
          mediaMeta.restoreImagePref ? restoreImageDragPrefNow : null
        );
      });
    }
    var scheduleDropGainApply = scheduleDropMediaApply;

    function scheduleMogrtDropUpgrade(mgtMeta) {
      if (!mgtMeta || !bridge.isAvailable() || typeof bridge.upgradeDroppedMogrtToTimeline !== "function") {
        return;
      }
      var waitBaseline = mgtMeta.snapshotPromise || Promise.resolve();
      waitBaseline.then(function () {
        runPollWithBackoff(DROP_POLL_DELAYS_MS, function () {
          return bridge
            .upgradeDroppedMogrtToTimeline(mgtMeta.slicePath, mgtMeta.originalPath, {
              mediaType: "mogrt",
              binPath: mgtMeta.binPath || []
            })
            .then(function (res) {
              if (res && res.ok && res.upgraded) {
                setStatus(
                  'Placed MOGRT "' +
                    mgtMeta.assetName +
                    '" on ' +
                    res.trackName +
                    " at " +
                    res.timecode +
                    ".",
                  "success"
                );
                return false;
              }
              if (res && !res.ok && res.error) {
                setStatus(res.error, "error");
                return false;
              }
              return Boolean(res && res.ok && res.reason === "NOT_FOUND_YET");
            })
            .catch(function (err) {
              setStatus((err && err.message) || "Failed upgrading dropped MOGRT on timeline.", "error");
              return false;
            });
        });
      });
    }

    function flushPendingDropJobs() {
      isInternalDragOut = false;
      draggingAssetId = "";
      if (!pendingDropJobs.length) {
        restoreImageDragPrefNow();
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
        if (job.type === "mogrt") {
          scheduleMogrtDropUpgrade(job);
        } else if (job.type === "trim") {
          scheduleTrimHandleUpgrade(job);
        } else if (job.type === "gain" || job.type === "media") {
          scheduleDropMediaApply(job);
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
      isHoveringBinDropTarget = false;
      dropOverlayEl.hidden = true;
      if (homeBinGrid) {
        homeBinGrid.clearDropTargets();
      }
      if (subBinGrid) {
        subBinGrid.clearDropTargets();
      }
    }

    document.addEventListener("dragenter", function (e) {
      if (!isExternalFileDrop(e)) {
        return;
      }
      e.preventDefault();
      dragDepth++;
      if (e.target && e.target.closest && e.target.closest(".bin-card")) {
        dropOverlayEl.hidden = true;
      } else if (!isHoveringBinDropTarget) {
        dropOverlayEl.hidden = false;
      }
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
      if (e.target && e.target.closest && e.target.closest(".bin-card")) {
        dropOverlayEl.hidden = true;
      } else if (!isHoveringBinDropTarget && dropOverlayEl.hidden) {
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
      var route = getCurrentRoute();
      var targetBinId = route.mode === "bin" && route.binId ? route.binId : null;
      setImportLoading(true, "Importing media...", "Scanning dropped files & folders...");
      manualProvider.handleDataTransferDrop(e.dataTransfer, { targetBinId: targetBinId }).then(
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

    window.addEventListener("blur", function () {
      resetDropOverlay();
      if (typeof virtualList.cancelHover === "function") {
        virtualList.cancelHover();
      }
      stopAssetPreview();
      if (imagePreview) {
        imagePreview.hideLightbox();
      }
    });
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) {
        if (typeof virtualList.cancelHover === "function") {
          virtualList.cancelHover();
        }
        stopAssetPreview();
        if (imagePreview) {
          imagePreview.hideLightbox();
        }
      }
    });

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

    function syncGainDialogControls(val) {
      var num = Math.max(-48, Math.min(15, Math.round(Number(val) * 10) / 10));
      if (!isFinite(num)) {
        num = 0;
      }
      if (gainSliderEl) {
        var sliderVal = Math.max(-36, Math.min(15, num));
        gainSliderEl.value = String(sliderVal);
        updateSliderFill(gainSliderEl, sliderVal);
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
      if (imagePreview) {
        imagePreview.hideLightbox();
      }
      if (!gainDialogEl || !asset) {
        return;
      }
      stopAssetPreview(asset);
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
            var sliderClamped = Math.max(-36, Math.min(15, clamped));
            gainSliderEl.value = String(sliderClamped);
            updateSliderFill(gainSliderEl, sliderClamped);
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
        updateSliderFill(volSlider, muted ? 0 : pct);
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
        if (!anyDialogOpen && listViewportEl && !listViewportEl.hidden) {
          var targetAsset = visibleAssets.find(function(a){return a.id === selectedAssetId;}) || visibleAssets[0];
          if (targetAsset) {
            e.preventDefault();
            if (targetAsset.mediaType === "image") {
              if (imagePreview) {
                var freshSpaceImg = store.getAsset(targetAsset.id) || targetAsset;
                var spaceImgNode =
                  typeof virtualList.getNodeForAsset === "function"
                    ? virtualList.getNodeForAsset(freshSpaceImg.id)
                    : null;
                imagePreview.toggleLightbox(freshSpaceImg, spaceImgNode);
              }
            } else if (targetAsset.mediaType === "video") {
              var spaceVideoEl = virtualList.getMediaElementForAsset(targetAsset.id);
              if (spaceVideoEl) {
                var spaceAudState = audition.getState();
                var sameActiveVideo =
                  spaceAudState &&
                  spaceAudState.assetId === targetAsset.id &&
                  typeof audition.getActiveElement === "function" &&
                  audition.getActiveElement() === spaceVideoEl;
                if (sameActiveVideo) {
                  audition.togglePlayPause(targetAsset, spaceVideoEl);
                } else if (videoPreview) {
                  videoPreview.startPreview(targetAsset, spaceVideoEl);
                } else {
                  audition.togglePlayPause(targetAsset, spaceVideoEl);
                }
              }
            } else {
              audition.togglePlayPause(targetAsset);
            }
          }
        }
        return;
      }

      if (e.key === "Escape" && workspaceCtxMenuEl && !workspaceCtxMenuEl.hidden) {
        e.preventDefault();
        closeWorkspaceContextMenu();
        return;
      }

      if (e.key === "Escape" && !isTyping && imagePreview && imagePreview.isLightboxOpen()) {
        e.preventDefault();
        imagePreview.hideLightbox();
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

      if (e.ctrlKey && e.key === "Tab") {
        if (!document.querySelector("dialog[open]") && tabs.length > 1) {
          e.preventDefault();
          cycleTab(e.shiftKey ? -1 : 1);
        }
        return;
      }
      if (e.key === "BrowserBack") {
        e.preventDefault();
        if (!document.querySelector("dialog[open]")) {
          navigateBack();
        }
        return;
      }
      if (e.key === "BrowserForward") {
        e.preventDefault();
        if (!document.querySelector("dialog[open]")) {
          navigateForward();
        }
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === "ArrowLeft") {
        if (!document.querySelector("dialog[open]")) {
          e.preventDefault();
          navigateBack();
        }
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === "ArrowRight") {
        if (!document.querySelector("dialog[open]")) {
          e.preventDefault();
          navigateForward();
        }
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === "ArrowUp") {
        if (!document.querySelector("dialog[open]")) {
          e.preventDefault();
          navigateUp();
        }
        return;
      }
      if (
        e.key === "Backspace" &&
        !isTyping &&
        !e.defaultPrevented &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !document.querySelector("dialog[open]") &&
        !(e.target && e.target.closest && e.target.closest(".sfx-item"))
      ) {
        e.preventDefault();
        navigateBack();
      }
    });

    // Store & audio subscriptions
    bus.on("library:loaded", function () {
      navHistory = [{ mode: "home", binId: null }];
      navIndex = 0;
      tabs = [createTabState({ mode: "home", binId: null })];
      activeTabId = tabs[0].id;
      var loadedPrefs = store.getPrefs();
      applyUiScale(loadedPrefs.uiScale);
      if (OpenImport.Theme && typeof OpenImport.Theme.applyUiAppearance === "function") {
        OpenImport.Theme.applyUiAppearance(
          {
            themePreset: loadedPrefs.themePreset || "premiere",
            uiDensity: loadedPrefs.uiDensity || "normal",
            uiRadius: loadedPrefs.uiRadius || "rounded",
            liquidGlass: loadedPrefs.liquidGlass !== false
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
      syncToolbarFeatureUi();
      updateFilterControls();
      syncVolumeControls();
      if (imagePreview) {
        if (typeof imagePreview.setLightboxEnabled === "function") {
          imagePreview.setLightboxEnabled(loadedPrefs.imagePreviewEnabled !== false);
        }
        if (typeof imagePreview.setLightboxScale === "function") {
          imagePreview.setLightboxScale(
            typeof loadedPrefs.imagePreviewScale === "number" ? loadedPrefs.imagePreviewScale : 1
          );
        }
      }
      setCategoryDrawerOpen(Boolean(loadedPrefs.showCategoryBar), false);
      syncFallbackFileAcceptAttr();
      if (typeof sourcesDialog.isOpen === "function" && sourcesDialog.isOpen()) {
        sourcesDialog.render();
      }
      refreshLibraryView();
      setTimeout(function () {
        store.verifyLocalFiles();
      }, 650);
    });

    bus.on("library:changed", function () {
      discovery.changed();
      updateFilterControls();
      refreshLibraryView();
      if (typeof sourcesDialog.isOpen === "function" && sourcesDialog.isOpen()) {
        sourcesDialog.render();
      }
    });

    bus.on("bins:changed", function () {
      updateFilterControls();
      refreshLibraryView();
      if (typeof sourcesDialog.isOpen === "function" && sourcesDialog.isOpen()) {
        sourcesDialog.render();
      }
    });

    bus.on("sources:changed", function () {
      updateFilterControls();
      if (typeof sourcesDialog.isOpen === "function" && sourcesDialog.isOpen()) {
        sourcesDialog.render();
      }
    });

    bus.on("import:progress", function (payload) {
      if (importLoadingEl && !importLoadingEl.hidden && importLoadingSubEl && payload) {
        var count = payload.count || 0;
        var folder = payload.folder ? payload.folder + ": " : "";
        importLoadingSubEl.textContent = folder + count + " media file" + (count === 1 ? "" : "s") + " found...";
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

    function getCategoryPatchImpact(asset, patch) {
      if (!patch || typeof patch !== "object") {
        return { invalidate: true, refresh: true, forceWhenClosed: true };
      }
      var keys = Object.keys(patch);
      var invalidate = false;
      var refresh = false;
      var forceWhenClosed = false;
      var isAudio = !asset || (asset.mediaType !== "video" && asset.mediaType !== "image");
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (k === "favorite" || k === "lastUsedAt") {
          refresh = true;
          forceWhenClosed = true;
        } else if (k === "name" || k === "folder" || k === "mediaType" || k === "status" || k === "binId") {
          invalidate = true;
          refresh = true;
          forceWhenClosed = true;
        } else if (isAudio && (k === "peaks" || k === "durationSec")) {
          invalidate = true;
          refresh = true;
        }
      }
      return { invalidate: invalidate, refresh: refresh, forceWhenClosed: forceWhenClosed };
    }

    bus.on("asset:updated", function (payload) {
      if (payload && payload.asset) {
        if (OpenImport.Categories && typeof OpenImport.Categories.invalidate === "function") {
          var impact = getCategoryPatchImpact(payload.asset, payload.patch);
          if (impact.invalidate) {
            OpenImport.Categories.invalidate(payload.asset);
          }
          if (impact.refresh) {
            var drawerOpen = Boolean(catDrawerEl && catDrawerEl.classList.contains("is-open"));
            if (drawerOpen || activeCategory !== "all" || impact.forceWhenClosed) {
              scheduleChipRefresh();
            } else {
              chipsDirty = true;
            }
          }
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
      },
      true
    );

    // Mouse Back/Forward (XButton1 / XButton2) history navigation + waveform zoom separation.
    // Always suppress browser URL navigation; navigate Bin history on release ONLY when zero
    // wheel zoom happened while button 3 was held, and dedupe paired pointerup + mouseup.

    function onSideButtonDown(e) {
      if (!e) {
        return;
      }
      if (e.button === 3) {
        e.preventDefault();
        if (!mouseBackHeld) {
          mouseBackHeld = true;
          mouseBackConsumedByZoom = false;
        }
      } else if (e.button === 4) {
        e.preventDefault();
        mouseForwardHeld = true;
      }
    }

    function onSideButtonWheel(e) {
      if (!e) {
        return;
      }
      if ((typeof e.buttons === "number" && (e.buttons & 8) !== 0) || mouseBackHeld) {
        mouseBackConsumedByZoom = true;
      }
    }

    function onSideButtonUp(e) {
      if (!e) {
        return;
      }
      if (e.button === 3) {
        e.preventDefault();
        if (mouseBackHeld) {
          var consumedByZoom = mouseBackConsumedByZoom;
          mouseBackHeld = false;
          mouseBackConsumedByZoom = false;
          if (!consumedByZoom && !document.querySelector("dialog[open]")) {
            navigateBack();
          }
        }
      } else if (e.button === 4) {
        e.preventDefault();
        if (mouseForwardHeld) {
          mouseForwardHeld = false;
          if (!document.querySelector("dialog[open]")) {
            navigateForward();
          }
        }
      }
    }

    function onSideButtonAuxClick(e) {
      if (e && (e.button === 3 || e.button === 4)) {
        e.preventDefault();
        return false;
      }
    }

    function clearSideButtonState() {
      mouseBackHeld = false;
      mouseForwardHeld = false;
      mouseBackConsumedByZoom = false;
    }

    window.addEventListener("pointerdown", onSideButtonDown, true);
    window.addEventListener("mousedown", onSideButtonDown, true);
    window.addEventListener("wheel", onSideButtonWheel, { capture: true, passive: true });
    window.addEventListener("pointerup", onSideButtonUp, true);
    window.addEventListener("mouseup", onSideButtonUp, true);
    window.addEventListener("auxclick", onSideButtonAuxClick, true);
    window.addEventListener("pointercancel", clearSideButtonState, true);
    window.addEventListener("blur", clearSideButtonState);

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

    var updateDialogEl = document.getElementById("update-dialog");
    var updateCurrentVerEl = document.getElementById("update-dialog-current-ver");
    var updateNewVerEl = document.getElementById("update-dialog-new-ver");
    var updateTitleEl = document.getElementById("update-dialog-title");
    var updateSubEl = document.getElementById("update-dialog-sub");
    var updateNotesEl = document.getElementById("update-dialog-notes");
    var updateNowBtn = document.getElementById("btn-update-now");
    var updateLaterBtn = document.getElementById("btn-update-later");
    var updateSkipBtn = document.getElementById("btn-update-skip");
    var updateCloseBtn = document.getElementById("btn-update-close");
    var pendingUpdateDownloadUrl = "";
    var pendingUpdateVersion = "";
    var updateDialogCloseTimer = null;

    function isUpdateDialogOpen() {
      return Boolean(updateDialogEl && (updateDialogEl.open || updateDialogEl.hasAttribute("open")));
    }

    function finishCloseUpdateDialog() {
      if (!updateDialogEl) {
        return;
      }
      if (updateDialogCloseTimer) {
        clearTimeout(updateDialogCloseTimer);
        updateDialogCloseTimer = null;
      }
      if (typeof virtualList.cancelHover === "function") {
        virtualList.cancelHover();
      }
      stopAssetPreview();
      if (imagePreview) {
        imagePreview.hideLightbox();
      }
      updateDialogEl.classList.remove("is-closing");
      if (typeof updateDialogEl.close === "function" && updateDialogEl.open) {
        try {
          updateDialogEl.close();
        } catch (eClose) {}
      } else {
        updateDialogEl.removeAttribute("open");
      }
    }

    function closeUpdateDialog() {
      if (!updateDialogEl || !isUpdateDialogOpen()) {
        return;
      }
      if (updateDialogEl.classList.contains("is-closing")) {
        return;
      }
      updateDialogEl.classList.add("is-closing");
      if (updateDialogCloseTimer) {
        clearTimeout(updateDialogCloseTimer);
      }
      updateDialogCloseTimer = setTimeout(finishCloseUpdateDialog, 175);
    }

    function showUpdateDialog(info, opts) {
      if (!updateDialogEl || !info || !info.available) {
        return;
      }
      var forceShow = Boolean(opts && opts.force);
      var currentPrefs = store.getPrefs();
      var skippedVer = String(currentPrefs.skippedUpdateVersion || "");
      var nextVer = String(info.version || "");
      if (!forceShow && nextVer && skippedVer === nextVer) {
        return;
      }
      if (!forceShow && document.querySelector("dialog[open]")) {
        return;
      }

      if (updateDialogCloseTimer) {
        clearTimeout(updateDialogCloseTimer);
        updateDialogCloseTimer = null;
      }
      if (typeof virtualList.cancelHover === "function") {
        virtualList.cancelHover();
      }
      stopAssetPreview();
      if (imagePreview) {
        imagePreview.hideLightbox();
      }
      updateDialogEl.classList.remove("is-closing");

      pendingUpdateDownloadUrl = info.downloadUrl || info.releaseUrl || "";
      pendingUpdateVersion = nextVer;

      if (updateCurrentVerEl) {
        updateCurrentVerEl.textContent = "v" + (Config.version || "");
      }
      if (updateNewVerEl) {
        updateNewVerEl.textContent = "v" + nextVer;
      }
      if (updateTitleEl) {
        updateTitleEl.textContent = "Update Available";
      }
      if (updateSubEl) {
        updateSubEl.textContent = info.releaseName
          ? info.releaseName + " is ready to install."
          : "A newer version of openImport (v" + nextVer + ") is ready.";
      }
      if (updateNotesEl) {
        var notes = String(info.releaseNotes || "").trim();
        if (notes) {
          updateNotesEl.textContent = notes;
          updateNotesEl.hidden = false;
        } else {
          updateNotesEl.textContent = "";
          updateNotesEl.hidden = true;
        }
      }

      if (typeof updateDialogEl.showModal === "function") {
        if (!updateDialogEl.open) {
          try {
            updateDialogEl.showModal();
          } catch (eShowModal) {
            updateDialogEl.setAttribute("open", "open");
          }
        }
      } else {
        updateDialogEl.setAttribute("open", "open");
      }
    }

    if (updateNowBtn) {
      updateNowBtn.addEventListener("click", function () {
        var targetUrl = pendingUpdateDownloadUrl;
        closeUpdateDialog();
        if (targetUrl) {
          bridge.openExternalUrl(targetUrl);
        }
      });
    }

    if (updateLaterBtn) {
      updateLaterBtn.addEventListener("click", function () {
        closeUpdateDialog();
      });
    }

    if (updateCloseBtn) {
      updateCloseBtn.addEventListener("click", function () {
        closeUpdateDialog();
      });
    }

    if (updateSkipBtn) {
      updateSkipBtn.addEventListener("click", function () {
        if (pendingUpdateVersion) {
          store.updatePrefs({ skippedUpdateVersion: pendingUpdateVersion });
        }
        closeUpdateDialog();
        setStatus(
          pendingUpdateVersion
            ? "Skipped update notice for v" + pendingUpdateVersion + "."
            : "Update skipped.",
          ""
        );
      });
    }

    if (updateDialogEl) {
      updateDialogEl.addEventListener("cancel", function (e) {
        e.preventDefault();
        closeUpdateDialog();
      });
      updateDialogEl.addEventListener("click", function (e) {
        if (e.target === updateDialogEl) {
          closeUpdateDialog();
        }
      });
    }

    function runUpdateCheck() {
      var updateCfg = Config.updates;
      if (!updateCfg || !updateCfg.enabled || !OpenImport.Updater) {
        return;
      }
      OpenImport.Updater.checkForUpdate(updateCfg.repo, Config.version).then(function (info) {
        if (info && info.available) {
          showUpdateDialog(info, { force: false });
        }
      });
    }

    discovery = OpenImport.createDiscovery({
      store: store, bridge: bridge, selected: function(){ return selectedAssetId; },
      currentBin: function(){ return getCurrentRoute().binId; },
      folder: function(id){ if(store.getBin(id)){clearAllFiltersAndSearch(); navigateTo("bin",id,{clearSearch:true});} },
      place: placeAssetOnTimeline,
      filter: currentFilter, refresh: refreshLibraryView,
      update: function(a){ if (virtualList.getNodeForAsset(a.id)) virtualList.refreshAsset(store.getAsset(a.id)); },
      usageChanged: function(){
        var f = currentFilter();
        if (f && (f.type === "used" || f.type === "unused")) refreshLibraryView();
        else virtualList.render();
      },
      apply: function(filter) {
        if (filter && filter.type === "similar" && tabs.length < 12) {
          openNewTab({mode:"all"}, {discovery:filter});
          return;
        }
        var tab = getActiveTab();
        if (!tab) return;
        tab.discovery = filter;
        if (filter && filter.type === "similar") {
          clearAllFiltersAndSearch();
          tab.discovery = filter;
          navigateTo("all", null, {});
        } else refreshLibraryView();
      },
      actions: {
        search: ["Search","Ctrl+F",function(){ searchInput.focus(); searchInput.select(); }],
        files: ["Import files","Ctrl+I",function(){promptImportFiles();}],
        folder: ["Import folder","Ctrl+Shift+I",function(){promptImportFolder();}],
        newTab: ["New tab","Ctrl+T",function(){openNewTab({mode:"home"});}],
        close: ["Close tab","Ctrl+W",function(){if(tabs.length>1) closeTab(activeTabId);}],
        reveal: ["Show in Explorer","Ctrl+E",function(){var a=store.getAsset(selectedAssetId);if(a) revealAssetInExplorer(a);}],
        gain: ["Clip gain","G",function(){var a=store.getAsset(selectedAssetId);if(a) openGainDialog(a);}],
        all: ["All media","Ctrl+M",function(){navigateTo("all",null,{clearSearch:true});}]
      }
    });
    store.load();
    restoreTabs();
    sessionReady = true;
    discovery.start();
    listViewportEl.addEventListener("scroll",scheduleSession,{passive:true});
    window.addEventListener("beforeunload",persistSession);
    window.addEventListener("pagehide",persistSession);
    window.addEventListener("dragend",function(){setTimeout(discovery.rescan,1500);});
    document.addEventListener("visibilitychange",function(){
      if (document.hidden) persistSession();
      else discovery.rescan();
    });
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
