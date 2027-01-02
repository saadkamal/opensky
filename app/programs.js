const path = require("node:path");

// Electron reports `app.isPackaged` as true when the `electron` binary starts
// the app from source as well, so that flag alone can't tell a build from a
// checkout. `process.defaultApp` is only set for the checkout. Getting this
// wrong sends a checkout looking for the speech server and the model server
// inside Electron's own resources folder, where they never are.
function isSourceRun({ packaged, defaultApp }) {
  return !packaged || Boolean(defaultApp);
}

// Where the programs a build carries live: next to a build's resources, or in
// the checkout's vendor folder under the platform and CPU they were built for.
function folder({ source, name, platform, arch, resources, checkout }) {
  if (!source) return path.join(resources, name);
  const system =
    platform === "darwin" ? "mac" : platform === "win32" ? "win" : "linux";
  return path.join(checkout, "../vendor", name, system + "-" + arch);
}

module.exports = { isSourceRun, folder };
