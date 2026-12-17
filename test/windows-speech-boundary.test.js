const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { Speech } = require("../app/speech");

function block(rate, loud = false) {
  return Buffer.alloc(rate / 25, loud ? 20 : 0);
}

function fixture(platform) {
  const submitted = [];
  const requests = [];
  const speech = new Speech(
    () => {},
    (audio, pending) => submitted.push({ audio, pending }),
    undefined,
    24000,
    platform,
  );
  speech.useLocalTranscription(
    async (_audio, signal) => {
      requests.push(signal);
      return "Scroll down";
    },
    () => {},
  );
  for (let i = 0; i < 4; i++) speech.push(block(24000, true));
  return { speech, submitted, requests };
}

test("Windows local speech waits 600 ms before submitting a sentence", async () => {
  const { speech, submitted, requests } = fixture("win32");
  assert.equal(speech.pauseBlocks, 30);
  for (let i = 0; i < 22; i++) speech.push(block(24000));
  assert.equal(requests.length, 0);
  speech.push(block(24000));
  await tick();
  assert.equal(requests.length, 1);
  for (let i = 0; i < 6; i++) speech.push(block(24000));
  assert.equal(submitted.length, 0);
  speech.push(block(24000));
  assert.equal(submitted.length, 1);
  assert.ok(submitted[0].pending);
  assert.equal(submitted[0].pending.controller.signal.aborted, false);
});

test(
  "Windows speech that resumes during the longer pause is not submitted early",
  async () => {
  const { speech, submitted, requests } = fixture("win32");
  for (let i = 0; i < 23; i++) speech.push(block(24000));
  await tick();
  assert.equal(requests.length, 1);
  speech.push(block(24000, true));
  assert.equal(requests[0].aborted, true);
  for (let i = 0; i < 29; i++) speech.push(block(24000));
  assert.equal(submitted.length, 0);
  speech.push(block(24000));
  assert.equal(submitted.length, 1);
  },
);

test("other platforms retain the 260 ms local speech boundary", () => {
  const { speech } = fixture("darwin");
  assert.equal(speech.pauseBlocks, 13);
});
