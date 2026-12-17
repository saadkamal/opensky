const { test } = require("node:test");
const assert = require("node:assert/strict");
const { linux, chord } = require("../app/linux");
const hypr = {
  HYPRLAND_INSTANCE_SIGNATURE: "test",
  WAYLAND_DISPLAY: "wayland-1",
};
test("X11 reads the actual keyboard focus and rejects ambiguous window IDs", async () => {
  const controller = new AbortController();
  let output = "6291463\n";
  const driver = linux({}, async (file, args, input, signal) => {
    assert.equal(file, "xdotool");
    assert.deepEqual(args, ["getwindowfocus", "-f"]);
    assert.equal(input, undefined);
    assert.equal(signal, controller.signal);
    return Buffer.from(output);
  });
  assert.equal(await driver.keyboardTarget(controller.signal), "6291463");
  for (output of ["", "0", "1", "11\n22", "-42", "4294967296", "unknown"])
    assert.equal(await driver.keyboardTarget(controller.signal), null);
});
test("map a rotated, fractional-scale Hyprland monitor to logical coordinates", async () => {
  const output = {
    name: "DP-2",
    x: 12,
    y: 34,
    width: 2400,
    height: 1800,
    scale: 1.5,
    transform: 1,
  };
  const driver = linux(hypr, async () => JSON.stringify([output]));
  assert.deepEqual(await driver.monitor(), {
    name: "DP-2",
    x: 12,
    y: 34,
    width: 1200,
    height: 1600,
  });
  await assert.rejects(
    linux(hypr, async () => "[{},{}]").monitor(),
    /single active output/,
  );
});
test("Hyprland dispatch accepts integer coordinates only and keeps text on stdin", async () => {
  const calls = [];
  const driver = linux(hypr, async (...args) => {
    calls.push(args);
    return "ok";
  });
  const { signal } = new AbortController();
  await driver.move({ x: -42, y: 55 });
  await driver.type("--help $(id)", signal);
  await driver.press("primary+shift+v");
  await driver.click({}, "left", 2);
  await driver.scroll(-600);
  await assert.rejects(driver.move({ x: "0);", y: 20 }));
  assert.deepEqual(calls, [
    ["hyprctl", ["dispatch", "hl.dsp.cursor.move({ x = -42, y = 55 })"]],
    ["wtype", ["-"], "--help $(id)", signal],
    [
      "wtype",
      ["-M", "ctrl", "-M", "shift", "-k", "v", "-m", "shift", "-m", "ctrl"],
    ],
    ["wlrctl", ["pointer", "click", "left"]],
    ["wlrctl", ["pointer", "click", "left"]],
    ["wlrctl", ["pointer", "scroll", "-6", "0"]],
  ]);
});
test("X11 uses xdotool, other Wayland compositors never fall through to X11 input", async () => {
  const calls = [];
  const exec = async (...args) => calls.push(args);
  const driver = linux({}, exec);
  const { signal } = new AbortController();
  await driver.press("alt+tab", signal);
  await driver.type("hello", signal);
  await assert.rejects(
    linux({ WAYLAND_DISPLAY: "wayland-0" }, exec).type("no"),
    /Hyprland/,
  );
  assert.deepEqual(calls, [
    ["xdotool", ["key", "--clearmodifiers", "alt+Tab"], undefined, signal],
    ["xdotool", ["type", "--delay", "0", "--file", "-"], "hello", signal],
  ]);
  for (const name of ["ctrl+--help", "__proto__", "a+b", "alt+"])
    assert.throws(() => chord(name));
});
test("X11 never starts a cancelled shortcut or retries a failed key", async () => {
  const driver = linux({}, assert.fail);
  await assert.rejects(driver.press("alt+tab", AbortSignal.abort()), /aborted/);
  const calls = [];
  const broken = linux({}, async (_, args) => {
    calls.push(args);
    throw Error("Helper failed");
  });
  await assert.rejects(
    broken.press("enter", new AbortController().signal),
    /Helper failed/,
  );
  assert.deepEqual(calls, [["key", "--clearmodifiers", "Return"]]);
});
test("meta maps to logo for wtype on Hyprland and stays super for xdotool on X11", async () => {
  const hyprCalls = [];
  const hyprDriver = linux(hypr, async (...args) => {
    hyprCalls.push(args);
    return "ok";
  });
  await hyprDriver.press("meta+shift+enter");
  assert.deepEqual(hyprCalls, [
    [
      "wtype",
      [
        "-M",
        "logo",
        "-M",
        "shift",
        "-k",
        "Return",
        "-m",
        "shift",
        "-m",
        "logo",
      ],
    ],
  ]);

  const x11Calls = [];
  const x11Driver = linux({}, async (...args) => x11Calls.push(args));
  await x11Driver.press("meta+d");
  assert.deepEqual(x11Calls, [
    ["xdotool", ["key", "--clearmodifiers", "super+d"], undefined, undefined],
  ]);
});
const sway = {
  WAYLAND_DISPLAY: "wayland-1",
  SWAYSOCK: "test",
  XDG_CURRENT_DESKTOP: "Sway:wlroots",
};
test("Sway full mode uses swaymsg, wl-find-cursor, wlrctl and wtype", async () => {
  const calls = [];
  const tree = {
    nodes: [
      {
        id: 1,
        pid: process.pid,
        focused: false,
        nodes: [
          {
            id: 42,
            pid: process.pid + 1,
            focused: true,
            name: "Private window title",
          },
        ],
      },
    ],
  };
  const outputs = [
    {
      name: "HDMI-A-1",
      active: false,
      rect: { x: 0, y: 0, width: 0, height: 0 },
    },
    {
      name: "DP-1",
      active: true,
      rect: { x: 10, y: 20, width: 1920, height: 1080 },
      scale: 1.5,
    },
  ];
  const driver = linux(sway, async (file, args, input, signal) => {
    calls.push([file, args, input, signal]);
    if (file === "swaymsg" && args.includes("get_outputs"))
      return Buffer.from(JSON.stringify(outputs));
    if (file === "swaymsg" && args.includes("get_tree"))
      return Buffer.from(JSON.stringify(tree));
    if (file === "swaymsg" && args.includes("get_seats"))
      return Buffer.from(JSON.stringify([{ name: "seat0" }]));
    if (file === "wl-find-cursor") return Buffer.from("100 200\n");
    return Buffer.from("");
  });
  assert.equal(driver.sway, true);
  assert.equal(driver.hypr, false);
  assert.equal(driver.globalKeys, false);
  assert.equal(driver.selfFocused !== undefined, true);
  assert.equal(linux({}).globalKeys, true);
  assert.equal(linux({}).selfFocused, undefined);
  assert.equal(linux(hypr).globalKeys, true);
  assert.equal(driver.wayland, undefined);
  assert.equal(linux({ ...sway, OPENSKY_WAYLAND_LOCAL: "1" }).sway, false);
  assert.deepEqual(await driver.monitor(), {
    name: "DP-1",
    x: 10,
    y: 20,
    width: 1920,
    height: 1080,
  });
  assert.deepEqual(await driver.cursor(), { x: 110, y: 220 });
  const controller = new AbortController();
  const { signal } = controller;
  assert.equal(await driver.active(signal), "42");
  assert.equal(await driver.selfFocused(signal), false);
  assert.equal(await driver.keyboardTarget(signal), "42");
  await driver.move({ x: -42, y: 55 });
  await driver.click(null, "left", 2);
  await driver.scroll(-600);
  await driver.press("meta+shift+v");
  await driver.type("--help $(id)", signal);
  assert.deepEqual(calls, [
    ["swaymsg", ["-r", "-t", "get_outputs"], undefined, undefined],
    ["wl-find-cursor", ["-p"], undefined, undefined],
    ["swaymsg", ["-r", "-t", "get_tree"], undefined, signal],
    ["swaymsg", ["-r", "-t", "get_tree"], undefined, signal],
    ["swaymsg", ["-r", "-t", "get_tree"], undefined, signal],
    ["swaymsg", ["-r", "-t", "get_seats"], undefined, undefined],
    [
      "swaymsg",
      ["seat", "seat0", "cursor", "set", "-42", "55"],
      undefined,
      undefined,
    ],
    ["wlrctl", ["pointer", "click", "left"], undefined, undefined],
    ["wlrctl", ["pointer", "click", "left"], undefined, undefined],
    ["wlrctl", ["pointer", "scroll", "-6", "0"], undefined, undefined],
    [
      "wtype",
      ["-M", "logo", "-M", "shift", "-k", "v", "-m", "shift", "-m", "logo"],
      undefined,
      undefined,
    ],
    ["wtype", ["-"], "--help $(id)", signal],
  ]);
  const before = calls.length;
  await assert.rejects(
    driver.move({ x: "0);", y: 20 }),
    /Invalid pointer coordinates/,
  );
  assert.equal(calls.length, before);
});
test("Sway reports whether its focused window belongs to this process", async () => {
  const own = linux(sway, async () =>
    Buffer.from(
      JSON.stringify({
        nodes: [{ id: 1, pid: process.pid, focused: true }],
      }),
    ),
  );
  assert.equal(await own.selfFocused(), true);
  const other = linux(sway, async () =>
    Buffer.from(JSON.stringify({ nodes: [{ id: 1, focused: false }] })),
  );
  assert.equal(await other.selfFocused(), false);
});
test("Sway marks a mapped XWayland window floating and sticky by handle", async () => {
  const calls = [];
  const tree = {
    nodes: [{ id: 1, nodes: [{ id: 9, window: 4194307, pid: 222 }] }],
    floating_nodes: [],
  };
  const driver = linux(sway, async (file, args, input, signal) => {
    calls.push([file, args, input, signal]);
    if (file === "swaymsg" && args.includes("get_tree"))
      return Buffer.from(JSON.stringify(tree));
    return Buffer.from('[{"success":true},{"success":true}]');
  });
  const { signal } = new AbortController();
  const handle = Buffer.alloc(4);
  handle.writeUInt32LE(4194307);
  assert.equal(await driver.sticky(handle, signal), true);
  assert.deepEqual(calls, [
    ["swaymsg", ["-r", "-t", "get_tree"], undefined, signal],
    [
      "swaymsg",
      ["[con_id=9] floating enable, sticky enable"],
      undefined,
      signal,
    ],
  ]);

  const wide = Buffer.alloc(8);
  wide.writeBigUInt64LE(4194307n);
  assert.equal(await driver.sticky(wide, signal), true);
  assert.equal(calls.length, 4);

  const before = calls.length;
  for (const bad of [
    null,
    Buffer.alloc(0),
    Buffer.alloc(4),
    Buffer.from([0, 0, 0, 0]),
  ]) {
    assert.equal(await driver.sticky(bad, signal), false);
  }
  assert.equal(calls.length, before);

  assert.equal(
    await linux(sway, async () => Buffer.from("{}")).sticky(handle),
    false,
  );
  assert.equal(linux(hypr).sticky, undefined);
});
test("Sway rejects ambiguous outputs, own focus and malformed IPC", async () => {
  const rect = { x: 0, y: 0, width: 1920, height: 1080 };
  const ambiguous = linux(sway, async () =>
    Buffer.from(
      JSON.stringify([
        { name: "DP-1", active: true, rect },
        { name: "DP-2", active: true, rect },
      ]),
    ),
  );
  await assert.rejects(ambiguous.monitor(), /single active output/);
  const malformed = linux(sway, async () =>
    Buffer.from("Private window title"),
  );
  await assert.rejects(malformed.monitor(), {
    message: "Cannot read the Sway session.",
  });
  await assert.rejects(malformed.active(), {
    message: "Cannot read the Sway session.",
  });
  const own = linux(sway, async () =>
    Buffer.from(
      JSON.stringify({
        nodes: [{ id: 7, pid: process.pid, focused: true }],
      }),
    ),
  );
  assert.equal(await own.active(), null);
  const pointer = linux(sway, async (file) =>
    Buffer.from(
      file === "wl-find-cursor"
        ? "100 nope\n"
        : JSON.stringify([{ name: "DP-1", active: true, rect }]),
    ),
  );
  await assert.rejects(pointer.cursor(), /Cannot read the Sway pointer/);
});
test("Sway focuses validated windows and release walks the focus stack", async () => {
  const calls = [];
  const tree = {
    id: 0,
    focus: [1, 2],
    nodes: [
      { id: 1, pid: process.pid, focused: true },
      { id: 2, pid: process.pid + 1, focused: false, name: "Private" },
    ],
    floating_nodes: [],
  };
  const driver = linux(sway, async (file, args, input, signal) => {
    calls.push([file, args, input, signal]);
    if (args.includes("get_tree")) return Buffer.from(JSON.stringify(tree));
    return Buffer.from("");
  });
  const { signal } = new AbortController();
  assert.equal(await driver.focus("2", signal), true);
  assert.equal(await driver.focus("99", signal), false);
  for (const id of ["0", "2; focus", "abc", 2])
    await assert.rejects(driver.focus(id, signal), /Invalid Sway window ID/);
  assert.equal(await driver.release(signal), true);
  assert.deepEqual(calls, [
    ["swaymsg", ["-r", "-t", "get_tree"], undefined, signal],
    ["swaymsg", ["[con_id=2] focus"], undefined, signal],
    ["swaymsg", ["-r", "-t", "get_tree"], undefined, signal],
    ["swaymsg", ["-r", "-t", "get_tree"], undefined, signal],
    ["swaymsg", ["[con_id=2] focus"], undefined, signal],
  ]);
  const noTarget = linux(sway, async () =>
    Buffer.from(
      JSON.stringify({
        id: 0,
        nodes: [{ id: 1, pid: process.pid, focused: true }],
      }),
    ),
  );
  assert.equal(await noTarget.release(signal), false);
});
test("Sway copies PNG images through wl-copy with the request signal", async () => {
  const calls = [];
  const png = Buffer.from("png bytes");
  const driver = linux(sway, async (file, args, input, signal) => {
    calls.push([file, args, input, signal]);
    return Buffer.from("");
  });
  const { signal } = new AbortController();
  await driver.copyImage(png, signal);
  assert.deepEqual(calls, [["wl-copy", ["--type", "image/png"], png, signal]]);
  await assert.rejects(
    linux({}, async () => Buffer.from("")).copyImage(png, signal),
    /requires Sway/,
  );
});
