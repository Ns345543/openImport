(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});

  var STEPS = [
    {
      id: "import",
      title: "Drop SFX Anywhere",
      desc: "Drag audio files or folders anywhere onto the panel, or click Import to build your bin."
    },
    {
      id: "hover",
      title: "Hover to Loop-Preview",
      desc: "Move your cursor over any waveform to audition it in a continuous loop."
    },
    {
      id: "trim",
      title: "Right-Drag for In / Out",
      desc: "Right-click and drag across a waveform to pick a slice. Single right-click clears it."
    },
    {
      id: "place",
      title: "Drag or Double-Click to Place",
      desc: "Drag onto your Premiere timeline or double-click to place on a free audio track. Star favorites to pin them on top."
    }
  ];

  function createSvgElement(tag, attrs) {
    var el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        el.setAttribute(k, String(attrs[k]));
      });
    }
    return el;
  }

  function buildSceneImport() {
    var stage = document.createElement("div");
    stage.className = "guide-scene guide-scene-import";

    var zone = document.createElement("div");
    zone.className = "gs-drop-zone";
    var zoneLabel = document.createElement("span");
    zoneLabel.className = "gs-drop-label";
    zoneLabel.textContent = "Drop to import";
    zone.appendChild(zoneLabel);

    var chip = document.createElement("div");
    chip.className = "gs-file-chip";
    var icon = createSvgElement("svg", { viewBox: "0 0 16 16", class: "gs-chip-icon" });
    icon.appendChild(createSvgElement("rect", { x: 2, y: 6, width: 2, height: 4, rx: 1, fill: "currentColor" }));
    icon.appendChild(createSvgElement("rect", { x: 6, y: 3, width: 2, height: 10, rx: 1, fill: "currentColor" }));
    icon.appendChild(createSvgElement("rect", { x: 10, y: 5, width: 2, height: 6, rx: 1, fill: "currentColor" }));
    chip.appendChild(icon);
    var chipText = document.createElement("span");
    chipText.textContent = "whoosh.wav";
    chip.appendChild(chipText);

    stage.appendChild(zone);
    stage.appendChild(chip);
    return stage;
  }

  function buildWaveformBars(className, count) {
    var wrap = document.createElement("div");
    wrap.className = className;
    var heights = [24, 42, 68, 92, 74, 52, 86, 60, 38, 56, 78, 46, 30, 44, 26];
    for (var i = 0; i < count; i++) {
      var bar = document.createElement("span");
      bar.className = "gs-wave-bar";
      bar.style.height = heights[i % heights.length] + "%";
      wrap.appendChild(bar);
    }
    return wrap;
  }

  function buildPointerSvg() {
    var ptr = createSvgElement("svg", { viewBox: "0 0 20 20", class: "gs-pointer" });
    ptr.appendChild(
      createSvgElement("path", {
        d: "M4 2.5 16 10.5 10.5 11.8 8.2 17.5Z",
        fill: "#f4f4f5",
        stroke: "#18181b",
        "stroke-width": "1.3",
        "stroke-linejoin": "round"
      })
    );
    return ptr;
  }

  function buildSceneHover() {
    var stage = document.createElement("div");
    stage.className = "guide-scene guide-scene-hover";

    var card = document.createElement("div");
    card.className = "gs-sfx-card";

    var meta = document.createElement("div");
    meta.className = "gs-card-head";
    var name = document.createElement("span");
    name.textContent = "Whoosh_01.wav";
    var loopBadge = document.createElement("span");
    loopBadge.className = "gs-loop-badge";
    loopBadge.textContent = "LOOP";
    meta.appendChild(name);
    meta.appendChild(loopBadge);

    var waveWrap = document.createElement("div");
    waveWrap.className = "gs-wave-wrap";
    waveWrap.appendChild(buildWaveformBars("gs-wave-bars", 15));
    var playhead = document.createElement("span");
    playhead.className = "gs-playhead";
    waveWrap.appendChild(playhead);

    card.appendChild(meta);
    card.appendChild(waveWrap);
    stage.appendChild(card);
    stage.appendChild(buildPointerSvg());
    return stage;
  }

  function buildSceneTrim() {
    var stage = document.createElement("div");
    stage.className = "guide-scene guide-scene-trim";

    var card = document.createElement("div");
    card.className = "gs-sfx-card";

    var waveWrap = document.createElement("div");
    waveWrap.className = "gs-wave-wrap";
    waveWrap.appendChild(buildWaveformBars("gs-wave-bars", 15));

    var selection = document.createElement("div");
    selection.className = "gs-trim-range";
    waveWrap.appendChild(selection);

    var rmbBadge = document.createElement("span");
    rmbBadge.className = "gs-rmb-badge";
    rmbBadge.textContent = "Right-Drag";

    card.appendChild(rmbBadge);
    card.appendChild(waveWrap);
    stage.appendChild(card);
    stage.appendChild(buildPointerSvg());
    return stage;
  }

  function buildScenePlace() {
    var stage = document.createElement("div");
    stage.className = "guide-scene guide-scene-place";

    var track = document.createElement("div");
    track.className = "gs-timeline-track";
    var trackLabel = document.createElement("span");
    trackLabel.className = "gs-track-label";
    trackLabel.textContent = "A1";
    var slot = document.createElement("div");
    slot.className = "gs-track-slot";
    var placedClip = document.createElement("div");
    placedClip.className = "gs-placed-clip";
    placedClip.textContent = "Whoosh_01.wav";
    slot.appendChild(placedClip);
    track.appendChild(trackLabel);
    track.appendChild(slot);

    var dragTile = document.createElement("div");
    dragTile.className = "gs-drag-tile";
    dragTile.textContent = "★ Whoosh_01";

    stage.appendChild(dragTile);
    stage.appendChild(track);
    return stage;
  }

  var SCENE_BUILDERS = {
    import: buildSceneImport,
    hover: buildSceneHover,
    trim: buildSceneTrim,
    place: buildScenePlace
  };

  /**
   * First-launch animated Quick Guide modal.
   * Shown once per user until dismissed, skipped, or completed.
   */
  function createOnboardingGuide(options) {
    var dialog = options.dialog;
    var stageEl = options.stageEl;
    var titleEl = options.titleEl;
    var descEl = options.descEl;
    var counterEl = options.counterEl;
    var dotsEl = options.dotsEl;
    var prevBtn = options.prevBtn;
    var nextBtn = options.nextBtn;
    var skipBtn = options.skipBtn;
    var store = options.store;

    var currentIndex = 0;
    var dotButtons = [];

    function renderDots() {
      dotsEl.innerHTML = "";
      dotButtons = STEPS.map(function (step, idx) {
        var dot = document.createElement("button");
        dot.type = "button";
        dot.className = "guide-dot";
        dot.setAttribute("aria-label", "Step " + (idx + 1) + ": " + step.title);
        dot.addEventListener("click", function () {
          goToStep(idx);
        });
        dotsEl.appendChild(dot);
        return dot;
      });
    }

    function goToStep(index) {
      currentIndex = Math.max(0, Math.min(STEPS.length - 1, index));
      var step = STEPS[currentIndex];

      stageEl.innerHTML = "";
      var builder = SCENE_BUILDERS[step.id];
      if (builder) {
        stageEl.appendChild(builder());
      }

      titleEl.textContent = step.title;
      descEl.textContent = step.desc;
      counterEl.textContent = currentIndex + 1 + " / " + STEPS.length;

      dotButtons.forEach(function (dot, idx) {
        dot.classList.toggle("is-active", idx === currentIndex);
        dot.setAttribute("aria-current", idx === currentIndex ? "step" : "false");
      });

      prevBtn.hidden = currentIndex === 0;
      nextBtn.textContent = currentIndex === STEPS.length - 1 ? "Get Started" : "Next";
    }

    function markSeenAndClose() {
      if (store && typeof store.updatePrefs === "function") {
        store.updatePrefs({ onboardingSeen: true });
      }
      if (dialog && dialog.open) {
        dialog.close();
      }
    }

    function open(startIndex) {
      if (!dialog) {
        return;
      }
      goToStep(typeof startIndex === "number" ? startIndex : 0);
      if (!dialog.open) {
        if (typeof dialog.showModal === "function") {
          dialog.showModal();
        } else {
          dialog.setAttribute("open", "open");
        }
      }
    }

    function showIfFirstTime() {
      var prefs = store && typeof store.getPrefs === "function" ? store.getPrefs() : null;
      if (prefs && prefs.onboardingSeen) {
        return false;
      }
      open(0);
      return true;
    }

    if (dialog) {
      renderDots();

      prevBtn.addEventListener("click", function () {
        if (currentIndex > 0) {
          goToStep(currentIndex - 1);
        }
      });

      nextBtn.addEventListener("click", function () {
        if (currentIndex < STEPS.length - 1) {
          goToStep(currentIndex + 1);
        } else {
          markSeenAndClose();
        }
      });

      skipBtn.addEventListener("click", markSeenAndClose);

      dialog.addEventListener("cancel", function (e) {
        e.preventDefault();
        markSeenAndClose();
      });

      dialog.addEventListener("click", function (e) {
        if (e.target === dialog) {
          markSeenAndClose();
        }
      });

      dialog.addEventListener("keydown", function (e) {
        if (e.key === "ArrowRight") {
          e.preventDefault();
          if (currentIndex < STEPS.length - 1) {
            goToStep(currentIndex + 1);
          }
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          if (currentIndex > 0) {
            goToStep(currentIndex - 1);
          }
        }
      });
    }

    return {
      open: open,
      showIfFirstTime: showIfFirstTime,
      close: markSeenAndClose
    };
  }

  OpenImport.createOnboardingGuide = createOnboardingGuide;
})(window);
