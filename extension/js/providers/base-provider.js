(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});

  /**
   * Base contract for any openImport asset source provider.
   * Future features (such as PC folder/repository auto-detection, network share
   * sync, or custom SFX pack manifests) implement this interface and register
   * into `ProviderRegistry`.
   *
   * Provider contract:
   * - id: string
   * - label: string
   * - init(context): Promise<void> | void
   * - syncAll(): Promise<void> | void
   * - syncSource(sourceId): Promise<void> | void
   * - dispose(): void
   */
  function createProviderRegistry(context) {
    var providers = [];

    function register(provider) {
      if (!provider || !provider.id) {
        throw new Error("SourceProvider must define an `id`.");
      }
      providers.push(provider);
      if (typeof provider.init === "function") {
        provider.init(context);
      }
      return provider;
    }

    function getProvider(id) {
      for (var i = 0; i < providers.length; i++) {
        if (providers[i].id === id) {
          return providers[i];
        }
      }
      return null;
    }

    function getAll() {
      return providers.slice();
    }

    function syncAll() {
      var tasks = providers.map(function (p) {
        if (typeof p.syncAll === "function") {
          return Promise.resolve(p.syncAll());
        }
        return Promise.resolve();
      });
      return Promise.all(tasks);
    }

    function syncSource(sourceId) {
      var source = context.store.getSource(sourceId);
      if (!source) {
        return Promise.resolve();
      }
      var provider = getProvider(source.providerId);
      if (provider && typeof provider.syncSource === "function") {
        return Promise.resolve(provider.syncSource(sourceId));
      }
      return Promise.resolve();
    }

    function disposeAll() {
      for (var i = 0; i < providers.length; i++) {
        if (typeof providers[i].dispose === "function") {
          providers[i].dispose();
        }
      }
    }

    return {
      register: register,
      getProvider: getProvider,
      getAll: getAll,
      syncAll: syncAll,
      syncSource: syncSource,
      disposeAll: disposeAll
    };
  }

  OpenImport.createProviderRegistry = createProviderRegistry;
})(window);
