(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Config = OpenImport.Config || {};

  var ACCENT_STORAGE_KEY = "openimport.accent.v1";
  var APPEARANCE_STORAGE_KEY = "openimport.appearance.v1";
  var DEFAULT_ACCENT = (Config.ui && Config.ui.defaultAccentColor) || "#e58e26";
  var currentPreset = "premiere";

  var PRESETS = [
    { name: "Premiere Amber", hex: "#e58e26" },
    { name: "Cobalt Blue", hex: "#3b82f6" },
    { name: "Electric Cyan", hex: "#06b6d4" },
    { name: "Emerald", hex: "#22c55e" },
    { name: "Violet", hex: "#a855f7" },
    { name: "Hot Pink", hex: "#ec4899" },
    { name: "Crimson", hex: "#ef4444" }
  ];

  var currentState = buildTokens(DEFAULT_ACCENT);
  var appliedHex = "";
  var themeStyleEl = null;
  var livePreview = false;

  function normalizeHex(input) {
    if (typeof input !== "string") {
      return DEFAULT_ACCENT;
    }
    var trimmed = input.trim();
    if (!trimmed) {
      return DEFAULT_ACCENT;
    }
    if (trimmed.charAt(0) !== "#") {
      trimmed = "#" + trimmed;
    }
    if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
      var r3 = trimmed.charAt(1);
      var g3 = trimmed.charAt(2);
      var b3 = trimmed.charAt(3);
      return ("#" + r3 + r3 + g3 + g3 + b3 + b3).toLowerCase();
    }
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
      return trimmed.toLowerCase();
    }
    return DEFAULT_ACCENT;
  }

  function isValidHex(input) {
    if (typeof input !== "string") {
      return false;
    }
    var trimmed = input.trim();
    if (trimmed.charAt(0) !== "#") {
      trimmed = "#" + trimmed;
    }
    return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed);
  }

  function hexToRgb(hex) {
    var clean = normalizeHex(hex).slice(1);
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16)
    };
  }

  function rgbToHex(r, g, b) {
    function part(n) {
      var clamped = Math.max(0, Math.min(255, Math.round(n)));
      var h = clamped.toString(16);
      return h.length === 1 ? "0" + h : h;
    }
    return "#" + part(r) + part(g) + part(b);
  }

  function mixRgb(a, b, amountB) {
    var w = Math.max(0, Math.min(1, amountB));
    return {
      r: Math.round(a.r * (1 - w) + b.r * w),
      g: Math.round(a.g * (1 - w) + b.g * w),
      b: Math.round(a.b * (1 - w) + b.b * w)
    };
  }

  function relativeLuminance(rgb) {
    function chan(v) {
      var s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * chan(rgb.r) + 0.7152 * chan(rgb.g) + 0.0722 * chan(rgb.b);
  }

  function rgbaStr(rgb, alpha) {
    return "rgba(" + rgb.r + ", " + rgb.g + ", " + rgb.b + ", " + alpha + ")";
  }

  function buildTokens(hexInput, preset) {
    var hex = normalizeHex(hexInput);
    var rgb = hexToRgb(hex);
    var lum = relativeLuminance(rgb);
    var p = preset || currentPreset || "premiere";

    var white = { r: 255, g: 255, b: 255 };
    var black = { r: 0, g: 0, b: 0 };
    var bgBase = p === "oled" ? { r: 10, g: 10, b: 14 } : p === "material" ? { r: 19, g: 21, b: 28 } : { r: 35, g: 35, b: 35 };
    var surfaceBase = p === "oled" ? { r: 16, g: 16, b: 22 } : p === "material" ? { r: 27, g: 30, b: 39 } : { r: 28, g: 28, b: 31 };

    var hoverRgb = mixRgb(rgb, white, lum > 0.65 ? 0.08 : 0.16);
    var pressRgb = mixRgb(rgb, black, 0.18);
    var focusRgb = mixRgb(rgb, white, lum < 0.25 ? 0.42 : 0.24);
    var activeSurface = mixRgb(bgBase, rgb, 0.14);
    var selectedSurface = mixRgb(surfaceBase, rgb, 0.09);

    // Material 3 tonal surface container ramp and semantic container roles
    var mdTintStrength = p === "material" ? 0.075 : p === "oled" ? 0.035 : 0.025;
    var mdSurface = p === "oled" ? { r: 10, g: 10, b: 14 } : mixRgb(bgBase, rgb, mdTintStrength * 0.65);
    var mdSurfaceLow = mixRgb(surfaceBase, rgb, mdTintStrength * 0.85);
    var mdSurfaceContainer = mixRgb(
      p === "oled" ? { r: 21, g: 21, b: 28 } : p === "material" ? { r: 33, g: 37, b: 48 } : { r: 42, g: 42, b: 46 },
      rgb,
      mdTintStrength
    );
    var mdSurfaceHigh = mixRgb(mdSurfaceContainer, white, p === "oled" ? 0.05 : 0.06);
    var mdSurfaceHighest = mixRgb(mdSurfaceContainer, white, p === "oled" ? 0.09 : 0.11);
    var mdPrimaryContainer = mixRgb(surfaceBase, rgb, p === "oled" ? 0.24 : 0.28);
    var mdOnPrimaryContainer = mixRgb(rgb, white, lum > 0.5 ? 0.62 : 0.78);
    var mdSecondaryContainer = mixRgb(
      p === "oled" ? { r: 28, g: 28, b: 36 } : p === "material" ? { r: 44, g: 49, b: 64 } : { r: 52, g: 52, b: 57 },
      rgb,
      p === "material" ? 0.14 : 0.08
    );

    var inkHex = lum > 0.34 ? "#14120f" : "#ffffff";

    return {
      hex: hex,
      r: rgb.r,
      g: rgb.g,
      b: rgb.b,
      inkHex: inkHex,
      hoverHex: rgbToHex(hoverRgb.r, hoverRgb.g, hoverRgb.b),
      pressHex: rgbToHex(pressRgb.r, pressRgb.g, pressRgb.b),
      focusHex: rgbToHex(focusRgb.r, focusRgb.g, focusRgb.b),
      softRgba: rgbaStr(rgb, 0.14),
      softStrongRgba: rgbaStr(rgb, 0.22),
      selectionRgba: rgbaStr(rgb, 0.32),
      borderRgba: rgbaStr(rgb, 0.56),
      glowRgba: rgbaStr(rgb, 0.24),
      surfaceActiveRgb: "rgb(" + activeSurface.r + ", " + activeSurface.g + ", " + activeSurface.b + ")",
      surfaceSelectedRgb: "rgb(" + selectedSurface.r + ", " + selectedSurface.g + ", " + selectedSurface.b + ")",
      mdSurfaceHex: rgbToHex(mdSurface.r, mdSurface.g, mdSurface.b),
      mdSurfaceLowHex: rgbToHex(mdSurfaceLow.r, mdSurfaceLow.g, mdSurfaceLow.b),
      mdSurfaceContainerHex: rgbToHex(mdSurfaceContainer.r, mdSurfaceContainer.g, mdSurfaceContainer.b),
      mdSurfaceHighHex: rgbToHex(mdSurfaceHigh.r, mdSurfaceHigh.g, mdSurfaceHigh.b),
      mdSurfaceHighestHex: rgbToHex(mdSurfaceHighest.r, mdSurfaceHighest.g, mdSurfaceHighest.b),
      mdPrimaryContainerHex: rgbToHex(mdPrimaryContainer.r, mdPrimaryContainer.g, mdPrimaryContainer.b),
      mdOnPrimaryContainerHex: rgbToHex(mdOnPrimaryContainer.r, mdOnPrimaryContainer.g, mdOnPrimaryContainer.b),
      mdSecondaryContainerHex: rgbToHex(mdSecondaryContainer.r, mdSecondaryContainer.g, mdSecondaryContainer.b),
      barPlayedRgba: rgbaStr(rgb, 0.96),
      barActiveWashRgba: rgbaStr(rgb, 0.36),
      barRangeActiveRgba: rgbaStr(rgb, 0.54)
    };
  }

  function getThemeStyleElement() {
    if (themeStyleEl && themeStyleEl.parentNode) {
      return themeStyleEl;
    }
    var doc = global.document;
    if (!doc || !doc.documentElement) {
      return null;
    }
    themeStyleEl = doc.getElementById("oi-theme-vars");
    if (!themeStyleEl) {
      themeStyleEl = doc.createElement("style");
      themeStyleEl.id = "oi-theme-vars";
      (doc.head || doc.documentElement).appendChild(themeStyleEl);
    }
    return themeStyleEl;
  }

  function tokensToCss(tokens) {
    // One stylesheet text update is much cheaper than 12 individual
    // style.setProperty calls, especially inside CEP's older Chromium.
    return (
      ":root{" +
      "--oi-accent:" + tokens.hex + ";" +
      "--oi-accent-hover:" + tokens.hoverHex + ";" +
      "--oi-accent-press:" + tokens.pressHex + ";" +
      "--oi-accent-ink:" + tokens.inkHex + ";" +
      "--oi-accent-soft:" + tokens.softRgba + ";" +
      "--oi-accent-soft-strong:" + tokens.softStrongRgba + ";" +
      "--oi-accent-selection:" + tokens.selectionRgba + ";" +
      "--oi-accent-border:" + tokens.borderRgba + ";" +
      "--oi-accent-glow:" + tokens.glowRgba + ";" +
      "--oi-surface-active:" + tokens.surfaceActiveRgb + ";" +
      "--oi-surface-selected:" + tokens.surfaceSelectedRgb + ";" +
      "--oi-md-surface:" + tokens.mdSurfaceHex + ";" +
      "--oi-md-surface-low:" + tokens.mdSurfaceLowHex + ";" +
      "--oi-md-surface-container:" + tokens.mdSurfaceContainerHex + ";" +
      "--oi-md-surface-high:" + tokens.mdSurfaceHighHex + ";" +
      "--oi-md-surface-highest:" + tokens.mdSurfaceHighestHex + ";" +
      "--oi-md-primary-container:" + tokens.mdPrimaryContainerHex + ";" +
      "--oi-md-on-primary-container:" + tokens.mdOnPrimaryContainerHex + ";" +
      "--oi-md-secondary-container:" + tokens.mdSecondaryContainerHex + ";" +
      "--oi-focus:" + tokens.focusHex + ";" +
      "}"
    );
  }

  function setLivePreview(flag) {
    livePreview = Boolean(flag);
    var root = global.document && global.document.documentElement;
    if (root) {
      root.classList.toggle("oi-theme-live", livePreview);
    }
  }

  function applyAccentColor(hexInput, opts) {
    var options = opts || {};
    var normalized = normalizeHex(hexInput);
    var isLive = options.live === true;

    if (options.live !== undefined) {
      setLivePreview(isLive);
    }

    var cssDirty = options.force === true || normalized !== appliedHex;
    var tokens = normalized === currentState.hex && !options.force ? currentState : buildTokens(normalized, currentPreset);
    currentState = tokens;

    if (cssDirty) {
      var styleEl = getThemeStyleElement();
      if (styleEl) {
        styleEl.textContent = tokensToCss(tokens);
        appliedHex = tokens.hex;
      }
    }

    // Live previews are intentionally not persisted: dragging a color picker
    // can fire dozens of input events per second.
    if (options.persist !== false && !isLive && global.localStorage) {
      try {
        global.localStorage.setItem(ACCENT_STORAGE_KEY, tokens.hex);
      } catch (e) {}
    }

    return tokens;
  }

  function getStoredAccent() {
    if (global.localStorage) {
      try {
        var saved = global.localStorage.getItem(ACCENT_STORAGE_KEY);
        if (saved && isValidHex(saved)) {
          return normalizeHex(saved);
        }
      } catch (e) {}
    }
    return DEFAULT_ACCENT;
  }

  function applyUiAppearance(cfg, opts) {
    var options = opts || {};
    var c = cfg || {};
    var preset = c.themePreset === "material" || c.themePreset === "oled" ? c.themePreset : "premiere";
    var radius = c.uiRadius === "sharp" || c.uiRadius === "pill" ? c.uiRadius : "rounded";
    var density = c.uiDensity === "compact" || c.uiDensity === "spacious" ? c.uiDensity : "normal";
    var liquidGlass = c.liquidGlass !== false;
    var presetChanged = preset !== currentPreset;
    currentPreset = preset;

    var doc = global.document && global.document.documentElement;
    if (doc) {
      doc.setAttribute("data-theme", preset);
      doc.setAttribute("data-radius", radius);
      doc.setAttribute("data-density", density);
      doc.setAttribute("data-liquid-glass", liquidGlass ? "on" : "off");
    }

    if (presetChanged || options.force) {
      applyAccentColor(currentState.hex, { force: true, persist: false });
    }

    if (options.persist !== false && global.localStorage) {
      try {
        global.localStorage.setItem(
          APPEARANCE_STORAGE_KEY,
          JSON.stringify({ themePreset: preset, uiRadius: radius, uiDensity: density, liquidGlass: liquidGlass })
        );
      } catch (e) {}
    }

    return { themePreset: preset, uiRadius: radius, uiDensity: density, liquidGlass: liquidGlass };
  }

  function getStoredAppearance() {
    if (global.localStorage) {
      try {
        var raw = global.localStorage.getItem(APPEARANCE_STORAGE_KEY);
        if (raw) {
          var parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object") {
            if (typeof parsed.liquidGlass !== "boolean") {
              parsed.liquidGlass = true;
            }
            return parsed;
          }
        }
      } catch (e) {}
    }
    return { themePreset: "premiere", uiRadius: "rounded", uiDensity: "normal", liquidGlass: true };
  }

  function initEarly() {
    applyUiAppearance(getStoredAppearance(), { persist: false, force: false });
    return applyAccentColor(getStoredAccent(), { persist: false });
  }

  function getAccent() {
    return currentState;
  }

  OpenImport.Theme = {
    DEFAULT_ACCENT: DEFAULT_ACCENT,
    PRESETS: PRESETS,
    normalizeHex: normalizeHex,
    isValidHex: isValidHex,
    applyAccentColor: applyAccentColor,
    applyUiAppearance: applyUiAppearance,
    getStoredAppearance: getStoredAppearance,
    setLivePreview: setLivePreview,
    getAccent: getAccent,
    getStoredAccent: getStoredAccent,
    initEarly: initEarly
  };

  initEarly();
})(window);
