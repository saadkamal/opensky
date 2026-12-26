const test = require("node:test");
const assert = require("node:assert/strict");
const { CustomGateway } = require("../app/vercel");
const { translate } = require("../app/i18n");
const { longPause } = require("../app/commands");
const { trouble } = require("../app/trouble");

function makeClient(request, errors) {
  return new CustomGateway(
    "sample",
    {
      baseUrl: "http://127.0.0.1:8081/v1",
      model: "vision/model",
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,AA==",
      act: assert.fail,
      done: assert.fail,
      error: (message) => errors.push(message),
    },
    request,
  );
}

test("null or non-JSON gateway responses report clean provider errors", async () => {
  const errors = [];
  await makeClient(
    async () => new Response("null", { status: 200 }),
    errors,
  ).ask("What is on screen?");
  await makeClient(
    async () => new Response("<html>proxy error</html>", { status: 200 }),
    errors,
  ).ask("What is on screen?");
  assert.equal(errors[0], "No response from Custom gateway.");
  assert.equal(errors[1], "Invalid response from Custom gateway.");
});

test("a correction arrives with the request it interrupts", async () => {
  const errors = [],
    answers = [],
    sent = [];
  const held = Promise.withResolvers();
  const client = makeClient(async (_, { body }) => {
    sent.push(JSON.parse(body).messages);
    if (sent.length === 1) return held.promise;
    return Response.json({
      choices: [{ message: { content: "It’s green now." } }],
    });
  }, errors);
  client.done = (text) => answers.push(text);
  const first = client.ask("Make the chart red");
  await new Promise(setImmediate);
  client.interrupt();
  held.reject(new DOMException("stopped", "AbortError"));
  await first;
  await client.ask("No, make it green");
  const words = ({ content }) => content[0]?.text ?? content;
  assert.deepEqual(sent[1].slice(1).map(words), [
    "Make the chart red",
    "The user interrupted this before it was finished. Some of it may be done. Continue it only if the next request is about it.",
    "No, make it green",
  ]);
  // Nothing is under way now, so another interruption adds nothing.
  const { length } = client.history;
  client.interrupt();
  assert.equal(client.history.length, length);
  assert.deepEqual(answers, ["It’s green now."]);
  assert.deepEqual(errors, []);
});

test("a correction of an interrupted request can still act on the screen", async () => {
  const sent = [];
  const held = Promise.withResolvers();
  const client = makeClient(async (_, { body }) => {
    sent.push(JSON.parse(body));
    if (sent.length === 1) return held.promise;
    return Response.json({
      choices: [{ message: { content: "It’s green now." } }],
    });
  }, []);
  client.done = () => {};
  const first = client.ask("Make the chart red");
  await new Promise(setImmediate);
  client.interrupt();
  held.reject(new DOMException("stopped", "AbortError"));
  await first;
  await client.ask("No, I meant green");
  assert.ok(sent[1].tools);
  assert.ok(sent[1].messages.at(-1).content.some((c) => c.image_url));
  // After an answer the same words are about the conversation again.
  await client.ask("No, I meant green");
  assert.equal(sent[2].tools, undefined);
});

test("truncated JSON text never reaches the final answer or history", async () => {
  const errors = [],
    answers = [];
  const client = makeClient(
    async () =>
      Response.json({
        choices: [{ finish_reason: "length", message: { content: "Cut off" } }],
      }),
    errors,
  );
  client.done = (text) => answers.push(text);
  await client.ask("Summarize this page");
  assert.deepEqual(answers, []);
  assert.deepEqual(client.history, []);
  assert.deepEqual(errors, ["The model sent an invalid response."]);
});

let calls = 0;
function toolResponse(args, finish_reason) {
  return Response.json({
    choices: [
      {
        finish_reason,
        message: {
          role: "assistant",
          tool_calls: [
            {
              id: "call-" + ++calls,
              type: "function",
              function: { name: "desktop", arguments: args },
            },
          ],
        },
      },
    ],
  });
}

