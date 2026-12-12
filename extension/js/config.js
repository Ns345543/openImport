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

  var IMAGE_EXTENSIONS = [
    "png",
    "jpg",
    "jpeg",
    "webp",
    "gif",
    "bmp",
    "svg",
    "tif",
    "tiff",
    "tga",
    "psd",
    "ai",
    "eps",
    "avif",
    "heic",
    "heif",
    "ico",
    "jfif",
    "exr",
    "dpx",
    "cin",
    "raw",
    "dng",
    "cr2",
    "cr3",
    "nef",
    "arw"
  ];
  var MOGRT_EXTENSIONS = ["mogrt"];

  function mergeExtensions() {
    var seen = Object.create(null);
    var merged = [];
    for (var i = 0; i < arguments.length; i++) {
      var list = arguments[i] || [];
      for (var j = 0; j < list.length; j++) {
        var ext = String(list[j] || "").trim().toLowerCase();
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
    version: "3.4.0",

    // Audio, video & image formats accepted during file dialogs, drops, and folder scans.
    // Premiere Pro supports standard PCM/compressed audio, native video containers, and stills/graphics.
    audioExtensions: AUDIO_EXTENSIONS,
    videoExtensions: VIDEO_EXTENSIONS,
    imageExtensions: IMAGE_EXTENSIONS,
    mogrtExtensions: MOGRT_EXTENSIONS,
    supportedExtensions: mergeExtensions(AUDIO_EXTENSIONS, VIDEO_EXTENSIONS, IMAGE_EXTENSIONS, MOGRT_EXTENSIONS),

    getActiveAudioExtensions: function (enabledFormats) {
      if (!Array.isArray(enabledFormats)) {
        return AUDIO_EXTENSIONS.slice();
      }
      var allowed = Object.create(null);
      for (var i = 0; i < enabledFormats.length; i++) {
        var norm = String(enabledFormats[i] || "").trim().toLowerCase();
        if (norm) {
          allowed[norm] = true;
        }
      }
      var result = [];
      for (var j = 0; j < AUDIO_EXTENSIONS.length; j++) {
        if (allowed[AUDIO_EXTENSIONS[j]]) {
          result.push(AUDIO_EXTENSIONS[j]);
        }
      }
      return result;
    },

    getActiveSupportedExtensions: function (enabledAudioFormats) {
      var activeAudio = this.getActiveAudioExtensions(enabledAudioFormats);
      var mogrt = Array.isArray(this.mogrtExtensions) ? this.mogrtExtensions : [];
      return mergeExtensions(activeAudio, VIDEO_EXTENSIONS, IMAGE_EXTENSIONS, mogrt);
    },

    // Premiere Pro ExtendScript timeline placement options.
    premiere: {
      binName: "openImport",
      legacyBinName: "openImport SFX",
      preferTargetedTrack: true,
      createTrackIfOccupied: true,
      imageDurationSec: 0, // 0 = Premiere Pro default still image duration
      defaultVideoImportMode: "both" // "both" | "video" | "audio"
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
      imageRowHeightPx: 68,
      videoRowHeightPx: 92,
      waveTileHeightPx: 82,
      imageTileHeightPx: 144,
      videoTileHeightPx: 152,
      waveTileMinWidthPx: 142,
      overscanRows: 6,
      waveformBars: 640,
      searchDebounceMs: 90,
      defaultVolume: 0.85,
      hoverPlayDelayMs: 45,
      maxConcurrentWaveformDecodes: 2,
      maxWaveformDecodeBytes: 25 * 1024 * 1024, // Use streaming WAV parser above this; probe metadata for huge compressed audio
      videoThumbnailWidth: 224,
      videoThumbnailHeight: 126,
      videoThumbnailMaxCache: 260,
      imageThumbnailMaxDim: 280,
      imageThumbnailMaxCache: 320,
      backgroundResumeDelayMs: 90,
      scrollSettleDelayMs: 90
    },

    // Persistence settings.
    storage: {
      localStorageKey: "openimport.library.v1",
      prefsStorageKey: "openimport.prefs.v1",
      appDataFolderName: "openImport",
      libraryFileName: "library.json",
      waveformDbName: "openimport_waveforms_v1",
      waveformDbVersion: 2,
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
