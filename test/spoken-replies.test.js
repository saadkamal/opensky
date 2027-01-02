const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { SpokenReplies } = require("../app/spoken-replies");
const { setOption } = require("../app/options");

function fixture() {
  const calls = [];
  const reader = new SpokenReplies((file, args, options) => {
    const child = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.end = (text) =>
      calls.push({ file, args, options, text, child });
    child.kill = () => (child.killed = true);
    return child;
  });
  return { reader, calls };
}

test("reading replies is a boolean choice", () => {
  assert.throws(() => setOption({}, "speakReplies", "true"));
  assert.deepEqual(setOption({}, "speakReplies", true), { speakReplies: true });
});

test("Mandarin goes only to stdin, without commands, URLs or code blocks", () => {
  const { reader, calls } = fixture();
  reader.speak(
    "**你好** $(echo hi)\nhttps://example.org\n```sh\nexit\n```",
    (failed) => assert.equal(failed, false),
  );
  const [{ file, args, options, text, child }] = calls;
  assert.equal(file, "/usr/bin/espeak-ng");
  assert.deepEqual(args, ["--stdin", "-v", "cmn", "-s", "155"]);
  assert.equal(options.shell, undefined);
  assert.equal(options.env.OPENAI_API_KEY, undefined);
  assert.equal(text, "你好 $(echo hi)");
  child.emit("close", 0);
  assert.equal(reader.active, false);
});

test("skip empty text, bound speech and stop only the current child", () => {
  const { reader, calls } = fixture();
  const results = [];
  const end = (failed) => results.push(failed);
  reader.speak("https://example.org", end);
  assert.equal(calls.length, 0);
  reader.speak("Hello".repeat(500), end);
  assert.ok(calls[0].args.includes("en"));
  assert.equal(calls[0].text.length, 2000);
  reader.speak("下一条", end);
  assert.ok(calls[0].child.killed);
  calls[0].child.emit("close", null);
  assert.ok(reader.active);
  reader.stop();
  calls[1].child.stdin.emit("error", Error("closed"));
  calls[1].child.emit("close", null);
  assert.equal(reader.active, false);
  assert.deepEqual(results, [false]);
});

test("a missing or failing player leaves listening available", () => {
  const { reader, calls } = fixture();
  const results = [];
  reader.speak("Hello", (failed) => results.push(failed));
  calls[0].child.emit("error", Error("ENOENT"));
  calls[0].child.emit("close", 1);
  assert.equal(reader.active, false);
  assert.deepEqual(results, [true]);
});
