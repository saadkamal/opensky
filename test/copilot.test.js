const test = require("node:test");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const http = require("node:http");
const { PassThrough } = require("node:stream");
const { setImmediate: tick } = require("node:timers/promises");
const { copilot: connector } = require("../app/connector");
const { oneAtATime } = require("../app/commands");
const { followProxy, followSystemProxy } = require("../app/proxy");
const { kind, trouble } = require("../app/trouble");

// A stand-in for GitHub's program. It speaks the same protocol over the same
// kind of pipes, and plays the replies that a test gives it.
let program;
const { spawn } = childProcess;
childProcess.spawn = (...args) => program.start(...args);
const {
  Copilot,
  checkCopilot,
  copilotCatalog,
  noConnector,
} = require("../app/copilot");
childProcess.spawn = spawn;

const key = "github_pat_sample";
const picture = (text) =>
  "data:image/jpeg;base64," + Buffer.from(text).toString("base64");
const frame = (message) => {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
  return Buffer.concat([
    Buffer.from(`Content-Length: ${body.length}\r\n\r\n`),
    body,
  ]);
};

class Program {
  asked = [];
  answers = [];
  constructor(replies = []) {
    this.replies = replies;
  }
  start(file, args, options) {
    Object.assign(this, { file, args, options });
    const child = (this.child = new EventEmitter());
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.kill = () => (this.killed = true);
    let rest = Buffer.alloc(0);
    child.stdin.on("data", (chunk) => {
      rest = Buffer.concat([rest, chunk]);
      for (let end; (end = rest.indexOf("\r\n\r\n")) >= 0;) {
        const next = end + 4 + Number(/\d+/.exec(rest.toString("latin1"))[0]);
        if (rest.length < next) return;
        this.receive(JSON.parse(rest.subarray(end + 4, next)));
        rest = rest.subarray(next);
      }
    });
    return child;
  }
  write(message) {
    this.child.stdout.write(frame(message));
  }
  event(event, sessionId = this.last("session.create").sessionId) {
    this.write({ method: "session.event", params: { sessionId, event } });
  }
  receive({ id, method, params, ...answer }) {
    if (!method) return this.answers.push({ id, ...answer });
    this.asked.push({ method, params });
    if (this.slow?.method === method) return (this.slow.id = id);
    const failure = this.refuse?.(method, params);
    if (failure) return this.write({ id, error: failure });
    this.write({ id, result: this.result?.(method) ?? { success: true } });
    const refused = params.result?.resultType === "failure";
    const extra = refused && params.result.textResultForLlm === oneAtATime;
    if (
      method === "session.send" ||
      (method === "session.tools.handlePendingToolCall" && !extra)
    )
      for (const event of [turn, ...(this.replies.shift() ?? [])])
        this.event(event);
  }
  all(method) {
    return this.asked.filter((m) => m.method === method).map((m) => m.params);
  }
  last(method) {
    return this.all(method).at(-1);
  }
}
const turn = { type: "assistant.turn_start", data: {} };
const idle = { type: "session.idle", data: {} };
const ends = (finishReason) => ({
  type: "assistant.usage",
  data: { finishReason },
});
const text = (content) => ({ type: "assistant.message", data: { content } });
const says = (...words) => [
  ...words.map((deltaContent) => ({
    type: "assistant.message_delta",
    data: { messageId: "m", deltaContent },
  })),
  ends("stop"),
  text(words.join("")),
  idle,
];
const request = (id, steps, more) => ({
  type: "external_tool.requested",
  data: {
    requestId: "request-" + id,
    toolCallId: id,
    toolName: "desktop",
    arguments: { steps },
    ...more,
  },
});
const message = (...ids) => ({
  type: "assistant.message",
  data: {
    content: "",
    toolRequests: ids.map((toolCallId) => ({ toolCallId, name: "desktop" })),
  },
});
const click = (x) => [{ action: "click", x, y: 5, effect: "none" }];
const calls = (id, steps, reason = "tool_calls") => [
  ends(reason),
  message(id),
  request(id, steps),
];

