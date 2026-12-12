(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});

  function hexToRgba(hex, alpha) {
    if (typeof hex !== "string") {
      return "";
    }
    var clean = hex.trim().replace(/^#/, "");
    if (/^[0-9a-fA-F]{3}$/.test(clean)) {
      clean =
        clean.charAt(0) + clean.charAt(0) +
        clean.charAt(1) + clean.charAt(1) +
        clean.charAt(2) + clean.charAt(2);
    }
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
      return "";
    }
    var r = parseInt(clean.slice(0, 2), 16);
    var g = parseInt(clean.slice(2, 4), 16);
    var b = parseInt(clean.slice(4, 6), 16);
    return "rgba(" + r + ", " + g + ", " + b + ", " + alpha + ")";
  }

  function formatBinCounts(stats) {
    if (!stats) {
      return "Empty";
    }
    var folders = stats.subfolderCount || 0;
    var items = stats.totalCount || 0;
    if (folders === 0 && items === 0) {
      return "Empty";
    }
    var parts = [];
    if (folders > 0) {
      parts.push(folders + (folders === 1 ? " folder" : " folders"));
    }
    if (items > 0) {
      parts.push(items + (items === 1 ? " item" : " items"));
    }
    return parts.join(" · ");
  }

  function createSvgElement(viewBox, className, nodes) {
    var svgNS = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(svgNS, "svg");
    if (className) {
      svg.setAttribute("class", className);
    }
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    for (var i = 0; i < nodes.length; i++) {
      var spec = nodes[i];
      var el = document.createElementNS(svgNS, spec.tag || "path");
      var keys = Object.keys(spec);
      for (var k = 0; k < keys.length; k++) {
        if (keys[k] !== "tag") {
          el.setAttribute(keys[k], spec[keys[k]]);
        }
      }
      svg.appendChild(el);
    }
    return svg;
  }

  function folderShoulderSvg() {
    var svg = createSvgElement("0 0 16 20", "bin-tab-shoulder", [
      {
        d: "M0 0 H1.5 C6.5 0 9.5 19.5 16 19.5 L16 20 L0 20 Z",
        fill: "currentColor",
        class: "bin-tab-shoulder-fill"
      },
      {
        d: "M0 0.6 H1.5 C6.5 0.6 9.5 19.4 16 19.4",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1.1",
        class: "bin-tab-shoulder-stroke"
      }
    ]);
    svg.setAttribute("preserveAspectRatio", "none");
    return svg;
  }

  function mediaSlipSvg(kindTag) {
    if (kindTag === "MGT") {
      return createSvgElement("0 0 56 20", "bin-slip-svg", [
        { tag: "rect", x: "9", y: "2", width: "38", height: "13.5", rx: "2", fill: "none", stroke: "currentColor", "stroke-width": "1.2", opacity: "0.88" },
        { tag: "rect", x: "14", y: "5", width: "12", height: "7.5", rx: "1", fill: "currentColor", opacity: "0.85" },
        { tag: "rect", x: "29", y: "5.2", width: "13", height: "2.2", rx: "0.8", fill: "currentColor", opacity: "0.9" },
        { tag: "rect", x: "29", y: "9.5", width: "9", height: "2.2", rx: "0.8", fill: "currentColor", opacity: "0.55" }
      ]);
    }
    if (kindTag === "IMG") {
      return createSvgElement("0 0 56 20", "bin-slip-svg", [
        { tag: "rect", x: "11", y: "2", width: "34", height: "13.5", rx: "1.6", fill: "none", stroke: "currentColor", "stroke-width": "1.2", opacity: "0.86" },
        { tag: "circle", cx: "20", cy: "6.4", r: "1.65", fill: "currentColor", opacity: "0.9" },
        { d: "M14.5 13.5 L23.5 8.2 L29 11.4 L34.5 6.8 L41.5 13.5 Z", fill: "currentColor", opacity: "0.88" }
      ]);
    }
    if (kindTag === "VID") {
      return createSvgElement("0 0 56 20", "bin-slip-svg", [
        { tag: "rect", x: "5", y: "2", width: "3", height: "2.2", rx: "0.7", fill: "currentColor", opacity: "0.7" },
        { tag: "rect", x: "5", y: "6.5", width: "3", height: "2.2", rx: "0.7", fill: "currentColor", opacity: "0.7" },
        { tag: "rect", x: "5", y: "11", width: "3", height: "2.2", rx: "0.7", fill: "currentColor", opacity: "0.55" },
        { tag: "rect", x: "48", y: "2", width: "3", height: "2.2", rx: "0.7", fill: "currentColor", opacity: "0.7" },
        { tag: "rect", x: "48", y: "6.5", width: "3", height: "2.2", rx: "0.7", fill: "currentColor", opacity: "0.7" },
        { tag: "rect", x: "48", y: "11", width: "3", height: "2.2", rx: "0.7", fill: "currentColor", opacity: "0.55" },
        { tag: "rect", x: "11", y: "2", width: "34", height: "13", rx: "1.6", fill: "none", stroke: "currentColor", "stroke-width": "1.2", opacity: "0.85" },
        { d: "M25.5 5.4 L31.5 8.5 L25.5 11.6 Z", fill: "currentColor", opacity: "0.95" }
      ]);
    }
    if (kindTag === "MIX") {
      return createSvgElement("0 0 56 20", "bin-slip-svg", [
        { tag: "rect", x: "7", y: "6", width: "2.2", height: "6", rx: "1", fill: "currentColor", opacity: "0.65" },
        { tag: "rect", x: "11", y: "3.5", width: "2.2", height: "11", rx: "1", fill: "currentColor", opacity: "0.92" },
        { tag: "rect", x: "15", y: "5", width: "2.2", height: "8", rx: "1", fill: "currentColor", opacity: "0.78" },
        { tag: "rect", x: "19", y: "7", width: "2.2", height: "4", rx: "1", fill: "currentColor", opacity: "0.55" },
        { tag: "rect", x: "27", y: "2.5", width: "22", height: "12", rx: "1.5", fill: "none", stroke: "currentColor", "stroke-width": "1.2", opacity: "0.8" },
        { d: "M35.5 5.6 L40.5 8.5 L35.5 11.4 Z", fill: "currentColor", opacity: "0.94" }
      ]);
    }
    if (kindTag === "BGM") {
      return createSvgElement("0 0 56 20", "bin-slip-svg", [
        { tag: "rect", x: "7", y: "7", width: "2.2", height: "5", rx: "1", fill: "currentColor", opacity: "0.55" },
        { tag: "rect", x: "11.5", y: "5", width: "2.2", height: "9", rx: "1", fill: "currentColor", opacity: "0.78" },
        { tag: "rect", x: "16", y: "3.5", width: "2.2", height: "12", rx: "1", fill: "currentColor", opacity: "0.95" },
        { tag: "rect", x: "20.5", y: "5.5", width: "2.2", height: "8", rx: "1", fill: "currentColor", opacity: "0.82" },
        { tag: "rect", x: "25", y: "4", width: "2.2", height: "11", rx: "1", fill: "currentColor", opacity: "0.9" },
        { tag: "rect", x: "29.5", y: "6", width: "2.2", height: "7", rx: "1", fill: "currentColor", opacity: "0.68" },
        { tag: "rect", x: "34", y: "3.5", width: "2.2", height: "12", rx: "1", fill: "currentColor", opacity: "0.94" },
        { tag: "rect", x: "38.5", y: "5.5", width: "2.2", height: "8", rx: "1", fill: "currentColor", opacity: "0.78" },
        { tag: "rect", x: "43", y: "6.5", width: "2.2", height: "6", rx: "1", fill: "currentColor", opacity: "0.58" },
        { tag: "rect", x: "47.5", y: "7.5", width: "2.2", height: "4", rx: "1", fill: "currentColor", opacity: "0.48" }
      ]);
    }
    return createSvgElement("0 0 56 20", "bin-slip-svg", [
      { tag: "rect", x: "8", y: "8", width: "2.2", height: "4", rx: "1", fill: "currentColor", opacity: "0.45" },
      { tag: "rect", x: "12.5", y: "5.5", width: "2.2", height: "9", rx: "1", fill: "currentColor", opacity: "0.7" },
      { tag: "rect", x: "17", y: "3", width: "2.2", height: "14", rx: "1", fill: "currentColor", opacity: "0.94" },
      { tag: "rect", x: "21.5", y: "4.5", width: "2.2", height: "11", rx: "1", fill: "currentColor", opacity: "0.85" },
      { tag: "rect", x: "26", y: "2.5", width: "2.2", height: "15", rx: "1", fill: "currentColor", opacity: "0.98" },
      { tag: "rect", x: "30.5", y: "5", width: "2.2", height: "10", rx: "1", fill: "currentColor", opacity: "0.8" },
      { tag: "rect", x: "35", y: "6.5", width: "2.2", height: "7", rx: "1", fill: "currentColor", opacity: "0.62" },
      { tag: "rect", x: "39.5", y: "7.5", width: "2.2", height: "5", rx: "1", fill: "currentColor", opacity: "0.5" },
      { tag: "rect", x: "44", y: "8", width: "2.2", height: "4", rx: "1", fill: "currentColor", opacity: "0.4" }
    ]);
  }

  function renameIconSvg() {
    return createSvgElement("0 0 14 14", "icon-xs", [
      {
        d: "M9.8 2.2a1.2 1.2 0 0 1 1.7 0l.3.3a1.2 1.2 0 0 1 0 1.7L5.1 10.9 2.2 11.8l.9-2.9L9.8 2.2Z",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1.25",
        "stroke-linejoin": "round"
      }
    ]);
  }

  function deleteIconSvg() {
    return createSvgElement("0 0 14 14", "icon-xs", [
      {
        d: "M2.8 4h8.4M5.4 4V2.7c0-.4.3-.7.7-.7h1.8c.4 0 .7.3.7.7V4M4.1 4l.5 7.1c0 .5.4.9.9.9h3c.5 0 .9-.4.9-.9L9.9 4",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1.25",
        "stroke-linecap": "round",
        "stroke-linejoin": "round"
      }
    ]);
  }

  function openChevronSvg() {
    return createSvgElement("0 0 12 12", "bin-open-chevron", [
      {
        d: "M4.5 2.5 8 6 4.5 9.5",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1.45",
        "stroke-linecap": "round",
        "stroke-linejoin": "round"
      }
    ]);
  }

  function createBinGrid(options) {
    var container = options.container;
    var store = options.store;
    var compact = Boolean(options.compact);
    var onOpenBin = options.onOpenBin || function () {};
    var onRenameBin = options.onRenameBin || function () {};
    var onDeleteBin = options.onDeleteBin || function () {};
    var onDropFilesToBin = options.onDropFilesToBin || function () {};
    var onMoveAssetToBin = options.onMoveAssetToBin || function () {};
    var onBinDragStateChange = options.onBinDragStateChange || function () {};
    var getDraggingAssetId = options.getDraggingAssetId || function () { return ""; };

    function hasType(types, targetType) {
      if (!types) {
        return false;
      }
      for (var i = 0; i < types.length; i++) {
        if (types[i] === targetType) {
          return true;
        }
      }
      return false;
    }

    function getDragKind(dt) {
      if (!dt) {
        return getDraggingAssetId() ? "asset" : "";
      }
      if (hasType(dt.types, "application/x-openimport-asset-id") || getDraggingAssetId()) {
        return "asset";
      }
      if (hasType(dt.types, "Files") || (dt.files && dt.files.length > 0)) {
        return "files";
      }
      return "";
    }

    function clearDropTargets() {
      if (!container) {
        return;
      }
      var active = container.querySelectorAll(".bin-card.is-drop-target");
      for (var i = 0; i < active.length; i++) {
        active[i]._dragDepth = 0;
        active[i].classList.remove("is-drop-target");
      }
    }

    function buildCard(bin) {
      var stats = store && typeof store.getBinStats === "function" ? store.getBinStats(bin.id) : null;
      var kindTag = (stats && stats.kindTag) || "SFX";
      var countsText = formatBinCounts(stats);
      var totalItems = stats ? stats.totalCount || 0 : 0;
      var subFolders = stats ? stats.subfolderCount || 0 : 0;
      var isEmpty = totalItems === 0 && subFolders === 0;

      var card = document.createElement("div");
      card.className =
        "bin-card" +
        (compact ? " is-subbin" : "") +
        (bin.color ? " has-custom-color" : "") +
        (isEmpty ? " is-empty" : "");
      card.setAttribute("role", "button");
      card.setAttribute("tabindex", "0");
      card.setAttribute("data-bin-id", bin.id);
      card.setAttribute("data-kind", kindTag);
      card.setAttribute("aria-label", bin.name + ", " + kindTag + ", " + countsText);

      if (bin.color) {
        card.style.setProperty("--bin-custom-color", bin.color);
        var tabTint = hexToRgba(bin.color, 0.14);
        var borderTint = hexToRgba(bin.color, 0.42);
        if (tabTint) {
          card.style.setProperty("--bin-custom-tint", tabTint);
        }
        if (borderTint) {
          card.style.setProperty("--bin-custom-border", borderTint);
        }
      }

      // Sculpted back plate + stepped folder tab ear + recessed media sleeve
      var tabRow = document.createElement("div");
      tabRow.className = "bin-tab-row";

      var tabEar = document.createElement("div");
      tabEar.className = "bin-tab-ear";

      var tabSpine = document.createElement("span");
      tabSpine.className = "bin-tab-spine";
      tabSpine.setAttribute("aria-hidden", "true");

      var kindBadge = document.createElement("span");
      kindBadge.className = "bin-kind-badge";
      kindBadge.setAttribute("data-kind", kindTag);
      kindBadge.textContent = kindTag;

      tabEar.appendChild(tabSpine);
      tabEar.appendChild(kindBadge);
      tabEar.appendChild(folderShoulderSvg());

      var backSleeve = document.createElement("div");
      backSleeve.className = "bin-back-sleeve";
      backSleeve.setAttribute("aria-hidden", "true");

      if (!isEmpty) {
        var mediaSlip = document.createElement("div");
        mediaSlip.className = "bin-peek-slip";
        mediaSlip.setAttribute("data-kind", kindTag);
        mediaSlip.appendChild(mediaSlipSvg(kindTag));
        backSleeve.appendChild(mediaSlip);
      }

      var actions = document.createElement("div");
      actions.className = "bin-card-actions";

      var renameBtn = document.createElement("button");
      renameBtn.type = "button";
      renameBtn.className = "bin-action-btn";
      renameBtn.setAttribute("data-action", "rename");
      renameBtn.setAttribute("aria-label", "Rename " + bin.name);
      renameBtn.title = "Rename (F2)";
      renameBtn.appendChild(renameIconSvg());

      var deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "bin-action-btn is-danger";
      deleteBtn.setAttribute("data-action", "delete");
      deleteBtn.setAttribute("aria-label", "Delete " + bin.name);
      deleteBtn.title = "Delete (Del)";
      deleteBtn.appendChild(deleteIconSvg());

      actions.appendChild(renameBtn);
      actions.appendChild(deleteBtn);

      tabRow.appendChild(tabEar);
      tabRow.appendChild(backSleeve);
      tabRow.appendChild(actions);

      // Matte tactile front folder pocket faceplate
      var frontPocket = document.createElement("div");
      frontPocket.className = "bin-front-pocket";

      var nameEl = document.createElement("div");
      nameEl.className = "bin-card-name";
      nameEl.textContent = bin.name;
      nameEl.title = bin.rootPath ? bin.name + " (" + bin.rootPath + ")" : bin.name;

      var footerRow = document.createElement("div");
      footerRow.className = "bin-card-footer";

      var metaEl = document.createElement("div");
      metaEl.className = "bin-card-meta";
      metaEl.textContent = countsText;

      footerRow.appendChild(metaEl);
      footerRow.appendChild(openChevronSvg());

      frontPocket.appendChild(nameEl);
      frontPocket.appendChild(footerRow);

      card.appendChild(tabRow);
      card.appendChild(frontPocket);

      function stopBtnEvent(e) {
        e.stopPropagation();
      }

      renameBtn.addEventListener("pointerdown", stopBtnEvent);
      renameBtn.addEventListener("dblclick", stopBtnEvent);
      renameBtn.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        onRenameBin(bin);
      });

      deleteBtn.addEventListener("pointerdown", stopBtnEvent);
      deleteBtn.addEventListener("dblclick", stopBtnEvent);
      deleteBtn.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        onDeleteBin(bin);
      });

      card.addEventListener("mousedown", function (e) {
        if (e.button === 1 && !(e.target && e.target.closest && e.target.closest(".bin-card-actions"))) {
          e.preventDefault();
        }
      });

      card.addEventListener("auxclick", function (e) {
        if (e.button !== 1) {
          return;
        }
        if (e.target && e.target.closest && e.target.closest(".bin-card-actions")) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onOpenBin(bin, e);
      });

      card.addEventListener("click", function (e) {
        if (e.target && e.target.closest && e.target.closest(".bin-card-actions")) {
          return;
        }
        onOpenBin(bin, e);
      });

      card.addEventListener("keydown", function (e) {
        if (e.key === "F2") {
          e.preventDefault();
          e.stopPropagation();
          onRenameBin(bin);
          return;
        }
        if (e.key === "Delete") {
          e.preventDefault();
          e.stopPropagation();
          onDeleteBin(bin);
          return;
        }
        if ((e.key === "Enter" || e.key === " ") && e.target === card) {
          e.preventDefault();
          onOpenBin(bin);
        }
      });

      card.addEventListener("dragenter", function (e) {
        var kind = getDragKind(e.dataTransfer);
        if (!kind) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        var others = container ? container.querySelectorAll(".bin-card.is-drop-target") : [];
        for (var i = 0; i < others.length; i++) {
          if (others[i] !== card) {
            others[i]._dragDepth = 0;
            others[i].classList.remove("is-drop-target");
          }
        }
        card._dragDepth = (card._dragDepth || 0) + 1;
        card.classList.add("is-drop-target");
        onBinDragStateChange(true, bin);
      });

      card.addEventListener("dragover", function (e) {
        var kind = getDragKind(e.dataTransfer);
        if (!kind) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) {
          var allowed = String(e.dataTransfer.effectAllowed || "");
          e.dataTransfer.dropEffect =
            kind === "asset" && (!allowed || /move|all|uninitialized/i.test(allowed))
              ? "move"
              : "copy";
        }
        if (!card.classList.contains("is-drop-target")) {
          card.classList.add("is-drop-target");
          onBinDragStateChange(true, bin);
        }
      });

      card.addEventListener("dragleave", function (e) {
        if (!card.classList.contains("is-drop-target")) {
          return;
        }
        e.stopPropagation();
        if (e.relatedTarget && card.contains(e.relatedTarget)) {
          return;
        }
        card._dragDepth = Math.max(0, (card._dragDepth || 1) - 1);
        if (card._dragDepth === 0 || !e.relatedTarget || !card.contains(e.relatedTarget)) {
          card._dragDepth = 0;
          card.classList.remove("is-drop-target");
          if (!container || !container.querySelector(".bin-card.is-drop-target")) {
            onBinDragStateChange(false, null);
          }
        }
      });

      card.addEventListener("drop", function (e) {
        var kind = getDragKind(e.dataTransfer);
        if (!kind) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        clearDropTargets();
        onBinDragStateChange(false, null);

        if (kind === "asset") {
          var assetId = "";
          if (e.dataTransfer && typeof e.dataTransfer.getData === "function") {
            try {
              assetId = e.dataTransfer.getData("application/x-openimport-asset-id") || "";
            } catch (errGet) {}
          }
          if (!assetId) {
            assetId = getDraggingAssetId() || "";
          }
          if (assetId) {
            onMoveAssetToBin(bin, assetId);
          }
        } else {
          onDropFilesToBin(bin, e.dataTransfer);
        }
      });

      return card;
    }

    function render(bins) {
      if (!container) {
        return;
      }
      var list = Array.isArray(bins) ? bins : [];
      container.textContent = "";
      if (!list.length) {
        return;
      }
      var frag = document.createDocumentFragment();
      for (var i = 0; i < list.length; i++) {
        frag.appendChild(buildCard(list[i]));
      }
      container.appendChild(frag);
    }

    return {
      render: render,
      clearDropTargets: clearDropTargets
    };
  }

  OpenImport.BinGrid = {
    formatBinCounts: formatBinCounts,
    hexToRgba: hexToRgba
  };
  OpenImport.createBinGrid = createBinGrid;
})(window);
