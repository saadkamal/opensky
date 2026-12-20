const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { compileFunction, runInNewContext } = require("node:vm");
const { setImmediate: flush } = require("node:timers/promises");
const { Gemini } = require("../app/gemini");
const { dashscope } = require("../app/gemini-wire");
const { tool } = require("../app/commands");
const {
  defaults,
  liveModels,
  dashscopeRegions,
  validWorkspace,
  dashscopeTarget,
  saveConfig,
  readKey,
  credentials,
  availableKey,
  takeProviderEnvironment,
} = require("../app/providers");
const ai = require("../app/ai");
const { checkKey } = require("../app/connections");

const model = defaults.dashscope;
const jpegPrefix = "data:image/jpeg;base64,";
const blue = jpegPrefix + "Ymx1ZQ==";
const red = jpegPrefix + "cmVk";
const label = [{ action: "label", x: 500, y: 500, text: "Red" }];
const call = { id: "one", name: "desktop", args: { steps: label } };
const result = [{ id: "c1", name: "desktop", response: { output: "ok" } }];
const silence = Buffer.alloc(640).toString("base64");

class Socket extends EventEmitter {
  readyState = 0;
  sent = [];
  bufferedAmount = 0;
  constructor(url, options) {
    super();
    this.url = url;
    this.headers = options.headers;
  }
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  send(json) {
    assert.equal(this.readyState, 1);
    this.sent.push(JSON.parse(json));
  }
  message(event) {
    this.emit("message", Buffer.from(JSON.stringify(event)));
  }
  raw(text) {
    this.emit("message", Buffer.from(text));
  }
  close(code = 1000) {
    this.readyState = 3;
    this.emit("close", code);
  }
  response(statusCode) {
    let resumed = 0;
    this.emit("unexpected-response", null, {
      statusCode,
      resume: () => resumed++,
    });
    return resumed;
  }
}
function setup(t, options = {}) {
  const actions = [],
    answers = [],
    errors = [],
    status = [],
    previews = [];
  let cancelled = 0;
  const bot = new Gemini(
    "sk-test-key",
    {
      provider: "dashscope",
      model,
      workspace: "ws-test-1",
      region: "cn-beijing",
      preferences: "test preferences",
      frame: async () => blue,
      arm() {},
      cancel() {
        cancelled++;
      },
      status: (s) => status.push(s),
      preview: (s) => previews.push(s),
      done: (s) => answers.push(s),
      error: (s) => errors.push(s),
      act: async (steps) => {
        actions.push(steps);
        return "Executed";
      },
      ...options,
    },
    Socket,
  );
  t.after(() => bot.close());
  return {
    bot,
    actions,
    answers,
    errors,
    status,
    previews,
    cancelled: () => cancelled,
  };
}
async function start(bot) {
  const ready = bot.voiceReady();
  const ws = bot.ws;
  ws.open();
  assert.equal(ws.sent.length, 0);
  ws.message({ type: "session.created" });
  assert.equal(ws.sent.length, 1);
  assert.equal(ws.sent[0].type, "session.update");
  ws.message({ type: "session.updated" });
  await ready;
  return ws;
}

test("DashScope wire validates workspace and region before building the endpoint", () => {
  for (const workspace of [
    "",
    "bad hyphen",
    "bad.host",
    "a".repeat(64),
    "-start",
    "_start",
  ])
    assert.throws(
      () => dashscope("sk-test", model, "", { workspace }),
      /workspace ID/,
      workspace,
    );
  for (const region of ["", "us-east-1", "cn-beijing.example.com"])
    assert.throws(
      () => dashscope("sk-test", model, "", { workspace: "ws-1", region }),
      /region/,
      region,
    );
  const w = dashscope("sk-test-key", model, "remember this", {
    workspace: "ws-test-1",
    region: "ap-southeast-1",
  });
  assert.equal(
    w.url,
    "wss://ws-test-1.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/realtime?model=" +
      model,
  );
  assert(!w.url.includes("sk-test-key"));
  assert.deepEqual(w.headers, { Authorization: "Bearer sk-test-key" });
  assert.equal(w.rate, 16000);
  assert.equal(
    dashscope("sk-test", "a/b c", "", { workspace: "ws-1" }).url,
    "wss://ws-1.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=a%2Fb%20c",
  );
});

test("DashScope setup asks for text replies, VAD and the desktop tool", () => {
  const w = dashscope("sk-test-key", model, "remember this", {
    workspace: "ws-test-1",
  });
  const message = w.setup();
  assert.equal(message.type, "session.update");
  const session = message.session;
  assert.deepEqual(session.modalities, ["text"]);
  assert.match(session.instructions, /remember this/);
  assert.match(session.instructions, /desktop/);
  assert.deepEqual(session.audio, {
    input: { format: { type: "pcm", sample_rate: 16000 } },
    output: { format: { type: "pcm", sample_rate: 24000 } },
  });
  assert.deepEqual(session.input_audio_transcription, {
    model: "qwen3-asr-flash-realtime",
  });
  assert.deepEqual(session.turn_detection, {
    type: "semantic_vad",
    silence_duration_ms: 800,
  });
  assert.deepEqual(session.tools, [
    {
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    },
  ]);
});

