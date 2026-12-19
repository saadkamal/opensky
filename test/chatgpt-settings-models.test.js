const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");

test("ChatGPT settings suggest only models returned by the signed-in account", async () => {
  const prefs = {
    provider: "chatgpt",
    model: "gpt-6.1-terra",
    configured: true,
  };
  const calls = [];
  const sandbox = {
    prefs,
    window: { addEventListener() {} },
    $: () => ({}),
    sky: {
      invoke: async (name) => {
        calls.push(name);
        return [{ id: "gpt-6-astra", audio: false }];
      },
    },
    chatModels: [{ id: "gpt-6.1-terra", name: "GPT-6.1 Terra" }],
    serviceFor: () => null,
    serviceName: () => "ChatGPT",
    modelName: (id) => id,
    livePair: () => null,
    isLive: () => false,
    browsable: [],
    tr: (s) => s,
    h: (tag, attrs, ...children) => ({
      tag,
      attrs,
      children,
      replaceChildren(...nodes) {
        this.children = nodes;
      },
    }),
    opens: (...args) => ({ section: args }),
    choices: (name, items, current) => ({ name, items, current }),
    tip: (s) => s,
    row: (...args) => args,
    segments: (...args) => args,
    connect: async () => {},
    set: async () => {},
  };
  const source = fs.readFileSync(require.resolve("../app/settings.js"), "utf8");
  const render = vm.runInNewContext(
    source.slice(0, source.indexOf("const titles =")) +
      String.fromCharCode(10) +
      "pages.ai",
    sandbox,
  );
  const nodes = render();
  await new Promise((resolve) => setImmediate(resolve));
  const list = nodes.find((node) => node?.tag === "div")?.children;
  assert.deepEqual(calls, ["models"]);
  assert.equal(JSON.stringify(list[0].items).includes("gpt-6.1-terra"), false);
  assert.equal(JSON.stringify(list).includes("gpt-6-astra"), true);
});
