const test = require("node:test");
const assert = require("node:assert/strict");
const { speech, voices, spoken } = require("../app/elevenlabs");

const key = "sk_sample_key_000000";
const reply = (body, status = 200) => ({
  ok: status === 200,
  status,
  json: async () => body,
  arrayBuffer: async () => Buffer.from("mp3"),
});

test("only the words of a reply are sent, to the chosen voice", async () => {
  let sent;
  const audio = await speech("**Done.** See [the page](https://x.test).", {
    key,
    voice: "voiceSample01",
    request: async (url, options) => ((sent = { url, options }), reply()),
  });
  assert.equal(String(audio), "mp3");
  assert.match(
    sent.url,
    /^https:\/\/api\.elevenlabs\.io\/v1\/text-to-speech\/voiceSample01\?/,
  );
  assert.equal(sent.options.headers["xi-api-key"], key);
  assert.equal(JSON.parse(sent.options.body).text, "Done. See the page.");
});

test("nothing is sent without words or a real voice", async () => {
  const request = () => assert.fail("sent");
  assert.equal(
    await speech("**", { key, voice: "voiceSample01", request }),
    undefined,
  );
  assert.equal(
    await speech("Hi", { key, voice: "../../x", request }),
    undefined,
  );
  assert.equal(spoken("a".repeat(5000)).length, 2000);
});

test("a refused key is named, and voices are listed", async () => {
  await assert.rejects(
    voices(key, async () => reply({}, 401)),
    /didn’t accept/,
  );
  assert.deepEqual(
    await voices(key, async () =>
      reply({
        voices: [
          { voice_id: "voiceSample01", name: "Sample" },
          { voice_id: "!" },
        ],
      }),
    ),
    [{ id: "voiceSample01", name: "Sample" }],
  );
});
