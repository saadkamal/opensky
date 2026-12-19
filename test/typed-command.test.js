const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { createRequire } = require("node:module");
const { compileFunction } = require("node:vm");
const { setImmediate: tick } = require("node:timers/promises");

function loadCommand(t, Client, driver = {}, cursor, desktop) {
  const ipcMain = new EventEmitter();
  ipcMain.handle = (name, fn) => {
    if (desktop && name === "voice") desktop.voice = fn;
  };
  if (driver.gnome) t.after(() => ipcMain.emit("stop", {}));
  // Load the real command handler with no desktop, credentials, or provider.
  function stub(name, exports) {
    const id = require.resolve(name);
    const original = require.cache[id];
    require.cache[id] = { loaded: true, exports };
    t.after(() => {
      if (original) require.cache[id] = original;
      else delete require.cache[id];
    });
  }
  stub("electron", {
    ipcMain,
    app: {
      commandLine: { appendSwitch() {} },
      relaunch() {},
      exit() {},
      requestSingleInstanceLock: () => false,
      quit() {},
      on() {},
    },
    globalShortcut: { isRegistered: () => true, unregister() {} },
    screen: { getCursorScreenPoint: cursor, ...desktop?.screen },
    desktopCapturer: { getSources: desktop?.sources },
  });
  stub("../app/updates", { Updates: class {} });
  stub("../app/native", driver);
  stub("../app/linux", { linux: () => driver });
  stub("../app/controls/platform", { platformAccess: () => ({ close() {} }) });
  stub("../app/providers", {
    takeProviderEnvironment: () => ({}),
    availableKey: () => desktop?.provider || "chatgpt",
    readKey: () => "",
    modelSettings: () => ({}),
    slots: {},
  });
  stub("../app/codex", { Subscription: Client });
  const main = require.resolve("../app/main");
  t.after(() => delete require.cache[main]);
  if (desktop) {
    desktop.ipc = ipcMain;
    compileFunction(
      fs.readFileSync(main, "utf8") +
        "\nbar=desktop.bar; previous=desktop.previous; visibility={park:()=>false,restore(){}}; desktop.capture=(callback)=>sharing.answer(callback);",
      ["require", "__dirname", "process", "desktop"],
      { filename: main },
    )(
      createRequire(main),
      path.dirname(main),
      { platform: "win32", env: {}, argv: [] },
      desktop,
    );
    t.after(() => ipcMain.emit("stop", { sender: desktop.bar.webContents }));
  } else require("../app/main");
  const [command] = ipcMain.listeners("command");
  return command;
}

test("a late typed command failure cannot stop its replacement", async (t) => {
  const attempts = [];
  const errors = [];
  let restartOnAsk = false;
  class Client {
    constructor(_, callbacks) {
      this.interrupt = callbacks.cancel;
    }
    ask() {
      if (restartOnAsk) this.interrupt();
      const attempt = Promise.withResolvers();
      attempts.push(attempt);
      return attempt.promise;
    }
    fail(message) {
      errors.push(message);
    }
  }
  const command = loadCommand(t, Client);
  const first = command({}, "Describe this picture");
  await tick();
  const second = command({}, "Describe the other picture");
  await tick();
  assert.equal(attempts.length, 2);
  attempts[0].reject(Error("stale"));
  await first;
  assert.deepEqual(errors, []);
  attempts[1].reject(Error("current"));
  await second;
  assert.deepEqual(errors, ["current"]);

  // OpenAI Realtime interrupts synchronously at the start of ask().
  restartOnAsk = true;
  const third = command({}, "Describe the last picture");
  await tick();
  attempts[2].reject(Error("current after restart"));
  await third;
  assert.deepEqual(errors, ["current", "current after restart"]);
});

test("only a held Enter waits and takeover prevents dispatch", async (t) => {
  const attempts = [];
  class Client {
    constructor(_, callbacks) {
      this.interrupt = callbacks.cancel;
    }
    async ask(text) {
      attempts.push(text);
    }
  }
  let active = "first-window";
  let x = 0;
  let held = true;
  let change;
  const checks = [];
  const driver = {
    active: () => active,
    enterHeld: () => held,
    async waitForEnterRelease({ interrupted }) {
      checks.push(interrupted());
      change();
      const paused = interrupted();
      checks.push(paused);
      if (paused) throw Error("Paused · You took control");
    },
  };
  const command = loadCommand(t, Client, driver, () => ({ x, y: 0 }));
  change = () => (active = "replacement-window");
  await command({}, "Describe the first picture");
  assert.deepEqual(attempts, []);
  // Only Linux shares one pointer with the person, so only there a moving
  // mouse takes over.
  const shared = process.platform === "linux";
  change = () => (x += 80);
  await command({}, "Describe the second picture");
  assert.deepEqual(checks, [false, true, false, shared]);
  assert.equal(attempts.length, shared ? 0 : 1);
  attempts.length = 0;

  change = () => (held = false);
  await command({}, "Describe the third picture");
  // A button submit may have no foreground window as the bar blurs.
  active = null;
  await command({}, "Describe the fourth picture");
  assert.deepEqual(checks, [false, true, false, shared, false, false]);
  assert.deepEqual(attempts, [
    "Describe the third picture",
    "Describe the fourth picture",
  ]);
});

