(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});

  var AUDIO_EXTENSIONS = [
    "wav",
    "mp3",
    "aiff",
    "aif",
    "flac",
    "ogg",
    "opus",
    "m4a",
    "aac",
    "wma",
    "caf",
    "alac",
    "bwf"
  ];

  var VIDEO_EXTENSIONS = [
    "mp4",
    "mov",
    "mkv",
    "avi",
    "webm",
    "m4v",
    "mxf",
    "mpg",
    "mpeg",
    "ts",
    "mts",
    "m2ts",
    "flv",
    "wmv"
  ];

  function mergeExtensions(first, second) {
    var seen = Object.create(null);
    var merged = [];
    var lists = [first || [], second || []];
    for (var i = 0; i < lists.length; i++) {
      for (var j = 0; j < lists[i].length; j++) {
        var ext = String(lists[i][j] || "").trim().toLowerCase();
        if (ext && !seen[ext]) {
          seen[ext] = true;
          merged.push(ext);
        }
      }
    }
    return merged;
  }

  /**
   * Central customizable configuration for openImport.
   * Edit values here or override via `window.OpenImport.Config` before boot.
   */
  OpenImport.Config = {
    appName: "openImport",
    bundleId: "com.openimport.sfx",
    version: "3.0.0",

    // Audio & video formats accepted during file dialogs, drops, and folder scans.
    // Premiere Pro supports standard PCM/compressed audio and native/container video formats.
    audioExtensions: AUDIO_EXTENSIONS,
    videoExtensions: VIDEO_EXTENSIONS,
    supportedExtensions: mergeExtensions(AUDIO_EXTENSIONS, VIDEO_EXTENSIONS),

    // Premiere Pro ExtendScript timeline placement options.
    premiere: {
      binName: "openImport",
      legacyBinName: "openImport SFX",
      preferTargetedTrack: true,
      createTrackIfOccupied: true
    },

    // GitHub release update check.
    updates: {
      enabled: true,
      repo: "Ns345543/openImport",
      startupDelayMs: 1200
    },

    // UI and virtual list defaults.
    ui: {
      layoutMode: "list", // "list" | "waves"
      sortBy: "name-asc", // "name-asc" | "name-desc"
      defaultAccentColor: "#e58e26",
      hideDuplicates: true,
      rowHeightPx: 46,
      videoRowHeightPx: 92,
      waveTileHeightPx: 82,
      videoTileHeightPx: 152,
      waveTileMinWidthPx: 142,
      overscanRows: 6,
      waveformBars: 640,
      searchDebounceMs: 90,
      defaultVolume: 0.85,
      hoverPlayDelayMs: 45,
      maxConcurrentWaveformDecodes: 1,
      maxWaveformDecodeBytes: 25 * 1024 * 1024 // Skip decoding huge long stems automatically
    },

    // Persistence settings.
    storage: {
      localStorageKey: "openimport.library.v1",
      prefsStorageKey: "openimport.prefs.v1",
      appDataFolderName: "openImport",
      libraryFileName: "library.json",
      waveformDbName: "openimport_waveforms_v1",
      // Waveform peaks are already cached in IndexedDB. Keeping them out of
      // library.json makes saves/startup dramatically faster for big libraries.
      persistWaveformPeaks: false
    },

    // Folder watching and future PC repository auto-detection settings.
    // Extend `RepositoryDetector` in `js/providers/folder-watcher-provider.js`
    // to automatically discover SFX folders or Git/asset repositories on disk.
    sources: {
      watchAddedFolders: true,
      watchDebounceMs: 450,
      pollIntervalMs: 0, // Set e.g. 15000 for periodic polling fallback on network drives
      ignoredDirectories: [
        ".git",
        ".svn",
        ".hg",
        "node_modules",
        "__MACOSX",
        ".Trash",
        "$RECYCLE.BIN"
      ],
      repositoryDetector: {
        enabled: false, // Flip to true once custom PC scan roots are configured
        searchRoots: [], // e.g. ["D:/SFX", "C:/Users/Name/SoundLibraries"]
        markerFiles: [".git", "openimport.json", "sfx-pack.json"],
        maxScanDepth: 3
      }
    }
  };
})(window);
