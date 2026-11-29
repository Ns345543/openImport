(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});

  function getCepRuntime() {
    return global.__adobe_cep__ || null;
  }

  function isCepRuntime() {
    return Boolean(getCepRuntime());
  }

  function getNodeRequire() {
    if (typeof global.require === "function") {
      return global.require;
    }
    if (global.cep_node && typeof global.cep_node.require === "function") {
      return global.cep_node.require;
    }
    return null;
  }

  function getNodeModule(name) {
    var req = getNodeRequire();
    if (!req) {
      return null;
    }
    try {
      return req(name);
    } catch (e) {
      return null;
    }
  }

  function isNodeAvailable() {
    return Boolean(getNodeModule("fs") && getNodeModule("path"));
  }

  function getUserDataDir() {
    var pathMod = getNodeModule("path");
    var osMod = getNodeModule("os");
    var fsMod = getNodeModule("fs");
    if (!pathMod || !osMod || !fsMod) {
      return "";
    }

    var folderName = OpenImport.Config.storage.appDataFolderName || "openImport";
    var baseDir = "";
    if (process && process.env && process.env.APPDATA) {
      baseDir = process.env.APPDATA;
    } else if (process && process.platform === "darwin") {
      baseDir = pathMod.join(osMod.homedir(), "Library", "Application Support");
    } else {
      baseDir = pathMod.join(osMod.homedir(), ".config");
    }

    var fullDir = pathMod.join(baseDir, folderName);
    try {
      if (!fsMod.existsSync(fullDir)) {
        fsMod.mkdirSync(fullDir, { recursive: true });
      }
      return fullDir;
    } catch (e) {
      return "";
    }
  }

  OpenImport.Env = {
    getCepRuntime: getCepRuntime,
    isCepRuntime: isCepRuntime,
    getNodeModule: getNodeModule,
    isNodeAvailable: isNodeAvailable,
    getUserDataDir: getUserDataDir
  };
})(window);