function session(t, replies, options = {}) {
  t.mock.method(connector, "path", () => "/opt/copilot/2.0.16/copilot-runtime");
  program = new Program(replies);
  const events = [];
  let shots = 0;
  const client = new Copilot(key, {
    model: "gpt-6.1-terra",
    preferences: "",
    arm() {},
    cancel() {},
    status() {},
    frame: async () => picture("screen " + ++shots),
    act: async ([{ x }]) => {
      events.push("clicked " + x);
      return "Executed";
    },
    done: (text) => events.push(text),
    error: (text) => events.push("error: " + text),
    ...options,
  });
  t.after(() => client.close());
  return { client, events, program };
}

test("Copilot gets the desktop tool and nothing else", async (t) => {
  const { client, events } = session(t, [says("A ", "budget")]);
  await client.ask("What is this?");
  assert.deepEqual(events, ["A budget"]);
  const { tools, systemMessage, ...params } = program.last("session.create");
  assert.deepEqual(tools.availableTools, ["custom:desktop"]);
  assert.deepEqual(
    tools.definitions.map(({ name }) => name),
    ["desktop"],
  );
  // Nobody would see its questions, so nothing it asks for is allowed.
  assert.equal(params.permissions.request, false);
  // Without a name, it could send the request once more to get a title.
  assert(params.name);
  // Its own instructions are for coding.
  assert.equal(systemMessage.mode, "replace");
  assert.match(systemMessage.content, /^You are Opensky/);
  assert.deepEqual(params.mcp.servers, {});
  for (const [group, setting] of [
    ["skills", "enabled"],
    ["extensions", "enabled"],
    ["hooks", "enableHostHooks"],
    ["hooks", "enableRepositoryHooks"],
    ["github", "telemetryEnabled"],
  ])
    assert.equal(params[group][setting], false, group + "." + setting);
  assert.deepEqual(program.last("session.options.update").plugins, {
    installed: [],
  });
  const [{ data, mimeType }] = program.last("session.send").attachments;
  assert.equal(`data:${mimeType};base64,${data}`, picture("screen 1"));
});

test("the program starts without other tokens, keys or the person's own Copilot settings", (t) => {
  const theirs = {
    GH_TOKEN: "sample",
    GITHUB_TOKEN: "sample",
    COPILOT_GITHUB_TOKEN: "sample",
    // Would send every picture to another server.
    COPILOT_PROVIDER_BASE_URL: "https://example.com",
    COPILOT_HOME: "/home/sample/.copilot",
    OTEL_EXPORTER_OTLP_ENDPOINT: "https://example.com",
    OPENAI_API_KEY: "sample",
  };
  const saved = { ...process.env };
  Object.assign(process.env, theirs);
  t.after(() => {
    for (const name of Object.keys(theirs)) delete process.env[name];
    Object.assign(process.env, saved);
  });
  session(t);
  const { args, options } = program;
  // It notes the account's name and plan there, next to the program.
  assert.match(options.env.COPILOT_CACHE_HOME, /[\\/]2\.0\.16[\\/]/);
  for (const [name, value] of Object.entries(theirs))
    assert.notEqual(options.env[name], value, name);
  assert.equal(options.env.COPILOT_TELEMETRY_DISABLED, "true");
  // It never uses the sign-in of the person's own Copilot, or updates itself.
  assert(args.includes("--no-auto-login"));
  assert(args.includes("--no-auto-update"));
  assert(!JSON.stringify([args, options.env]).includes(key));
});

