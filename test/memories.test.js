const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeMemories,
  applyChange,
  memoryContext,
} = require("../app/memories");

test("old profile defaults to enabled and empty, and saved state survives normalization", () => {
  assert.deepEqual(normalizeMemories(undefined), { enabled: true, items: [] });
  const saved = { enabled: false, items: [{ id: "a", text: "One" }] };
  assert.deepEqual(normalizeMemories(JSON.parse(JSON.stringify(saved))), saved);
});

test("create, edit and delete preserve input and reject malformed changes", () => {
  const initial = { enabled: true, items: [] };
  const created = applyChange(initial, { op: "create", text: "  One  " }, "a");
  assert.deepEqual(initial, { enabled: true, items: [] });
  assert.deepEqual(created, {
    enabled: true,
    items: [{ id: "a", text: "One" }],
  });
  const edited = applyChange(created, { op: "update", id: "a", text: "Two" });
  assert.deepEqual(created.items, [{ id: "a", text: "One" }]);
  assert.deepEqual(applyChange(edited, { op: "delete", id: "a" }).items, []);
  assert.throws(() =>
    applyChange(created, { op: "update", id: "missing", text: "x" }),
  );
  assert.throws(() => applyChange(created, { op: "create", text: "One" }, "b"));
  assert.throws(() =>
    applyChange(created, { op: "delete", id: "a", extra: true }),
  );
  assert.throws(() =>
    normalizeMemories({
      enabled: true,
      items: [{ id: "a", text: "x", extra: 1 }],
    }),
  );
});

test("limits accept exact boundaries and reject excess without truncation", () => {
  let state = normalizeMemories();
  for (let i = 0; i < 10; i++)
    state = applyChange(
      state,
      { op: "create", text: String(i) + "x".repeat(299) },
      String(i),
    );
  assert.equal(
    state.items.reduce((n, item) => n + item.text.length, 0),
    3000,
  );
  assert.throws(() => applyChange(state, { op: "create", text: "x" }, "extra"));
  assert.throws(() =>
    applyChange(
      normalizeMemories(),
      { op: "create", text: "x".repeat(301) },
      "x",
    ),
  );
  let count = normalizeMemories();
  for (let i = 0; i < 20; i++)
    count = applyChange(count, { op: "create", text: String(i) }, String(i));
  assert.throws(() =>
    applyChange(count, { op: "create", text: "last" }, "last"),
  );
});

test("context includes IDs and full text only while enabled", () => {
  const state = {
    enabled: true,
    items: [{ id: "a", text: "Use a.example except for specific requests." }],
  };
  const context = memoryContext(state);
  assert.match(context, /a/);
  assert.match(context, /Use a\.example except for specific requests\./);
  assert.deepEqual(JSON.parse(context), state.items);
  assert.equal(memoryContext({ ...state, enabled: false }), "");
});

test("toggle preserves items and changes whether context is shared", () => {
  const state = { enabled: true, items: [{ id: "a", text: "One" }] };
  const disabled = applyChange(state, { op: "toggle", enabled: false });
  assert.equal(memoryContext(disabled), "");
  assert.deepEqual(
    applyChange(disabled, { op: "toggle", enabled: true }),
    state,
  );
});
