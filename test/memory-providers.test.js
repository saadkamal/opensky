const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { modelSteps, modelTool, validate } = require("../app/commands");
const { View } = require("../app/zoom");
const { CustomGateway, Vercel } = require("../app/vercel");
const { setImmediate: tick } = require("node:timers/promises");
const Live = require("../app/realtime");
const { OpenAI, Google } = require("../app/openai");
const { OpenRouter, OpenRouterText } = require("../app/openrouter");
const { Gemini } = require("../app/gemini");
const { defaults } = require("../app/providers");
const { Subscription } = require("../app/codex");
const LocalVision = require("../app/local-vision");
const MiniCPM = require("../app/minicpm");
const { DeepSeek } = require("../app/deepseek");
const { TrustedRouter } = require("../app/trustedrouter");

const text =
  "Ao abrir o YouTube, use https://www.youtube.com/ salvo se eu pedir um vídeo específico.";
const context = JSON.stringify([{ id: "example", text }]);
const preferences = "Use short replies.";
const create = { action: "propose_memory", effect: "none", op: "create", text };
const click = { action: "click", x: 10, y: 20, effect: "none" };
const zoom = { action: "zoom", x: 10, y: 20, w: 50, h: 50, effect: "none" };
const enabled = { memories: true, memoryContext: context, proposeMemory() {} };
const capability = (tool) =>
  tool.parameters.properties.steps.items.properties.action.enum.includes(
    "propose_memory",
  );

test("only a desktop client with memory review advertises proposal steps", () => {
  assert(capability(modelTool(enabled)));
  assert.deepEqual(
    modelTool(enabled).parameters.properties.steps.items.required,
    ["action", "effect"],
  );
  assert(!capability(modelTool({ memories: true })));
  assert(!capability(modelTool({ ...enabled, memories: false })));
  assert(!capability(modelTool({})));
  assert.throws(() => validate([create]), /Unsupported action/);
  assert.throws(() => modelSteps([create], {}), /memories/i);
});

test("extracts only a complete single memory operation", () => {
  const view = new View(enabled);
  assert.deepEqual(view.resolve([create]), { memory: { op: "create", text } });
  assert.deepEqual(
    view.resolve([
      {
        action: "propose_memory",
        effect: "none",
        op: "update",
        id: "example",
        text,
      },
    ]),
    { memory: { op: "update", id: "example", text } },
  );
  assert.deepEqual(
    view.resolve([
      { action: "propose_memory", effect: "none", op: "delete", id: "example" },
    ]),
    { memory: { op: "delete", id: "example" } },
  );
  for (const bad of [
    create,
    [create, click],
    [click, create],
    [zoom, create],
    [create, zoom],
    [create, create],
    [{ ...create, effect: "send" }],
    [{ ...create, effect: undefined }],
    [{ ...create, id: "example" }],
    [{ ...create, text: " " }],
    [{ ...create, text: "x".repeat(301) }],
    [{ ...create, op: "update" }],
    [{ ...create, op: ["create"] }],
    [{ action: create.action, op: "delete", id: "" }],
    [{ action: create.action, op: "delete", id: "example", text }],
    [{ action: create.action, op: "toggle", enabled: true }],
  ])
    assert.throws(() => view.resolve(bad), /memory/i);
});

function chatCall(id, ...steps) {
  return {
    id,
    type: "function",
    function: { name: "desktop", arguments: JSON.stringify({ steps }) },
  };
}

function chatClient(
  calls,
  options = {},
  Client = CustomGateway,
  answer = "Example answer",
) {
  const requests = [];
  const actions = [];
  const proposals = [];
  const answers = [];
  const errors = [];
  const client = new Client(
    "synthetic",
    {
      baseUrl: "http://127.0.0.1:8081/v1",
      model: "example",
      preferences,
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,AA==",
      act: async (steps) => actions.push(steps),
      done: (message) => answers.push(message),
      error: (message) => errors.push(message),
      ...enabled,
      proposeMemory: async (change) => proposals.push(change),
      ...options,
    },
    async (_, { body }) => {
      requests.push(JSON.parse(body));
      return Response.json(
        Client === OpenAI
          ? {
              status: "completed",
              output: calls.map((call) => ({
                type: "function_call",
                status: "completed",
                call_id: call.id,
                ...call.function,
              })),
            }
          : {
              choices: [
                {
                  message: calls.length
                    ? { role: "assistant", content: null, tool_calls: calls }
                    : { role: "assistant", content: answer },
                },
              ],
            },
      );
    },
  );
  return { client, requests, actions, proposals, answers, errors };
}

