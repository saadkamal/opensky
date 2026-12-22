const test = require("node:test");
const assert = require("node:assert/strict");
const {
  OpenCode,
  OpenCodeGo,
  opencodeModels,
  opencodeGoModels,
} = require("../app/opencode");
const { checkKey } = require("../app/connections");
const { recognize } = require("../app/ai");
const {
  defaults,
  saveConfig,
  readKey,
  credentials,
  availableKey,
} = require("../app/providers");

const base = "https://opencode.ai/inference";
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString(),
};

const model = (id, overrides = {}) => ({
  id,
  type: "chat",
  name: id,
  modalities: { input: ["text", "image/png"], output: ["text"] },
  capabilities: { tools: { supported: true } },
  cost: { text: { input: { price: 0.1 }, output: { price: 0.5 } } },
  ...overrides,
});

test("OpenCode keys ask which plan before any service is chosen", () => {
  assert.deepEqual(recognize("oc_sk_example"), {
    ask: ["OpenCode", "OpenCode Go"],
  });
});

test("the public OpenCode catalogs keep only paid vision models with tools", async () => {
  const data = {
    data: [
      model("text-only", { modalities: { input: ["text"], output: ["text"] } }),
      model("no-tools", { capabilities: { tools: { supported: false } } }),
      model("free-free", {
        name: "Free Model",
        cost: { text: { input: { price: 0 } } },
      }),
      model("zero-price", { cost: { text: { input: { price: 0 } } } }),
      model("image-out", {
        modalities: { input: ["image/png"], output: ["image/png"] },
      }),
      model("embed", { type: "embedding" }),
      model("bad id"),
      model("gemini-3.8-flash"),
      model("deepseek-v4.1-flash"),
      model("claude-haiku-5-5"),
      model("deepseek-v4.1-flash"),
    ],
  };
  for (const [list, path] of [
    [opencodeModels, "/v1/models"],
    [opencodeGoModels, "/go/v1/models"],
  ]) {
    const result = await list("oc_sk_sample", async (url, options) => {
      assert.equal(url, base + path);
      assert.equal(options.headers.Authorization, "Bearer oc_sk_sample");
      assert.equal(options.redirect, "error");
      return Response.json(data);
    });
    assert.deepEqual(result, [
      { id: "deepseek-v4.1-flash" },
      { id: "claude-haiku-5-5" },
      { id: "gemini-3.8-flash" },
    ]);
    await assert.rejects(
      list("oc_sk_sample", async () => new Response(null, { status: 503 })),
      /OpenCode model list unavailable/,
    );
  }
});

test("OpenCode key checks read the catalog or Go usage without spending", async () => {
  const calls = [];
  for (const [id, path] of [
    ["opencode", "/v1/models"],
    ["opencodego", "/go/v1/usage"],
  ]) {
    await checkKey(id, defaults[id], "oc_sk_sample", async (url, init) => {
      calls.push([url, init.method, init.headers.Authorization]);
      return new Response("{}", { status: 200 });
    });
    assert.deepEqual(calls.at(-1), [
      base + path,
      undefined,
      "Bearer oc_sk_sample",
    ]);
    await assert.rejects(
      checkKey(id, defaults[id], "oc_sk_sample", async () =>
        Response.json({}, { status: 401 }),
      ),
      /didn’t accept this key/,
    );
  }
  await assert.rejects(
    checkKey("opencodego", defaults.opencodego, "oc_sk_sample", async () =>
      Response.json({ error: "subscription required" }, { status: 403 }),
    ),
    /active subscription/,
  );
});

test("OpenCode and OpenCode Go send their session header and user agent on every turn", async () => {
  for (const [Client, endpoint, label] of [
    [OpenCode, base + "/openai/v1/chat/completions", "OpenCode"],
    [OpenCodeGo, base + "/go/openai/v1/chat/completions", "OpenCode Go"],
  ]) {
    const headers = [];
    const replies = [];
    const client = new Client(
      "oc_sk_sample",
      {
        model: defaults.opencode,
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
        assert.equal(url, endpoint);
        assert.equal(options.redirect, "error");
        assert.equal(options.headers.Authorization, "Bearer oc_sk_sample");
        assert.match(options.headers["User-Agent"], /^Opensky\//);
        assert.match(
          options.headers["x-opencode-session"],
          /^ses_[a-f0-9]{32}$/,
        );
        headers.push(options.headers["x-opencode-session"]);
        const body = JSON.parse(options.body);
        assert.equal(body.model, defaults.opencode);
        assert.equal(body.stream, true);
        assert.equal(body.tools[0].function.name, "desktop");
        assert.equal(body.messages.at(-1).content[1].type, "image_url");
        return new Response(
          'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
          { headers: { "Content-Type": "text/event-stream" } },
        );
      },
    );
    await client.ask("Hi");
    await client.ask("Again");
    assert.deepEqual(replies, ["ok", "ok"]);
    assert.equal(headers.length, 2);
    assert.equal(headers[0], headers[1]);
    assert.equal(client.constructor.label, label);
  }
});

test("OpenCode providers share a saved key but keep their environment keys apart", () => {
  const saved = saveConfig(
    {},
    {
      provider: "opencode",
      model: defaults.opencode,
      key: "oc_sk_saved",
      preferences: "",
    },
    storage,
    {},
  );
  assert.equal(readKey("opencode", saved, storage, {}), "oc_sk_saved");
  assert.equal(readKey("opencodego", saved, storage, {}), "oc_sk_saved");
  assert(!JSON.stringify(credentials(saved, {})).includes("oc_sk_saved"));
  assert.equal(
    readKey("opencode", saved, storage, { OPENCODE_API_KEY: "oc_sk_env" }),
    "oc_sk_env",
  );
  assert.equal(
    readKey("opencodego", saved, storage, {
      OPENCODE_GO_API_KEY: "oc_sk_go_env",
    }),
    "oc_sk_go_env",
  );
  assert.equal(
    availableKey({}, { OPENCODE_GO_API_KEY: "oc_sk_go_env" }),
    "opencodego",
  );
  assert.throws(
    () =>
      saveConfig(
        {},
        {
          provider: "openai",
          model: defaults.openai,
          key: "oc_sk_wrong",
          preferences: "",
        },
        storage,
        {},
      ),
    /OpenCode/,
  );
  assert.throws(
    () =>
      saveConfig(
        {},
        {
          provider: "opencode",
          model: defaults.opencode,
          key: "sk-or-wrong",
          preferences: "",
        },
        storage,
        {},
      ),
    /OpenCode API key/,
  );
});
