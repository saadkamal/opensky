const { randomUUID } = require("node:crypto");
const { applyChange } = require("./memories");

// Only the independent review window can resolve a proposal. The caller
// supplies a session check, never a decision or a replacement target.
function memoryProposals(store, review) {
  let pending;
  function cancel() {
    const previous = pending;
    pending = undefined;
    previous?.abort();
  }
  async function ask(change, current = () => true, local = false) {
    const { state, version } = store.snapshot();
    if (
      pending ||
      !current() ||
      (!local && (!state.enabled || change?.op === "toggle"))
    )
      throw Error("Unavailable");
    change = Object.freeze({ ...change });
    const id = randomUUID();
    applyChange(state, change, id);
    const previous = state.items.find((item) => item.id === change.id)?.text;
    const token = (pending = new AbortController());
    const valid = () => pending === token && current();
    try {
      let failed = false,
        invalid = false;
      while (valid()) {
        const answer = await review(
          { change, previous, failed, invalid },
          token.signal,
        );
        if (!answer || !valid()) return false;
        if (Object.hasOwn(change, "text")) {
          if (typeof answer.text !== "string") return false;
          change = Object.freeze({ ...change, text: answer.text });
        }
        try {
          await store.change(change, id, version, valid);
          return true;
        } catch (error) {
          // A fresh human decision is required for every attempt.
          if (!valid() || store.snapshot().version !== version) throw error;
          failed = true;
          invalid = false;
          try {
            applyChange(state, change, id);
          } catch {
            invalid = true;
          }
        }
      }
      return false;
    } finally {
      if (pending === token) cancel();
    }
  }
  return { ask, cancel, pending: () => !!pending };
}
module.exports = { memoryProposals };
