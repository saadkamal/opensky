const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { credentials, modelSettings } = require("../app/providers");

function switchPage(env, provider = "here") {
  const calls = [];
  const settings = { querySelector() {}, append() {} };
  const context = {
    window: { addEventListener() {} },
    panel: { addEventListener() {} },
    $: () => settings,
    sky: {
      invoke(name, data) {
        if (name === "settings") return new Promise(() => {});
        calls.push([name, { ...data }]);
        return Promise.reject(Error("offline"));
      },
    },
    prefs: {
      provider,
      credentials: credentials({}, env),
      models: modelSettings({ models: { openrouter: "example/model" } }, env),
    },
    fail: assert.fail,
    reason: (error) => error.message,
    tr: (text, values) => values?.variable || text,
    opens: (title, detail, click) => ({ title, detail, click }),
    h() {},
    tip() {},
  };
  const source = readFileSync(require.resolve("../app/settings.js"), "utf8");
  const rows = runInNewContext(source + "\npages.switch()", context);
  return { row: rows.find((r) => r?.title === "OpenRouter"), calls };
}

test("Switch AI can reselect OpenRouter without asking for its environment key", async () => {
  const env = { OPENROUTER_API_KEY: "synthetic" };
  assert.equal(switchPage({}).row, undefined);
  assert.equal(switchPage(env, "openrouter").row, undefined);
  const { row, calls } = switchPage(env);
  assert.equal(row.detail, "OPENROUTER_API_KEY");
  const button = {};
  const pending = row.click({ currentTarget: button });
  assert.equal(button.disabled, true);
  await pending;
  assert.deepEqual(calls, [
    ["connect", { connection: "openrouter", model: "example/model" }],
  ]);
  assert.equal(button.disabled, false, "can try again after a failed check");
});
