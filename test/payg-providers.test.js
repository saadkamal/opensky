const test = require("node:test");
const assert = require("node:assert/strict");
const { Anthropic, anthropicModels } = require("../app/anthropic");
const { Groq } = require("../app/groq");
const { Together } = require("../app/together");
const { Fireworks, fireworksModels } = require("../app/fireworks");
const { Cerebras } = require("../app/cerebras");
const { DeepInfra, deepinfraModels } = require("../app/deepinfra");
const { Xai } = require("../app/xai");
const { Mistral, mistralModels } = require("../app/mistral");
const { checkKey } = require("../app/connections");
const { recognize } = require("../app/ai");
const {
  defaults,
  saveConfig,
  readKey,
  availableKey,
} = require("../app/providers");

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString(),
};
const mistralKey = "test".repeat(8);
const sse = (text, extraHeaders = {}) =>
  new Response(text, {
    headers: { "Content-Type": "text/event-stream", ...extraHeaders },
  });
const nativeSse = (lines) => sse(lines.join("\n") + "\n");
const chatChunk = (payload) => "data: " + JSON.stringify(payload) + "\n\n";

test("new provider keys are recognized locally", () => {
  assert.equal(recognize("sk-ant-api03-sample").service, "Anthropic");
  assert.equal(recognize("xai-sample").service, "xAI");
  assert.equal(recognize(mistralKey).service, "Mistral AI");
  assert.equal(recognize("gsk_sample").service, "Groq");
  assert.equal(recognize("tgp_v1_sample").service, "Together AI");
  assert.equal(recognize("fw_sample").service, "Fireworks");
  assert.equal(recognize("csk-sample").service, "Cerebras");
  assert.equal(recognize("csk_sample").service, "Cerebras");
  assert.equal(recognize("sk-di-sample").service, "DeepInfra");
});

test("each new key check goes only to its own service without sending a prompt", async () => {
  const cases = [
    [
      "anthropic",
      (url) => url === "https://api.anthropic.com/v1/models",
      (headers) =>
        headers["x-api-key"] === "sample-key" &&
        headers["anthropic-version"] === "2026-10-21" &&
        headers.Authorization === undefined,
    ],
    [
      "xai",
      (url) => url === "https://api.grok.com/v1/models",
      (headers) => headers.Authorization === "Bearer sample-key",
    ],
    [
      "mistral",
      (url) => url === "https://api.mistral.ai/v1/models",
      (headers) => headers.Authorization === "Bearer sample-key",
    ],
    [
      "groq",
      (url) => url === "https://api.groq.com/openai/v1/models",
      (headers) => headers.Authorization === "Bearer sample-key",
    ],
    [
      "together",
      (url) => url === "https://api.together.ai/v1/models",
      (headers) => headers.Authorization === "Bearer sample-key",
    ],
    [
      "fireworks",
      (url) =>
        url ===
        "https://api.fireworks.ai/v1/accounts/fireworks/models?filter=supports_serverless=true",
      (headers) => headers.Authorization === "Bearer sample-key",
    ],
    [
      "cerebras",
      (url) => url === "https://api.cerebras.ai/v1/models",
      (headers) => headers.Authorization === "Bearer sample-key",
    ],
    [
      "deepinfra",
      (url) => url === "https://api.deepinfra.com/v1/openai/models",
      (headers) => headers.Authorization === "Bearer sample-key",
    ],
  ];
  for (const [id, rightUrl, rightHeaders] of cases) {
    const calls = [];
    await checkKey(id, defaults[id], "sample-key", async (url, init) => {
      calls.push(url);
      assert.equal(rightUrl(url), true, id + " URL " + url);
      assert.equal(init.method, undefined);
      assert.equal(init.redirect, "error");
      assert.equal(rightHeaders(init.headers), true, id + " headers");
      return new Response("{}", { status: 200 });
    });
    assert.equal(calls.length, 1);
    await assert.rejects(
      checkKey(id, defaults[id], "sample-key", async () =>
        Response.json({ error: "no" }, { status: 401 }),
      ),
      /didn’t accept this key/,
    );
  }
  // xAI reports a rejected key as HTTP 400 instead of 401.
  await assert.rejects(
    checkKey("xai", defaults.xai, "xai-sample", async () =>
      Response.json({ code: "invalid-argument" }, { status: 400 }),
    ),
    /didn’t accept this key/,
  );
});

