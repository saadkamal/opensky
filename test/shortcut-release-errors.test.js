const { test } = require("node:test");
const assert = require("node:assert/strict");

// Load the Windows driver against fake key delivery. Each test file runs in
// its own process, so the platform override stays here.
Object.defineProperty(process, "platform", { value: "win32" });
const attempts = [];
const koffi = require.resolve("koffi");
require.cache[koffi] = {
  id: koffi,
  filename: koffi,
  loaded: true,
  exports: { load: () => ({ func: () => () => 1 }) },
};
const driver = require("../app/native");
driver.key = (code, down) => {
  attempts.push([code, down]);
  if (code === 65 && !down) throw Error("Simulated key-up failure");
};

test("a failed key-up does not skip the remaining modifier releases", () => {
  assert.throws(() => driver.press("ctrl+shift+a"), /Simulated key-up failure/);
  assert.deepEqual(attempts, [
    [17, true],
    [16, true],
    [65, true],
    [65, false],
    [16, false],
    [17, false],
  ]);
});

test("a failed key-down is reported and its key is never released", () => {
  attempts.splice(0);
  const realKey = driver.key;
  driver.key = (code, down) => {
    if (down) throw Error("Simulated key-down failure");
    attempts.push([code, down]);
  };
  try {
    assert.throws(
      () => driver.press("ctrl+shift+a"),
      /Simulated key-down failure/,
    );
    assert.deepEqual(attempts, []);
  } finally {
    driver.key = realKey;
  }
});

test("a failing release during cleanup still reports the press error", () => {
  attempts.splice(0);
  const realKey = driver.key;
  driver.key = (code, down) => {
    attempts.push([code, down]);
    if (!down) throw Error("Simulated release failure");
  };
  try {
    assert.throws(
      () => driver.press("ctrl+shift+a"),
      /Simulated release failure/,
    );
    assert.deepEqual(attempts, [
      [17, true],
      [16, true],
      [65, true],
      [65, false],
      [16, false],
      [17, false],
    ]);
  } finally {
    driver.key = realKey;
  }
});
