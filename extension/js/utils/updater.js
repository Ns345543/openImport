(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});

  function parseVersion(raw) {
    var clean = String(raw || "")
      .trim()
      .replace(/^v/i, "")
      .split("-")[0];
    var parts = clean.split(".");
    return [
      parseInt(parts[0], 10) || 0,
      parseInt(parts[1], 10) || 0,
      parseInt(parts[2], 10) || 0
    ];
  }

  function compareVersions(a, b) {
    var pa = parseVersion(a);
    var pb = parseVersion(b);
    for (var i = 0; i < 3; i++) {
      if (pa[i] > pb[i]) {
        return 1;
      }
      if (pa[i] < pb[i]) {
        return -1;
      }
    }
    return 0;
  }

  function pickDownloadUrl(release) {
    if (!release || typeof release !== "object") {
      return "";
    }
    var assets = Array.isArray(release.assets) ? release.assets : [];
    for (var i = 0; i < assets.length; i++) {
      var asset = assets[i];
      if (asset && /\.zxp$/i.test(String(asset.name || "")) && asset.browser_download_url) {
        return String(asset.browser_download_url);
      }
    }
    return release.html_url ? String(release.html_url) : "";
  }

  /**
   * Checks GitHub Releases API for a newer version than currentVersion.
   * Resolves with { available: false } silently on network/offline errors.
   */
  function checkForUpdate(repo, currentVersion) {
    if (!repo || typeof global.fetch !== "function") {
      return Promise.resolve({ available: false });
    }
    var apiUrl = "https://api.github.com/repos/" + repo + "/releases/latest";
    return global
      .fetch(apiUrl, {
        headers: {
          Accept: "application/vnd.github+json"
        },
        cache: "no-store"
      })
      .then(function (resp) {
        if (!resp || !resp.ok) {
          return null;
        }
        return resp.json();
      })
      .then(function (release) {
        if (!release || !release.tag_name || release.draft || release.prerelease) {
          return { available: false };
        }
        var tagName = String(release.tag_name);
        var version = tagName.replace(/^v/i, "");
        if (compareVersions(version, currentVersion) <= 0) {
          return { available: false, version: version };
        }
        var downloadUrl = pickDownloadUrl(release);
        if (!downloadUrl) {
          return { available: false };
        }
        return {
          available: true,
          version: version,
          tagName: tagName,
          downloadUrl: downloadUrl,
          releaseUrl: release.html_url ? String(release.html_url) : downloadUrl
        };
      })
      .catch(function () {
        return { available: false };
      });
  }

  OpenImport.Updater = {
    parseVersion: parseVersion,
    compareVersions: compareVersions,
    pickDownloadUrl: pickDownloadUrl,
    checkForUpdate: checkForUpdate
  };
})(window);
