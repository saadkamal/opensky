const test = require("node:test");
const assert = require("node:assert/strict");
const { defaults, saveConfig } = require("../app/providers");

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
};

test("switching AI with autoListen: undefined clears autoListen instead of inheriting", () => {
  const first = saveConfig(
    {},
    {
      provider: "openai",
      model: defaults.openai,
      key: "sk-test-openai",
      preferences: "",
      autoListen: true,
    },
    storage,
    {},
  );
  assert.equal(first.autoListen, true);

  const switched = saveConfig(
    first,
    {
      provider: "gemini",
      model: defaults.gemini,
      key: "AIzaSyTestGeminiKey1234567890",
      preferences: "",
      autoListen: undefined,
    },
    storage,
    {},
  );
  assert.equal(switched.autoListen, false);
});

test("omitting autoListen preserves existing autoListen", () => {
  const first = saveConfig(
    {},
    {
      provider: "openai",
      model: defaults.openai,
      key: "sk-test-openai",
      preferences: "",
      autoListen: true,
    },
    storage,
    {},
  );
  const updated = saveConfig(
    first,
    {
      provider: "openai",
      model: defaults.openai,
      preferences: "be concise",
    },
    storage,
    {},
  );
  assert.equal(updated.autoListen, true);
});