test("what's said and shown is kept in memory and ends with the request", async (t) => {
  const { client } = session(t, []);
  const asked = client.ask("Summarize my budget");
  while (!program.last("session.send")) await tick();
  const { sessionId } = program.last("session.create");
  let id = 0;
  const file = async (method, params) => {
    program.write({
      id: ++id,
      method: "sessionFs." + method,
      params: { sessionId, ...params },
    });
    while (program.answers.at(-1)?.id !== id) await tick();
    return program.answers.at(-1).result;
  };
  await file("mkdir", { path: "/session/files" });
  await file("writeFile", { path: "/session/a.tmp", content: "one" });
  await file("rename", { src: "/session/a.tmp", dest: "/session/a" });
  await file("appendFile", { path: "/session/a", content: " two" });
  assert.deepEqual(await file("readFile", { path: "/session/a" }), {
    content: "one two",
  });
  assert.deepEqual(await file("readdirWithTypes", { path: "/session" }), {
    entries: [
      { name: "files", type: "directory" },
      { name: "a", type: "file" },
    ],
  });
  assert.equal((await file("stat", { path: "/" })).isDirectory, true);
  await file("rm", { path: "/session", recursive: true });
  const missing = await file("readFile", { path: "/session/a" });
  assert.equal(missing.error.code, "ENOENT");
  for (const event of says("Done")) program.event(event);
  await asked;
  await tick();
  assert.equal(client.program.sessions.size, 0);
  program.write({
    id: ++id,
    method: "sessionFs.readFile",
    params: { sessionId, path: "/session/a" },
  });
  await tick();
  assert.equal(program.answers.at(-1).error.code, -32601);
});

test("a reply survives being split anywhere, also inside a character", async (t) => {
  const { client, events } = session(t, []);
  const asked = client.ask("What does it say?");
  while (!program.last("session.send")) await tick();
  const { sessionId } = program.last("session.create");
  const bytes = Buffer.concat(
    says("Größe: ", "日本語 ✓").map((event) =>
      frame({ method: "session.event", params: { sessionId, event } }),
    ),
  );
  for (const byte of bytes) program.child.stdout.write(Buffer.from([byte]));
  await asked;
  assert.deepEqual(events, ["Größe: 日本語 ✓"]);
});

test("each picture gets one call, however late another one arrives", async (t) => {
  const { client, events } = session(t, [
    [
      message("first", "second"),
      request("first", click(1)),
      request("first", click(1), { requestId: "request-again" }),
    ],
    // The program runs both at the same time. This one was decided from the
    // picture before the click.
    [request("second", click(2)), ...says("Clicked it")],
  ]);
  await client.ask("Click the button");
  assert.deepEqual(events, ["clicked 1", "Clicked it"]);
  const results = program.all("session.tools.handlePendingToolCall");
  assert.deepEqual(
    results.map(({ requestId, result }) => [requestId, result.resultType]),
    [
      ["request-again", "failure"],
      ["request-first", "success"],
      ["request-second", "failure"],
    ],
  );
  const { textResultForLlm, binaryResultsForLlm } = results[1].result;
  assert.match(textResultForLlm, /^Executed\nUpdated screen/);
  const [{ data }] = binaryResultsForLlm;
  assert.equal(Buffer.from(data, "base64").toString(), "screen 2");
});

test("a reply in several messages still gets one call and keeps its text", async (t) => {
  const { client, events } = session(t, [
    [
      message("field"),
      request("field", click(1)),
      // It expected the first click to have worked.
      message("type"),
      request("type", click(2)),
    ],
    [message("button"), text("Pressing it."), request("button", click(3))],
    [text("I looked."), text("It’s a budget."), idle],
  ]);
  await client.ask("Fill in the form");
  assert.deepEqual(events, [
    "clicked 1",
    "clicked 3",
    "I looked.\n\nIt’s a budget.",
  ]);
});

test("a call that isn't the AI's own answer to this request never runs", async (t) => {
  const { client, events } = session(t, [
    [
      // Nothing in a reply announced this one.
      request("unknown", click(1)),
      { ...message("agent"), agentId: "helper" },
      { ...request("agent", click(2)), agentId: "helper" },
      message("other"),
      request("other", click(3), { toolName: "bash" }),
      ...says("Nothing to do"),
    ],
  ]);
  await client.ask("Look");
  assert.deepEqual(events, ["Nothing to do"]);
});

test("Stop ends the request at once, also in GitHub's program", async (t) => {
  const { client, events } = session(t, [[], says("Next answer")]);
  const asked = client.ask("Click the button");
  while (!program.last("session.send")) await tick();
  const { sessionId } = program.last("session.create");
  client.interrupt();
  await asked;
  for (const event of [...calls("late", click(1)), ...says("Late")])
    program.event(event, sessionId);
  await tick();
  await tick();
  assert.deepEqual(events, []);
  for (const method of ["session.abort", "session.detach"])
    assert.equal(program.last(method).sessionId, sessionId, method);
  // The next request starts from nothing, and hears what was interrupted.
  await client.ask("Click the other one");
  assert.deepEqual(events, ["Next answer"]);
  assert.notEqual(program.last("session.create").sessionId, sessionId);
  assert.match(
    program.last("session.send").prompt,
    /User: Click the button\n\nYou: The user interrupted this.*\n\n.*\n\nClick the other one$/s,
  );
});

