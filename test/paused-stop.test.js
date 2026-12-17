const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { compileFunction } = require("node:vm");
const { EventEmitter } = require("node:events");

// "Paused. You took over." ends the request, so nothing may keep acting
// behind the panel, and the panel's Stop button has to be a real stop.
// The batch dispatcher and Guard run here on a stub desktop.
function desk() {
  const state = { dispatched: [], sent: [], gate: null };
  const driver = {
    typing: () => false,
    move() {},
    async click() {
      state.inClick = true;
      if (state.gate) {
        const gate = state.gate;
        state.gate = null;
        await gate;
      }
      state.dispatched.push("click");
    },
    async press(key) {
      state.dispatched.push(key);
    },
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
  // Skip native startup; keep the real dispatcher, Guard and stop path.
  const boot = compileFunction(
    readFileSync(filename, "utf8") +
      `
      bar = { isDestroyed: () => false, isFocused: () => false,
        webContents: { send: (...args) => state.sent.push(args) } };
      visibility = { park: () => false, restore() {} };
      guard.read = async () => "frame";
      return { act, finish, ipcMain, bar, epochAt: () => epoch,
        quiet: () => { clearTimeout(idleTimer); idleTimer = 0; } };`,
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

const tick = () => new Promise((resolve) => setImmediate(resolve));
const click = { action: "click", x: 500, y: 500 };
const click2 = { action: "click", x: 600, y: 500 };

test("pausing a request stops the run in flight", async () => {
  const d = desk();
  let release;
  d.gate = new Promise((resolve) => (release = resolve));
  const run = d.act([click, click2]);
  for (let i = 0; i < 40 && !d.inClick; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(d.inClick, "the click should be in flight before the pause");
  const epochBefore = d.epochAt();
  d.finish("Paused. You took over.", "paused");
  assert.ok(d.epochAt() > epochBefore, "pausing must invalidate the run");
  release();
  await run.catch(() => {});
  await tick();
  assert.deepEqual(d.dispatched, ["click"]);
  d.quiet();
});

test("the paused panel's Stop ends the request", async () => {
  const d = desk();
  d.ipcMain.emit("next", { sender: d.bar.webContents }, "stop");
  assert.ok(
    d.sent.some((entry) => entry[0] === "ui" && entry[1] === "reset"),
    "stop should reset the bar",
  );
});