test("malformed tool call arguments report clean errors instead of raw TypeError or SyntaxError", async () => {
  const errors = [];
  await makeClient(async () => toolResponse("{truncated"), errors).ask(
    "Scroll down",
  );
  await makeClient(async () => toolResponse("null"), errors).ask("Scroll down");
  assert.equal(errors[0], "Invalid tool arguments from Custom gateway.");
  assert.match(errors[1], /Expected 1–8 actions/);
});

test("a truncated JSON tool reply cannot dispatch actions or capture a follow-up frame", async () => {
  const errors = [],
    actions = [];
  let frames = 0;
  const args = JSON.stringify({
    steps: [{ action: "scroll", effect: "none", dy: 90 }],
  });
  const client = makeClient(async () => toolResponse(args, "length"), errors);
  client.frame = async () => "screen-" + ++frames;
  client.act = async (steps) => actions.push(steps);
  await client.ask("Show more of this article");
  assert.deepEqual(actions, []);
  assert.equal(frames, 1);
  assert.deepEqual(errors, ["The model sent an invalid response."]);
});

test("closed ChatCompletions client ignores late ask() and duplicate fail()", async () => {
  let requests = 0;
  const errors = [];
  const client = makeClient(async () => {
    requests++;
    return Response.json({ choices: [{ message: { content: "ok" } }] });
  }, errors);
  client.close();
  client.fail("late error");
  await client.ask("Hello");
  assert.equal(requests, 0);
  assert.deepEqual(errors, []);
});

test("closed ChatCompletions client ignores late audio() frames", async () => {
  let cancels = 0,
    prepares = 0,
    requests = 0;
  const statuses = [];
  const client = makeClient(async () => {
    requests++;
    return Response.json({ text: "late" });
  }, []);
  client.cancel = () => cancels++;
  client.status = (text) => statuses.push(text);
  client.prepare = () => prepares++;
  client.close();
  const loud = Buffer.alloc(640);
  for (let i = 0; i < loud.length; i += 2) loud.writeInt16LE(12000, i);
  const quiet = Buffer.alloc(640);
  for (let i = 0; i < 4; i++) client.audio(loud);
  for (let i = 0; i < 6; i++) client.audio(quiet);
  assert.equal(cancels, 0);
  assert.deepEqual(statuses, []);
  assert.equal(prepares, 0);
  assert.equal(requests, 0);
});

const steps = '{"steps":[{"action":"click","x":125,"y":250}]}';

test("a desktop call written as text gets a local hint and never acts", async () => {
  for (const content of [
    steps,
    steps + "}\n</tool_call>",
    "<tool_call>" + steps + "</tool_call>",
  ]) {
    const errors = [],
      answers = [];
    let actions = 0,
      frames = 0;
    const client = makeClient(
      async () => Response.json({ choices: [{ message: { content } }] }),
      errors,
    );
    client.frame = async () => "image-" + ++frames;
    client.act = () => actions++;
    client.done = (answer) => answers.push(answer);
    await client.ask("Click the sample button");
    assert.equal(actions, 0);
    assert.equal(frames, 1);
    assert.deepEqual(errors, []);
    assert.equal(answers.length, 1);
    assert.ok(answers[0].startsWith(content + "\n\n"));
    assert.match(answers[0], /native tool calls/);
    assert.equal(client.history.at(-1).content, content);
  }
});

