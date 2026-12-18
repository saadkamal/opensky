const test = require("node:test");
const assert = require("node:assert/strict");
const { checkKey, Refused } = require("../app/connections");

test("checkKey rejects 400, 403, and 422 non-2xx responses with Refused", async () => {
  for (const [id, status] of [
    ["openai", 403],
    ["openai", 400],
    ["trustedrouter", 400],
    ["deepseek", 403],
    ["vercel", 403],
    ["openrouter", 422],
  ]) {
    await assert.rejects(
      () => checkKey(id, "test-key", "test-model", async () => ({ status })),
      Refused,
      `${id} status ${status} should reject with Refused`,
    );
  }
});

test("checkKey accepts 2xx responses", async () => {
  await checkKey("openai", "test-key", "test-model", async () => ({ status: 200 }));
});