test("Stop is repeated if the program was still taking in the message", async (t) => {
  const { client, events } = session(t);
  program.slow = { method: "session.send" };
  const asked = client.ask("Click the button");
  while (!program.slow.id) await tick();
  client.interrupt();
  await asked;
  await tick();
  assert.equal(program.all("session.abort").length, 1);
  assert.equal(program.all("session.detach").length, 0);
  program.write({ id: program.slow.id, result: { messageId: "sample" } });
  while (!program.last("session.detach")) await tick();
  assert.equal(program.all("session.abort").length, 2);
  assert.deepEqual(events, []);
});

test("a plan that can't run gets one correction, without another picture", async (t) => {
  const { client, events } = session(t, [
    calls("wrong", click(5000)),
    calls("right", click(7)),
    says("Clicked it"),
  ]);
  await client.ask("Click the button");
  assert.deepEqual(events, ["clicked 7", "Clicked it"]);
  const [{ result }] = program.all("session.tools.handlePendingToolCall");
  assert.equal(result.resultType, "failure");
  assert.match(result.textResultForLlm, /^Nothing ran in your last call\./);
  assert.equal(result.binaryResultsForLlm, undefined);
});

test("an empty reply is asked about once more", async (t) => {
  // The program calls it an error, and is ready for more right after.
  const data = { errorType: "query", errorCode: "empty_turn", message: "" };
  const empty = [ends("stop"), text(""), { type: "session.error", data }, idle];
  const { client, events } = session(t, [empty, says("It’s a budget.")]);
  await client.ask("What is this?");
  assert.deepEqual(events, ["It’s a budget."]);
  const [, again] = program.all("session.send");
  assert.match(again.prompt, /^Nothing ran in your last call\./);
  assert.deepEqual(again.attachments, []);
  // It clicked, so trying all of it again could do that twice.
  const silent = session(t, [calls("save", click(1)), empty, empty]);
  await silent.client.ask("Save it");
  assert.equal(silent.events[0], "clicked 1");
  assert.match(silent.events[1], /can’t tell if it’s finished/);
});

test("an answer that was too long for one reply arrives whole", async (t) => {
  const shown = [];
  const part = (messageId, deltaContent) => ({
    type: "assistant.message_delta",
    data: { messageId, deltaContent },
  });
  const { client, events } = session(
    t,
    [
      calls("open", click(1)),
      [
        // The program asks for the rest by itself.
        ...[part("a", "Over in two "), ends("length"), text("Over in two ")],
        ...[turn, part("b", "places:"), ends("stop")],
        ...[text("places:"), text("food and travel."), idle],
      ],
    ],
    { status: (words) => shown.push(words) },
  );
  await client.ask("Where am I over budget?");
  assert.deepEqual(events, [
    "clicked 1",
    "Over in two places:\n\nfood and travel.",
  ]);
  assert.equal(shown.at(-1), "Over in two places:");
  // Without its end, half an answer isn't one. Then the AI starts over.
  for (const [end, why] of [
    [[], /was cut off/],
    [[turn, ends("stop"), text("")], /No answer/],
  ]) {
    const half = session(t, [
      [ends("length"), text("Over in "), ...end, idle],
      says("In two places."),
    ]);
    await half.client.ask("Where am I over budget?");
    assert.deepEqual(half.events, ["In two places."]);
    assert.match(program.last("session.send").prompt, why);
  }
});

