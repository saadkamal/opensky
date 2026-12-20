const test = require("node:test");
const assert = require("node:assert/strict");
const { Gisoo, gisooModels } = require("../app/gisoo");
const {
  availableKey,
  defaults,
  readKey,
  saveConfig,
} = require("../app/providers");

const base = "https://gisoo.pro/api/v1";
const model = defaults.gisoo;
const chat = (
  id,
  capabilities = { vision: true, tools: true },
  type = "chat",
) => ({
  id,
  type,
  capabilities,
});
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString(),
};

test("the public Gisoo catalog lists chat models that see and call tools, without credentials", async () => {
  const list = await gisooModels(async (url, options) => {
    assert.equal(url, base + "/models");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers, undefined);
    return Response.json({
      data: [
        chat(model),
        chat(model),
        chat("claude-haiku-5-5"),
        chat("text-only", { vision: false, tools: true }),
        chat("no-tools", { vision: true, tools: false }),
        chat("image-model", { vision: true, tools: true }, "image"),
        chat("vendor/model:batch"),
        chat("bad id"),
        null,
      ],
    });
  });
  assert.deepEqual(list, [{ id: "claude-haiku-5-5" }, { id: model }]);
  await assert.rejects(
    gisooModels(async () => new Response(null, { status: 503 })),
    /Gisoo model list unavailable/,
  );
  await assert.rejects(
    gisooModels(async () => Response.json({ data: {} })),
    /Gisoo model list unavailable/,
  );
});

test("a Gisoo key is saved in its own slot and refused elsewhere", () => {
  const prefs = { provider: "gisoo", model, preferences: "" };
  assert.throws(
    () =>
      saveConfig(
        {},
        { ...prefs, provider: "api", key: "sk-gisoo-v1-example" },
        storage,
        {},
      ),
    /Choose Gisoo for this key/,
  );
  assert.throws(
    () => saveConfig({}, { ...prefs, key: "sk-or-example" }, storage, {}),
    /Use a Gisoo API key beginning with sk-gisoo-/,
  );
  const saved = saveConfig(
    {},
    { ...prefs, key: "sk-gisoo-v1-example" },
    storage,
    {},
  );
  assert.equal(readKey("gisoo", saved, storage, {}), "sk-gisoo-v1-example");
  const removed = saveConfig(saved, { ...prefs, remove: true }, storage, {});
  assert.equal(readKey("gisoo", removed, storage, {}), "");
});

test("a Gisoo key is discovered last, so it never reroutes an existing key", () => {
  const env = { GISOO_API_KEY: "sk-gisoo-v1-synthetic" };
  assert.equal(availableKey({}, env), "gisoo");
  assert.equal(
    availableKey({}, { ...env, TRUSTEDROUTER_API_KEY: "synthetic" }),
    "trustedrouter",
  );
});

test("a Gisoo screen request streams with its bearer key", async () => {
  const replies = [];
  const client = new Gisoo(
    "sk-gisoo-v1-synthetic",
    {
      model,
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,AA==",
      act: assert.fail,
      error: assert.fail,
      done: (reply) => replies.push(reply),
    },
    async (url, options) => {
      assert.equal(url, base + "/chat/completions");
      assert.equal(options.redirect, "error");
      assert.equal(
        options.headers.Authorization,
        "Bearer sk-gisoo-v1-synthetic",
      );
      const body = JSON.parse(options.body);
      assert.equal(body.model, model);
      assert.equal(body.stream, true);
      assert.equal(body.tools[0].function.name, "desktop");
      assert.equal(body.messages.at(-1).content[1].type, "image_url");
      return new Response(
        'data: {"choices":[{"index":0,"delta":{"content":"A browser window"},"finish_reason":"stop"}]}\n\n',
        { headers: { "Content-Type": "text/event-stream" } },
      );
    },
  );
  await client.ask("What is on my screen?");
  assert.deepEqual(replies, ["A browser window"]);
});