for (const Client of [
  CustomGateway,
  OpenAI,
  Google,
  OpenRouter,
  OpenRouterText,
  Vercel,
  DeepSeek,
  TrustedRouter,
]) {
  test(
    Client.name +
      " carries memory through its native call without model follow-up",
    async () => {
      const result = chatClient([chatCall("one", create)], {}, Client);
      await result.client.ask("Please remember this preference.");
      assert.equal(result.requests.length, 1);
      const payload = result.requests[0];
      const instructions = payload.instructions ?? payload.messages[0].content;
      assert.match(instructions, /Use short replies\./);
      assert(instructions.includes(context));
      assert(capability(payload.tools[0].function ?? payload.tools[0]));
      assert.deepEqual(result.proposals, [{ op: "create", text }]);
      assert.deepEqual(result.actions, []);
      assert.deepEqual(result.answers, []);
      assert.deepEqual(result.errors, []);
    },
  );
}

test("a memory call mixed with another gateway call has zero effects in either order", async () => {
  for (const calls of [
    [chatCall("one", create), chatCall("two", click)],
    [chatCall("one", click), chatCall("two", create)],
  ]) {
    const result = chatClient(calls);
    await result.client.ask("Please remember this preference.");
    assert.equal(result.requests.length, 1);
    assert.equal(result.errors.length, 1);
    assert.deepEqual(result.proposals, []);
    assert.deepEqual(result.actions, []);
    assert.deepEqual(result.answers, []);
  }
});

test("a suspended connection carries manual preferences and omits memory", async () => {
  const result = chatClient([], { memories: false, memoryContext: context });
  await result.client.ask("What is on the screen?");
  const payload = result.requests[0];
  assert.match(payload.messages[0].content, /Use short replies\./);
  assert(!payload.messages[0].content.includes(text));
  assert(!capability(payload.tools[0].function));
  assert.deepEqual(result.answers, ["Example answer"]);
});

class Socket extends EventEmitter {
  readyState = 1;
  sent = [];
  send(json) {
    this.sent.push(JSON.parse(json));
  }
  close() {}
}

test("Realtime waits for all calls before choosing whether a proposal can run", async () => {
  for (const steps of [[create], [click, create], [create, click]]) {
    const effects = [];
    const client = new Live(
      "synthetic",
      {
        ...enabled,
        preferences,
        proposeMemory: async (change) => effects.push(change),
        cancel() {},
        status() {},
        done: assert.fail,
        frame: async () => "data:image/jpeg;base64,AA==",
        act: async (actions) => effects.push(actions),
      },
      Socket,
    );
    const ws = client.ws;
    ws.emit("open");
    assert(ws.sent[0].session.instructions.includes(context));
    assert(capability(ws.sent[0].session.tools[0]));
    await client.ask("Please remember my preference.");
    const metadata = ws.sent.at(-1).response.metadata;
    await client.receive({
      type: "response.created",
      response: { id: "response", metadata },
    });
    const output = steps.map((step, id) => ({
      type: "function_call",
      status: "completed",
      call_id: String(id),
      name: "desktop",
      arguments: JSON.stringify({ steps: [step] }),
    }));
    await client.receive({
      type: "response.output_item.done",
      response_id: "response",
      item: output[0],
    });
    const done = {
      type: "response.done",
      response: { status: "completed", metadata, id: "response", output },
    };
    assert.deepEqual(effects, []);
    if (steps.length > 1) {
      await assert.rejects(client.receive(done), /memory/i);
      assert.deepEqual(effects, []);
    } else {
      await client.receive(done);
      assert.deepEqual(effects, [{ op: "create", text }]);
      assert.equal(
        ws.sent.filter(({ type }) => type === "response.create").length,
        1,
      );
    }
    client.close();
  }
});

