const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createMemoryStore } = require("../app/memories");
const { memoryProposals } = require("../app/memory-proposal");
const add = {
  op: "create",
  text: "Open the YouTube homepage unless a video is specified.",
};
function fixture() {
  const writes = [];
  const store = createMemoryStore({ write: (next) => writes.push(next) });
  let answer;
  const reviews = memoryProposals(
    store,
    () => new Promise((resolve) => (answer = resolve)),
  );
  return { reviews, writes, store, answer: (value) => answer(value) };
}
test("a spoken proposal alone cannot commit, and concurrent proposals fail closed", async () => {
  const f = fixture();
  const first = f.reviews.ask(add);
  assert.equal(f.reviews.pending(), true);
  await assert.rejects(f.reviews.ask(add));
  assert.deepEqual(f.writes, []);
  f.answer(null);
  assert.equal(await first, false);
  assert.deepEqual(f.writes, []);
});
test("only the reviewed edit is written once", async () => {
  const f = fixture();
  const first = f.reviews.ask(add);
  f.answer({ text: "Use the homepage." });
  f.answer({ text: "Other" });
  assert.equal(await first, true);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].items[0].text, "Use the homepage.");
});
test("Stop and obsolete sessions discard even a queued confirmation", async () => {
  for (const stop of [true, false]) {
    const f = fixture();
    let current = true;
    const first = f.reviews.ask(add, () => current);
    f.answer({ text: add.text });
    if (stop) f.reviews.cancel();
    else current = false;
    await first.catch(() => {});
    assert.deepEqual(f.writes, []);
  }
});
test("a model cannot toggle memory, invent an id or mix extra fields", async () => {
  const f = fixture();
  for (const change of [
    { op: "toggle", enabled: false },
    { op: "delete", id: "fake" },
    { ...add, steps: [] },
  ]) {
    await assert.rejects(f.reviews.ask(change));
  }
  assert.equal(f.reviews.pending(), false);
});
test("a pending delete cannot be redirected to another saved memory", async () => {
  let target;
  const store = createMemoryStore({
    initialState: {
      enabled: true,
      items: [
        { id: "a", text: "First" },
        { id: "b", text: "Second" },
      ],
    },
    write: () => {},
  });
  const reviews = memoryProposals(
    store,
    () => new Promise((resolve) => (target = resolve)),
  );
  const change = { op: "delete", id: "a" };
  const pending = reviews.ask(change);
  change.id = "b";
  target({});
  await pending;
  assert.equal(store.snapshot().state.items[0].id, "b");
});
test("sparse memory lists are rejected before JSON can turn holes into nulls", () => {
  assert.throws(() =>
    createMemoryStore({
      initialState: { enabled: true, items: Array(1) },
      write: () => {},
    }),
  );
});
test("the panel ignores another window and subframes and removes its listener", async () => {
  const { EventEmitter } = require("node:events");
  const { reviewMemory } = require("../app/memory-review");
  const ipcMain = new EventEmitter();
  let panel;
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      panel = this;
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        send() {},
        setWindowOpenHandler() {},
      });
    }
    async loadFile() {}
    show() {}
    isDestroyed() {
      return false;
    }
    destroy() {
      this.emit("closed");
    }
  }
  const result = reviewMemory(
    { ipcMain, BrowserWindow },
    {},
    new AbortController().signal,
  );
  await new Promise((resolve) => setImmediate(resolve));
  const sender = panel.webContents;
  ipcMain.emit(
    "memoryDecision",
    { sender: {}, senderFrame: sender.mainFrame },
    { text: "Wrong" },
  );
  ipcMain.emit(
    "memoryDecision",
    { sender, senderFrame: {} },
    { text: "Wrong" },
  );
  ipcMain.emit(
    "memoryDecision",
    { sender, senderFrame: sender.mainFrame },
    { text: "Right" },
  );
  assert.deepEqual(await result, { text: "Right" });
  assert.equal(ipcMain.listenerCount("memoryDecision"), 0);
});
test("invalid edits and failed writes retain the exact draft for a fresh review", async () => {
  let attempts = 0;
  const store = createMemoryStore({
    write() {
      if (++attempts === 1) throw Error("disk");
    },
  });
  const drafts = [];
  const reviews = memoryProposals(store, async ({ change, failed }) => {
    drafts.push([change.text, failed]);
    if (drafts.length === 1) return { text: "x".repeat(301) };
    if (drafts.length === 2) return { text: "Revised" };
    return null;
  });
  assert.equal(await reviews.ask(add), false);
  assert.deepEqual(drafts, [
    [add.text, false],
    ["x".repeat(301), true],
    ["Revised", true],
  ]);
  assert.equal(attempts, 1);
  assert.equal(store.snapshot().state.items.length, 0);
});