test("a call only runs if the AI could finish its reply", async (t) => {
  const { client, events } = session(t, [
    calls("cut", click(1), "length"),
    calls("whole", click(2)),
    says("Clicked it"),
  ]);
  await client.ask("Click the button");
  assert.deepEqual(events, ["clicked 2", "Clicked it"]);
  const [{ result }] = program.all("session.tools.handlePendingToolCall");
  assert.match(result.textResultForLlm, /^Nothing ran .* was cut off/);
  // What a safety filter stopped isn't asked for again.
  for (const reply of [
    calls("blocked", click(1), "content_filter"),
    [ends("content_filter"), text("I can"), idle],
  ]) {
    const blocked = session(t, [reply, calls("again", click(2))]);
    await blocked.client.ask("Click the button");
    assert.equal(blocked.events.length, 1);
    assert.equal(kind(blocked.events[0].slice(7), "copilot"), "unusable");
  }
});

test("GitHub's program can correct a broken call once, not forever", async (t) => {
  const broken = {
    type: "assistant.message",
    data: {
      content: "Clicking it.",
      toolRequests: [{ toolCallId: "broken", name: "desktop" }],
    },
  };
  const { client, events } = session(t, [
    calls("menu", click(1)),
    [
      ...[ends("length"), broken, text("Done.")],
      ...[turn, ...says("There’s no button")],
    ],
  ]);
  await client.ask("Click the button");
  assert.deepEqual(events, ["clicked 1", "There’s no button"]);
  const stuck = session(t, [[broken, turn, broken, turn, broken]]);
  await stuck.client.ask("Click the button");
  assert.deepEqual(stuck.events, ["error: Unsupported tool request."]);
  // Otherwise it would go on asking, at the expense of the person's plan.
  assert(program.killed);
});

test("a question about the conversation needs no picture and gets no tool", async (t) => {
  const { client, events } = session(t, [says("Blue"), says("I said blue.")]);
  await client.ask("Pick a color");
  await client.ask("What did you just say?");
  assert.deepEqual(events, ["Blue", "I said blue."]);
  const { tools } = program.last("session.create");
  assert.deepEqual([tools.definitions, tools.availableTools], [[], []]);
  const { prompt, attachments } = program.last("session.send");
  assert.match(prompt, /User: Pick a color\n\nYou: Blue/);
  assert.deepEqual(attachments, []);
});

test("trouble is explained without GitHub's own words", async (t) => {
  const secret = "https://internal.example.com/request/42 " + key;
  for (const [data, id] of [
    [{ errorType: "authentication" }, "key"],
    [{ errorType: "query", statusCode: 401 }, "key"],
    [{ errorType: "quota" }, "limit"],
    [{ errorType: "rate_limit", statusCode: 429 }, "limit"],
    [{ errorType: "policy" }, "refused"],
    [{ errorType: "query", statusCode: 502 }, "failed"],
    [{ errorType: "capacity" }, "failed"],
    [{ errorType: "query", message: "network fetch failed: " }, "offline"],
    [{ errorType: "query" }, "failed"],
  ]) {
    const message = (data.message ?? "") + secret;
    const { client, events } = session(t, [
      [
        { type: "session.error", data: { ...data, message } },
        { type: "session.idle", data: {} },
      ],
    ]);
    await client.ask("What is this?");
    assert.equal(events.length, 1, JSON.stringify(data));
    const [text] = events;
    assert.doesNotMatch(text, /example\.com|github_pat_/);
    const original = text.replace("error: ", "");
    assert.equal(kind(original, "copilot"), id, original);
    assert(client.closed);
  }
});

test("a program that stops or answers with nonsense ends the request once", async (t) => {
  for (const end of [
    (child) => child.emit("exit", 1),
    (child) => child.emit("error", Error("spawn")),
    (child) => child.stdout.write("Not a message\r\n\r\n"),
    (child) => child.stdout.write("Content-Length: 3\r\n\r\n{,}"),
    (child) => child.stdout.write("Content-Length: 4\r\n\r\nnull"),
    (child) => child.stdout.emit("error", Error("read")),
    // Readable, but not what the program promised to send.
    () => program.event(),
    () => program.event(null),
    () => program.event({ type: "assistant.usage" }),
    () => {
      const { sessionId } = program.last("session.create");
      program.write({
        id: 1,
        method: "sessionFs.readdir",
        params: { sessionId },
      });
    },
  ]) {
    const { client, events } = session(t, []);
    const asked = client.ask("What is this?");
    while (!program.last("session.send")) await tick();
    end(program.child);
    await asked;
    assert.deepEqual(events, ["error: GitHub Copilot stopped. Try again."]);
    assert(client.closed && program.killed);
  }
});