test("Anthropic lists Claude models with image input using its own headers", async () => {
  const result = await anthropicModels("sk-ant-sample", async (url, init) => {
    assert.equal(url, "https://api.anthropic.com/v1/models");
    assert.equal(init.headers["x-api-key"], "sk-ant-sample");
    assert.equal(init.headers["anthropic-version"], "2026-10-21");
    return Response.json({
      data: [
        { id: "claude-sonnet-5-6" },
        { id: "not-claude" },
        { id: "bad id" },
        { id: "claude-haiku-5-5" },
        {
          id: "claude-text-only",
          capabilities: { image_input: { supported: false } },
        },
        { id: "claude-sonnet-5-6" },
      ],
    });
  });
  assert.deepEqual(result, [
    { id: "claude-haiku-5-5" },
    { id: "claude-sonnet-5-6" },
  ]);
  await assert.rejects(
    anthropicModels(
      "sk-ant-sample",
      async () => new Response(null, { status: 503 }),
    ),
    /Anthropic model list unavailable/,
  );
});

test("Mistral lists only models that support chat, images and tools", async () => {
  const capable = {
    capabilities: {
      completion_chat: true,
      vision: true,
      function_calling: true,
    },
  };
  const result = await mistralModels(mistralKey, async (url, init) => {
    assert.equal(url, "https://api.mistral.ai/v1/models");
    assert.equal(init.headers.Authorization, "Bearer " + mistralKey);
    return Response.json({
      data: [
        {
          id: "no-vision",
          capabilities: { ...capable.capabilities, vision: false },
        },
        {
          id: "no-tools",
          capabilities: { ...capable.capabilities, function_calling: false },
        },
        { id: "bad id", ...capable },
        { id: "mistral-large-latest", ...capable },
        { id: "mistral-small-latest", ...capable },
        { id: "mistral-small-latest", ...capable },
      ],
    });
  });
  assert.deepEqual(result, [
    { id: "mistral-small-latest" },
    { id: "mistral-large-latest" },
  ]);
  await assert.rejects(
    mistralModels(mistralKey, async () => new Response(null, { status: 401 })),
    /Mistral model list unavailable/,
  );
});

test("Fireworks filters its account catalog by image and tool support", async () => {
  const result = await fireworksModels("fw_sample", async (url, init) => {
    assert.equal(
      url,
      "https://api.fireworks.ai/v1/accounts/fireworks/models?filter=supports_serverless=true",
    );
    assert.equal(init.headers.Authorization, "Bearer fw_sample");
    return Response.json({
      models: [
        {
          name: "accounts/fireworks/models/text-only",
          supportsImageInput: false,
          supportsTools: true,
        },
        {
          name: "accounts/fireworks/models/no-tools",
          supportsImageInput: true,
          supportsTools: false,
        },
        {
          name: "accounts/fireworks/models/kimi-k3p1-pro",
          supportsImageInput: true,
          supportsTools: true,
        },
        {
          name: "accounts/fireworks/models/glm-5p3-flash",
          supportsImageInput: true,
          supportsTools: true,
        },
        {
          name: "not-an-accounts-path",
          supportsImageInput: true,
          supportsTools: true,
        },
      ],
    });
  });
  assert.deepEqual(result, [
    { id: "accounts/fireworks/models/glm-5p3-flash" },
    { id: "accounts/fireworks/models/kimi-k3p1-pro" },
  ]);
  await assert.rejects(
    fireworksModels(
      "fw_sample",
      async () => new Response(null, { status: 401 }),
    ),
    /Fireworks model list unavailable/,
  );
});

test("DeepInfra uses the public catalog and requires both vision and tools tags", async () => {
  const result = await deepinfraModels(async (url, init) => {
    assert.equal(url, "https://api.deepinfra.com/models/list");
    assert.equal(init.headers, undefined);
    return Response.json([
      { model_name: "text-only", type: "text-generation", tags: ["tools"] },
      {
        model_name: "vision-only",
        type: "text-generation",
        tags: ["multimodal"],
      },
      {
        model_name: "image-generator",
        type: "text-to-image",
        tags: ["tools", "multimodal"],
      },
      {
        model_name: "moonshotai/Kimi-K3.1-Pro",
        type: "text-generation",
        tags: ["tools", "multimodal"],
      },
      {
        model_name: "Qwen/Qwen3.5-9B",
        type: "text-generation",
        tags: ["tools", "multimodal", "reasoning"],
      },
    ]);
  });
  assert.deepEqual(result, [
    { id: "Qwen/Qwen3.5-9B" },
    { id: "moonshotai/Kimi-K3.1-Pro" },
  ]);
  await assert.rejects(
    deepinfraModels(async () => Response.json({ data: [] })),
    /DeepInfra model list unavailable/,
  );
});

