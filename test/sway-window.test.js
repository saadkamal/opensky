const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { stickOnShow } = require("../app/sway-window");

function fakeWindow(handle) {
  const win = new EventEmitter();
  win.isDestroyed = () => false;
  win.getNativeWindowHandle = () => handle;
  return win;
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("stickOnShow retries until Sway maps the window and repeats after show", async () => {
  const handle = Buffer.from([3, 0, 64, 0]);
  const win = fakeWindow(handle);
  const calls = [];
  const waits = [];
  let ready = false;
  const stop = stickOnShow(
    win,
    async (value) => {
      calls.push(value);
      return ready;
    },
    {
      attempts: 3,
      interval: 25,
      wait: async (ms) => {
        waits.push(ms);
        ready = true;
      },
    },
  );
  win.emit("show");
  await flush();
  assert.equal(calls.length, 2);
  assert.deepEqual(waits, [25]);

  ready = false;
  win.emit("show");
  await flush();
  assert.equal(calls.length, 4);
  assert.deepEqual(waits, [25, 25]);
  assert.ok(calls.every((value) => value === handle));

  stop();
  win.emit("show");
  await flush();
  assert.equal(calls.length, 4);
});

test("stickOnShow stops retrying on hide, destroy, or retry exhaustion", async () => {
  const win = fakeWindow(Buffer.from([1, 2, 3, 4]));
  const pending = [];
  let calls = 0;
  const stop = stickOnShow(
    win,
    async () => {
      calls++;
      return false;
    },
    {
      attempts: 5,
      interval: 10,
      wait: () =>
        new Promise((resolve) => {
          pending.push(resolve);
        }),
    },
  );
  win.emit("show");
  await flush();
  assert.equal(calls, 1);
  assert.equal(pending.length, 1);
  win.emit("hide");
  pending.shift()();
  await flush();
  assert.equal(calls, 1);

  win.emit("show");
  await flush();
  assert.equal(calls, 2);
  win.emit("closed");
  pending.shift()();
  await flush();
  assert.equal(calls, 2);
  stop();

  let exhausted = 0;
  let waits = 0;
  const other = fakeWindow(Buffer.from([1, 2, 3, 4]));
  const stopOther = stickOnShow(
    other,
    async () => {
      exhausted++;
      throw Error("not mapped yet");
    },
    {
      attempts: 3,
      interval: 5,
      wait: async () => {
        waits++;
      },
    },
  );
  other.emit("show");
  await flush();
  assert.equal(exhausted, 3);
  assert.equal(waits, 2);
  stopOther();
});