for (const provider of ["gemini", "routerlive"]) {
  test(
    provider + " reads memory and sends a lone native call to local review",
    async (t) => {
      const effects = [];
      const client = new Gemini(
        provider === "gemini" ? "google-synthetic" : "sk-or-synthetic",
        {
          ...enabled,
          provider,
          model: defaults[provider],
          preferences,
          frame: async () => "data:image/jpeg;base64,AA==",
          arm() {},
          cancel() {},
          status() {},
          done: assert.fail,
          error: assert.fail,
          act: async (steps) => effects.push(steps),
          proposeMemory: async (change) => effects.push(change),
        },
        Socket,
      );
      t.after(() => client.close());
      const ready = client.voiceReady();
      const ws = client.ws;
      ws.emit("open");
      if (!client.direct)
        ws.emit("message", JSON.stringify({ type: "session.created" }));
      const setup = client.direct ? ws.sent[0].setup : ws.sent[0].session;
      const instructions = client.direct
        ? setup.systemInstruction.parts[0].text
        : setup.instructions;
      assert(instructions.includes(preferences));
      assert(instructions.includes(context));
      const tool = client.direct
        ? setup.tools[0].functionDeclarations[0]
        : setup.tools[0];
      assert(
        capability({
          parameters: tool.parametersJsonSchema ?? tool.parameters,
        }),
      );
      ws.emit(
        "message",
        JSON.stringify(
          client.direct ? { setupComplete: {} } : { type: "session.updated" },
        ),
      );
      await ready;
      await client.ask("Remember my preference.");
      const calls = [click, create].map((step, id) => ({
        id: String(id),
        name: "desktop",
        args: { steps: [step] },
      }));
      await assert.rejects(client.receive({ calls }), /memory/i);
      assert.deepEqual(effects, []);
      client.turn.rounds = 1;
      await assert.rejects(client.receive({ calls: [calls[1]] }), /memory/i);
      assert.deepEqual(effects, []);
      client.turn.rounds = 0;
      await client.receive({ calls: [calls[1]] });
      await client.receive({ done: true, delta: "Model-written success" });
      assert.deepEqual(effects, [{ op: "create", text }]);
    },
  );
}

class Transport {
  calls = [];
  sends = [];
  async account() {
    return true;
  }
  async request(method, params) {
    this.calls.push({ method, params });
    const replies = {
      "model/list": {
        data: [{ model: "synthetic", inputModalities: ["image"] }],
      },
      "config/read": { config: {} },
      "thread/start": { thread: { id: "thread" } },
      "turn/start": { turn: { id: "turn" } },
      "turn/interrupt": {},
    };
    assert(Object.hasOwn(replies, method), method);
    return replies[method];
  }
  send(result) {
    this.sends.push(result);
  }
  close() {}
}

test("ChatGPT's isolated thread reads memories and hands a proposal to local review", async (t) => {
  const effects = [];
  const client = new Subscription(
    null,
    {
      ...enabled,
      preferences,
      model: "synthetic",
      frame: async () => "data:image/jpeg;base64,AA==",
      arm() {},
      cancel() {},
      status() {},
      done: assert.fail,
      error: assert.fail,
      act: async (steps) => effects.push(steps),
      proposeMemory: async (change) => effects.push(change),
    },
    Transport,
  );
  t.after(() => client.close());
  await client.ask("Remember my preference.");
  const thread = client.server.calls.find(
    ({ method }) => method === "thread/start",
  ).params;
  assert(thread.developerInstructions.includes(preferences));
  assert(thread.developerInstructions.includes(context));
  assert(capability({ parameters: thread.dynamicTools[0].inputSchema }));
  const params = {
    threadId: "thread",
    turnId: "turn",
    tool: "desktop",
    arguments: { steps: [create] },
  };
  // A new proposal cannot follow a desktop call in the same request.
  client.current.rounds = 1;
  await assert.rejects(
    client.receive({ id: 9, method: "item/tool/call", params }),
    /memory/i,
  );
  assert.deepEqual(effects, []);
  await client.ask("Remember my preference.");
  await client.receive({ id: 1, method: "item/tool/call", params });
  await client.receive({ id: 2, method: "item/tool/call", params });
  await client.receive({
    method: "turn/completed",
    params: { threadId: "thread", turn: { id: "turn", status: "completed" } },
  });
  assert.deepEqual(effects, [{ op: "create", text }]);
  assert(client.server.calls.some(({ method }) => method === "turn/interrupt"));
});

