const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { translate } = require("../app/i18n");
const { setOption } = require("../app/options");
const { audioInputs } = require("../app/microphones");

test("audio inputs omit aliases, duplicates and non-inputs", () => {
  assert.deepEqual(
    audioInputs(
      [
        {
          kind: "audioinput",
          deviceId: "default",
          label: "Default - Speakers",
        },
        {
          kind: "audioinput",
          deviceId: "communications",
          label: "Communications - Headset",
        },
        { kind: "audiooutput", deviceId: "out", label: "Speakers" },
        {
          kind: "audioinput",
          deviceId: "mic-usb",
          label: "  USB Microphone  ",
        },
        { kind: "audioinput", deviceId: "mic-empty", label: "" },
        { kind: "audioinput", deviceId: "mic-usb", label: "Duplicate" },
        { kind: "audioinput", deviceId: "", label: "Nameless" },
      ],
      (number) => `Microphone ${number}`,
    ),
    [
      { id: "mic-usb", label: "USB Microphone" },
      { id: "mic-empty", label: "Microphone 2" },
    ],
  );
  assert.deepEqual(audioInputs(null), []);
});

test("microphone setting accepts opaque ids and rejects controls", () => {
  assert.equal(setOption({}, "microphone", "").microphone, "");
  assert.equal(
    setOption({}, "microphone", "mic:usb/1+2=").microphone,
    "mic:usb/1+2=",
  );
  for (const value of [undefined, 5, "a\nb", "\u0000", "x".repeat(513)])
    assert.throws(() => setOption({}, "microphone", value));
});

function settings({
  devices = [],
  microphone = "",
  enumerate = async () => devices,
} = {}) {
  const calls = [];
  let current = {
    platform: "win32",
    voice: true,
    microphone,
    languages: [],
    language: "auto",
  };
  const node = {
    addEventListener() {},
    querySelector: () => null,
    append() {},
    replaceChildren() {},
    classList: { toggle() {} },
    scrollTop: 0,
  };
  const context = {
    tr: (text, values) => translate("en", text, values),
    prefs: current,
    audioInputs,
    navigator: { mediaDevices: { enumerateDevices: enumerate } },
    window: { addEventListener() {} },
    panel: node,
    $: () => node,
    tip: (text, kind) => ({ tip: text, kind }),
    fail: assert.fail,
    choices: (label, list, selected, change) => ({
      label,
      list,
      selected,
      change,
    }),
    toggles: () => ({}),
    section: () => ({}),
    hearing: () => null,
    h: () => ({}),
    sky: {
      invoke: async (name, ...args) => {
        if (name === "settings") return new Promise(() => {});
        calls.push([name, ...args]);
        if (name === "set") current = { ...current, [args[0]]: args[1] };
        return current;
      },
    },
  };
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "../app/settings.js"), "utf8"),
    context,
  );
  const run = (code) => vm.runInContext(code, context);
  run("applyPrefs = (next) => { prefs = next; }");
  return { context, calls, run };
}

test("microphone settings list system default, connected inputs and selection", async () => {
  const { calls, run, context } = settings({
    devices: [
      { kind: "audioinput", deviceId: "default", label: "Default - Mic" },
      { kind: "audioinput", deviceId: "mic-usb", label: "USB Microphone" },
      { kind: "audioinput", deviceId: "mic-empty", label: "" },
    ],
  });
  await run("refreshMicrophones()");
  const view = run("page = 'microphone'; pages.microphone()");
  const [choice, tip] = view;
  assert.equal(choice.label, "Microphone");
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        choice.list.map(({ value, title, detail, badge }) => [
          value,
          title,
          detail,
          badge,
        ]),
      ),
    ),
    [
      [
        "",
        "System default",
        "Uses the microphone chosen in your system settings.",
        "Suggested",
      ],
      ["mic-usb", "USB Microphone", null, null],
      ["mic-empty", "Microphone 2", null, null],
    ],
  );
  assert.equal(choice.selected, "");
  assert.match(tip.tip, /next time you start listening/);
  await choice.change("mic-usb");
  assert.deepEqual(calls, [["set", "microphone", "mic-usb"]]);
  assert.equal(context.prefs.microphone, "mic-usb");
  assert.equal(run("microphoneName('mic-usb')"), "USB Microphone");
  assert.equal(run("microphoneName('')"), "System default");
  assert.equal(run("microphoneName('missing')"), "Not connected");
});

test("a missing chosen microphone falls back to system default in the list", async () => {
  const { run } = settings({
    devices: [
      { kind: "audioinput", deviceId: "mic-usb", label: "USB Microphone" },
    ],
    microphone: "mic-gone",
  });
  await run("refreshMicrophones()");
  assert.equal(run("microphoneName('mic-gone')"), "Not connected");
  const [choice, tip] = run("page = 'microphone'; pages.microphone()");
  assert.equal(choice.selected, "");
  assert.match(tip.tip, /microphone you chose isn’t connected/);
});

test("no microphones or a failed list still offers system default", async () => {
  for (const [enumerate, why] of [
    [async () => [], /No other microphones found/],
    [
      async () => {
        throw Error("unavailable");
      },
      /couldn’t list microphones/,
    ],
  ]) {
    const { run } = settings({ enumerate });
    await run("refreshMicrophones()");
    const [choice, tip] = run("page = 'microphone'; pages.microphone()");
    assert.equal(choice.list.length, 1);
    assert.equal(choice.list[0].value, "");
    assert.equal(choice.list[0].title, "System default");
    assert.match(tip.tip, why);
    assert.equal(tip.kind, "warn");
  }
});