test("only a standalone desktop plan on a tool-enabled turn gets the hint", async () => {
  const errors = [],
    answers = [];
  let content;
  const client = makeClient(
    async () => Response.json({ choices: [{ message: { content } }] }),
    errors,
  );
  client.done = (answer) => answers.push(answer);
  client.tr = (text) => translate("zh-Hans", text);
  for (content of [
    "For example, " + steps,
    "```json\n" + steps + "\n```",
    '{"steps":[{"action":"mix"}]}',
    '{"steps":[{"action":"click"}],"description":"example"}',
    '{"steps":[',
  ]) {
    await client.ask("Explain this snippet");
    assert.equal(answers.at(-1), content);
  }
  content = steps;
  await client.ask("What did I just ask?");
  assert.equal(answers.at(-1), content);
  await client.ask("Click the sample button");
  assert.match(answers.at(-1), /工具调用/);
  assert.deepEqual(errors, []);
});

test("request failures use fixed messages without the key or upstream text", async () => {
  const { OpenRouter } = require("../app/openrouter");
  const { Vercel } = require("../app/vercel");
  const { DeepSeek } = require("../app/deepseek");
  const options = (errors, tr) => ({
    model: "vision/model",
    preferences: "",
    tr,
    arm() {},
    cancel() {},
    status() {},
    frame: async () => "data:image/jpeg;base64,AA==",
    act: assert.fail,
    done: assert.fail,
    error: (message) => errors.push(message),
  });

  // The real fetch rejects this header before connecting and quotes it.
  const key = "sk-or-v1-sample\nsecret";
  const errors = [];
  await new OpenRouter(key, options(errors)).ask("What is on screen?");
  assert.deepEqual(errors, [
    "OpenRouter request failed. Check your network and API key.",
  ]);

  const failed = (code) =>
    Object.assign(TypeError("fetch failed"), {
      cause: Object.assign(Error("connect " + code + " " + key), { code }),
    });
  for (const [Client, label] of [
    [Vercel, "Vercel AI Gateway"],
    [DeepSeek, "DeepSeek"],
  ]) {
    for (const [error, message] of [
      [
        failed("ENOTFOUND"),
        "Could not resolve {provider}. Check your network and DNS.",
      ],
      [
        failed("ECONNREFUSED"),
        "The {provider} connection was refused. Check your network or proxy settings.",
      ],
      [
        failed("UND_ERR_CONNECT_TIMEOUT"),
        "Could not reach {provider}. Check your network or proxy settings.",
      ],
      [
        failed("CERT_HAS_EXPIRED"),
        "Could not verify the {provider} server certificate. Check your device clock or contact your network administrator.",
      ],
      [
        failed("UNKNOWN"),
        "{provider} request failed. Check your network and API key.",
      ],
      [
        new DOMException(
          "The operation was aborted due to timeout",
          "TimeoutError",
        ),
        "{provider} timed out. Try again.",
      ],
    ]) {
      for (const locale of ["en", "ko", "zh-Hans"]) {
        const tr = (text, values) => translate(locale, text, values);
        const errors = [];
        await new Client("sample", options(errors, tr), async () =>
          Promise.reject(error),
        ).ask("What is on screen?");
        const expected = translate(locale, message, { provider: label });
        assert.deepEqual(errors, [expected]);
        assert.ok(expected.includes(label));
        if (locale !== "en") assert.notEqual(expected, message);
      }
    }
  }
});

test("an interrupted gateway stream reports an incomplete reply and discards the draft", async () => {
  const message =
    "The response from {provider} ended early. Check your connection.";
  const values = { provider: "Custom gateway" };
  for (const abrupt of [true, false]) {
    for (const locale of ["en", "ko", "zh-Hans", "zh-Hant"]) {
      const errors = [];
      let stream, preview;
      const body = new ReadableStream({
        start(controller) {
          stream = controller;
        },
      });
      const response = new Response(body, {
        headers: { "content-type": "text/event-stream" },
      });
      const client = makeClient(async () => response, errors);
      client.tr = (text, data) => translate(locale, text, data);
      client.status = (text) => (preview = text);
      const turn = client.ask("Describe this page");
      stream.enqueue(
        Buffer.from('data: {"choices":[{"delta":{"content":"Draft"}}]}\n\n'),
      );
      await new Promise(setImmediate);
      assert.equal(preview, "Draft");
      if (abrupt) stream.error(new TypeError("terminated"));
      else stream.close();
      await turn;

      const expected = translate(locale, message, values);
      assert.deepEqual(errors, [expected]);
      assert.ok(expected.includes(values.provider));
      if (locale !== "en")
        assert.notEqual(expected, translate("en", message, values));
      assert.equal(response.body.locked, false);
      assert.deepEqual(client.history, []);
    }
  }
});