test("DashScope wire keeps live images behind audio and builds visual turns", () => {
  const w = dashscope("sk-test", model, "", { workspace: "ws-1" });
  assert.equal(w.image(""), null);
  assert.equal(w.image("x".repeat(256 * 1024 + 1)), null);
  assert.equal(w.image("first"), null);
  assert.deepEqual(w.audio("aud"), {
    type: "input_audio_buffer.append",
    audio: "aud",
  });
  assert.deepEqual(w.image("later"), {
    type: "input_image_buffer.append",
    image: "later",
  });
  const frames = w.text("What is this?", "first");
  assert.deepEqual(frames, [
    { type: "input_audio_buffer.clear" },
    { type: "session.update", session: { turn_detection: null } },
    { type: "input_audio_buffer.append", audio: silence },
    { type: "input_image_buffer.append", image: "first" },
    { type: "input_audio_buffer.commit" },
    {
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "What is this?" }],
      },
    },
  ]);
  assert.equal(Buffer.from(frames[2].audio, "base64").length, 640);
  assert.deepEqual(w.read({ type: "input_audio_buffer.committed" }), {
    send: [
      { type: "input_audio_buffer.clear" },
      { type: "response.create" },
      {
        type: "session.update",
        session: {
          turn_detection: { type: "semantic_vad", silence_duration_ms: 800 },
        },
      },
    ],
  });
  assert.deepEqual(w.read({ type: "input_audio_buffer.committed" }), {});
  assert.deepEqual(w.text("just text"), [
    {
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "just text" }],
      },
    },
    { type: "response.create" },
  ]);
  assert.deepEqual(w.text("bad image", "x".repeat(256 * 1024 + 1)), [
    {
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "bad image" }],
      },
    },
    { type: "response.create" },
  ]);
  const result = [{ id: "c1", name: "desktop", response: { output: "ok" } }];
  assert.deepEqual(w.results(result, "screen"), [
    { type: "input_audio_buffer.clear" },
    { type: "session.update", session: { turn_detection: null } },
    {
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: "c1", output: "ok" },
    },
    { type: "input_audio_buffer.append", audio: silence },
    { type: "input_image_buffer.append", image: "screen" },
    { type: "input_audio_buffer.commit" },
  ]);
  assert.deepEqual(w.read({ type: "input_audio_buffer.committed" }), {
    send: [
      { type: "input_audio_buffer.clear" },
      { type: "response.create" },
      {
        type: "session.update",
        session: {
          turn_detection: { type: "semantic_vad", silence_duration_ms: 800 },
        },
      },
    ],
  });
  assert.deepEqual(w.results(result), [
    {
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: "c1", output: "ok" },
    },
    { type: "response.create" },
  ]);
  assert.deepEqual(w.results(result, "stale", true), [
    {
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: "c1", output: "ok" },
    },
  ]);
});
test("DashScope wire maps server events to the live loop", () => {
  const w = dashscope("sk-test", model, "", { workspace: "ws-1" });
  assert.deepEqual(w.read({ type: "session.created" }), { setup: true });
  assert.deepEqual(w.read({ type: "session.updated" }), { ready: true });
  assert.deepEqual(w.read({ type: "input_audio_buffer.speech_started" }), {
    started: true,
  });
  assert.deepEqual(w.read({ type: "input_audio_buffer.speech_stopped" }), {
    spoken: true,
  });
  assert.deepEqual(w.read({ type: "input_audio_buffer.committed" }), {});
  assert.deepEqual(w.read({ type: "input_audio_buffer.cleared" }), {});
  assert.deepEqual(
    w.read({
      type: "conversation.item.input_audio_transcription.delta",
      text: "Hello",
      stash: " there",
    }),
    { transcript: "Hello there" },
  );
  assert.deepEqual(
    w.read({
      type: "conversation.item.input_audio_transcription.delta",
      stash: "  ",
    }),
    { transcript: "  " },
  );
  assert.deepEqual(
    w.read({ type: "conversation.item.input_audio_transcription.delta" }),
    {},
  );
  assert.deepEqual(
    w.read({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "Hello.",
    }),
    { spoken: true, transcript: "Hello." },
  );
  assert.deepEqual(
    w.read({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: " ",
    }),
    { spoken: false, transcript: " " },
  );
  assert.deepEqual(
    w.read({ type: "conversation.item.input_audio_transcription.completed" }),
    { spoken: false, transcript: "" },
  );
  assert.deepEqual(
    w.read({ type: "conversation.item.input_audio_transcription.failed" }),
    {},
  );
  assert.deepEqual(w.read({ type: "response.text.delta", delta: "Hi" }), {
    delta: "Hi",
  });
  assert.deepEqual(
    w.read({ type: "response.audio_transcript.delta", delta: "Hi" }),
    { delta: "Hi" },
  );
  assert.deepEqual(w.read({ type: "response.text.delta" }), {});
  assert.deepEqual(
    w.read({ type: "response.done", response: { status: "cancelled" } }),
    { interrupted: true },
  );
  for (const status of ["failed", "incomplete", "in_progress", undefined])
    assert.deepEqual(
      w.read({ type: "response.done", response: { status } }),
      { error: true },
      String(status),
    );
  assert.deepEqual(
    w.read({ type: "response.done", response: { status: "completed" } }),
    { done: true },
  );
  assert.deepEqual(
    w.read({
      type: "response.done",
      response: {
        status: "completed",
        output: [{ type: "message", content: [] }],
      },
    }),
    { done: true },
  );
  assert.deepEqual(
    w.read({
      type: "response.done",
      response: {
        status: "completed",
        output: [
          { type: "message" },
          {
            type: "function_call",
            status: "completed",
            call_id: "c1",
            name: "desktop",
            arguments: ' \n{"steps":[]}',
          },
          {
            type: "function_call",
            status: "in_progress",
            call_id: "c2",
            name: "desktop",
            arguments: "{}",
          },
        ],
      },
    }),
    {
      calls: [
        { id: "c1", name: "desktop", args: { steps: [] } },
        { id: "c2", name: "desktop", args: null },
      ],
    },
  );
  assert.throws(() =>
    w.read({
      type: "response.done",
      response: {
        status: "completed",
        output: [
          {
            type: "function_call",
            status: "completed",
            call_id: "c",
            name: "desktop",
            arguments: "{",
          },
        ],
      },
    }),
  );
  assert.deepEqual(w.read({ type: "error", error: { message: "private" } }), {
    error: true,
  });
  assert.deepEqual(w.read({ type: "response.output_item.done" }), {});
  const a = dashscope("sk-test", model, "", { workspace: "ws-1" });
  assert.equal(a.image("img"), null);
  a.audio("aud");
  assert.deepEqual(a.read({ type: "input_audio_buffer.committed" }), {});
  assert.deepEqual(a.results(result), [
    {
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: "c1", output: "ok" },
    },
    { type: "response.create" },
  ]);
  const b = dashscope("sk-test", model, "", { workspace: "ws-1" });
  b.audio("aud");
  assert.deepEqual(b.read({ type: "input_audio_buffer.cleared" }), {});
  assert.deepEqual(b.text("hi"), [
    {
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "hi" }],
      },
    },
    { type: "response.create" },
  ]);
});

