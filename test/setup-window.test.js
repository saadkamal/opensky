const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const Module = require("node:module");

// Only the window events matter here, so Electron itself isn't needed.
const load = Module._load;
Module._load = function (name, ...rest) {
  if (name === "electron")
    return {
      ipcMain: new EventEmitter(),
      screen: {
        getPrimaryDisplay: () => ({
          workArea: { x: 0, y: 0, width: 1280, height: 800 },
        }),
      },
    };
  return load.call(this, name, ...rest);
};
const { Setup, whenDrawn } = require("../app/setup-window");
Module._load = load;

function fixture(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const win = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(),
    isDestroyed: () => false,
  });
  const state = { win, shown: 0 };
  whenDrawn(win, () => state.shown++);
  state.drawn = () => win.emit("ready-to-show");
  state.loaded = () => win.webContents.emit("did-finish-load");
  state.later = () => t.mock.timers.tick(5000);
  return state;
}

for (const [name, order] of [
  ["drawn before it loads", ["drawn", "loaded", "later"]],
  ["loaded before it is drawn", ["loaded", "drawn", "later"]],
  ["never drawn", ["loaded", "later"]],
  ["drawn after the fallback", ["loaded", "later", "drawn"]],
])
  test("a setup window " + name + " shows exactly once", (t) => {
    const state = fixture(t);
    for (const step of order) state[step]();
    assert.equal(state.shown, 1);
    assert.equal(state.win.webContents.listenerCount("did-finish-load"), 0);
  });

test("a setup window closed before the fallback stays closed", (t) => {
  const state = fixture(t);
  state.loaded();
  state.win.emit("closed");
  state.later();
  assert.equal(state.shown, 0);
});

function voiceSetup() {
  const events = [];
  const setup = new Setup({
    create: () =>
      Object.assign(new EventEmitter(), {
        webContents: new EventEmitter(),
        isDestroyed: () => false,
      }),
    startListening: () => events.push("listen"),
    stopListening: () => events.push("reset"),
  });
  setup.open();
  setup.moved("voice");
  return { setup, events };
}

test("closing setup while Whisper loads cannot start the microphone later", async () => {
  const { setup, events } = voiceSetup();
  const ready = Promise.withResolvers();
  const pending = setup.listen(() => ready.promise);
  setup.window.emit("closed");
  ready.resolve();
  await pending;
  assert.equal(setup.active, false);
  assert.ok(!setup.trial);
  assert.deepEqual(events, []);
});

test("a cancelled voice trial stays cancelled on the same step or a return visit", async () => {
  for (const action of ["quiet", "back", "reopen"]) {
    const { setup, events } = voiceSetup();
    const ready = Promise.withResolvers();
    const pending = setup.listen(() => ready.promise);
    if (action === "quiet") setup.stopTrial();
    if (action === "back") setup.moved("welcome");
    if (action === "reopen") {
      setup.window.emit("closed");
      setup.open();
    }
    setup.moved("voice");
    ready.resolve();
    await pending;
    assert.ok(!setup.trial, action);
    assert.deepEqual(events, [], action);
  }
});

test("only the newest request can start a voice trial", async () => {
  const { setup, events } = voiceSetup();
  const ready = Promise.withResolvers();
  const pending = setup.listen(() => ready.promise);
  await setup.listen(async () => {});
  const trial = setup.trial;
  assert.ok(trial);
  ready.resolve();
  await pending;
  assert.equal(setup.trial, trial);
  assert.deepEqual(events, ["listen"]);
  setup.window.emit("closed");
  assert.deepEqual(events, ["listen", "reset"]);
});

test("only a current voice trial reports a Whisper startup failure", async () => {
  const { setup, events } = voiceSetup();
  const pending = setup.listen(
    (signal) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
  );
  setup.stopTrial();
  await pending;
  await assert.rejects(
    setup.listen(async () => {
      throw Error("Whisper unavailable");
    }),
    /Whisper unavailable/,
  );
  assert.deepEqual(events, []);
});