test("a stream that outlasts the request deadline reports a timeout", async () => {
  const errors = [];
  const client = makeClient(async () => {
    // The 90-second request signal aborts the body read with this reason.
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(": waiting\n\n"));
      },
      pull(controller) {
        controller.error(
          new DOMException(
            "The operation was aborted due to timeout",
            "TimeoutError",
          ),
        );
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    });
  }, errors);
  client.tr = (text, values) => translate("zh-Hans", text, values);
  await client.ask("What is on screen?");
  assert.deepEqual(errors, ["Custom gateway 响应超时。请重试。"]);
});

test("a server's own error never blames the model", async () => {
  for (const [status, message] of [
    [500, "Custom gateway returned 500."],
    [503, "Custom gateway returned 503."],
    [404, "Custom gateway returned 404. Check model availability."],
  ]) {
    const errors = [];
    let calls = 0;
    const client = makeClient(async () => {
      calls++;
      const error = { message: "private tool arguments" };
      return Response.json({ error }, { status });
    }, errors);
    await client.ask("What is on screen?");
    assert.deepEqual([calls, errors], [1, [message]]);
  }
});

test("only the first of several calls runs, and the others wait for a new screen", async () => {
  const errors = [],
    actions = [],
    answers = [],
    sent = [];
  const step = (x) => ({ action: "click", effect: "none", x, y: 200 });
  const calls = [1, 2, 3].map((n) => ({
    id: "call-" + n,
    type: "function",
    function: {
      name: "desktop",
      arguments: JSON.stringify({ steps: [step(n * 100)] }),
    },
  }));
  const client = makeClient(async (_, { body }) => {
    sent.push(JSON.parse(body).messages);
    return Response.json({
      choices: [
        {
          message:
            sent.length === 1
              ? { role: "assistant", tool_calls: calls }
              : { content: "The first box is checked." },
        },
      ],
    });
  }, errors);
  client.act = async (steps) => void actions.push(steps);
  client.done = (text) => answers.push(text);
  await client.ask("Check these three boxes");
  assert.deepEqual(actions, [[step(100)]]);
  assert.deepEqual(errors, []);
  assert.deepEqual(answers, ["The first box is checked."]);
  // Services refuse a history in which a call has no result.
  const results = sent[1].filter(({ role }) => role === "tool");
  assert.deepEqual(
    results.map((m) => m.tool_call_id),
    ["call-1", "call-2", "call-3"],
  );
  assert.equal(results[0].content, "Executed");
  for (const { content } of results.slice(1))
    assert.match(content, /^Not sent\./);
});

test("an unknown tool or a repeated call stops all calls that came with it", async () => {
  const good = toolCall("a", "desktop");
  for (const [others, expected] of [
    [[toolCall("b", "shell")], /Unsupported tool request/],
    [[toolCall("a", "desktop")], /Duplicate tool request/],
    [[toolCall("", "desktop")], /Unsupported tool request/],
    [[null], /Unsupported tool request/],
  ]) {
    const errors = [];
    let calls = 0;
    await makeClient(async () => {
      // A correction needs a new ID.
      const fresh = (call) =>
        call?.id ? { ...call, id: call.id + calls } : call;
      const tool_calls = [good, ...others].map(fresh);
      calls++;
      return Response.json({ choices: [{ message: { tool_calls } }] });
    }, errors).ask("Scroll down");
    assert.equal(errors.length, 1);
    assert.match(errors[0], expected);
  }
});
function toolCall(id, name) {
  const steps = [{ action: "scroll", effect: "none", dy: 90 }];
  return {
    id,
    type: "function",
    function: { name, arguments: JSON.stringify({ steps }) },
  };
}

