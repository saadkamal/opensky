const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { compileFunction } = require("node:vm");
const { EventEmitter } = require("node:events");

// A mark (label, box, line) is drawn for the person to look at. Ending the
// request must not wipe it the instant the action finishes: finish() invalidates
// the run in flight but leaves the overlay to its own clear timer. Only a full
// stop() clears the marks.
function desk() {
  const state = { sent: [], ovSent: [] };
  const driver = {
    typing: () => false,
    move() {},
    async click() {},
    async press() {},
    keyboardTarget: async () => "editor",
  };
  const ipcMain = new EventEmitter();
  ipcMain.handle = () => {};
  const bounds = { x: 0, y: 0, width: 1000, height: 1000 };
  const mocks = {
    electron: {
      app: { requestSingleInstanceLock: () => false, quit() {}, on() {} },
      ipcMain,
      globalShortcut: { unregister() {}, isRegistered: () => false },
      screen: {
        getPrimaryDisplay: () => ({ bounds }),
        getAllDisplays: () => [{ bounds }],
        getCursorScreenPoint: () => ({ x: 500, y: 500 }),
        dipToScreenPoint: (point) => point,
      },
    },
    "./native": driver,
    "./linux": { linux: () => driver },
    "./updates": { Updates: class {} },
    "./controls/platform": { platformAccess: () => ({ close() {} }) },
    "./controls/front": { frontApp: () => null },
    "./controls/review": {
      reviewing: () => false,
      patchMatches: (a, b) => a === b,
      async approve() {
        return true;
      },
    },
    "node:timers/promises": { setTimeout: async () => {} },
  };
  const filename = require.resolve("../app/main");
  const load = createRequire(filename);
  const boot = compileFunction(
    readFileSync(filename, "utf8") +
      `
      bar = { isDestroyed: () => false, isFocused: () => false,
        webContents: { send: (...args) => state.sent.push(args) } };
      visibility = { park: () => false, restore() {} };
      guard.read = async () => "frame";
      overlay = { isDestroyed: () => false, isVisible: () => true,
        setBounds() {}, showInactive() {}, hide() {},
        webContents: { send: (...args) => state.ovSent.push(args) } };
      return { mark, finish, stop, epochAt: () => epoch,
        quiet: () => {
          clearTimeout(idleTimer);
          idleTimer = 0;
          clearTimeout(clearMarks);
          clearTimeout(pointerTimer);
          clearMarks = pointerTimer = 0;
        } };`,
    ["require", "process", "state"],
    { filename },
  );
  const api = boot(
    (name) => mocks[name] ?? load(name),
    { platform: "linux", env: {}, argv: [] },
    state,
  );
  return Object.assign(state, api);
}

const label = { action: "label", text: "Hello", x: 500, y: 400 };

test("ending a request keeps the marks it drew for the person", () => {
  const d = desk();
  d.mark(label);
  assert.equal(d.ovSent.at(-1)[0], "mark");
  const before = d.epochAt();
  d.finish("Done");
  d.quiet();
  assert.equal(
    d.ovSent.some(([channel]) => channel === "clear"),
    false,
    "finish() must not wipe a mark the request just drew",
  );
  assert.ok(d.epochAt() > before, "finish() must still end the run in flight");
});

test("a full stop still clears the marks", () => {
  const d = desk();
  d.mark(label);
  d.stop();
  d.quiet();
  assert.ok(
    d.ovSent.some(([channel]) => channel === "clear"),
    "stop() must clear the overlay",
  );
});
