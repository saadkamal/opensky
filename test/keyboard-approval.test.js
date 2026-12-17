const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { compileFunction } = require("node:vm");
const { EventEmitter } = require("node:events");
const { linux } = require("../app/linux");

// Run the real batch dispatcher and Guard on a desktop with two windows.
// The screen image is identical when only the keyboard focus changes.
function desktop(platform) {
  const state = { focus: "editor", frame: 1, keys: [], approvals: [], x: 500 };
  const driver = {
    typing: () => false,
    move() {},
    click() {
      state.focus = "editor";
      state.frame++;
    },
    press: (key) => state.keys.push([state.focus, key]),
    type: (text) => state.keys.push([state.focus, text]),
    ...(platform === "win32"
      ? { active: () => state.focus }
      : platform === "linux"
        ? { keyboardTarget: async () => state.focus }
        : {}),
  };
  const ipcMain = new EventEmitter();
  ipcMain.handle = () => {};
  const bounds = { x: 0, y: 0, width: 1000, height: 1000 };
  const mocks = {
    electron: {
      app: { requestSingleInstanceLock: () => false, quit() {}, on() {} },
      ipcMain,
      globalShortcut: { unregister() {}, isRegistered: () => false },
      systemPreferences: { isTrustedAccessibilityClient: () => true },
      screen: {
        getPrimaryDisplay: () => ({ bounds }),
        getCursorScreenPoint: () => ({ x: state.x, y: 500 }),
        dipToScreenPoint: (point) => point,
      },
    },
    "./native": driver,
    "node:child_process": {
      execFile(_program, _args, done) {
        state.onOpen?.();
        done(null);
      },
    },
    "./linux": { linux: () => driver },
    "./updates": { Updates: class {} },
    "./controls/platform": {
      platformAccess: () => ({
        close() {},
        async run() {
          return null;
        },
      }),
    },
    "./controls/front": {
      frontApp: () =>
        platform === "darwin" && state.focus ? { id: state.focus } : null,
    },
    "./controls/review": {
      reviewing: () => false,
      reviewCount: () => 0,
      patchMatches: (a, b) => a === b,
      async approve({ step }, _tr, options) {
        state.reviewOptions = options;
        state.approvals.push(step.action);
        if (step.action !== "click") await state.onReview?.();
        return true;
      },
    },
    "node:timers/promises": { setTimeout: async (ms) => state.onDelay?.(ms) },
  };
  const filename = require.resolve("../app/main");
  const load = createRequire(filename);
  // Skip native startup and replace only the display, timing and input.
  const boot = compileFunction(
    readFileSync(filename, "utf8") +
      `\nconfig = { reviewMode: "all" };
      bar = { isDestroyed: () => false, isFocused: () => !!state.barFocused, webContents: { send() {} } };
      visibility = { park: () => false, restore() { state.restored = true } };
      guard.read = async () => String(state.frame);
      guard.delay = async () => {};
      state.preview = () => {
        config.provider = "custom";
        config.customBaseUrl = "https://example.test/v1";
        visibility.park = () => true;
        guard.takeFrame = () => String(state.frame);
        return connect().frame();
      };
      state.read = (read) => { guard.read = read; };
      state.lastFrame = () => guard.takeFrame();
      state.observe = (frame) => guard.observe(frame);
      state.listening = () => progress("Listening…");
      return { act, cancel, stop: () => ipcMain.emit("stop", { sender: bar.webContents }) };`,
    ["require", "process", "state"],
    { filename },
  );
  const api = boot(
    (name) => mocks[name] ?? load(name),
    { platform, env: {}, argv: [] },
    state,
  );
  return Object.assign(state, api, { driver });
}

const click = { action: "click", x: 500, y: 500 };
const type = { action: "type", text: "hello" };
const press = { action: "press", text: "enter" };
const expression = { action: "type", text: "17+25" };
test("a Mac tab shortcut or scroll returns the settled document, not the transition", async () => {
  for (const step of [
    { action: "press", text: "ctrl+tab" },
    { action: "scroll", dy: 80, x: 500, y: 500 },
  ]) {
    const desk = desktop("darwin");
    let elapsed = 0,
      sent = false;
    await desk.observe("previous");
    desk.driver.press = desk.driver.scroll = () => {
      sent = true;
    };
    desk.onDelay = (ms) => {
      if (sent) elapsed += ms;
    };
    desk.read(async () =>
      !sent ? "previous" : elapsed < 240 ? "transition" : "next",
    );
    await desk.act([step]);
    assert.equal(desk.lastFrame(), "next");
  }
});