test("an AI that does the same thing over and over is stopped", async () => {
  const click = (x) => ({ action: "click", x, y: 257, effect: "none" });
  const down = { action: "scroll", dy: 600, effect: "none" };
  const type = { action: "type", text: "The draft is ready.", effect: "none" };
  const press = (text) => ({ action: "press", text, effect: "none" });
  const unsure = /can’t tell if it’s finished/;
  const loop = (plans) => (round) => plans[round % plans.length];
  for (const [plan, runs] of [
    // One more bottle of milk every time, in nearly the same place.
    [(round) => [click(57 + (round % 3))], 12],
    // Something else came in between.
    [(round) => [round === 2 ? type : click(57)], 6],
    // Typing the same again and again is never what somebody wants.
    [loop([[type]]), 5],
    // The same two in turns: ten rounds, then the first one a sixth time.
    [loop([[type], [click(970)]]), 10],
    [loop([[click(57), click(480)]]), 5],
    // The same value in one cell after another.
    [loop([[type, press("tab")]]), 12],
    [loop([[type, press("down")]]), 12],
    // Enter can send it, so that isn't the next cell.
    [loop([[type, press("enter")]]), 5],
    // Reading a long page is no loop, and neither is a list of different things.
    [loop([[down]]), 20],
    [(round) => [click(40 * round)], 20],
  ]) {
    const errors = [],
      acted = [],
      done = [];
    let calls = 0;
    const client = makeClient(async () => {
      const steps = plan(calls);
      const reply = await toolResponse(JSON.stringify({ steps })).json();
      reply.choices[0].message.tool_calls[0].id = "call-" + calls++;
      return Response.json(reply);
    }, errors);
    client.act = async (steps) => void acted.push(steps);
    client.done = (text) => done.push(text);
    await client.ask("Add milk and bananas to my cart");
    assert.equal(acted.length, runs);
    if (runs === 20) assert.deepEqual(errors, [longPause]);
    else {
      assert.deepEqual(errors, []);
      assert.match(done[0], unsure);
      // The next request can continue from here.
      assert.match(client.history.at(-1).content, unsure);
    }
  }
});

test("steps that weren’t sent don’t count as repeated", async () => {
  const steps = [{ action: "click", x: 57, y: 257, effect: "none" }];
  let calls = 0,
    ran = 0;
  const client = makeClient(async () => {
    if (calls === 9)
      return Response.json({ choices: [{ message: { content: "Done." } }] });
    const reply = await toolResponse(JSON.stringify({ steps })).json();
    reply.choices[0].message.tool_calls[0].id = "call-" + calls++;
    return Response.json(reply);
  }, []);
  const done = [];
  client.done = (text) => done.push(text);
  client.bind = () => {
    const unsent = calls % 2 === 0;
    return Object.assign(async () => void (unsent || ran++), {
      unsent: () => unsent,
    });
  };
  await client.ask("Skip four songs");
  assert.equal(ran, 4);
  assert.deepEqual(done, ["Done."]);
});

test("history replays reasoning_content from thinking models between tasks", async () => {
  const sent = [],
    answers = [];
  const client = makeClient(async (_, { body }) => {
    sent.push(JSON.parse(body).messages);
    return Response.json({
      choices: [
        {
          message: {
            role: "assistant",
            content: "Opened Notepad.",
            reasoning_content: "The user wants Notepad again.",
          },
        },
      ],
    });
  }, []);
  client.done = (text) => answers.push(text);
  await client.ask("Open Notepad.");
  await client.ask("Open the second task.");
  assert.deepEqual(answers, ["Opened Notepad.", "Opened Notepad."]);
  const replayed = sent[1].find(
    (message) =>
      message.role === "assistant" && message.content === "Opened Notepad.",
  );
  assert.ok(replayed, "the first answer is remembered");
  assert.equal(replayed.reasoning_content, "The user wants Notepad again.");
});