test("DashScope handshake waits for session.created and sends its setup", async (t) => {
  const { bot } = setup(t);
  const ready = bot.voiceReady();
  const ws = bot.ws;
  assert.equal(bot.rate, 16000);
  assert.equal(
    new URL(ws.url).hostname,
    "ws-test-1.cn-beijing.maas.aliyuncs.com",
  );
  assert.equal(new URL(ws.url).pathname, "/api-ws/v1/realtime");
  assert.equal(new URL(ws.url).searchParams.get("model"), model);
  assert(!ws.url.includes("sk-test-key"));
  assert.equal(ws.headers.Authorization, "Bearer sk-test-key");
  ws.open();
  assert.deepEqual(ws.sent, []);
  bot.audio(Buffer.alloc(640));
  ws.message({ type: "session.created" });
  assert.equal(ws.sent.length, 1);
  assert.equal(ws.sent[0].type, "session.update");
  assert.deepEqual(ws.sent[0].session.modalities, ["text"]);
  ws.message({ type: "session.updated" });
  await ready;
  assert.equal(bot.ready, true);
  bot.audio(Buffer.alloc(640));
  assert.equal(ws.sent[1].type, "input_audio_buffer.append");
  assert.equal(ws.sent[1].audio, silence);
});

test("DashScope streams audio and images after ready and ignores wrong blocks", async (t) => {
  const { bot, errors } = setup(t);
  const ws = await start(bot);
  const before = ws.sent.length;
  bot.audio(Buffer.alloc(639));
  bot.audio(Buffer.alloc(641));
  bot.audio(Buffer.alloc(960));
  assert.equal(ws.sent.length, before);
  bot.audio(Buffer.alloc(640));
  await flush();
  assert.equal(ws.sent[before].type, "input_audio_buffer.append");
  assert.equal(ws.sent[before].audio, silence);
  assert.deepEqual(
    ws.sent.filter((f) => f.type === "input_image_buffer.append"),
    [{ type: "input_image_buffer.append", image: "Ymx1ZQ==" }],
  );
  assert.deepEqual(errors, []);
});

test("DashScope typed ask queues its first image behind audio and replies", async (t) => {
  const { bot, answers, status, previews } = setup(t);
  const ws = await start(bot);
  await bot.ask("What color is this?");
  assert.deepEqual(ws.sent.slice(1), [
    { type: "input_audio_buffer.clear" },
    { type: "session.update", session: { turn_detection: null } },
    { type: "input_audio_buffer.append", audio: silence },
    { type: "input_image_buffer.append", image: "Ymx1ZQ==" },
    { type: "input_audio_buffer.commit" },
    {
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "What color is this?" }],
      },
    },
  ]);
  ws.message({ type: "input_audio_buffer.committed" });
  assert.deepEqual(ws.sent.slice(7), [
    { type: "input_audio_buffer.clear" },
    { type: "response.create" },
    {
      type: "session.update",
      session: {
        turn_detection: { type: "semantic_vad", silence_duration_ms: 800 },
      },
    },
  ]);
  assert.equal(status[0], "Thinking…");
  ws.message({ type: "response.text.delta", delta: "Blue and " });
  assert.deepEqual(previews, ["Blue and "]);
  assert.equal(status.at(-1), "Blue and ");
  ws.message({ type: "response.text.delta", delta: "red." });
  assert.deepEqual(previews, ["Blue and "]);
  ws.message({
    type: "response.done",
    response: { status: "completed", output: [{ type: "message" }] },
  });
  assert.deepEqual(answers, ["Blue and red."]);
  assert.equal(bot.turn, null);
});

test("DashScope voice request runs a tool, sends the screen and narrates", async (t) => {
  const frames = [blue, red];
  const { bot, actions, answers, errors } = setup(t, {
    frame: async () => frames.shift() ?? red,
  });
  const ws = await start(bot);
  bot.audio(Buffer.alloc(640));
  await flush();
  await bot.screen.reading;
  assert.deepEqual(ws.sent.slice(1), [
    { type: "input_audio_buffer.append", audio: silence },
    { type: "input_image_buffer.append", image: "Ymx1ZQ==" },
  ]);
  ws.message({ type: "input_audio_buffer.speech_started" });
  ws.message({ type: "input_audio_buffer.speech_stopped" });
  assert.ok(bot.turn);
  ws.message({ type: "input_audio_buffer.committed" });
  ws.message({
    type: "conversation.item.input_audio_transcription.completed",
    transcript: "Where is the blue button?",
  });
  assert.equal(bot.turn.heard, "Where is the blue button?");
  bot.screen.lastSent = -Infinity;
  ws.message({
    type: "response.done",
    response: {
      status: "completed",
      output: [
        {
          type: "function_call",
          status: "completed",
          call_id: "a",
          name: "desktop",
          arguments: JSON.stringify({ steps: label }),
        },
      ],
    },
  });
  await flush();
  await bot.screen.reading;
  assert.deepEqual(actions, [label]);
  assert.deepEqual(answers, []);
  assert.deepEqual(ws.sent.slice(3), [
    { type: "input_audio_buffer.clear" },
    { type: "session.update", session: { turn_detection: null } },
    {
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: "a", output: "Executed" },
    },
    { type: "input_audio_buffer.append", audio: silence },
    { type: "input_image_buffer.append", image: "cmVk" },
    { type: "input_audio_buffer.commit" },
  ]);
  ws.message({ type: "input_audio_buffer.committed" });
  assert.deepEqual(ws.sent.slice(9), [
    { type: "input_audio_buffer.clear" },
    { type: "response.create" },
    {
      type: "session.update",
      session: {
        turn_detection: { type: "semantic_vad", silence_duration_ms: 800 },
      },
    },
  ]);
  ws.message({ type: "response.text.delta", delta: "It is at the bottom." });
  ws.message({ type: "response.done", response: { status: "completed" } });
  assert.deepEqual(answers, ["It is at the bottom."]);
  assert.deepEqual(errors, []);
});

test("DashScope voice shortcut completes locally after one tool call", async (t) => {
  const { bot, actions, answers, errors } = setup(t);
  const ws = await start(bot);
  bot.audio(Buffer.alloc(640));
  await flush();
  await bot.screen.reading;
  ws.message({ type: "input_audio_buffer.speech_stopped" });
  ws.message({
    type: "conversation.item.input_audio_transcription.delta",
    text: "Scroll ",
    stash: "down",
  });
  assert.equal(bot.turn.heard, "Scroll down");
  assert.deepEqual(bot.turn.builtin, { action: "scroll", dy: 600 });
  ws.message({
    type: "conversation.item.input_audio_transcription.completed",
    transcript: "Scroll down.",
  });
  const before = ws.sent.length;
  ws.message({
    type: "response.done",
    response: {
      status: "completed",
      output: [
        {
          type: "function_call",
          status: "completed",
          call_id: "s1",
          name: "desktop",
          arguments: JSON.stringify({
            steps: [{ action: "scroll", dy: 600 }],
          }),
        },
      ],
    },
  });
  await flush();
  assert.deepEqual(actions, [[{ action: "scroll", dy: 600 }]]);
  assert.deepEqual(answers, ["Done"]);
  assert.equal(ws.sent.length, before + 1);
  assert.deepEqual(ws.sent.at(-1), {
    type: "conversation.item.create",
    item: { type: "function_call_output", call_id: "s1", output: "Executed" },
  });
  assert.equal(bot.turn, null);
  assert.deepEqual(errors, []);
});

