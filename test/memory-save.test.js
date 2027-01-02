const test = require("node:test");
const assert = require("node:assert/strict");
const { createMemoryStore } = require("../app/memories");

test("failed write retains the prior state and permits a later save", async () => {
  let disk = { enabled: true, items: [] };
  let fail = true;
  const store = createMemoryStore({
    initialState: disk,
    write(next) {
      if (fail) throw new Error("disk");
      disk = next;
    },
  });
  await assert.rejects(
    store.change({ op: "create", text: "One" }, "a", 0, () => true),
    /disk/,
  );
  assert.deepEqual(store.snapshot(), {
    state: { enabled: true, items: [] },
    version: 0,
  });
  assert.deepEqual(disk, { enabled: true, items: [] });
  fail = false;
  await store.change({ op: "create", text: "Two" }, "b", 0, () => true);
  assert.deepEqual(disk, { enabled: true, items: [{ id: "b", text: "Two" }] });
});

test("queued concurrent changes reject stale version before writing", async () => {
  let disk = { enabled: true, items: [] };
  const store = createMemoryStore({
    initialState: disk,
    write(next) {
      disk = next;
    },
  });
  const first = store.change({ op: "create", text: "One" }, "a", 0, () => true);
  const second = store.change(
    { op: "create", text: "Two" },
    "b",
    0,
    () => true,
  );
  await first;
  await assert.rejects(second, /version/i);
  assert.deepEqual(disk.items, [{ id: "a", text: "One" }]);
  assert.equal(store.snapshot().version, 1);
});

test("cancelled save does not write and snapshot cannot mutate store", async () => {
  let disk = { enabled: true, items: [] };
  const store = createMemoryStore({
    initialState: disk,
    write(next) {
      disk = next;
    },
  });
  await assert.rejects(
    store.change({ op: "create", text: "One" }, "a", 0, () => false),
  );
  store.snapshot().state.items.push({ id: "fake", text: "fake" });
  assert.deepEqual(store.snapshot().state.items, []);
  assert.deepEqual(disk.items, []);
});
