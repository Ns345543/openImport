(function (global) {
  "use strict";

  var OpenImport = (global.OpenImport = global.OpenImport || {});
  var Env = OpenImport.Env;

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

  function fetchJsonViaNodeHttps(url, redirectsLeft) {
    var httpsMod = Env && typeof Env.getNodeModule === "function" ? Env.getNodeModule("https") : null;
    if (!httpsMod || typeof httpsMod.get !== "function") {
      return null;
    }
    return new Promise(function (resolve, reject) {
      var req = httpsMod.get(
        url,
        {
          headers: {
            Accept: "application/vnd.github+json",
            "User-Agent": "openImport-CEP"
          }
        },
        function (res) {
          var status = res.statusCode || 0;
          if ((status === 301 || status === 302 || status === 307 || status === 308) && res.headers && res.headers.location && redirectsLeft > 0) {
            res.resume();
            fetchJsonViaNodeHttps(res.headers.location, redirectsLeft - 1).then(resolve, reject);
            return;
          }
          if (status < 200 || status >= 300) {
            res.resume();
            reject(new Error("GitHub API returned HTTP " + status));
            return;
          }
          var chunks = [];
          res.on("data", function (chunk) {
            chunks.push(chunk);
          });
          res.on("end", function () {
            try {
              var text = Buffer.concat(chunks).toString("utf8");
              resolve(JSON.parse(text));
            } catch (eParse) {
              reject(eParse);
            }
          });
        }
      );
      req.setTimeout(8000, function () {
        req.destroy(new Error("Update check timed out."));
      });
      req.on("error", reject);
    });
  }

  function fetchLatestReleaseJson(apiUrl) {
    var nodePromise = fetchJsonViaNodeHttps(apiUrl, 3);
    if (nodePromise) {
      return nodePromise;
    }
    if (typeof global.fetch !== "function") {
      return Promise.reject(new Error("Network fetch unavailable."));
    }
    return global
      .fetch(apiUrl, {
        headers: {
          Accept: "application/vnd.github+json"
        },
        cache: "no-store"
      })
      .then(function (resp) {
        if (!resp || !resp.ok) {
          throw new Error("GitHub API returned HTTP " + (resp ? resp.status : 0));
        }
        return resp.json();
      });
  }

  function summarizeReleaseNotes(rawBody) {
    var text = String(rawBody || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/^#{1,6}\s*/gm, "")
      .replace(/^\s*[-*+]\s+/gm, "• ")
      .replace(/\r\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (text.length > 360) {
      text = text.slice(0, 357).replace(/\s+\S*$/, "") + "...";
    }
    return text;
  }

  /**
   * Checks GitHub Releases API for a newer version than currentVersion.
   * Uses Node https inside CEP (avoiding browser CORS/User-Agent issues) and falls back to fetch.
   */
  function checkForUpdate(repo, currentVersion) {
    if (!repo) {
      return Promise.resolve({ available: false, error: "No repository configured." });
    }
    var apiUrl = "https://api.github.com/repos/" + repo + "/releases/latest";
    return fetchLatestReleaseJson(apiUrl)
      .then(function (release) {
        if (!release || !release.tag_name || release.draft || release.prerelease) {
          return { available: false, version: currentVersion };
        }
        var tagName = String(release.tag_name);
        var version = tagName.replace(/^v/i, "");
        if (compareVersions(version, currentVersion) <= 0) {
          return { available: false, version: version };
        }
        var downloadUrl = pickDownloadUrl(release);
        if (!downloadUrl) {
          return { available: false, version: version };
        }
        return {
          available: true,
          version: version,
          tagName: tagName,
          releaseName: release.name ? String(release.name) : "",
          releaseNotes: summarizeReleaseNotes(release.body),
          downloadUrl: downloadUrl,
          releaseUrl: release.html_url ? String(release.html_url) : downloadUrl
        };
      })
      .catch(function (err) {
        return {
          available: false,
          error: err && err.message ? err.message : "Could not check for updates."
        };
      });
  }

  OpenImport.Updater = {
    parseVersion: parseVersion,
    compareVersions: compareVersions,
    pickDownloadUrl: pickDownloadUrl,
    checkForUpdate: checkForUpdate
  };
})(window);