test("a Mac preview waits for the hidden bar to leave the captured frames", async () => {
  const desk = desktop("darwin");
  let elapsed = 0;
  desk.onDelay = (ms) => {
    if ((elapsed += ms) >= 120) desk.frame = 2;
  };
  assert.equal(await desk.preview(), "2");
});

test("Calculator finishes redrawing before Return is checked against the expression", async () => {
  const desk = desktop("darwin");
  desk.focus = "com.apple.calculator";
  let elapsed = 0;
  desk.onDelay = (ms) => {
    if (desk.keys.length === expression.text.length) elapsed += ms;
  };
  let sampled = false;
  desk.read(async () => {
    if (!desk.keys.length) return "empty";
    if (!sampled && elapsed < 320) {
      sampled = true;
      return "animation";
    }
    return "expression";
  });
  await desk.act([expression, press]);
  assert.equal(desk.keys.at(-1)[1], "enter");
});

test("a pending Mac cursor move can still report its exact start for two frames", async () => {
  for (const step of [click, { action: "scroll", dy: 40, x: 500, y: 500 }]) {
    const desk = desktop("darwin");
    desk.x = 220;
    let moving = false,
      elapsed = 0,
      moves = 0,
      inputs = 0;
    desk.driver.move = () => {
      moving = true;
      moves++;
    };
    desk.onDelay = (ms) => {
      if (moving && (elapsed += ms) >= 34) desk.x = 500;
    };
    desk.driver.click = desk.driver.scroll = () => {
      assert.equal(desk.x, 500);
      inputs++;
      desk.frame++;
    };
    await desk.act([step]);
    assert.equal(moves, 1);
    assert.equal(inputs, 1);
  }
});

test("a stalled Mac move, Stop, new pointer location, key or bar focus blocks the click", async () => {
  for (const event of ["stalled", "cancel", "pointer", "key", "bar"]) {
    const desk = desktop("darwin");
    desk.x = 220;
    let moves = 0,
      inputs = 0,
      elapsed = 0;
    desk.driver.move = () => moves++;
    desk.onDelay = (ms) => {
      if (!moves) return;
      elapsed += ms;
      if (event === "cancel") desk.cancel();
      if (event === "pointer") desk.x = 224;
      if (event === "key") desk.driver.typing = () => true;
      if (event === "bar") desk.barFocused = true;
      if (event !== "stalled" && elapsed > 25) desk.x = 500;
    };
    desk.driver.click = () => inputs++;
    await assert.rejects(desk.act([click]), /Paused|Cancelled|aborted/);
    assert.equal(moves, 1);
    assert.equal(inputs, 0);
    assert(elapsed < 125);
  }
});

test("resuming speech restores a bar parked by an interrupted screen request", () => {
  const desk = desktop("darwin");
  desk.listening();
  assert.equal(desk.restored, true);
});

test("a typed request never passes a boolean as the voice review handler", async () => {
  const desk = desktop("darwin");
  await desk.act([click]);
  assert.equal(desk.reviewOptions.listen, undefined);
});

test("a Mac click waits for the newly active window to paint before typing", async () => {
  const desk = desktop("darwin");
  let clicks = 0,
    elapsed = 0;
  desk.focus = "other";
  desk.driver.click = () => {
    clicks++;
    desk.focus = "editor";
  };
  desk.onDelay = (ms) => {
    if (clicks && (elapsed += ms) >= 210) desk.frame = 2;
  };
  await desk.act([click, type]);
  assert.equal(clicks, 1);
  assert.deepEqual(desk.keys, [["editor", "hello"]]);
});

test("a Mac file click followed only by a wait can open a new app", async () => {
  const desk = desktop("darwin");
  let elapsed = 0;
  desk.onDelay = (ms) => {
    if (desk.frame > 1 && (elapsed += ms) >= 110) desk.focus = "reader";
  };
  await desk.act([click, { action: "wait" }]);
  assert.equal(desk.focus, "reader");
  assert.deepEqual(desk.keys, []);
});