test("new OpenAI-compatible clients stream text, screenshots and tools", async () => {
  const cases = [
    ["groq", Groq, "https://api.groq.com/openai/v1/chat/completions"],
    ["together", Together, "https://api.together.ai/v1/chat/completions"],
    [
      "fireworks",
      Fireworks,
      "https://api.fireworks.ai/inference/v1/chat/completions",
    ],
    ["cerebras", Cerebras, "https://api.cerebras.ai/v1/chat/completions"],
    [
      "deepinfra",
      DeepInfra,
      "https://api.deepinfra.com/v1/openai/chat/completions",
    ],
    ["mistral", Mistral, "https://api.mistral.ai/v1/chat/completions"],
    ["xai", Xai, "https://api.grok.com/v1/chat/completions"],
  ];
  for (const [id, Client, endpoint] of cases) {
    const replies = [];
    const client = new Client(
      "sample-key",
      {
        model: defaults[id],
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
        assert.equal(url, endpoint, id);
        assert.equal(options.redirect, "error");
        assert.equal(options.headers.Authorization, "Bearer sample-key");
        assert.equal(options.headers["Content-Type"], "application/json");
        const body = JSON.parse(options.body);
        assert.equal(body.model, client.model);
        assert.equal(body.stream, true);
        assert.equal(body.tools[0].function.name, "desktop");
        assert.equal(body.messages.at(-1).content[1].type, "image_url");
        if (id === "cerebras") assert.equal(body.reasoning_effort, "none");
        return sse(
          chatChunk({
            choices: [
              {
                index: 0,
                delta: { content: "ok" },
                finish_reason: "stop",
              },
            ],
          }),
        );
      },
    );
    await client.ask("Hi");
    assert.deepEqual(replies, ["ok"], id);
  }
});

test("xAI accepts a tool call closed with stop or end_turn", async () => {
  for (const finish of ["stop", "end_turn"]) {
    const actions = [];
    const replies = [];
    let calls = 0;
    const client = new Xai(
      "xai-sample",
      {
        model: defaults.xai,
        preferences: "",
        arm() {},
        cancel() {},
        status() {},
        frame: async () => "data:image/jpeg;base64,AA==",
        act: async (steps) => actions.push(steps),
        error: assert.fail,
        done: (reply) => replies.push(reply),
      },
      async () => {
        calls++;
        if (calls === 2)
          return sse(
            chatChunk({
              choices: [
                { index: 0, delta: { content: "Done" }, finish_reason: "stop" },
              ],
            }),
          );
        return sse(
          chatChunk({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_1",
                      type: "function",
                      function: {
                        name: "desktop",
                        arguments:
                          '{"steps":[{"action":"scroll","effect":"none","dy":90}]}',
                      },
                    },
                  ],
                },
                finish_reason: finish,
              },
            ],
          }),
        );
      },
    );
    await client.ask("Scroll");
    assert.deepEqual(actions, [[{ action: "scroll", effect: "none", dy: 90 }]]);
    assert.deepEqual(replies, ["Done"], finish);
  }
});

test("Anthropic uses native Messages payloads and streams a text reply", async () => {
  const replies = [];
  const client = new Anthropic(
    "sk-ant-sample",
    {
      model: defaults.anthropic,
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
      assert.equal(url, "https://api.anthropic.com/v1/messages");
      assert.equal(options.headers["x-api-key"], "sk-ant-sample");
      assert.equal(options.headers["anthropic-version"], "2026-10-21");
      assert.equal(options.headers.Authorization, undefined);
      const body = JSON.parse(options.body);
      assert.equal(body.model, defaults.anthropic);
      assert.equal(body.stream, true);
      assert.equal(body.max_tokens, 8192);
      assert.equal(typeof body.system, "string");
      assert.ok(body.system.length > 0);
      assert.equal(body.messages[0].role, "user");
      assert.equal(body.messages[0].content[0].type, "text");
      assert.deepEqual(body.messages[0].content[1], {
        type: "image",
        source: { type: "base64", media_type: "image/jpeg", data: "AA==" },
      });
      assert.equal(body.tools[0].name, "desktop");
      assert.equal(body.tools[0].input_schema.type, "object");
      assert.equal(body.tools[0].function, undefined);
      return nativeSse([
        "event: message_start",
        'data: {"type":"message_start","message":{"id":"msg_1","role":"assistant","content":[]}}',
        "",
        "event: content_block_start",
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
        "",
        "event: content_block_delta",
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"o"}}',
        "",
        "event: content_block_delta",
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"k"}}',
        "",
        "event: content_block_stop",
        'data: {"type":"content_block_stop","index":0}',
        "",
        "event: message_delta",
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}',
        "",
        "event: message_stop",
        'data: {"type":"message_stop"}',
        "",
      ]);
    },
  );
  await client.ask("Hi");
  assert.deepEqual(replies, ["ok"]);
});