test("DashScope speech starts, revises and interrupts turns", async (t) => {
  let armed = 0;
  const { bot, answers, cancelled, status } = setup(t, {
    arm: () => armed++,
  });
  const ws = await start(bot);
  bot.audio(Buffer.alloc(640));
  await flush();
  await bot.screen.reading;
  ws.message({ type: "input_audio_buffer.speech_started" });
  assert.equal(bot.turn, undefined);
  ws.message({ type: "input_audio_buffer.speech_stopped" });
  assert.equal(bot.turn.heard, undefined);
  assert.equal(armed, 1);
  ws.message({
    type: "conversation.item.input_audio_transcription.delta",
    text: "Open ",
    stash: "settings",
  });
  assert.equal(bot.turn.heard, "Open settings");
  ws.message({
    type: "conversation.item.input_audio_transcription.delta",
    text: "Open settings",
    stash: "",
  });
  assert.equal(bot.turn.heard, "Open settings");
  ws.message({
    type: "conversation.item.input_audio_transcription.completed",
    transcript: "Open settings.",
  });
  assert.equal(bot.turn.heard, "Open settings.");
  ws.message({ type: "input_audio_buffer.speech_started" });
  assert.equal(bot.turn, null);
  assert.equal(cancelled(), 1);
  assert.deepEqual(answers, ["Listening…"]);
  ws.message({ type: "input_audio_buffer.speech_stopped" });
  assert.ok(bot.turn);
  ws.message({ type: "response.done", response: { status: "cancelled" } });
  assert.equal(bot.turn, null);
  assert.equal(cancelled(), 2);
  assert.deepEqual(answers, ["Listening…", "Listening…"]);
  bot.begin();
  const loud = Buffer.alloc(640);
  for (let i = 0; i < loud.length; i += 2) loud.writeInt16LE(1000, i);
  for (let i = 0; i < 3; i++) bot.audio(loud);
  assert.ok(bot.turn);
  assert.equal(cancelled(), 2);
  bot.audio(loud);
  assert.equal(bot.turn, null);
  assert.equal(cancelled(), 3);
  assert.deepEqual(answers, ["Listening…", "Listening…", "Listening…"]);
  assert.ok(status.includes("Thinking…"));
});

test("DashScope rejects unsafe endpoints or missing setup in the constructor", () => {
  const callbacks = {
    provider: "dashscope",
    model,
    preferences: "p",
    frame: async () => blue,
    arm() {},
    cancel() {},
    status() {},
    done() {},
    error() {},
    act: async () => "ok",
  };
  const make = (key, extra) => () =>
    new Gemini(key, { ...callbacks, ...extra }, Socket);
  assert.throws(make("sk-test", {}), /workspace ID/);
  assert.throws(make("sk-test", { workspace: "bad host" }), /workspace ID/);
  assert.throws(
    make("sk-test", { workspace: "ws-1", region: "us-east-1" }),
    /region/,
  );
  assert.throws(make("", { workspace: "ws-1" }), /Add a DashScope API key/);
  assert.throws(
    make("AIzaTest", { workspace: "ws-1" }),
    /Add a DashScope API key/,
  );
  assert.throws(
    make("sk-test", { workspace: "ws-1", model: defaults.gemini }),
    /Choose a Gemini Live model/,
  );
});

test("DashScope opening failures use fixed labels and hide raw errors", async (t) => {
  const cases = [
    [
      "ECONNREFUSED",
      "The DashScope connection was refused. Check your network or proxy settings.",
    ],
    [
      "ENETUNREACH",
      "Could not reach DashScope. Check your network or proxy settings.",
    ],
    [
      "EHOSTUNREACH",
      "Could not reach DashScope. Check your network or proxy settings.",
    ],
    [
      "CERT_HAS_EXPIRED",
      "Could not verify the DashScope server certificate. Check your device clock or contact your network administrator.",
    ],
    ["EPROTO", "DashScope connection failed. Try again."],
    [
      "ENOTFOUND",
      "Could not resolve the DashScope server. Check your network and DNS.",
    ],
  ];
  for (const [code, message] of cases) {
    const { bot } = setup(t);
    const ready = bot.voiceReady();
    bot.ws.emit(
      "error",
      Object.assign(Error("raw " + bot.ws.url + " sk-test-key"), { code }),
    );
    await assert.rejects(
      ready,
      (error) =>
        error.message === message &&
        !/sk-test-key|aliyuncs/.test(error.message),
      code,
    );
  }
  for (const [status, message] of [
    [401, "Check your DashScope provider key."],
    [402, "DashScope needs more credits."],
    [403, "Check your API key and access to this Live model."],
    [429, "DashScope rate limit reached. Try again shortly."],
    [500, "DashScope refused the connection (500)."],
  ]) {
    const { bot } = setup(t);
    const ready = bot.voiceReady();
    const ws = bot.ws;
    assert.equal(ws.response(status), 1);
    await assert.rejects(
      ready,
      (error) => error.message === message,
      String(status),
    );
  }
});

