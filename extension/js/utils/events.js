(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});

  /**
   * Minimal pub/sub event bus so providers, store, audio engine,
   * Premiere bridge, and UI views stay decoupled.
   */
  function createEventBus() {
    var listeners = Object.create(null);

    function on(eventName, handler) {
      if (typeof handler !== "function") {
        return function () {};
      }
      if (!listeners[eventName]) {
        listeners[eventName] = [];
      }
      listeners[eventName].push(handler);
      return function unsubscribe() {
        off(eventName, handler);
      };
    }

    function once(eventName, handler) {
      var offFn = on(eventName, function wrapped(payload) {
        offFn();
        handler(payload);
      });
      return offFn;
    }

    function off(eventName, handler) {
      var list = listeners[eventName];
      if (!list) {
        return;
      }
      listeners[eventName] = list.filter(function (fn) {
        return fn !== handler;
      });
    }

    function emit(eventName, payload) {
      var list = listeners[eventName];
      if (!list || !list.length) {
        return;
      }
      var snapshot = list.slice();
      for (var i = 0; i < snapshot.length; i++) {
        try {
          snapshot[i](payload);
        } catch (err) {
          if (global.console && typeof global.console.error === "function") {
            global.console.error("openImport event error [" + eventName + "]:", err);
          }
        }
      }
    }

    return {
      on: on,
      once: once,
      off: off,
      emit: emit
    };
  }

  OpenImport.createEventBus = createEventBus;
})(window);