test("a program that stops between two requests is started again for the next", async (t) => {
  const { client, events } = session(t, [says("Hi")]);
  await client.ask("Hello");
  program.child.emit("exit", 1);
  // The bar drops a client that reports this, and connects again.
  assert.deepEqual(events, ["Hi", "error: GitHub Copilot stopped. Try again."]);
  assert(client.closed);
});

test("without its connector, Copilot offers to add it again and keeps the key", (t) => {
  t.mock.method(connector, "path", () => "");
  assert.throws(() => new Copilot(key, {}), { message: noConnector });
  const { title, right } = trouble(noConnector, {
    connection: "copilot",
    platform: "darwin",
    tr: (text, values) => text.replace("{service}", values?.service),
  });
  assert.equal(title, "GitHub Copilot needs its connector");
  assert.deepEqual(right, { label: "Add it", act: "setup:key" });
});

test("a key is checked with the list of models, and only for the chosen one", async (t) => {
  t.mock.method(connector, "path", () => "/opt/copilot/2.0.16/copilot-runtime");
  const model = (id, more) => ({
    id,
    name: id.toUpperCase(),
    capabilities: { supports: { vision: true, toolCalls: true } },
    ...more,
  });
  const listed = (models, error) => {
    program = new Program();
    program.result = (method) => method === "models.list" && { models };
    program.refuse = (method) => method === "models.list" && error;
  };
  listed([
    model("sees"),
    model("allowed", { policy: { state: "enabled" } }),
    // “Auto” says nothing about pictures.
    { id: "auto", name: "Auto", capabilities: {} },
    model("text", { capabilities: { supports: { toolCalls: true } } }),
    model("toolless", { capabilities: { supports: { vision: true } } }),
    model("off", { policy: { state: "disabled" } }),
    model("unsure", { policy: { state: "unconfigured" } }),
    model("bad id"),
    null,
  ]);
  assert.deepEqual(await copilotCatalog(key), [
    { id: "sees", name: "SEES" },
    { id: "allowed", name: "ALLOWED" },
  ]);
  assert.deepEqual(program.last("models.list"), { gitHubToken: key });
  assert(program.killed);
  listed([model("sees")]);
  await checkCopilot("sees", key);
  listed([model("sees")]);
  await assert.rejects(checkCopilot("other", key), /can’t use that model/);
  for (const [message, expected] of [
    ["Failed to fetch user info: 401 Unauthorized: {}", /didn’t accept this/],
    ["Failed to fetch user info: 403 Forbidden: {}", /“Copilot Requests”/],
    ["network fetch failed: request failed", /internet connection/],
    ["Something else", /isn’t answering/],
  ]) {
    listed([], { code: -32603, message: message + " " + key });
    await assert.rejects(checkCopilot("sees", key), (error) => {
      assert.match(error.message, expected);
      assert(!error.message.includes(key));
      return true;
    });
    assert(program.killed);
  }
});

test(
  "the program takes GitHub's way out, not the one of its download",
  // Electron has it, and so does Node.js 24.
  { skip: !http.setGlobalProxyFromEnv && "Needs a newer Node.js" },
  async (t) => {
    for (const name of Object.keys(process.env))
      if (/^(?:https?|all)_proxy$/i.test(name)) delete process.env[name];
    const before = globalThis.fetch;
    globalThis.fetch = async () => new Response();
    let github = "PROXY 127.0.0.1:7890";
    followSystemProxy({
      resolveProxy: async (url) => (/github/.test(url) ? github : "DIRECT"),
    });
    t.after(async () => {
      github = "DIRECT";
      await followProxy("copilot");
      globalThis.fetch = before;
    });
    session(t);
    await fetch("https://registry.npmjs.org/");
    program.result = (method) => method === "models.list" && { models: [] };
    await copilotCatalog(key);
    assert.equal(program.options.env.HTTPS_PROXY, "http://127.0.0.1:7890");
  },
);