test("DashScope ready-state errors close with labeled messages", async (t) => {
  let session = setup(t);
  let ws = await start(session.bot);
  ws.message({ type: "error", error: { message: "private upstream detail" } });
  assert.deepEqual(session.errors, [
    "DashScope request failed. Check model access and quota.",
  ]);
  session = setup(t);
  ws = await start(session.bot);
  ws.raw("{");
  assert.deepEqual(session.errors, ["Invalid DashScope message."]);
  session = setup(t);
  ws = await start(session.bot);
  session.bot.begin();
  ws.message({
    type: "response.done",
    response: {
      status: "completed",
      output: [
        {
          type: "function_call",
          status: "completed",
          call_id: "x",
          name: "desktop",
          arguments: "{",
        },
      ],
    },
  });
  assert.deepEqual(session.errors, ["Invalid DashScope message."]);
  for (const [code, message] of [
    [1008, "Check your API key and access to " + model + "."],
    [1007, "Check your API key and access to " + model + "."],
    [1006, "DashScope disconnected. Start again to reconnect."],
  ]) {
    session = setup(t);
    ws = await start(session.bot);
    ws.close(code);
    assert.deepEqual(session.errors, [message], String(code));
  }
  session = setup(t);
  ws = await start(session.bot);
  ws.emit(
    "error",
    Object.assign(Error("raw sk-test-key"), { code: "ECONNREFUSED" }),
  );
  assert.deepEqual(session.errors, [
    "DashScope connection failed. Check your network and API key.",
  ]);
  session = setup(t);
  ws = await start(session.bot);
  ws.emit("error", Object.assign(Error("raw"), { code: "ECONNRESET" }));
  assert.deepEqual(session.errors, [
    "DashScope connection was reset. Check your network and try again.",
  ]);
});

test("DashScope asks reject frames that are not JPEG", async (t) => {
  const { bot } = setup(t, {
    frame: async () => "data:image/png;base64,AAAA",
  });
  const ws = await start(bot);
  await assert.rejects(
    bot.ask("look"),
    (error) => error.message === "Missing DashScope screen frame.",
  );
  assert.equal(ws.sent.length, 1);
});

test("DashScope connection and turn deadlines report their labels", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = setup(t);
  const ready = first.bot.voiceReady();
  t.mock.timers.tick(15000);
  await assert.rejects(
    ready,
    (error) => error.message === "DashScope connection timed out.",
  );
  const second = setup(t);
  await start(second.bot);
  second.bot.begin();
  t.mock.timers.tick(30000);
  assert.deepEqual(second.errors, [
    "DashScope timed out. Start again to retry.",
  ]);
});

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(text),
  decryptString: (data) => data.toString(),
};
const prefs = (extra = {}) => ({
  provider: "dashscope",
  model,
  key: "sk-synthetic-key",
  workspace: "ws-test-1",
  region: "cn-beijing",
  preferences: "",
  ...extra,
});

test("DashScope workspace, region and key are saved and read back", () => {
  assert.deepEqual(dashscopeRegions, ["cn-beijing", "ap-southeast-1"]);
  assert.equal(validWorkspace("ws-test_1"), true);
  assert.equal(validWorkspace("A1"), true);
  assert.equal(validWorkspace("a".repeat(63)), true);
  assert.equal(validWorkspace("a".repeat(64)), false);
  assert.equal(validWorkspace("-a"), false);
  assert.equal(validWorkspace("a.b"), false);
  assert.equal(validWorkspace(""), false);
  assert.equal(validWorkspace(null), false);
  assert.deepEqual(
    dashscopeTarget(
      { dashscopeWorkspace: "ws-config", dashscopeRegion: "ap-southeast-1" },
      { DASHSCOPE_WORKSPACE_ID: "ws-env" },
    ),
    { workspace: "ws-config", region: "ap-southeast-1" },
  );
  assert.deepEqual(dashscopeTarget({}, { DASHSCOPE_WORKSPACE_ID: "ws-env" }), {
    workspace: "ws-env",
    region: "cn-beijing",
  });
  assert.deepEqual(
    dashscopeTarget(
      {},
      {},
      { workspace: " ws-prefs ", region: " ap-southeast-1 " },
    ),
    { workspace: "ws-prefs", region: "ap-southeast-1" },
  );
  assert.equal(defaults.dashscope, liveModels.dashscope[0]);
  const saved = saveConfig({}, prefs(), storage, {});
  assert.equal(saved.provider, "dashscope");
  assert.equal(saved.models.dashscope, model);
  assert.equal(saved.dashscopeWorkspace, "ws-test-1");
  assert.equal(saved.dashscopeRegion, "cn-beijing");
  assert.equal(readKey("dashscope", saved, storage, {}), "sk-synthetic-key");
  assert.deepEqual(credentials(saved, {}).dashscope, {
    saved: true,
    env: null,
  });
  const second = saveConfig(
    saved,
    {
      ...prefs(),
      model: liveModels.dashscope[1],
      key: "",
      reviewMode: "never",
      shareControls: true,
      autoListen: true,
    },
    storage,
    {},
  );
  assert.equal(second.models.dashscope, liveModels.dashscope[1]);
  assert.equal(second.reviewMode, "never");
  assert.equal(second.shareControls, true);
  assert.equal(second.autoListen, true);
  assert.equal(second.dashscopeSecret, saved.dashscopeSecret);
  assert.equal(readKey("dashscope", second, storage, {}), "sk-synthetic-key");
});

test("moving the DashScope workspace or region forgets the old key and consent", () => {
  const first = saveConfig({}, prefs({ reviewMode: "never" }), storage, {});
  const consented = {
    ...first,
    reviewMode: "never",
    shareControls: true,
    autoListen: true,
  };
  const moved = saveConfig(
    consented,
    {
      provider: "dashscope",
      model,
      key: "sk-new-key",
      workspace: "ws-test-2",
      region: "cn-beijing",
      preferences: "",
      reviewMode: "never",
      shareControls: true,
      autoListen: true,
    },
    storage,
    {},
  );
  assert.equal(moved.dashscopeWorkspace, "ws-test-2");
  assert.equal(moved.reviewMode, "matters");
  assert.equal(moved.shareControls, false);
  assert.equal(moved.autoListen, false);
  assert.equal(
    moved.dashscopeSecret,
    Buffer.from("sk-new-key").toString("base64"),
  );
  assert.equal(readKey("dashscope", moved, storage, {}), "sk-new-key");
  const movedRegion = saveConfig(
    { ...moved, reviewMode: "never", shareControls: true, autoListen: true },
    {
      provider: "dashscope",
      model,
      key: "sk-region-key",
      workspace: "ws-test-2",
      region: "ap-southeast-1",
      preferences: "",
      reviewMode: "never",
      shareControls: true,
      autoListen: true,
    },
    storage,
    {},
  );
  assert.equal(movedRegion.dashscopeRegion, "ap-southeast-1");
  assert.equal(movedRegion.reviewMode, "matters");
  assert.equal(movedRegion.shareControls, false);
  assert.equal(movedRegion.autoListen, false);
  assert.equal(readKey("dashscope", movedRegion, storage, {}), "sk-region-key");
});

