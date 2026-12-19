const test = require("node:test");
const assert = require("node:assert/strict");
const { OpenCodeGo, opencodeGoModels } = require("../app/opencode-go");
const { checkKey } = require("../app/connections");
const { recognize } = require("../app/ai");
const {
  availableKey,
  saveConfig,
  readKey,
  credentials,
  defaults,
} = require("../app/providers");

const base = "https://opencode.ai/inference/go/openai/v1";
const json = (data) => Response.json(data);
const reply = (message) => json({ choices: [{ message }] });
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString(),
};
function client(request, overrides = {}) {
  return new OpenCodeGo(
    "oc_sk_test",
    {
      model: defaults.opencodego,
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,AA==",
      act: assert.fail,
      error: assert.fail,
      done: assert.fail,
      ...overrides,
    },
    request,
  );
}

test("OpenCode Go sends its session header and own User-Agent, stably", async () => {
  const sessions = [];
  const answers = [];
  const ask = client(
    async (url, options) => {
      assert.equal(url, base + "/chat/completions");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Authorization, "Bearer oc_sk_test");
      assert.equal(options.headers["User-Agent"], "Opensky");
      assert.match(options.headers["x-opencode-session"], /^[0-9a-f-]{36}$/);
      sessions.push(options.headers["x-opencode-session"]);
      const body = JSON.parse(options.body);
      assert.equal(body.model, "deepseek-v4.1-flash");
      assert.equal(body.stream, true);
      assert.equal(body.messages.at(-1).content[1].type, "image_url");
      assert.equal(body.tools[0].function.name, "desktop");
      return reply({ content: "A browser window" });
    },
    { done: (answer) => answers.push(answer) },
  );
  await ask.ask("What is on my screen?");
  await ask.ask("And now?");
  assert.deepEqual(answers, ["A browser window", "A browser window"]);
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0], sessions[1]);
});

test("each OpenCode Go connection gets its own session id", () => {
  const one = client(async () => reply({ content: "x" }));
  const two = client(async () => reply({ content: "x" }));
  assert.notEqual(one.session, two.session);
});

test("OpenCode Go failures name OpenCode Go", async () => {
  const errors = [];
  for (const status of [401, 402, 429, 500])
    await client(async () => ({ ok: false, status }), {
      error: (message) => errors.push(message),
    }).ask("What is this?");
  assert.match(errors[0], /OpenCode Go API key/);
  assert.match(errors[1], /OpenCode Go needs more credits/);
  assert.match(errors[2], /OpenCode Go rate limit/);
  assert.match(errors[3], /OpenCode Go returned 500/);
});

test("model list keeps chat models that see pictures and use tools", async () => {
  const model = (id, extra = {}) => ({
    id,
    type: "chat",
    recommended_api: "chat-completions",
    modalities: { input: ["text", "image/png"], output: ["text"] },
    capabilities: { tools: { supported: true } },
    ...extra,
  });
  const list = await opencodeGoModels("oc_sk_test", async (url, init) => {
    assert.equal(url, base + "/models");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.Authorization, "Bearer oc_sk_test");
    assert.match(init.headers["x-opencode-session"], /^[0-9a-f-]{36}$/);
    assert.equal(init.headers["User-Agent"], "Opensky");
    assert(init.signal);
    return json({
      data: [
        null,
        model("deepseek-v4.1-flash"),
        model("glm-5.3-flash"),
        model("deepseek-v4-pro", {
          modalities: { input: ["text"], output: ["text"] },
        }),
        model("grok-4.7", { recommended_api: "responses" }),
        model("jev-1.14", { type: "decision" }),
        model("text-embedding-3-small", { type: "embedding" }),
        model("no-tools", { capabilities: { tools: { supported: false } } }),
        model("bad id"),
        { id: "bare" },
      ],
    });
  });
  assert.deepEqual(list, [
    { id: "deepseek-v4.1-flash" },
    { id: "glm-5.3-flash" },
  ]);
  await assert.rejects(
    opencodeGoModels("bad", async () => ({ ok: false, status: 401 })),
    /OpenCode Go model list unavailable/,
  );
  assert.deepEqual(
    await opencodeGoModels("", () => assert.fail("no request without a key")),
    [],
  );
});

test("the key check sends the session header and refuses a key without Go", async () => {
  await checkKey(
    "opencodego",
    defaults.opencodego,
    "oc_sk_test",
    async (url, init) => {
      assert.equal(url, base + "/models");
      assert.equal(init.headers.Authorization, "Bearer oc_sk_test");
      assert.match(init.headers["x-opencode-session"], /^[0-9a-f-]{36}$/);
      assert.equal(init.headers["User-Agent"], "Opensky");
      return { ok: true, status: 200, body: null };
    },
  );
  await assert.rejects(
    checkKey("opencodego", defaults.opencodego, "oc_sk_test", async () => ({
      ok: false,
      status: 403,
      body: null,
    })),
    /didn’t accept this key/,
  );
});

test("OpenCode Go saves its own key and rejects keys for other services", () => {
  const prefs = {
    provider: "opencodego",
    key: "oc_sk_0123456789abcdef",
    preferences: "",
    model: defaults.opencodego,
  };
  const before = { deepseekSecret: "deepseek-secret" };
  const config = saveConfig(before, prefs, storage, {});
  assert.equal(config.deepseekSecret, before.deepseekSecret);
  assert.equal(readKey("opencodego", config, storage, {}), prefs.key);
  const env = { OPENCODE_GO_API_KEY: "oc_sk_env" };
  assert.equal(readKey("opencodego", config, storage, env), "oc_sk_env");
  assert.deepEqual(credentials(config, env).opencodego, {
    saved: true,
    env: "OPENCODE_GO_API_KEY",
  });
  assert.deepEqual(recognize(prefs.key), { service: "OpenCode Go" });
  for (const [key, message] of [
    ["sk-or-v1-abc", /OpenCode Go API key/],
    ["sk-0123456789abcdef", /OpenCode Go API key/],
    ["", /Enter your OpenCode Go API key/],
  ])
    assert.throws(
      () => saveConfig({}, { ...prefs, key }, storage, {}),
      message,
    );
  assert.throws(
    () =>
      saveConfig(
        {},
        { ...prefs, provider: "deepseek", model: defaults.deepseek },
        storage,
        {},
      ),
    /Choose OpenCode Go for this key/,
  );
  const after = saveConfig(
    config,
    { ...prefs, key: "", remove: true },
    storage,
    {},
  );
  assert.equal(readKey("opencodego", after, storage, {}), "");
});

test("an OpenCode Go key is detected last, after the existing services", () => {
  assert.equal(
    availableKey({}, { OPENCODE_GO_API_KEY: "oc_sk_x" }),
    "opencodego",
  );
  assert.equal(
    availableKey(
      {},
      { OPENCODE_GO_API_KEY: "oc_sk_x", DEEPSEEK_API_KEY: "sk-x" },
    ),
    "deepseek",
  );
});
