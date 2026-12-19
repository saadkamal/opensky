const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { compileFunction } = require("node:vm");
const { EventEmitter } = require("node:events");
const { Pointer, Unseen } = require("../app/pointer");

// Run the opt-in streaming path on a synthetic screen so Opensky's marks
// cannot masquerade as target changes. No real desktop or provider is used.
function desktop({ platform = "win32", argv = ["--stream-overlays"] } = {}) {
  const state = {
    screen: "desktop",
    visible: false,
    opacity: 1,
    marks: [],
    reads: [],
  };
  const bounds = { x: 0, y: 0, width: 1000, height: 1000 };
  const ipcMain = new EventEmitter();
  ipcMain.handle = () => {};
  const mocks = {
    electron: {
      app: { requestSingleInstanceLock: () => false, quit() {}, on() {} },
      ipcMain,
      screen: {
        getPrimaryDisplay: () => ({ bounds }),
        dipToScreenRect: (_, rect) => rect,
        getCursorScreenPoint: () => ({ x: 500, y: 500 }),
      },
    },
    "./native": { leftOut: () => true },
    "./updates": { Updates: class {} },
    "./controls/platform": {
      platformAccess: () => ({ close() {}, run: async () => null }),
    },
    "./controls/review": {
      reviewing: () => false,
      patchMatches: (a, b) => a === b,
      approve: assert.fail,
    },
    "./pointer": {
      Pointer,
      Unseen: class extends Unseen {
        constructor(options) {
          super({ ...options, delay: async () => state.onDelay?.() });
        }
      },
    },
    "node:timers/promises": { setTimeout: async () => {} },
  };
  const filename = require.resolve("../app/main");
  const load = createRequire(filename);
  const boot = compileFunction(
    readFileSync(filename, "utf8") +
      `
    config = { reviewMode: "never" };
    bar = { isDestroyed: () => false };
    overlay = {
      isDestroyed: () => false, isVisible: () => state.visible,
      setContentProtection(value) { state.protected = value; },
      getNativeWindowHandle() { return Buffer.alloc(0); },
      setBounds() {},
      showInactive() { state.visible = true; },
      hide() { state.visible = false; },
      setOpacity(value) { state.opacity = value; },
      webContents: { send(name, step) { if (step) state.marks.push(step.action); } },
    };
    toBar = (_, name, data) => {
      if (name !== "media") return;
      state.onMedia?.(data);
      const frame = state.screen + (state.visible && state.opacity ? "+overlay" : "");
      state.reads.push(frame);
      queueMicrotask(() => ipcMain.emit("result", {}, data.id, frame));
    };
    configureOverlayCapture();
    return { mark, showPointer, clearOverlay, media, guard, cancel };`,
    ["require", "process", "state", "setTimeout", "clearTimeout"],
    { filename },
  );
  const api = boot(
    (name) => mocks[name] ?? load(name),
    { platform, env: {}, argv },
    state,
    () => ({}),
    () => {},
  );
  return Object.assign(state, api);
}
const click = { action: "click", x: 500, y: 500 };
const noop = async () => {};

test("a streamed mark that appears during capture stays out of the picture", async () => {
  const desk = desktop();
  desk.onMedia = () =>
    desk.mark({ action: "label", x: 500, y: 500, text: "Late mark" });
  assert.equal(desk.visible, false);
  assert.equal(await desk.media("frame"), "desktop");
  assert.equal(desk.visible, true);
  assert.equal(desk.opacity, 1);
});

test("default launches retain protected pointers and visible annotation captures", async () => {
  const desk = desktop({ argv: [] });
  desk.mark({ action: "label", x: 500, y: 500, text: "Synthetic mark" });
  assert.equal(await desk.media("frame"), "desktop+overlay");
  await desk.showPointer(click);
  assert.equal(desk.protected, true);
  assert.equal(desk.opacity, 1);
});

test("the stream flag leaves non-Windows captures unchanged", async () => {
  for (const platform of ["darwin", "linux"]) {
    const desk = desktop({ platform });
    desk.mark({ action: "label", x: 500, y: 500, text: "Synthetic mark" });
    assert.equal(await desk.media("frame"), "desktop+overlay");
    assert.equal(desk.opacity, 1);
  }
});

for (const action of ["label", "box", "line", "numbers"])
  test(
    "a streamed " +
      action +
      " stays visible to the person and out of target screenshots",
    async () => {
      const desk = desktop();
      desk.mark({
        action,
        x: 500,
        y: 500,
        text: "Synthetic mark",
        w: 50,
        h: 50,
      });
      assert.equal(desk.visible, true);
      assert.equal(await desk.media("frame"), "desktop");
      assert.equal(desk.visible, true);
      assert.equal(desk.opacity, 1);
      assert.deepEqual(desk.marks, [action]);
    },
  );

test("a mark followed by a pointer does not trigger a false target change", async () => {
  const desk = desktop();
  desk.mark({ action: "label", x: 500, y: 500, text: "Synthetic mark" });
  await desk.guard.observe(await desk.media("frame"));
  await desk.showPointer(click);
  const before = await desk.guard.before(click, noop);
  await desk.guard.recheck(before, click);
  assert.deepEqual(desk.reads, ["desktop", "desktop", "desktop"]);
  assert.equal(desk.visible, true);
  assert.equal(desk.opacity, 1);
});

test("hiding streamed marks never hides a real target change from the guard", async () => {
  const desk = desktop();
  desk.mark({ action: "box", x: 500, y: 500, w: 50, h: 50 });
  await desk.guard.observe(await desk.media("frame"));
  desk.screen = "another app";
  await assert.rejects(desk.guard.before(click, noop), /target changed/);
  assert.equal(desk.opacity, 1);
});

test("Stop during an overlay-free capture still cancels the action and restores the mark", async () => {
  const desk = desktop();
  desk.mark({ action: "label", x: 500, y: 500, text: "Synthetic mark" });
  await desk.guard.observe(await desk.media("frame"));
  desk.onDelay = () => desk.guard.reset();
  await assert.rejects(desk.guard.before(click, noop), /aborted/);
  assert.equal(desk.opacity, 1);
});

test("Stop during a capture keeps the cleared overlay hidden", async () => {
  const desk = desktop();
  desk.mark({ action: "label", x: 500, y: 500, text: "Synthetic mark" });
  await desk.guard.observe(await desk.media("frame"));
  desk.onDelay = () => desk.cancel();
  await assert.rejects(desk.guard.before(click, noop), /aborted/);
  assert.equal(desk.visible, false);
  assert.equal(desk.opacity, 1);
});

test("a screen recording keeps streamed marks", async () => {
  const desk = desktop();
  desk.mark({ action: "label", x: 500, y: 500, text: "Synthetic mark" });
  assert.equal(await desk.media("record", 1), "desktop+overlay");
  assert.equal(desk.opacity, 1);
});