test("a Mac click never sends follow-up keys on takeover or another focus change during redraw", async () => {
  for (const event of ["cancel", "move", "focus"]) {
    const desk = desktop("darwin");
    let clicked = false;
    desk.driver.click = () => {
      clicked = true;
      desk.frame++;
    };
    let elapsed = 0;
    desk.onDelay = (ms) => {
      if (!clicked || (elapsed += ms) < 95) return;
      if (event === "move") desk.x = 700;
      else if (event === "cancel") desk.cancel();
      else desk.focus = "chat";
    };
    await assert.rejects(desk.act([click, type]), /Paused|Cancelled|aborted/);
    assert.deepEqual(desk.keys, []);
  }
});

test("a Mac click with no local feedback still blocks the rest of the batch", async () => {
  const desk = desktop("darwin");
  let clicks = 0;
  desk.driver.click = () => clicks++;
  await desk.act([click, type]);
  assert.equal(clicks, 1);
  assert.deepEqual(desk.keys, []);
});

test("Mac Calculator receives each character of one approved expression", async () => {
  const desk = desktop("darwin");
  desk.focus = "com.apple.calculator";
  // Calculator handles the first character of each Unicode key event.
  let display = "";
  desk.driver.type = (value) => {
    display += value[0];
  };
  await desk.act([expression]);
  assert.deepEqual(desk.approvals, ["type"]);
  assert.equal(display, expression.text);
});

test("Mac Calculator typing stops on cancellation, takeover or lost focus", async () => {
  for (const reason of ["cancel", "move", "other", null]) {
    const desk = desktop("darwin");
    desk.focus = "com.apple.calculator";
    desk.onDelay = () => {
      if (!desk.keys.length) return;
      if (reason === "cancel") desk.cancel();
      else if (reason === "move") desk.x += 100;
      else desk.focus = reason;
    };
    await assert.rejects(
      desk.act([expression, press]),
      /Cancelled|took control|target changed/,
    );
    assert.deepEqual(desk.keys, [["com.apple.calculator", "1"]]);
  }
});

test("other Mac apps still receive text in chunks", async () => {
  const desk = desktop("darwin");
  await desk.act([type]);
  assert.deepEqual(desk.keys, [["editor", "hello"]]);
});

test("a Mac Calculator launch cannot send the expression to the previous app", async () => {
  const desk = desktop("darwin");
  const steps = [{ action: "open", text: "calculator" }, expression];
  await assert.rejects(desk.act(steps), /target changed/);
  assert.deepEqual(desk.keys, []);
  desk.onOpen = () => (desk.focus = "com.apple.calculator");
  await desk.act(steps);
  assert.deepEqual(
    desk.keys.map(([, value]) => value),
    [...expression.text],
  );
});

test("a Calculator batch stops if focus moves between typing and Return", async () => {
  const desk = desktop("darwin");
  desk.focus = "com.apple.calculator";
  desk.onDelay = (ms) => {
    if (desk.keys.length && ms > 45) {
      desk.frame++;
      desk.focus = "chat";
    }
  };
  await assert.rejects(desk.act([expression, press]), /target changed/);
  assert.deepEqual(
    desk.keys.map(([, value]) => value),
    [...expression.text],
  );
});

test("a cold Calculator launch settles before the first expression", async () => {
  const desk = desktop("darwin");
  let elapsed = 0;
  desk.onOpen = () => (desk.focus = "com.apple.calculator");
  desk.onDelay = (ms) => {
    elapsed += ms;
  };
  desk.driver.type = (value) => {
    // The foreground process exists before its first window is ready.
    if (elapsed >= 350) desk.keys.push(value);
  };
  await desk.act([{ action: "open", text: "calculator" }, expression]);
  assert.deepEqual(desk.keys, [...expression.text]);
});

