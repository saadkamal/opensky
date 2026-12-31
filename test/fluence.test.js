const test = require("node:test");
const assert = require("node:assert/strict");
const { Fluence, fluenceModels } = require("../app/fluence");
const { recognize } = require("../app/ai");
const { checkKey } = require("../app/connections");
const {
  availableKey,
  defaults,
  readKey,
  saveConfig,
} = require("../app/providers");

const base = "https://api.fluence.cloud/v1";
const model = defaults.fluence;

test("the public Fluence catalog lists distinct chat models with tools", async () => {
  const list = await fluenceModels(async (url, options) => {
    assert.equal(url, base + "/models");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers, undefined);
    return Response.json({
      data: [
        { id: model, tools: true, protocols: ["chat/completions"] },
        { id: model, tools: true, protocols: ["chat/completions"] },
        { id: "text-only", tools: false, protocols: ["chat/completions"] },
        { id: "responses-only", tools: true, protocols: ["responses"] },
        { id: "bad id", tools: true, protocols: ["chat/completions"] },
        null,
      ],
    });
  });
  assert.deepEqual(list, [{ id: model }]);
  for (const answer of [
    new Response(null, { status: 503 }),
    Response.json({ data: {} }),
  ])
    await assert.rejects(
      fluenceModels(async () => answer),
      /Fluence model list unavailable/,
    );
});

test("a Fluence key is saved separately and never changes earlier fallback priority", () => {
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value),
    decryptString: (value) => value.toString(),
  };
  const before = {
    trustedRouterSecret: Buffer.from("synthetic-trustedrouter").toString(
      "base64",
    ),
  };
  const prefs = { provider: "fluence", model, preferences: "" };
  const saved = saveConfig(
    before,
    { ...prefs, key: "synthetic-fluence" },
    storage,
    {},
  );
  assert.equal(readKey("fluence", saved, storage, {}), "synthetic-fluence");
  assert.equal(
    readKey("trustedrouter", saved, storage, {}),
    "synthetic-trustedrouter",
  );
  assert.equal(availableKey({}, { FLUENCE_API_KEY: "synthetic" }), "fluence");
  assert.equal(
    availableKey(before, { FLUENCE_API_KEY: "synthetic" }),
    "trustedrouter",
  );
  const removed = saveConfig(saved, { ...prefs, remove: true }, storage, {});
  assert.equal(readKey("fluence", removed, storage, {}), "");
  assert.equal(
    readKey("trustedrouter", removed, storage, {}),
    "synthetic-trustedrouter",
  );
});

test("an unrecognized key can be assigned to Fluence before validation", async () => {
  assert.deepEqual(recognize("synthetic-fluence-key"), { unknown: true });
  assert(recognize("sk-synthetic-key").ask.includes("Fluence"));
  await checkKey("fluence", model, "synthetic-key", async (url, options) => {
    assert.equal(url, base + "/chat/completions");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer synthetic-key");
    assert.deepEqual(JSON.parse(options.body), {
      model,
      max_tokens: 1,
      messages: [{ role: "user", content: "Hi" }],
    });
    return new Response(null, { status: 200 });
  });
  await assert.rejects(
    checkKey(
      "fluence",
      model,
      "synthetic-key",
      async () => new Response("synthetic-key", { status: 401 }),
    ),
    (error) =>
      /Fluence didn’t accept this key/.test(error.message) &&
      !error.message.includes("synthetic-key"),
  );
});

test("Fluence streams a screen request to its own endpoint", async () => {
  const replies = [];
  const client = new Fluence(
    "synthetic-fluence",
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
      assert.equal(options.headers.Authorization, "Bearer synthetic-fluence");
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
