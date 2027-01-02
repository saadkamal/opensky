const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { folder, isSourceRun } = require("../app/programs");

// The speech server and the model server are not in a checkout until someone
// builds them, and never inside Electron's own resources folder.
test("a checkout started by the electron binary is not a build", () => {
  assert.equal(isSourceRun({ packaged: false, defaultApp: true }), true);
  // Electron also reports `isPackaged` as true here, which is the whole bug.
  assert.equal(isSourceRun({ packaged: true, defaultApp: true }), true);
  assert.equal(isSourceRun({ packaged: true, defaultApp: false }), false);
  assert.equal(isSourceRun({ packaged: true }), false);
});

test("a checkout reads its programs from the vendor folder", () => {
  const checkout = path.join(path.sep, "somewhere", "opensky", "app");
  assert.equal(
    folder({
      source: true,
      name: "whisper",
      platform: "win32",
      arch: "x64",
      resources: path.join(path.sep, "electron", "resources"),
      checkout,
    }),
    path.join(path.sep, "somewhere", "opensky", "vendor", "whisper", "win-x64"),
  );
  assert.equal(
    folder({
      source: true,
      name: "llama",
      platform: "darwin",
      arch: "arm64",
      resources: path.join(path.sep, "electron", "resources"),
      checkout,
    }),
    path.join(path.sep, "somewhere", "opensky", "vendor", "llama", "mac-arm64"),
  );
});

test("a build reads its programs from the resources folder", () => {
  assert.equal(
    folder({
      source: false,
      name: "whisper",
      platform: "win32",
      arch: "x64",
      resources: path.join(path.sep, "app", "resources"),
      checkout: path.join(path.sep, "somewhere", "opensky", "app"),
    }),
    path.join(path.sep, "app", "resources", "whisper"),
  );
});
