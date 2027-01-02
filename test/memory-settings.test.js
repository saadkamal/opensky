const fs = require("node:fs");
const vm = require("node:vm");
const test = require("node:test");
const assert = require("node:assert/strict");

test("memory settings exposes saved entries and sends toggle for review", async () => {
  const calls = [];
  const sandbox = vm.createContext({
    window: { addEventListener() {} },
    panel: { addEventListener() {} },
    $: () => ({ querySelector() {} }),
    fail() {},
    tr: (s, values) => s.replace("{count}", values?.count),
    h: (tag, props, ...children) => ({ tag, props, children }),
    tip: (text) => ({ text }),
    two: (...children) => ({ children }),
    btn: (kind, text, action) => ({ kind, text, action }),
    toggles: (title, detail, on, change) => ({ title, detail, on, change }),
    sky: {
      invoke: (...args) => {
        if (args[0] === "settings") return new Promise(() => {});
        calls.push(args);
        return Promise.resolve({ saved: false });
      },
      send() {},
    },
    saved: {
      provider: "here",
      memories: { enabled: true, items: [{ id: "one", text: "Short emails" }] },
    },
  });
  vm.runInContext(
    fs.readFileSync(require.resolve("../app/settings.js"), "utf8"),
    sandbox,
  );
  vm.runInContext("var prefs = saved", sandbox);
  const rows = vm.runInContext("pages.memories()", sandbox);
  assert.equal(rows[0].title, "Use memories");
  assert.equal(rows[0].on, true);
  await rows[0].change(false);
  assert.equal(calls[0][0], "memoryRequest");
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0][1])), {
    op: "toggle",
    enabled: false,
  });
  assert.match(JSON.stringify(rows), /Short emails/);
  assert.match(JSON.stringify(rows), /1 of 20 memories/);
});

test("declined and failed reviews leave the saved state untouched", async () => {
  let reject = false;
  const sandbox = vm.createContext({
    window: { addEventListener() {} },
    panel: { addEventListener() {} },
    $: () => ({ querySelector() {} }),
    fail() {},
    tr: (s, values) => s.replace("{count}", values?.count),
    sky: {
      invoke: (name) =>
        name === "settings"
          ? new Promise(() => {})
          : reject
            ? Promise.reject(new Error("disk"))
            : Promise.resolve({ saved: false }),
      send() {},
    },
    saved: {
      memories: { enabled: true, items: [{ id: "a", text: "Original" }] },
    },
  });
  vm.runInContext(
    fs.readFileSync(require.resolve("../app/settings.js"), "utf8"),
    sandbox,
  );
  vm.runInContext("var prefs = saved", sandbox);
  await vm.runInContext('requestMemory({ op: "delete", id: "a" })', sandbox);
  reject = true;
  await vm.runInContext(
    'requestMemory({ op: "toggle", enabled: false })',
    sandbox,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.saved.memories)), {
    enabled: true,
    items: [{ id: "a", text: "Original" }],
  });
});
