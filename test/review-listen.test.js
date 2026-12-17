const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");

// Regression test for the "listen is not a function" crash (m02244 screenshot).
// When main.js passed `listen: false` (instead of undefined), the painted
// handler in review.js crashed with "TypeError: listen is not a function"
// because optional chaining `?.` only short-circuits on null/undefined.
// This test verifies review.js handles non-function listen values safely.

function loadReview(electron) {
  const filename = join(__dirname, "../app/controls/review.js");
  const context = vm.createContext({
    require(name) {
      if (name === "electron") return electron;
      if (name === "node:path") return require("node:path");
      if (name === "./question") return require("../app/controls/question");
      if (name === "../visibility") return require("../app/visibility");
      throw new Error("Unexpected require: " + name);
    },
    module: { exports: {} },
    exports: {},
    process: { platform: "linux" },
    setTimeout,
    clearTimeout,
    console,
    __dirname: join(__dirname, "../app/controls"),
  });
  vm.runInContext(readFileSync(filename, "utf8"), context, { filename });
  return context.module.exports;
}

test("approve does not crash when listen is false", async () => {
  const ipcMain = new EventEmitter();
  ipcMain.handle = () => {};
  ipcMain.off = EventEmitter.prototype.removeListener;

  let paintedHandler = null;
  const originalOn = ipcMain.on.bind(ipcMain);
  ipcMain.on = (channel, handler) => {
    if (channel === "opensky:painted") paintedHandler = handler;
    originalOn(channel, handler);
  };

  const panelMethods = {
    isDestroyed: () => false,
    showInactive() {},
    destroy() {},
    setVisibleOnAllWorkspaces() {},
    setAlwaysOnTop() {},
    setContentProtection() {},
    on() {},
    webContents: {
      send() {},
      once() {},
      on() {},
      setWindowOpenHandler() {},
      mainFrame: {},
    },
  };

  class BrowserWindow {
    constructor() {
      Object.assign(this, panelMethods);
      this.loadFile = () => Promise.resolve();
    }
  }

  const electron = {
    BrowserWindow,
    ipcMain,
    globalShortcut: { register: () => true, unregister() {} },
    screen: {
      getPrimaryDisplay: () => ({
        workArea: { x: 0, y: 0, width: 1920, height: 1080 },
      }),
    },
    nativeImage: {
      createFromDataURL: () => {
        const img = {
          getSize: () => ({ width: 100, height: 100 }),
          isEmpty: () => false,
          crop: () => img,
          resize: () => img,
          toBitmap: () => new Uint8Array(40000),
          toDataURL: () => "data:image/png;base64,xxx",
        };
        return img;
      },
    },
  };

  const { approve } = loadReview(electron);

  const controller = new AbortController();
  const proposal = {
    step: { action: "click", x: 500, y: 500 },
    frame: "data:image/png;base64,xxx",
    signal: controller.signal,
    item: { name: "Test button" },
  };

  const tr = (key) => key;

  // This should not throw, even though listen is false (not undefined).
  const result = approve(proposal, tr, { listen: false });

  // Wait for the Promise to settle so the painted handler is registered.
  await new Promise((resolve) => setImmediate(resolve));

  // Trigger the painted handler, which is where the crash occurred.
  assert.ok(paintedHandler, "painted handler should be registered");
  assert.doesNotThrow(() => {
    paintedHandler({ sender: {}, senderFrame: {} });
  }, "painted handler should not crash with listen=false");

  // Clean up: abort the signal to cancel the approval.
  controller.abort();
  await result.catch(() => {});
});