test("a stopped request keeps a thinking model's conversation complete", async () => {
  let asked = 0,
    sent;
  const client = makeClient(async (_, { body }) => {
    sent = JSON.parse(body).messages;
    if (++asked === 2) client.interrupt();
    return Response.json({
      choices: [
        {
          message: {
            role: "assistant",
            content: "Done.",
            reasoning_content: "Thought " + asked,
          },
        },
      ],
    });
  }, []);
  client.done = client.cancel = () => {};
  for (const text of ["Open Notes.", "Close it.", "Open it again."])
    await client.ask(text);
  assert.deepEqual(
    sent
      .filter(({ role }) => role === "assistant")
      .map((message) => message.reasoning_content),
    ["Thought 1", ""],
  );
});

test("remembered history without reasoning_content keeps its exact shape", async () => {
  const sent = [];
  const client = makeClient(async (_, { body }) => {
    sent.push(JSON.parse(body).messages);
    return Response.json({
      choices: [{ message: { role: "assistant", content: "Done." } }],
    });
  }, []);
  client.done = () => {};
  await client.ask("Open Notepad.");
  await client.ask("Open the second task.");
  const remembered = sent[1].find(
    (message) => message.role === "assistant" && message.content === "Done.",
  );
  assert.ok(remembered, "the first answer is remembered");
  assert.deepEqual(remembered, { role: "assistant", content: "Done." });
});

// Replies that Opensky can’t use, each in one piece and as a stream.
const click = (x) => ({ action: "click", x, y: 250, effect: "none" });
const desktop = (id, steps, more) => ({
  id,
  type: "function",
  function: { name: "desktop", arguments: JSON.stringify({ steps }) },
  ...more,
});
const inOnePiece = (message, finish_reason = "stop") =>
  Response.json({ choices: [{ index: 0, message, finish_reason }] });
const streamed = (message, finish_reason = "stop") => {
  const tool_calls = message.tool_calls?.map(
    (call, index) => call && { ...call, index },
  );
  const delta = { ...message, tool_calls };
  return new Response(
    "data: " +
      JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) +
      "\n\n",
    { headers: { "content-type": "text/event-stream" } },
  );
};
const called = (...tool_calls) => ({ role: "assistant", tool_calls });
const broken = (args) =>
  desktop("bad", [], { function: { name: "desktop", arguments: args } });
const good = desktop("bad-1", [click(5)]);
const secret = "private words";
const slips = {
  "a cut-off answer": [{ content: secret }, "length"],
  "a cut-off plan": [called(good), "length"],
  "a busy server": [{ content: secret }, "insufficient_system_resource"],
  "a stopped server": [called(good), "aborted"],
  "a plan that finishes like an answer": [called(good), "stop"],
  "an answer that finishes like a plan": [{ content: secret }, "tool_calls"],
  "broken arguments": [called(broken('{"steps":[' + secret)), "tool_calls"],
  "arguments that are a list": [called(broken("[]")), "tool_calls"],
  "an unknown tool": [
    called({ ...good, function: { name: "shell", arguments: "{}" } }),
    "tool_calls",
  ],
  "a tool without a name": [
    called({ ...good, function: { arguments: "{}" } }),
    "tool_calls",
  ],
  "a call without an ID": [called({ ...good, id: "" }), "tool_calls"],
  "a second call with an unknown tool": [
    called(
      good,
      desktop("b", [], { function: { name: "x", arguments: "{}" } }),
    ),
    "tool_calls",
  ],
  "a second call with broken arguments": [
    called(good, broken("null")),
    "tool_calls",
  ],
  "a last step outside the screen": [
    called(desktop("bad-1", [click(5), click(1920)])),
    "tool_calls",
  ],
  "an empty answer": [{ content: "" }],
  "a blank answer": [{ content: " \n" }],
};
async function ask(replies, overrides = {}, text = "Click Save") {
  const log = { errors: [], actions: [], answers: [], sent: [], frames: 0 };
  const client = makeClient(async (_, { body }) => {
    log.sent.push(JSON.parse(body));
    const next = replies.shift();
    return typeof next === "function" ? next() : next;
  }, log.errors);
  Object.assign(client, {
    frame: async () => "screen-" + ++log.frames,
    act: async (steps) => void log.actions.push(steps),
    done: (answer) => log.answers.push(answer),
    ...overrides,
  });
  log.client = client;
  await client.ask(text);
  return log;
}
const popup = (message) =>
  trouble(message, { connection: "custom", platform: "win32", tr: (s) => s })
    .id;