test("DashScope rejects invalid workspace, region, model and key prefixes", () => {
  for (const [extra, match] of [
    [{ workspace: "" }, /workspace ID/],
    [{ workspace: "bad host" }, /workspace ID/],
    [{ workspace: "ws-1", region: "us-east-1" }, /Choose a DashScope region/],
    [{ model: "qwen-text-only" }, /supported Gemini Live model/],
    [{ key: "sk-or-synthetic" }, /Choose OpenRouter/],
    [{ key: "sk-proj-synthetic" }, /Choose OpenAI/],
    [{ key: "AIzaSynthetic" }, /Choose Google/],
    [{ key: "AQ.synthetic" }, /Choose Google/],
    [{ key: "sk-tr-v1-synthetic" }, /Choose TrustedRouter/],
    [{ key: "vck_synthetic" }, /Choose Vercel AI Gateway/],
    [{ key: "plain-synthetic" }, /beginning with sk-/],
    [{ key: "" }, /Enter your DashScope API key/],
  ])
    assert.throws(
      () => saveConfig({}, prefs(extra), storage, {}),
      match,
      JSON.stringify(extra),
    );
});

test("DashScope environment credentials need a workspace and are stripped from children", () => {
  const env = {
    DASHSCOPE_API_KEY: "sk-env-synthetic",
    DASHSCOPE_WORKSPACE_ID: "ws-env",
    OTHER_API_KEY: "synthetic-other",
    PATH: "path",
  };
  assert.equal(availableKey({}, { DASHSCOPE_API_KEY: "sk-env" }), undefined);
  assert.equal(
    availableKey(
      {},
      { DASHSCOPE_API_KEY: "sk-env", DASHSCOPE_WORKSPACE_ID: "ws-env" },
    ),
    "dashscope",
  );
  assert.equal(
    availableKey(
      {},
      { DASHSCOPE_API_KEY: "sk-env", DASHSCOPE_WORKSPACE_ID: "bad host" },
    ),
    undefined,
  );
  assert.equal(
    availableKey(
      { dashscopeRegion: "us-east-1" },
      { DASHSCOPE_API_KEY: "sk-env", DASHSCOPE_WORKSPACE_ID: "ws-env" },
    ),
    undefined,
  );
  assert.equal(availableKey({}, env), "dashscope");
  assert.equal(
    availableKey({}, { ...env, OPENROUTER_API_KEY: "sk-or-env" }),
    "openrouter",
  );
  assert.equal(availableKey({}, { DASHSCOPE_API_KEY: "sk-env" }), undefined);
  const settings = takeProviderEnvironment(env);
  assert.equal(settings.DASHSCOPE_API_KEY, "sk-env-synthetic");
  assert.equal(settings.DASHSCOPE_WORKSPACE_ID, "ws-env");
  assert.equal(settings.PATH, undefined);
  assert.equal(settings.OTHER_API_KEY, undefined);
  assert.equal(env.DASHSCOPE_API_KEY, undefined);
  assert.equal(env.OTHER_API_KEY, undefined);
  assert.equal(env.PATH, "path");
  const saved = saveConfig(
    {},
    {
      provider: "dashscope",
      model,
      key: "",
      workspace: "ws-env",
      region: "cn-beijing",
      preferences: "",
    },
    storage,
    settings,
  );
  assert.equal(saved.dashscopeSecret, undefined);
  assert.equal(saved.dashscopeWorkspace, "ws-env");
  assert.equal(
    readKey("dashscope", saved, storage, settings),
    "sk-env-synthetic",
  );
  assert.deepEqual(credentials(saved, settings).dashscope, {
    saved: false,
    env: "DASHSCOPE_API_KEY",
  });
  assert.throws(
    () =>
      saveConfig(
        saved,
        {
          provider: "dashscope",
          model,
          key: "sk-new",
          workspace: "ws-env",
          region: "cn-beijing",
          preferences: "",
        },
        storage,
        settings,
      ),
    /environment key is active/,
  );
});

