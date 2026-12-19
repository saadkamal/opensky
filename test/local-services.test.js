const test = require("node:test");
const assert = require("node:assert/strict");
const { getEventListeners } = require("node:events");
const {
  studioModel,
  verifyOllama,
  discover,
  transcribe,
} = require("../app/local-services");

const ok = (data) => ({ ok: true, json: async () => data });
const wav = "data:audio/wav;base64,UklGRg==";

test("studioModel and verifyOllama reject JSON null and non-array metadata cleanly", async () => {
  await assert.rejects(
    studioModel(async () => ok(null)),
    /MonstarX Studio/,
  );
  await assert.rejects(
    studioModel(async () => ok({ data: "bad" })),
    /MonstarX Studio/,
  );
  await assert.rejects(
    verifyOllama("qwen3-vl:2b", async () => ok(null)),
    /vision support/,
  );
  await assert.rejects(
    verifyOllama("qwen3-vl:2b", async () => ok({ capabilities: "vision" })),
    /vision support/,
  );
});

test("discover skips null or malformed Ollama model entries instead of failing discovery", async () => {
  const result = await discover(
    "ollama",
    async () =>
      ok({
        models: [
          null,
          { name: 123 },
          { name: "qwen3-vl:2b-instruct" },
          { name: "remote-tag", remote_host: "https://example.com" },
        ],
      }),
    false,
  );
  assert.equal(result.error, "");
  assert.deepEqual(result.models, ["qwen3-vl:2b-instruct"]);

  const nonArray = await discover(
    "ollama",
    async () => ok({ models: "bad" }),
    false,
  );
  assert.deepEqual(nonArray.models, []);
  assert.match(nonArray.error, /Install a local vision model/);
});

test("transcribe reports clean errors on JSON null and non-JSON 200 responses", async () => {
  await assert.rejects(
    transcribe(wav, async () => ok(null), new AbortController().signal, "en"),
    /Missing local transcript/,
  );
  await assert.rejects(
    transcribe(
      wav,
      async () => ({
        ok: true,
        json: async () => {
          throw new SyntaxError("Unexpected token <");
        },
      }),
      new AbortController().signal,
      "en",
    ),
    /Local speech recognition failed/,
  );
});

test("transcribe explains a Whisper timeout instead of the abort message", async () => {
  const timedOut = async () => {
    throw new DOMException(
      "The operation was aborted due to timeout",
      "TimeoutError",
    );
  };
  await assert.rejects(
    transcribe(wav, timedOut, new AbortController().signal, "en"),
    /Local Whisper took more than 30 seconds/,
  );
});

test("Whisper can time out while reading the response body", async () => {
  const request = async () => ({
    ok: true,
    async json() {
      throw new DOMException("deadline", "TimeoutError");
    },
  });
  await assert.rejects(
    transcribe(wav, request, new AbortController().signal, "en"),
    /Local Whisper took more than 30 seconds/,
  );
});

test("transcribe keeps the original error when the caller cancelled", async () => {
  const controller = new AbortController();
  controller.abort();
  const timedOut = new DOMException(
    "The operation was aborted due to timeout",
    "TimeoutError",
  );
  await assert.rejects(
    transcribe(
      wav,
      async () => {
        throw timedOut;
      },
      controller.signal,
      "en",
    ),
    (error) => error === timedOut,
  );
});

test("transcribe removes its caller abort listener after success and failure", async () => {
  const controller = new AbortController();
  const { signal } = controller;
  const unrelated = () => {};
  signal.addEventListener("abort", unrelated);
  for (let i = 0; i < 12; i++)
    assert.equal(
      await transcribe(
        wav,
        async () => ok({ text: "Scroll down." }),
        signal,
        "en",
      ),
      "Scroll down",
    );
  assert.deepEqual(getEventListeners(signal, "abort"), [unrelated]);

  await assert.rejects(
    transcribe(wav, async () => ok(null), signal, "en"),
    /Missing local transcript/,
  );
  assert.deepEqual(getEventListeners(signal, "abort"), [unrelated]);
  await assert.rejects(
    transcribe(
      wav,
      async () => {
        throw Error("fetch failed");
      },
      signal,
      "en",
    ),
    /Local Whisper disconnected/,
  );
  assert.deepEqual(getEventListeners(signal, "abort"), [unrelated]);
});

test("transcribe still aborts a pending response body with the caller's reason", async () => {
  const controller = new AbortController();
  const reading = Promise.withResolvers();
  const result = transcribe(
    wav,
    async (_url, { signal }) => ({
      ok: true,
      json: () =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
          reading.resolve(signal);
        }),
    }),
    controller.signal,
    "en",
  );
  const requestSignal = await reading.promise;
  assert.equal(requestSignal.aborted, false);
  const reason = new Error("Stop");
  controller.abort(reason);
  await assert.rejects(result, (error) => error === reason);
  assert.equal(requestSignal.reason, reason);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("a Whisper deadline releases the caller abort listener", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new AbortController();
  const result = transcribe(
    wav,
    (_url, { signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
    controller.signal,
    "en",
  );
  t.mock.timers.tick(30000);
  await assert.rejects(result, /Local Whisper took more than 30 seconds/);
  assert.equal(controller.signal.aborted, false);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});
