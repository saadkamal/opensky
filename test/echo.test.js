const test = require("node:test");
const assert = require("node:assert/strict");
const echo = require("../app/echo");

const reply = "Your Downloads folder is open. Say scroll down to see more.";

test("the reply heard back is dropped, and other words interrupt", () => {
  let stopped = 0;
  echo.onInterrupt(() => stopped++);
  echo.reading(reply);
  for (const heard of [
    "your downloads folder is open",
    "Scroll down.",
    "Your download folder is open",
  ])
    assert.equal(echo.hear(heard, 1000), "", heard);
  assert.equal(stopped, 0);
  assert.equal(echo.hear("open Chrome instead", 1000), "open Chrome instead");
  assert.equal(echo.hear("stop", 1000), "stop");
  assert.equal(stopped, 2);
});

test("a little after the voice ends, everything counts again", () => {
  echo.onInterrupt(() => {});
  echo.reading(reply);
  echo.finished(10000);
  assert.equal(echo.hear("scroll down", 12000), "");
  assert.equal(echo.hear("scroll down", 16000), "scroll down");
  assert.equal(echo.active(16000), false);
});