test("DashScope is offered with its live models and a key check on its own host", async () => {
  const service = ai.services.find((s) => s.name === "DashScope");
  assert.equal(service.keyPage, "dashscope");
  assert.deepEqual(
    service.models.map((m) => m.id),
    liveModels.dashscope,
  );
  assert(service.models.every((m) => m.live && m.connection === "dashscope"));
  assert.equal(ai.serviceFor("dashscope"), service);
  assert.equal(ai.serviceName("dashscope"), "DashScope");
  assert.equal(ai.modelName(model), "Qwen3.8 Omni Flash Realtime");
  assert.equal(ai.isLive("dashscope"), true);
  assert.equal(ai.livePair("dashscope"), null);
  const urls = [];
  const request = async (url, init) => {
    urls.push({ url, init });
    return new Response("", { status: 200 });
  };
  await checkKey("dashscope", model, "sk-synthetic", request, {
    workspace: "ws-test_1",
    region: "ap-southeast-1",
  });
  assert.equal(urls.length, 1);
  assert.equal(
    urls[0].url,
    "https://ws-test_1.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/models",
  );
  assert(!urls[0].url.includes("sk-synthetic"));
  assert.equal(urls[0].init.headers.Authorization, "Bearer sk-synthetic");
  assert.equal(urls[0].init.redirect, "error");
  assert.equal(urls[0].init.method, undefined);
  await checkKey("dashscope", model, "sk-synthetic", request, {
    workspace: "ws-test-1",
  });
  assert.equal(
    urls[1].url,
    "https://ws-test-1.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/models",
  );
  for (const status of [302, 400, 401, 402, 403, 404, 422, 429, 500])
    await assert.rejects(
      checkKey(
        "dashscope",
        model,
        "sk-synthetic",
        async () => new Response("sk-synthetic", { status }),
        { workspace: "ws-test-1", region: "cn-beijing" },
      ),
      (error) => !error.message.includes("sk-synthetic") && !!error.text,
      String(status),
    );
  await assert.rejects(
    checkKey(
      "dashscope",
      model,
      "sk-synthetic",
      async () => {
        throw Error("Bad header sk-synthetic");
      },
      { workspace: "ws-test-1", region: "cn-beijing" },
    ),
    /^Error: Couldn’t reach DashScope\. Check your internet connection, then try again\.$/,
  );
  let called = false;
  const never = async () => {
    called = true;
    return new Response("");
  };
  await assert.rejects(
    checkKey("dashscope", model, "sk-synthetic", never, {
      workspace: "bad host",
      region: "cn-beijing",
    }),
    /workspace ID/,
  );
  await assert.rejects(
    checkKey("dashscope", model, "sk-synthetic", never, {
      workspace: "ws-test-1",
      region: "us-east-1",
    }),
    /region/,
  );
  assert.equal(called, false);
});

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function renderSetup(prefs, invoke) {
  const page = {
    append() {},
    replaceChildren() {},
    querySelector() {},
    classList: { toggle() {} },
    style: {},
  };
  const context = {
    sent: [],
    connects: [],
    chips: [],
    document: { getElementById: () => page },
    window: { addEventListener() {} },
    Sky: class {
      climb() {}
    },
    draw() {},
    tr: (s) => s,
    reason: (error) => error.message,
    words() {},
    round() {},
    h(tag, props, value) {
      if (tag.startsWith("h1.")) context.heading = value;
      if (tag === "button.link")
        return (context.link = { ...props, textContent: value });
      const node = {
        tag,
        props,
        style: {},
        value: "",
        textContent: typeof value === "string" ? value : "",
        replaceChildren() {},
        append() {},
        focus() {},
        getBoundingClientRect() {},
        querySelector: () => ({}),
        firstChild: {},
        lastChild: {},
      };
      if (props)
        for (const [key, val] of Object.entries(props))
          if (key.startsWith("on")) node[key] = val;
          else node[key] = val;
      if (tag === "input.field") context.field = node;
      if (tag === "input.field.short") context.workspaceField = node;
      if (tag === "button") context.chips.push(node);
      return node;
    },
    btn(kind, textContent, onclick, props) {
      return (context.button = { textContent, onclick, ...props });
    },
    sky: {
      on(fn) {
        context.emit = fn;
      },
      send(...args) {
        context.sent.push(args);
      },
      invoke,
    },
  };
  runInNewContext(
    readFileSync(require.resolve("../app/setup.js"), "utf8"),
    context,
  );
  Object.assign(context, ai, {
    safe() {},
    choices(label, list, current, change) {
      context.choicesState = { label, list, current, change };
      return { replaceChildren() {} };
    },
    segments(label, list, current, change) {
      context.segmentsState = { label, list, current, change };
      return { replaceChildren() {} };
    },
  });
  context.emit("prefs", prefs);
  return context;
}

test("setup asks for a DashScope workspace and region only for its own keys", async () => {
  const prefs = {
    platform: "win32",
    onboarded: true,
    dashscopeWorkspace: "ws-saved",
    dashscopeRegion: "ap-southeast-1",
  };
  const page = renderSetup(prefs, async (name, payload) => {
    if (name !== "connect") return new Promise(() => {});
    page.connects.push(payload);
    return prefs;
  });
  page.emit("go", "key");
  assert.equal(page.workspaceField.value, "ws-saved");
  assert.equal(page.segmentsState, undefined);
  page.chips.length = 0;
  page.field.value = " sk-0123456789 ";
  page.field.oninput();
  assert.equal(page.segmentsState, undefined);
  const chip = page.chips.find((b) => b.textContent === "DashScope");
  assert.ok(chip);
  chip.onclick();
  assert.equal(page.choicesState.label, "Model");
  assert.deepEqual(
    page.choicesState.list.map((m) => m.value),
    [
      "dashscope qwen3.8-omni-flash-realtime",
      "dashscope qwen3.5-omni-plus-realtime",
    ],
  );
  assert.equal(page.choicesState.list[0].title, "Qwen3.8 Omni Flash Realtime");
  assert.match(page.choicesState.list[0].detail, /Alibaba Cloud/);
  assert.equal(page.choicesState.list[0].badge, "Suggested");
  assert.equal(
    page.choicesState.current,
    "dashscope qwen3.8-omni-flash-realtime",
  );
  assert.equal(page.segmentsState.label, "Region");
  assert.deepEqual(plain(page.segmentsState.list), [
    ["cn-beijing", "Beijing"],
    ["ap-southeast-1", "Singapore"],
  ]);
  assert.equal(page.segmentsState.current, "ap-southeast-1");
  assert.equal(page.button.disabled, false);
  page.segmentsState.change("cn-beijing");
  page.choicesState.change("dashscope qwen3.5-omni-plus-realtime");
  page.workspaceField.value = "  ws-new  ";
  await page.button.onclick();
  assert.deepEqual(plain(page.connects), [
    {
      connection: "dashscope",
      model: "qwen3.5-omni-plus-realtime",
      key: "sk-0123456789",
      workspace: "ws-new",
      region: "cn-beijing",
    },
  ]);
  assert.equal(page.field.value, "");
  assert.deepEqual(page.sent, [["step", "key"], ["close"]]);
});

test("setup keeps other keys on their own models and fields", async () => {
  const prefs = { platform: "win32", onboarded: true };
  const page = renderSetup(prefs, async (name, payload) => {
    if (name !== "connect") return new Promise(() => {});
    page.connects.push(payload);
    return prefs;
  });
  page.emit("go", "key");
  page.field.value = "sk-proj-synthetic";
  page.field.oninput();
  assert.equal(page.segmentsState, undefined);
  assert.equal(page.choicesState.label, "Model");
  assert.equal(page.choicesState.current, "openai gpt-6.1-terra");
  assert.equal(
    page.choicesState.list.some((m) => m.value.startsWith("dashscope")),
    false,
  );
  await page.button.onclick();
  assert.deepEqual(plain(page.connects), [
    { connection: "openai", model: "gpt-6.1-terra", key: "sk-proj-synthetic" },
  ]);
});

function fakeImage(width, height, big = false) {
  return {
    isEmpty: () => false,
    getSize: () => ({ width, height }),
    resize({ width: w, height: h }) {
      return fakeImage(w, h, big);
    },
    toJPEG(quality) {
      return Buffer.alloc(
        big ? 300 * 1024 : Math.ceil((width * height * quality) / 100),
      );
    },
  };
}
const nativeImage = {
  createFromDataURL(data) {
    const payload = data.slice(jpegPrefix.length);
    if (payload.startsWith("empty")) return { isEmpty: () => true };
    if (payload.startsWith("huge")) return fakeImage(1000, 1000, true);
    return fakeImage(2000, 1000);
  },
};