test("Anthropic tool calls round-trip as tool_use and tool_result blocks", async () => {
  const actions = [];
  const replies = [];
  const bodies = [];
  let calls = 0;
  const client = new Anthropic(
    "sk-ant-sample",
    {
      model: defaults.anthropic,
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,AA==",
      act: async (steps) => {
        actions.push(steps);
        return "Executed";
      },
      error: assert.fail,
      done: (reply) => replies.push(reply),
    },
    async (url, options) => {
      bodies.push(JSON.parse(options.body));
      calls++;
      if (calls === 2)
        return nativeSse([
          "event: content_block_start",
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
          "",
          "event: content_block_delta",
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Scrolled"}}',
          "",
          "event: message_delta",
          'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}',
          "",
          "event: message_stop",
          'data: {"type":"message_stop"}',
          "",
        ]);
      return nativeSse([
        "event: content_block_start",
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}',
        "",
        "event: content_block_delta",
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"The page should scroll."}}',
        "",
        "event: content_block_delta",
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig_123"}}',
        "",
        "event: content_block_stop",
        'data: {"type":"content_block_stop","index":0}',
        "",
        "event: content_block_start",
        'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"desktop","input":{}}}',
        "",
        "event: content_block_delta",
        'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"steps\\":[{\\"action\\":\\"scroll\\"," }}',
        "",
        "event: content_block_delta",
        'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\\"effect\\":\\"none\\",\\"dy\\":90}]}"}}',
        "",
        "event: content_block_stop",
        'data: {"type":"content_block_stop","index":1}',
        "",
        "event: message_delta",
        'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"}}',
        "",
        "event: message_stop",
        'data: {"type":"message_stop"}',
        "",
      ]);
    },
  );
  await client.ask("Scroll");
  assert.deepEqual(actions, [[{ action: "scroll", effect: "none", dy: 90 }]]);
  assert.deepEqual(replies, ["Scrolled"]);
  assert.deepEqual(
    bodies[1].messages.map((message) => message.role),
    ["user", "assistant", "user"],
  );
  // Anthropic requires the thinking block back unchanged, in its original
  // place before the tool call, or it rejects the next request.
  assert.deepEqual(bodies[1].messages[1].content[0], {
    type: "thinking",
    thinking: "The page should scroll.",
    signature: "sig_123",
  });
  assert.deepEqual(bodies[1].messages[1].content[1], {
    type: "tool_use",
    id: "toolu_1",
    name: "desktop",
    input: { steps: [{ action: "scroll", effect: "none", dy: 90 }] },
  });
  assert.deepEqual(bodies[1].messages[2].content[0], {
    type: "tool_result",
    tool_use_id: "toolu_1",
    content: "Executed",
  });
  assert.equal(bodies[1].messages[2].content[1].type, "text");
  assert.equal(bodies[1].messages[2].content[2].type, "image");
});

test("new keys stay separate from each other and from existing providers", () => {
  const keys = {
    anthropic: "sk-ant-api03-saved",
    xai: "xai-saved",
    mistral: mistralKey,
    groq: "gsk_saved",
    together: "tgp_v1_saved",
    fireworks: "fw_saved",
    cerebras: "csk-saved",
    deepinfra: "sk-di-saved",
  };
  let config = {};
  for (const [provider, key] of Object.entries(keys)) {
    config = saveConfig(
      config,
      {
        provider,
        model: defaults[provider],
        key,
        preferences: "",
      },
      storage,
      {},
    );
    assert.equal(readKey(provider, config, storage, {}), key);
  }
  for (const [provider, key] of Object.entries(keys))
    assert.equal(readKey(provider, config, storage, {}), key);
  for (const [provider, key] of Object.entries(keys)) {
    if (provider === "mistral") continue; // No prefix to tell it apart locally.
    for (const other of [
      "openai",
      "api",
      "openrouter",
      "vercel",
      "deepseek",
      "trustedrouter",
    ]) {
      assert.throws(
        () =>
          saveConfig(
            {},
            {
              provider: other,
              model: defaults[other],
              key,
              preferences: "",
            },
            storage,
            {},
          ),
        Error,
      );
    }
    assert.throws(
      () =>
        saveConfig(
          {},
          {
            provider: provider === "anthropic" ? "groq" : "anthropic",
            model: defaults[provider === "anthropic" ? "groq" : "anthropic"],
            key,
            preferences: "",
          },
          storage,
          {},
        ),
      Error,
    );
  }
  assert.equal(
    availableKey({}, { ANTHROPIC_API_KEY: "sk-ant-env" }),
    "anthropic",
  );
  assert.equal(availableKey({}, { XAI_API_KEY: "xai-env" }), "xai");
  assert.equal(availableKey({}, { MISTRAL_API_KEY: mistralKey }), "mistral");
  assert.equal(availableKey({}, { GROQ_API_KEY: "gsk_env" }), "groq");
  assert.equal(
    availableKey(
      {},
      { OPENAI_API_KEY: "sk-openai", ANTHROPIC_API_KEY: "sk-ant-env" },
    ),
    "api",
  );
});
