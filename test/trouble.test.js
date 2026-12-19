const test = require("node:test");
const assert = require("node:assert/strict");
const { trouble, kind } = require("../app/trouble");

const tr = (text, values = {}) =>
  text.replace(/\{(\w+)\}/g, (_, name) => values[name]);

test("on-device connection errors classify as onDevice instead of offline", () => {
  for (const message of [
    "fetch failed",
    "connect ECONNREFUSED 127.0.0.1:11435",
    "The local server disconnected.",
    "The request timed out.",
    "connection failed",
  ]) {
    assert.equal(kind(message, "here"), "onDevice", message);
    const page = trouble(message, {
      connection: "here",
      platform: "darwin",
      tr,
    });
    assert.equal(page.id, "onDevice", message);
    assert.equal(page.title, "The model on this Mac stopped");
    assert.doesNotMatch(page.text, /internet/i);
    assert.equal(page.left.act, "setup:ai");
    assert.equal(page.right.act, "retry");
  }
});

test("on-device download errors still classify as missing even with network wording", () => {
  for (const message of [
    "The local model is still downloading.",
    "Download lost the connection.",
    "Download timed out.",
  ]) {
    assert.equal(kind(message, "here"), "missing", message);
  }
});

test("other connections keep server and offline classifications", () => {
  for (const connection of ["custom", "ollama", "studio", "minicpm"])
    assert.equal(kind("fetch failed", connection), "server", connection);
  for (const connection of ["openai", "openrouter", "gemini", "chatgpt"])
    assert.equal(kind("fetch failed", connection), "offline", connection);
});
