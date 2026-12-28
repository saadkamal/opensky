const test = require("node:test");
const assert = require("node:assert/strict");
const { Wake, woke, validPhrase, defaultPhrase } = require("../app/wake");
const { setOption } = require("../app/options");

const block = (level) => {
  const data = Buffer.alloc(640);
  for (let i = 0; i < data.length; i += 2) data.writeInt16LE(level, i);
  return data;
};
const feed = (wake, level, count) => {
  for (let i = 0; i < count; i++) wake.audio(block(level));
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("the phrase has to come first, with or without Hey", () => {
  for (const text of [
    "Opensky",
    "Hey Opensky.",
    "Hey, Open Sky!",
    "open sky, scroll down",
    "Openski",
  ])
    assert.ok(woke(text, defaultPhrase), text);
  for (const text of [
    "",
    "open the window",
    "I like Opensky",
    "Hey there",
    "the sky is open",
  ])
    assert.ok(!woke(text, defaultPhrase), text);
});

test("a changed phrase replaces the default, and a short one must be exact", () => {
  assert.ok(woke("Computer, wake up", "computer"));
  assert.ok(!woke("Opensky", "computer"));
  assert.ok(woke("Hey Max", "max"));
  assert.ok(!woke("mat", "max"));
});

test("only a phrase that can be heard is saved", () => {
  for (const phrase of ["Opensky", "Hey Jarvis", "컴퓨터야"])
    assert.ok(validPhrase(phrase), phrase);
  for (const phrase of ["", "a", " padded ", "x".repeat(41), "<b>hi</b>", 7])
    assert.ok(!validPhrase(phrase), String(phrase));
  assert.equal(
    setOption({}, "wakePhrase", "Hey Jarvis").wakePhrase,
    "Hey Jarvis",
  );
  assert.throws(() => setOption({}, "wakePhrase", "a"));
  assert.throws(() => setOption({}, "wakeWord", "yes"));
});

test("speech is read once, and only the phrase wakes", async () => {
  const clips = [];
  let answer = "what time is it",
    woken = 0;
  const wake = new Wake({
    phrase: defaultPhrase,
    transcribe: async (audio) => (clips.push(audio), answer),
    heard: () => woken++,
  });
  feed(wake, 0, 100);
  feed(wake, 20, 100);
  assert.equal(clips.length, 0, "a quiet room is never read");
  feed(wake, 4000, 30);
  feed(wake, 0, 40);
  await settle();
  assert.equal(clips.length, 1);
  assert.equal(woken, 0);
  answer = "Hey Opensky";
  feed(wake, 4000, 30);
  feed(wake, 0, 40);
  await settle();
  assert.equal(woken, 1);
  feed(wake, 4000, 30);
  feed(wake, 0, 40);
  await settle();
  assert.equal(clips.length, 2, "nothing is read after waking");
});

test("a long noise is read once and a closed detector never wakes", async () => {
  let reads = 0,
    woken = 0,
    finish;
  const wake = new Wake({
    phrase: defaultPhrase,
    transcribe: () => (reads++, new Promise((resolve) => (finish = resolve))),
    heard: () => woken++,
  });
  feed(wake, 4000, 600);
  assert.equal(reads, 1);
  wake.close();
  finish("Opensky");
  await settle();
  assert.equal(woken, 0);
});
