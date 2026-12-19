const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("connect handler guards against stale checkKey completions with connectSeq", () => {
  const src = fs.readFileSync(
    path.join(__dirname, "..", "app", "main.js"),
    "utf8",
  );
  assert.match(src, /let connectSeq = 0;/);
  assert.match(src, /const seq = \+\+connectSeq;/);
  assert.match(src, /if \(seq !== connectSeq\) return settings\(\);/);
});
