// Regression: the re-cover self-heal must leave a managed bar alone.
// xprop prints client ids comma-separated and without leading zeros, while
// the native handle carries the same id in little-endian byte order with
// leading zeros. Comparing those as strings made every restore look
// "dropped from management", so the heal cycled hide -> show and replayed
// the compositor's window animation: fade in, fade out, fade in.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { setTimeout: delay } = require("node:timers/promises");

const state = { clientList: "", fail: false, calls: [] };
const fakeCp = {
  execFile: (cmd, args, opts, cb) => {
    state.calls.push(["execFile"]);
    setTimeout(
      () =>
        cb(
          state.fail ? new Error("xprop missing") : null,
          `_NET_CLIENT_LIST(WINDOW): window id # ${state.clientList}`,
        ),
      0,
    );
  },
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === "child_process") return fakeCp;
  return origLoad.call(this, request, ...rest);
};
let Visibility, parseClientList, xidOfHex;
try {
  ({ Visibility, parseClientList, xidOfHex } = require("../app/visibility"));
} finally {
  Module._load = origLoad;
}

// The heal's delays are 400/150 ms; collapse them so a case settles in ms.
// fn runs inside the stub window: restore() schedules the heal's first
// timer synchronously, so stubbing after it would leave the real clock in.
async function settle(fn, ms = 60) {
  const orig = global.setTimeout;
  global.setTimeout = (f, _ms, ...a) => orig(f, 0, ...a);
  try {
    fn();
    await delay(ms);
  } finally {
    global.setTimeout = orig;
  }
}

function fakeWin(handleBytes) {
  return {
    visible: true,
    isDestroyed: () => false,
    isVisible() {
      return this.visible;
    },
    isFocused: () => false,
    getNativeWindowHandle: () => Buffer.from(handleBytes),
    showInactive() {
      this.visible = true;
      state.calls.push(["showInactive"]);
    },
    hide() {
      this.visible = false;
      state.calls.push(["hide"]);
    },
  };
}
const mapCalls = () =>
  state.calls.filter((c) => c[0] === "hide" || c[0] === "showInactive");

test("the client list parses comma-separated ids", () => {
  assert.deepEqual(
    parseClientList(
      "_NET_CLIENT_LIST(WINDOW): window id # 0x300003, 0x1c00005",
    ),
    ["0x300003", "0x1c00005"],
  );
  assert.deepEqual(
    parseClientList("_NET_CLIENT_LIST(WINDOW): window id #"),
    [],
  );
});

test("the native handle and the xprop id compare numerically", () => {
  // 0x1c00005 as little-endian bytes is 05 00 c0 01.
  assert.equal(xidOfHex("0500c001"), 0x1c00005);
});

test("a managed bar is shown once and never cycled", async () => {
  state.calls = [];
  state.fail = false;
  state.clientList = "0x300003, 0x1c00005";
  const win = fakeWin([0x05, 0x00, 0xc0, 0x01]);
  const v = new Visibility(win);
  assert.ok(v.park());
  await settle(() => {
    state.calls = []; // ignore the park hide; count only the show path
    v.restore();
  });
  assert.deepEqual(mapCalls(), [["showInactive"]]);
});

test("a bar the compositor dropped is re-mapped, then left alone", async () => {
  state.calls = [];
  state.fail = false;
  state.clientList = "0x300003";
  const win = fakeWin([0x05, 0x00, 0xc0, 0x01]);
  const v = new Visibility(win);
  assert.ok(v.park());
  await settle(() => {
    state.calls = []; // ignore the park hide; count only the show path
    v.restore();
  });
  // One show from the restore, then at most two heal cycles; the final
  // verify pass must not map again.
  const hides = state.calls.filter((c) => c[0] === "hide").length;
  const shows = state.calls.filter((c) => c[0] === "showInactive").length;
  assert.ok(hides >= 1 && hides <= 2, `heal cycles: ${hides}`);
  assert.equal(shows, hides + 1);
});

test("missing X tooling never cycles the bar", async () => {
  state.calls = [];
  state.fail = true;
  state.clientList = "";
  const win = fakeWin([0x05, 0x00, 0xc0, 0x01]);
  const v = new Visibility(win);
  assert.ok(v.park());
  await settle(() => {
    state.calls = []; // ignore the park hide; count only the show path
    v.restore();
  });
  assert.deepEqual(mapCalls(), [["showInactive"]]);
});

test("the first show verifies the compositor adopted the bar", async () => {
  state.calls = [];
  state.fail = false;
  state.clientList = "0x300003";
  const win = fakeWin([0x05, 0x00, 0xc0, 0x01]);
  const v = new Visibility(win);
  let activated = 0;
  await settle(() => v.showOnReady(() => activated++, false, "linux"));
  assert.equal(activated, 1);
  // The bar never entered the client list: the first show must heal it, or
  // the bar stays invisible until some later restore notices.
  assert.ok(
    state.calls.some((c) => c[0] === "hide"),
    "showOnReady did not heal an unadopted bar",
  );
});

test("re-adoption asks the owner for the top level back", async () => {
  state.calls = [];
  state.fail = false;
  state.clientList = "0x300003";
  const win = fakeWin([0x05, 0x00, 0xc0, 0x01]);
  const v = new Visibility(win);
  let tops = 0;
  v.top = () => tops++;
  assert.ok(v.park());
  await settle(() => {
    state.calls = [];
    v.restore();
  });
  assert.ok(tops >= 1, "re-adoption did not restore the top level");
});