test("GNOME asks to share for workflow replay only", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "workflows.json");
  let requests = 0;
  const driver = {
    gnome: true,
    ready: () => true,
    async open() {
      requests++;
      throw Error("Sharing declined");
    },
  };
  const command = loadCommand(t, null, driver);
  const getPath = t.mock.fn(() => directory);
  require("electron").app.getPath = getPath;
  await command({}, 'save workflow demo ["scroll down"]');
  await command({}, "Please list workflows");
  await command({}, "delete workflow");
  assert.equal(requests, 0);
  assert.equal(getPath.mock.callCount(), 3);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {
    demo: ["scroll down"],
  });

  await command({}, "Run workflow demo");
  assert.equal(requests, 1);
  assert.equal(getPath.mock.callCount(), 3);

  await command({}, "delete workflow demo");
  assert.equal(requests, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {});
});

for (const outcome of [
  "secondary",
  "unplug",
  "empty IDs",
  "stop",
  "carry",
  "change provider",
]) {
  test(`#371 real typed handler: ${outcome}`, async (t) => {
    const main = {
      id: 1,
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      scaleFactor: 1.5,
    };
    const left = {
      id: 2,
      bounds: { x: -800, y: 0, width: 800, height: 600 },
      scaleFactor: 1,
    };
    let displays = [main, left];
    const images = [];
    let captureCalls = 0;
    const attemptedActions = [],
      failures = [];
    const screens = [
      { display_id: "1", id: "screen:0:0", fixture: "PRIMARY ONLY" },
      { display_id: "2", id: "screen:1:0", fixture: "SECONDARY ONLY" },
    ];
    const desktop = {
      previous: "A",
      bar: {
        isFocused: () => false,
        isDestroyed: () => false,
        webContents: {
          send(_, name, data) {
            if (name === "media") {
              desktop.capture((result) => {
                const video = result?.video;
                desktop.ipc.emit(
                  "result",
                  { sender: this },
                  data.id,
                  video?.fixture,
                  video ? undefined : "Capture refused",
                );
              });
            }
          },
        },
      },
      screen: {
        getPrimaryDisplay: () => main,
        getAllDisplays: () => displays,
        dipToScreenRect: (_, r) => r,
      },
      sources: async () => {
        captureCalls++;
        if (outcome === "unplug") displays = [main];
        if (outcome === "stop")
          desktop.ipc.emit("stop", { sender: desktop.bar.webContents });
        return ["empty IDs", "carry", "change provider"].includes(outcome) &&
          captureCalls === 1
          ? screens.map((source) => ({ ...source, display_id: "" }))
          : screens;
      },
    };
    class Client {
      constructor(_, c) {
        this.c = c;
        this.interrupt = c.cancel;
      }
      async ask() {
        const frame = await this.c.frame();
        if (!frame) return;
        images.push(frame);
        assert.equal(await this.c.observe(frame), "");
        if (frame === "SECONDARY ONLY")
          assert.throws(
            () => this.c.act([{ action: "click", x: 10, y: 10 }]),
            /read-only/,
          );
      }
      fail(message) {
        failures.push(message);
      }
      close() {}
    }
    const input = loadCommand(
      t,
      Client,
      {
        click: () => attemptedActions.push("click"),
        active: () => "A",
        windowOwner: () => 55,
        windowBounds: () => main.bounds,
      },
      () => ({ x: 100, y: 100 }),
      desktop,
    );
    await input(
      { sender: desktop.bar.webContents },
      "Describe the second monitor",
    );
    if (outcome === "carry" || outcome === "change provider") {
      if (outcome === "change provider") desktop.provider = "openai";
      const [next] = desktop.ipc.listeners("next");
      next({ sender: desktop.bar.webContents }, "carry");
      await tick();
    }
    assert.equal(captureCalls, outcome === "carry" ? 2 : 1);
    assert.deepEqual(
      images,
      ["secondary", "carry"].includes(outcome) ? ["SECONDARY ONLY"] : [],
    );
    assert.deepEqual(attemptedActions, []);
    if (outcome === "secondary") assert.deepEqual(failures, []);
  });
}
