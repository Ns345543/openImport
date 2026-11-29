(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var openInstances = [];

  function closeAllExcept(exceptInstance) {
    for (var i = 0; i < openInstances.length; i++) {
      if (openInstances[i] !== exceptInstance) {
        openInstances[i].close(true);
      }
    }
  }

  /**
   * Accessible custom animated dark dropdown menu replacing native OS <select> popups.
   * Renders button trigger + animated floating listbox menu with keyboard & viewport clamping.
   */
  function createCustomSelect(options) {
    var mount = options.mount;
    var ariaLabel = options.ariaLabel || "Select option";
    var id = options.id || "";
    var align = options.align || "left";
    var selectOptions = Array.isArray(options.options) ? options.options.slice() : [];
    var value = options.value !== undefined ? String(options.value) : (selectOptions[0] ? String(selectOptions[0].value) : "");
    var isOpen = false;
    var changeListeners = [];
    if (typeof options.onChange === "function") {
      changeListeners.push(options.onChange);
    }

    var root = document.createElement("div");
    root.className = "oi-select" + (options.className ? " " + options.className : "");
    if (id) {
      root.id = id;
    }

    var trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "oi-select-trigger";
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    trigger.setAttribute("aria-label", ariaLabel);

    var labelSpan = document.createElement("span");
    labelSpan.className = "oi-select-label";

    var chevron = document.createElement("span");
    chevron.className = "oi-select-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.innerHTML =
      '<svg class="icon-xs" viewBox="0 0 12 12" focusable="false"><path d="M2.8 4.4 6 7.6l3.2-3.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    trigger.appendChild(labelSpan);
    trigger.appendChild(chevron);

    var menu = document.createElement("div");
    menu.className = "oi-select-menu" + (align === "right" ? " is-align-right" : "");
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-label", ariaLabel);
    menu.hidden = true;

    root.appendChild(trigger);
    root.appendChild(menu);

    if (mount) {
      mount.innerHTML = "";
      mount.appendChild(root);
    }

    function findSelectedOption() {
      for (var i = 0; i < selectOptions.length; i++) {
        if (String(selectOptions[i].value) === value) {
          return selectOptions[i];
        }
      }
      return selectOptions[0] || { value: "", label: "" };
    }

    function syncTriggerText() {
      var activeOpt = findSelectedOption();
      if (activeOpt) {
        value = String(activeOpt.value);
        labelSpan.textContent = activeOpt.label;
        trigger.title = activeOpt.title || activeOpt.label;
      } else {
        labelSpan.textContent = "";
        trigger.title = "";
      }
    }

    function renderMenuOptions() {
      menu.innerHTML = "";
      for (var i = 0; i < selectOptions.length; i++) {
        (function (opt) {
          var isSelected = String(opt.value) === value;
          var btn = document.createElement("button");
          btn.type = "button";
          btn.className = "oi-select-option" + (isSelected ? " is-selected" : "");
          btn.setAttribute("role", "option");
          btn.setAttribute("data-value", String(opt.value));
          btn.setAttribute("aria-selected", isSelected ? "true" : "false");
          if (opt.title) {
            btn.title = opt.title;
          }

          var textEl = document.createElement("span");
          textEl.className = "oi-select-option-text";
          textEl.textContent = opt.label;

          var dotEl = document.createElement("span");
          dotEl.className = "oi-select-option-mark";
          dotEl.setAttribute("aria-hidden", "true");
          dotEl.innerHTML =
            '<svg viewBox="0 0 12 12" focusable="false"><path d="M2.2 6.2 4.9 8.8 9.8 3.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

          btn.appendChild(textEl);
          btn.appendChild(dotEl);

          btn.addEventListener("click", function (e) {
            e.stopPropagation();
            var nextVal = String(opt.value);
            var changed = nextVal !== value;
            setValue(nextVal, true);
            close();
            if (e.detail === 0) {
              trigger.focus();
            }
            if (changed) {
              emitChange();
            }
          });

          menu.appendChild(btn);
        })(selectOptions[i]);
      }
    }

    function emitChange() {
      for (var i = 0; i < changeListeners.length; i++) {
        changeListeners[i](value);
      }
    }

    function clampMenuViewport() {
      menu.style.left = "";
      menu.style.right = "";
      var rect = menu.getBoundingClientRect();
      var vw = global.innerWidth || document.documentElement.clientWidth || 360;
      if (rect.right > vw - 6) {
        menu.style.left = "auto";
        menu.style.right = "0";
      } else if (rect.left < 6) {
        menu.style.left = "0";
        menu.style.right = "auto";
      }
    }

    function open() {
      if (isOpen || root.hidden) {
        return;
      }
      closeAllExcept(api);
      renderMenuOptions();
      isOpen = true;
      menu.hidden = false;
      root.classList.add("is-open");
      trigger.setAttribute("aria-expanded", "true");
      clampMenuViewport();
    }

    function close(skipFocusCheck) {
      if (!isOpen) {
        return;
      }
      isOpen = false;
      root.classList.remove("is-open");
      trigger.setAttribute("aria-expanded", "false");
      menu.hidden = true;
      if (!skipFocusCheck && document.activeElement && menu.contains(document.activeElement)) {
        trigger.focus();
      }
    }

    function toggle() {
      if (isOpen) {
        close();
      } else {
        open();
      }
    }

    function setOptions(nextOptions, preferredValue) {
      selectOptions = Array.isArray(nextOptions) ? nextOptions.slice() : [];
      if (preferredValue !== undefined) {
        value = String(preferredValue);
      }
      syncTriggerText();
      if (isOpen) {
        renderMenuOptions();
      }
    }

    function setValue(nextVal, silent) {
      var prev = value;
      value = String(nextVal);
      syncTriggerText();
      if (isOpen) {
        renderMenuOptions();
      }
      if (!silent && value !== prev) {
        emitChange();
      }
    }

    function getValue() {
      return value;
    }

    function setHidden(flag) {
      root.hidden = Boolean(flag);
      if (root.hidden) {
        close(true);
      }
    }

    function onChange(listener) {
      if (typeof listener === "function") {
        changeListeners.push(listener);
      }
    }

    function moveFocus(delta) {
      var btns = Array.prototype.slice.call(menu.querySelectorAll(".oi-select-option"));
      if (!btns.length) {
        return;
      }
      var currentIdx = btns.indexOf(document.activeElement);
      if (currentIdx === -1) {
        currentIdx = btns.findIndex(function (b) {
          return b.classList.contains("is-selected");
        });
      }
      var nextIdx = currentIdx < 0 ? 0 : (currentIdx + delta + btns.length) % btns.length;
      btns[nextIdx].focus();
    }

    trigger.addEventListener("click", function (e) {
      e.stopPropagation();
      toggle();
    });

    trigger.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (!isOpen) {
          open();
          var selected = menu.querySelector(".oi-select-option.is-selected") || menu.querySelector(".oi-select-option");
          if (selected) {
            selected.focus();
          }
        } else {
          moveFocus(e.key === "ArrowUp" ? -1 : 1);
        }
      } else if (e.key === "Escape") {
        close();
      }
    });

    menu.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        moveFocus(1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        moveFocus(-1);
      } else if (e.key === "Home") {
        e.preventDefault();
        var first = menu.querySelector(".oi-select-option");
        if (first) first.focus();
      } else if (e.key === "End") {
        e.preventDefault();
        var all = menu.querySelectorAll(".oi-select-option");
        if (all.length) all[all.length - 1].focus();
      } else if (e.key === "Escape" || e.key === "Tab") {
        close();
        if (e.key === "Escape") {
          trigger.focus();
        }
      }
    });

    document.addEventListener("pointerdown", function (e) {
      if (isOpen && !root.contains(e.target)) {
        close(true);
      }
    });

    syncTriggerText();

    var api = {
      el: root,
      trigger: trigger,
      menu: menu,
      open: open,
      close: close,
      setOptions: setOptions,
      setValue: setValue,
      getValue: getValue,
      setHidden: setHidden,
      onChange: onChange
    };

    Object.defineProperty(api, "value", {
      get: function () {
        return value;
      },
      set: function (v) {
        setValue(v, true);
      }
    });

    Object.defineProperty(api, "hidden", {
      get: function () {
        return root.hidden;
      },
      set: function (v) {
        setHidden(v);
      }
    });

    openInstances.push(api);
    return api;
  }

  OpenImport.createCustomSelect = createCustomSelect;
})(window);
