const test = require("node:test");
const assert = require("node:assert/strict");
const replied = require("../app/spoken-replies");

function setup(voices) {
  let now = 0,
    current,
    cancelled = 0;
  const engine = {
    getVoices: () => voices,
    cancel: () => cancelled++,
    speak: (request) => (current = request),
  };
  class Utterance {
    constructor(text) {
      this.text = text;
    }
  }
  return {
    speaker: replied(engine, Utterance, () => now),
    request: () => current,
    cancelled: () => cancelled,
    tick: () => (now += 201),
  };
}

test("selects a local matching voice and gates microphone until playback and echo tail end", () => {
  const { speaker, request, tick } = setup([
    { localService: false, lang: "en-IN", default: true },
    { localService: true, lang: "en-US" },
  ]);
  assert.equal(speaker.speak("**Done** https://example.com", "en-IN"), true);
  assert.equal(request().text, "Done");
  assert.equal(request().voice.lang, "en-US");
  assert.equal(speaker.blocksMic(), true);
  request().onend();
  assert.equal(speaker.blocksMic(), true);
  tick();
  assert.equal(speaker.blocksMic(), false);
});

test("does not use a remote voice or read links alone", () => {
  const { speaker } = setup([{ localService: false, lang: "en-US" }]);
  assert.equal(speaker.speak("Hello", ""), false);
  assert.equal(speaker.speak("https://example.com", ""), false);
  assert.equal(speaker.blocksMic(), false);
});

test("cancellation silences playback and stale events cannot resume microphone", () => {
  const { speaker, request, cancelled } = setup([
    { localService: true, lang: "en-US" },
  ]);
  assert.equal(speaker.speak("First"), true);
  const prior = request();
  assert.equal(speaker.speak("Second"), true);
  prior.onend();
  assert.equal(speaker.blocksMic(), true);
  speaker.stop();
  assert.equal(cancelled(), 2);
});

test("offline synthesis plays local audio and ignores a reply stopped while loading", async () => {
  let deliver;
  const played = [];
  const speaker = replied(undefined, undefined, Date.now, {
    synthesize: () => new Promise((resolve) => (deliver = resolve)),
    play: (bytes, done) => {
      played.push(bytes[0]);
      done();
    },
  });
  speaker.speak("First");
  await Promise.resolve();
  speaker.stop();
  deliver(Uint8Array.of(1));
  await new Promise(setImmediate);
  assert.deepEqual(played, []);
  speaker.speak("Second");
  await Promise.resolve();
  deliver(Uint8Array.of(2));
  await new Promise(setImmediate);
  assert.deepEqual(played, [2]);
});