for (const platform of ["win32", "linux", "darwin"]) {
  for (const step of [type, press]) {
    test(
      platform + " blocks " + step.action + " if focus moves during approval",
      async () => {
        const desk = desktop(platform);
        desk.onReview = () => (desk.focus = "chat");
        const error = await desk.act([click, step]).catch((e) => e);
        assert.deepEqual(desk.approvals, ["click", step.action]);
        assert.deepEqual(desk.keys, []);
        assert.match(error.message, /target changed/);
      },
    );
    test(
      platform +
        " allows " +
        step.action +
        " in the window selected by a prior click",
      async () => {
        const desk = desktop(platform);
        desk.focus = "chat";
        await desk.act([click, step]);
        assert.deepEqual(desk.approvals, ["click", step.action]);
        assert(desk.keys.every(([window]) => window === "editor"));
        assert.equal(desk.keys.map(([, text]) => text).join(""), step.text);
      },
    );
  }
  test(platform + " rejects missing or lost keyboard focus", async () => {
    for (const before of [true, false]) {
      const desk = desktop(platform);
      if (before) desk.focus = null;
      else desk.onReview = () => (desk.focus = null);
      await assert.rejects(desk.act([press]), /target changed/);
      assert.deepEqual(desk.approvals, before ? [] : ["press"]);
      assert.deepEqual(desk.keys, []);
    }
  });
  test(
    platform + " still requires an unchanged screen and a live approval",
    async () => {
      for (const stop of [false, true]) {
        const desk = desktop(platform);
        desk.onReview = () => (stop ? desk.cancel() : desk.frame++);
        await assert.rejects(
          desk.act([type]),
          stop ? /aborted|Cancelled/ : /target changed/,
        );
        assert.deepEqual(desk.keys, []);
      }
    },
  );
}

test("Stop interrupts an X11 shortcut and releases its keys before the batch ends", async () => {
  const desk = desktop("linux");
  const started = Promise.withResolvers();
  const pendingKey = Promise.withResolvers();
  const held = new Set();
  const calls = [];
  desk.driver.press = linux({}, async (file, args, input, signal) => {
    assert.equal(file, "xdotool");
    calls.push(args);
    if (args[0] === "keyup") {
      assert.equal(signal, undefined);
      for (const key of args.slice(1)) held.delete(key);
      return;
    }
    for (const key of args.at(-1).split("+")) held.add(key);
    started.resolve();
    await pendingKey.promise;
    signal?.throwIfAborted();
    desk.keys.push(args.at(-1));
    held.clear();
  }).press;
  const pending = desk.act([
    { action: "press", text: "primary+shift+v" },
    type,
  ]);
  await Promise.race([started.promise, pending]);
  desk.stop();
  pendingKey.resolve();
  await assert.rejects(pending, /aborted|Cancelled/);
  assert.deepEqual(desk.keys, []);
  assert.deepEqual([...held], []);
  assert.deepEqual(desk.approvals, ["press"]);
  assert.deepEqual(calls, [
    ["key", "--clearmodifiers", "ctrl+shift+v"],
    ["keyup", "v", "shift", "ctrl"],
  ]);
});

test("Stop aborts a running X11 typing helper before any later step", async () => {
  const desk = desktop("linux");
  const started = Promise.withResolvers();
  const helper = Promise.withResolvers();
  desk.driver.type = (_text, signal) => {
    started.resolve(signal);
    return helper.promise;
  };
  const pending = desk.act([type, press]);
  const signal = await Promise.race([started.promise, pending]);
  desk.cancel();
  helper.resolve();
  await assert.rejects(pending, /aborted|Cancelled/);
  assert.equal(signal?.aborted, true);
  assert.deepEqual(desk.keys, []);
});

test("Stop and pointer takeover during a pending focus lookup prevent dispatch", async () => {
  for (const stop of [true, false]) {
    const desk = desktop("linux");
    const lookup = Promise.withResolvers();
    const waiting = Promise.withResolvers();
    desk.onReview = () => {
      desk.driver.keyboardTarget = async () => {
        waiting.resolve();
        return lookup.promise;
      };
    };
    const pending = desk.act([press]);
    await Promise.race([waiting.promise, pending]);
    if (stop) desk.cancel();
    else desk.x += 100;
    lookup.resolve("editor");
    await assert.rejects(pending, stop ? /aborted|Cancelled/ : /took control/);
    assert.deepEqual(desk.keys, []);
  }
});
