const MAX_ITEMS = 20;
const MAX_TEXT = 300;
const MAX_TOTAL = 3000;

function exactKeys(value, keys) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function normalizeMemories(raw) {
  if (raw === undefined) return { enabled: true, items: [] };
  if (
    !exactKeys(raw, ["enabled", "items"]) ||
    typeof raw.enabled !== "boolean" ||
    !Array.isArray(raw.items) ||
    raw.items.length > MAX_ITEMS
  ) {
    throw new Error("Invalid memories");
  }
  const ids = new Set();
  const texts = new Set();
  let total = 0;
  const items = Array.from(raw.items, (item) => {
    if (
      !exactKeys(item, ["id", "text"]) ||
      typeof item.id !== "string" ||
      !item.id.trim() ||
      item.id !== item.id.trim() ||
      typeof item.text !== "string" ||
      !item.text.trim() ||
      item.text !== item.text.trim() ||
      item.text.length > MAX_TEXT ||
      ids.has(item.id) ||
      texts.has(item.text)
    ) {
      throw new Error("Invalid memory");
    }
    ids.add(item.id);
    texts.add(item.text);
    total += item.text.length;
    return { id: item.id, text: item.text };
  });
  if (total > MAX_TOTAL) throw new Error("Memory limit exceeded");
  return { enabled: raw.enabled, items };
}

function applyChange(state, change, newId) {
  const next = normalizeMemories(state);
  if (!change || typeof change !== "object") throw new Error("Invalid change");
  if (change.op === "create" && exactKeys(change, ["op", "text"])) {
    if (typeof change.text !== "string") throw new Error("Invalid text");
    next.items.push({ id: newId, text: change.text.trim() });
  } else if (
    change.op === "update" &&
    exactKeys(change, ["op", "id", "text"])
  ) {
    const item = next.items.find((entry) => entry.id === change.id);
    if (!item || typeof change.text !== "string")
      throw new Error("Invalid update");
    item.text = change.text.trim();
  } else if (change.op === "delete" && exactKeys(change, ["op", "id"])) {
    const index = next.items.findIndex((entry) => entry.id === change.id);
    if (index < 0) throw new Error("Invalid deletion");
    next.items.splice(index, 1);
  } else if (
    change.op === "toggle" &&
    exactKeys(change, ["op", "enabled"]) &&
    typeof change.enabled === "boolean"
  ) {
    next.enabled = change.enabled;
  } else {
    throw new Error("Invalid change");
  }
  return normalizeMemories(next);
}

function memoryContext(state) {
  const memories = normalizeMemories(state);
  if (!memories.enabled || memories.items.length === 0) return "";
  return JSON.stringify(memories.items);
}

function createMemoryStore({ initialState, write }) {
  if (
    typeof write !== "function" ||
    write.constructor.name === "AsyncFunction"
  ) {
    throw new Error("A synchronous write callback is required");
  }
  let state = normalizeMemories(initialState);
  let version = 0;
  let queue = Promise.resolve();
  function snapshot() {
    return { state: normalizeMemories(state), version };
  }
  function change(change, newId, expectedVersion, isCurrent) {
    const operation = queue.then(() => {
      if (version !== expectedVersion)
        throw new Error("Memory version conflict");
      const next = applyChange(state, change, newId);
      if (typeof isCurrent !== "function" || !isCurrent())
        throw new Error("Memory change cancelled");
      const result = write(normalizeMemories(next));
      if (result && typeof result.then === "function")
        throw new Error("Write must be synchronous");
      state = next;
      version += 1;
      return snapshot();
    });
    queue = operation.catch(() => {});
    return operation;
  }
  return { snapshot, change };
}

module.exports = {
  normalizeMemories,
  applyChange,
  memoryContext,
  createMemoryStore,
};