test("local vision reads memories but cannot turn generated JSON into a memory proposal", async () => {
  const requests = [];
  const effects = [];
  const errors = [];
  const client = new LocalVision(
    null,
    {
      ...enabled,
      provider: "studio",
      model: "synthetic",
      preferences,
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,AA==",
      done: assert.fail,
      error: (message) => errors.push(message),
      act: async (steps) => effects.push(steps),
      proposeMemory: async (change) => effects.push(change),
    },
    async (url, opts) => {
      if (url.endsWith("/v1/models"))
        return Response.json({
          data: [
            {
              id: "synthetic",
              owned_by: "monstarx-studio",
              capabilities: { vision: true },
            },
          ],
        });
      requests.push(JSON.parse(opts.body));
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({ answer: "", steps: [create] }),
            },
          },
        ],
      });
    },
  );
  await client.ask("Remember my preference.");
  assert.equal(requests.length, 1);
  const prompt = requests[0].messages[0].content;
  assert(prompt.includes(preferences));
  assert(prompt.includes(context));
  assert(!prompt.includes("propose_memory"));
  assert.deepEqual(effects, []);
  assert.match(errors[0], /Settings.*memories/);
});

test("a compatible gateway that prints a proposal sends the user to Settings", async () => {
  const answer = JSON.stringify({ steps: [create] });
  const result = chatClient([], {}, CustomGateway, answer);
  await result.client.ask("Remember my preference.");
  assert.deepEqual(result.proposals, []);
  assert.deepEqual(result.actions, []);
  assert.match(result.answers[0], /Settings to manage memories/);
});

test("MiniCPM's captions-only protocol never receives or dispatches memories", async (t) => {
  const effects = [];
  const answers = [];
  const client = new MiniCPM(
    null,
    {
      ...enabled,
      preferences,
      frame: async () => "data:image/jpeg;base64,AA==",
      proposeMemory: async (change) => effects.push(change),
      done: (answer) => answers.push(answer),
      error: assert.fail,
    },
    Socket,
    async () =>
      Response.json({ status: "ok", engine: "comni", opensky_local: true }),
  );
  t.after(() => client.close());
  const ready = client.voiceReady();
  await tick();
  const ws = client.ws;
  ws.emit("open");
  ws.emit(
    "message",
    JSON.stringify({ type: "session.created", mode: "full_duplex" }),
  );
  await ready;
  await client.send(Buffer.alloc(16000 * 2));
  assert(!JSON.stringify(ws.sent).includes(context));
  const caption = JSON.stringify({ steps: [create] });
  ws.emit("message", JSON.stringify({ type: "response.done", text: caption }));
  assert.deepEqual(effects, []);
  assert.deepEqual(answers, [caption]);
});
test("a malformed sibling cannot hide a proposal after a valid action", async () => {
  const malformed = chatCall("second", create);
  malformed.function.arguments = "{";
  const r = chatClient([chatCall("first", click), malformed]);
  await r.client.ask("Synthetic request");
  assert.deepEqual(r.actions, []);
  assert.deepEqual(r.proposals, []);
});
test("Gemini cancellation reaches a pending memory review", async () => {
  const client = Object.create(Gemini.prototype);
  let cancelled = false;
  Object.assign(client, enabled, {
    seen: new Set(),
    turn: { controller: new AbortController(), rounds: 0 },
    cancel: () => {
      cancelled = true;
    },
    done() {},
    proposeMemory: () => gate.promise,
  });
  const gate = Promise.withResolvers();
  const pending = client.execute(client.turn, [
    { id: "proposal", name: "desktop", args: { steps: [create] } },
  ]);
  await client.receive({ cancelled: ["proposal"] });
  gate.resolve();
  await pending;
  assert.equal(cancelled, true);
});