for (const [way, reply] of Object.entries({ inOnePiece, streamed })) {
  for (const [name, slip] of Object.entries(slips)) {
    test(`the AI can correct ${name} once (${way})`, async () => {
      const plan = () =>
        reply(called(desktop("ok", [click(125)])), "tool_calls");
      const log = await ask([
        reply(...slip),
        plan(),
        reply({ content: "Saved" }),
      ]);
      assert.deepEqual(log.errors, []);
      assert.deepEqual(log.actions, [[click(125)]]);
      assert.deepEqual(log.answers, ["Saved"]);
      assert.equal(log.sent.length, 3);
      // The same screen, with the reason and nothing the AI said.
      const [first, second] = log.sent.map((m) => m.messages.at(-1).content);
      assert.deepEqual(second.slice(0, -1), first);
      assert.match(second.at(-1).text, /^Nothing ran in your last call\./);
      assert.doesNotMatch(JSON.stringify(log.sent), /private words|"bad/);
      assert.deepEqual(log.client.history, [
        { role: "user", content: "Click Save" },
        { role: "assistant", content: "Saved" },
      ]);

      const twice = await ask([
        reply(...slip),
        () => {
          const [message, finish] = structuredClone(slip);
          for (const call of message.tool_calls ?? [])
            if (call.id) call.id += "-again";
          return reply(message, finish);
        },
      ]);
      assert.equal(twice.sent.length, 2);
      assert.deepEqual([twice.actions, twice.answers], [[], []]);
      assert.equal(twice.errors.length, 1);
      assert.equal(popup(twice.errors[0]), "unusable");
    });
  }

  test(`an empty reply after a step is the end, but not after a slip (${way})`, async () => {
    const plan = (x) =>
      reply(called(desktop("call-" + x, [click(x)])), "tool_calls");
    const done = await ask([plan(5), reply({ content: "" })]);
    assert.deepEqual(done.errors, []);
    assert.deepEqual([done.actions, done.answers], [[[click(5)]], ["Done"]]);

    for (const before of [[], [plan(5)]]) {
      const steps = before.length;
      const log = await ask([...before, plan(1920), reply({ content: "" })]);
      assert.deepEqual([log.actions.length, log.answers], [steps, []]);
      assert.deepEqual(log.errors.map(popup), ["unusable"]);
    }
  });

  test(`a filtered reply or a used call ID is never corrected (${way})`, async () => {
    for (const bad of [
      () => reply({ content: secret }, "content_filter"),
      () => reply(called(good), "content_filter"),
      () => reply({ content: "", refusal: secret }),
      () => reply(called(desktop("call-5", [click(9)])), "length"),
      () => reply(called(desktop("call-5", [click(1920)])), "tool_calls"),
      () =>
        reply(
          called(desktop("new", [{ action: "click_control", ref: "c1" }])),
          "length",
        ),
    ]) {
      const plan = reply(called(desktop("call-5", [click(5)])), "tool_calls");
      const log = await ask([plan, bad()]);
      assert.equal(log.sent.length, 2);
      assert.deepEqual([log.actions, log.answers], [[[click(5)]], []]);
      assert.equal(log.errors.length, 1);
      assert.doesNotMatch(log.errors[0], /private/);
    }
  });
}

test("a reply without a message gets one correction", async () => {
  const log = await ask([
    Response.json({ choices: [] }),
    inOnePiece({ content: "A page" }),
  ]);
  assert.deepEqual([log.errors, log.answers], [[], ["A page"]]);
});

test("looking closely isn’t a step, so an empty reply after it is asked again", async () => {
  const image = "data:image/jpeg;base64,";
  const region = { x: 300, y: 200, w: 150, h: 100 };
  const zoom = { action: "zoom", ...region, effect: "none" };
  const log = await ask(
    [
      inOnePiece(called(desktop("look", [zoom])), "tool_calls"),
      inOnePiece({ content: "" }),
      inOnePiece({ content: "It says Save." }),
    ],
    {
      frame: async () => image + "Ymx1ZQ==",
      zoom: async () => ({
        frame: image + "cmVk",
        image: image + "Z3JlZW4=",
        region,
      }),
    },
  );
  assert.deepEqual([log.errors, log.answers], [[], ["It says Save."]]);
  assert.deepEqual(log.actions, []);
});

test("a reply about the conversation gets one correction too", async () => {
  for (const slip of [
    inOnePiece({ content: secret }, "length"),
    inOnePiece({ content: "" }),
    inOnePiece(called(good), "tool_calls"),
  ]) {
    const log = await ask([inOnePiece({ content: "Blue" })], {}, "Which one?");
    const before = structuredClone(log.client.history);
    const replies = [slip, inOnePiece({ content: "You asked which one." })];
    const sent = [];
    log.client.request = async (_, { body }) => {
      sent.push(JSON.parse(body));
      return replies.shift();
    };
    await log.client.ask("What did I just ask?");
    assert.deepEqual(log.errors, []);
    assert.equal(log.answers.at(-1), "You asked which one.");
    assert.equal(sent.length, 2);
    assert.ok(sent.every(({ tools }) => tools === undefined));
    assert.match(sent[1].messages.at(-1).content, /^What did I just ask\?\n/);
    assert.doesNotMatch(JSON.stringify(sent), /private|image_url/);
    assert.deepEqual(log.client.history, [
      ...before,
      { role: "user", content: "What did I just ask?" },
      { role: "assistant", content: "You asked which one." },
    ]);
    assert.deepEqual(log.actions, []);
  }
});

test("a click at the edge of a close-up, or without a position, gets one correction", async () => {
  const image = "data:image/jpeg;base64,";
  const region = { x: 300, y: 200, w: 150, h: 100 };
  const look = {
    frame: async () => image + "Ymx1ZQ==",
    zoom: async () => ({
      frame: image + "cmVk",
      image: image + "Z3JlZW4=",
      region,
    }),
  };
  const call = (id, step) =>
    inOnePiece(called(desktop(id, [step])), "tool_calls");
  const zoom = () =>
    call("look", { action: "zoom", ...region, effect: "none" });
  for (const bad of [click(1000), { action: "click", effect: "none" }]) {
    const log = await ask(
      [
        zoom(),
        call("a", bad),
        call("b", click(400)),
        inOnePiece({ content: "Saved" }),
      ],
      look,
    );
    assert.deepEqual([log.errors, log.answers], [[], ["Saved"]]);
    assert.deepEqual(log.actions, [[{ ...click(360), y: 225 }]]);
    const twice = await ask([zoom(), call("a", bad), call("b", bad)], look);
    assert.deepEqual([twice.actions, twice.answers], [[], []]);
    assert.deepEqual(twice.errors, ["Invalid position"]);
  }
});