// Run the real connection handlers with a fake key store, disk and provider.
function session(initial = {}, env = {}) {
  const handlers = {};
  const checks = [];
  const writes = [];
  const opens = [];
  const ipcMain = new EventEmitter();
  ipcMain.handle = (name, fn) => (handlers[name] = fn);
  const mocks = {
    electron: {
      app: { requestSingleInstanceLock: () => false, quit() {}, on() {} },
      ipcMain,
      globalShortcut: { unregister() {}, isRegistered: () => false },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (text) => Buffer.from(text),
        decryptString: (data) => data.toString(),
      },
      nativeImage,
      shell: { openExternal: (url) => opens.push(url) },
    },
    "./native": {},
    "./updates": { Updates: class {} },
    "./controls/platform": { platformAccess: () => ({ close() {} }) },
    "./connections": {
      checkKey(...args) {
        const check = Promise.withResolvers();
        check.args = args;
        checks.push(check);
        return check.promise;
      },
    },
    "node:fs": { writeFileSync: (_, data) => writes.push(JSON.parse(data)) },
  };
  const filename = require.resolve("../app/main");
  const load = createRequire(filename);
  const boot = compileFunction(
    readFileSync(filename, "utf8") +
      `\nconfig = { provider: "chatgpt", ...initial };
      setup = { owns: () => true, send() {}, ended() {}, stopTrial() {} };
      settings = () => ({
        provider: provider(),
        model: config.models?.[provider()],
        dashscopeWorkspace: config.dashscopeWorkspace,
        dashscopeRegion: config.dashscopeRegion,
        dashscopeSecret: config.dashscopeSecret,
        credentials: credentials(config, providerEnv),
      });
      return { fitDashscope };`,
    ["require", "process", "initial"],
    { filename },
  );
  const exported = boot(
    (name) => mocks[name] ?? load(name),
    { platform: "win32", env: { ...env }, argv: [] },
    initial,
  );
  const invoke = (name, ...args) => handlers[name]({}, ...args);
  return { checks, writes, opens, invoke, exported };
}

test("connecting DashScope checks the key with the workspace and saves it", async () => {
  const { checks, writes, invoke } = session();
  const pending = invoke("connect", {
    connection: "dashscope",
    model,
    key: " sk-synthetic ",
    workspace: " ws-test_1 ",
    region: "ap-southeast-1",
  });
  assert.equal(checks.length, 1);
  const args = checks[0].args;
  assert.deepEqual(args.slice(0, 3), ["dashscope", model, "sk-synthetic"]);
  assert.equal(typeof args[3], "function");
  assert.deepEqual(args[4], {
    workspace: "ws-test_1",
    region: "ap-southeast-1",
  });
  checks[0].resolve();
  const saved = await pending;
  assert.equal(writes.length, 1);
  const written = writes[0];
  assert.equal(written.provider, "dashscope");
  assert.equal(written.models.dashscope, model);
  assert.equal(written.dashscopeWorkspace, "ws-test_1");
  assert.equal(written.dashscopeRegion, "ap-southeast-1");
  assert.equal(
    written.dashscopeSecret,
    Buffer.from("sk-synthetic").toString("base64"),
  );
  assert.equal(saved.provider, "dashscope");
  assert.equal(saved.dashscopeWorkspace, "ws-test_1");
  assert.equal(saved.dashscopeRegion, "ap-southeast-1");
});

test("DashScope connection refuses a bad workspace or region before checking its key", async () => {
  const { checks, writes, invoke } = session();
  for (const [workspace, region, match] of [
    ["bad workspace", "cn-beijing", /workspace ID/],
    ["ws-test_1", "us-east-1", /DashScope region/],
    ["", "cn-beijing", /workspace ID/],
  ])
    await assert.rejects(
      invoke("connect", {
        connection: "dashscope",
        model,
        key: "sk-synthetic",
        workspace,
        region,
      }),
      match,
    );
  assert.equal(checks.length, 0);
  assert.equal(writes.length, 0);
});

test("DashScope can use an environment key and workspace without saving a secret", async () => {
  const env = {
    DASHSCOPE_API_KEY: "sk-env-synthetic",
    DASHSCOPE_WORKSPACE_ID: "ws-env-1",
  };
  const { checks, writes, invoke } = session({}, env);
  const pending = invoke("connect", {
    connection: "dashscope",
    model,
    region: "ap-southeast-1",
  });
  assert.deepEqual(checks[0].args.slice(0, 3), [
    "dashscope",
    model,
    "sk-env-synthetic",
  ]);
  assert.deepEqual(checks[0].args[4], {
    workspace: "ws-env-1",
    region: "ap-southeast-1",
  });
  checks[0].resolve();
  const saved = await pending;
  assert.equal(writes[0].dashscopeSecret, undefined);
  assert.equal(writes[0].dashscopeWorkspace, "ws-env-1");
  assert.equal(writes[0].dashscopeRegion, "ap-southeast-1");
  assert.equal(saved.dashscopeSecret, undefined);
});

test("screen frames are shrunk to the DashScope image limit and bad frames are dropped", () => {
  const { exported } = session();
  const { fitDashscope } = exported;
  const small = jpegPrefix + "AAAA";
  assert.equal(fitDashscope(small), small);
  assert.equal(fitDashscope(""), "");
  const png = "data:image/png;base64," + "A".repeat(4 * 1024 * 1024);
  assert.equal(fitDashscope(png), png);
  const exact = jpegPrefix + "A".repeat(256 * 1024);
  assert.equal(fitDashscope(exact), exact);
  const oversized = jpegPrefix + "A".repeat(256 * 1024 + 1);
  const shrunk = fitDashscope(oversized);
  assert.notEqual(shrunk, oversized);
  assert(shrunk.startsWith(jpegPrefix));
  assert.equal(
    Buffer.from(shrunk.slice(jpegPrefix.length), "base64").length,
    (800 * 400 * 58) / 100,
  );
  const empty = jpegPrefix + "empty" + "A".repeat(256 * 1024 + 4);
  assert.equal(fitDashscope(empty), "");
  const huge = jpegPrefix + "huge" + "A".repeat(256 * 1024 + 4);
  assert.equal(fitDashscope(huge), "");
});

test("DashScope’s key link opens its console", () => {
  const { opens, invoke } = session();
  invoke("getKey", "dashscope");
  assert.deepEqual(opens, ["https://bailian.console.aliyun.com/?apiKey=1"]);
});
