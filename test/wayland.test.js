const test = require("node:test");
const assert = require("node:assert/strict");
const { linux } = require("../app/linux");
const { local } = require("../app/commands");

const niri = {
  OPENSKY_WAYLAND_LOCAL: "1",
  WAYLAND_DISPLAY: "wayland-test",
  XDG_CURRENT_DESKTOP: "niri",
  NIRI_SOCKET: "test",
};
const sway = {
  ...niri,
  XDG_CURRENT_DESKTOP: "Sway:wlroots",
  NIRI_SOCKET: undefined,
  SWAYSOCK: "test",
};
const window = { id: 42, pid: process.pid + 1 };
const bar = { id: 43, pid: process.pid };

function session() {
  const controller = new AbortController();
  const state = { active: window, outputs: ["DP-1"], calls: [], controller };
  const { signal } = controller;
  const driver = linux(niri, async (file, args, input, running) => {
    running.throwIfAborted();
    const reply = (value) => Buffer.from(JSON.stringify(value));
    switch (args.at(-1)) {
      case "outputs":
        assert.equal(file, "niri");
        return reply(
          Object.fromEntries(
            state.outputs.map((name) => [name, { name, logical: {} }]),
          ),
        );
      case "focused-window":
        assert.equal(file, "niri");
        return reply(
          state.active && {
            ...state.active,
            is_focused: true,
            title: "Private",
          },
        );
    }
    state.calls.push([file, args, input]);
    return state.run?.(file, running);
  });
  state.target = () => driver.wayland.target(signal);
  state.send = async (command, hide, source = bar) => {
    const target = await state.target();
    state.active = source;
    const step = typeof command === "string" ? local(command) : command;
    return driver.wayland.send(step, target, signal, () => {
      state.active = window;
      hide?.();
    });
  };
  return state;
}

test("the local adapter requires an explicit, unambiguous niri session", () => {
  for (const env of [
    { ...niri, OPENSKY_WAYLAND_LOCAL: undefined },
    { ...niri, WAYLAND_DISPLAY: undefined },
    { ...niri, HYPRLAND_INSTANCE_SIGNATURE: "existing" },
    { ...niri, XDG_CURRENT_DESKTOP: "GNOME" },
    { ...niri, XDG_CURRENT_DESKTOP: "niri:Hyprland" },
    { ...niri, NIRI_SOCKET: undefined },
    { ...niri, SWAYSOCK: "stale" },
    { ...niri, XDG_CURRENT_DESKTOP: "niri:sway" },
    sway,
    { ...sway, XDG_CURRENT_DESKTOP: "unknown" },
  ])
    assert(!linux(env).wayland);
});

test("the opt-in never grants the model-facing driver Wayland input", async () => {
  const driver = linux(niri, async () => assert.fail("unexpected input"));
  await assert.rejects(driver.type("hello"), /Hyprland/);
  await assert.rejects(driver.press("enter"), /Hyprland/);
  await assert.rejects(driver.click({}, "left", 1), /Hyprland/);
  await assert.rejects(driver.scroll(100), /Hyprland/);
});

test("niri never schedules a key or text", async () => {
  const s = session();
  for (const command of ["press enter", "press primary+a", "type hello"]) {
    s.active = window;
    await assert.rejects(s.send(command, assert.fail), /Unsupported action/);
  }
  assert.deepEqual(s.calls, []);
});

test("niri cancels scroll before dispatch", async () => {
  const s = session();
  await assert.rejects(
    s.send("scroll down", () => s.controller.abort()),
    {
      name: "AbortError",
    },
  );
  assert.deepEqual(s.calls, []);
});

test("ambiguous displays, stale focus and a mismatched session never receive input", async () => {
  const s = session();
  await assert.rejects(s.send("scroll down", assert.fail, window), /session/);
  s.outputs.push("DP-2");
  await assert.rejects(s.target(), /one active display/);
  s.outputs = [];
  await assert.rejects(s.target(), /one active display/);
  s.outputs = ["DP-1"];
  s.active = null;
  await assert.rejects(s.target(), /Focus a window/);
  for (const replace of [
    () => {
      s.active = { ...window, id: 101 };
    },
    () => {
      s.active = { ...window, pid: window.pid + 1 };
    },
    () => {
      s.outputs = ["DP-2"];
    },
  ]) {
    s.active = window;
    await assert.rejects(s.send("scroll down", replace), /target changed/);
  }
  assert.deepEqual(s.calls, []);
});

test("reject partial captures before hiding the bar", async () => {
  const s = session();
  await assert.rejects(
    s.send({ ...local("screenshot"), w: 100 }, assert.fail),
    /Invalid region/,
  );
  assert.deepEqual(s.calls, []);
});

test("malformed IPC replies do not disclose window titles", async () => {
  const driver = linux(niri, async () => Buffer.from("Private window title"));
  await assert.rejects(driver.wayland.target(new AbortController().signal), {
    message: "Cannot read the Wayland session.",
  });
});

test("scroll and screenshot use fixed argv and one verified output", async () => {
  const s = session();
  const image = Buffer.from("example");
  s.run = (file) => (file === "grim" ? image : undefined);
  await s.send("scroll up");
  await s.send("screenshot");
  assert.deepEqual(s.calls, [
    ["wlrctl", ["pointer", "scroll", "-6", "0"], undefined],
    ["grim", ["-o", "DP-1", "-t", "png", "-l", "1", "-"], undefined],
    ["wl-copy", ["--type", "image/png"], image],
  ]);
});

test("a focus change during capture leaves the clipboard alone", async () => {
  const s = session();
  s.run = () => {
    s.active = { ...window, id: 123 };
    return Buffer.from("example");
  };
  await assert.rejects(s.send("screenshot"), /target changed/);
  assert.deepEqual(
    s.calls.map((c) => c[0]),
    ["grim"],
  );
});

test("Stop during capture never replaces the clipboard", async () => {
  const s = session();
  s.run = () => {
    s.controller.abort();
    return Buffer.from("image");
  };
  await assert.rejects(s.send("screenshot"), { name: "AbortError" });
  assert.deepEqual(
    s.calls.map(([file]) => file),
    ["grim"],
  );
});
