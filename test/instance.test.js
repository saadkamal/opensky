const test = require("node:test");
const assert = require("node:assert/strict");
const { secondInstanceAction } = require("../app/instance");

test("second launches stop, toggle, show and respect the running mode", () => {
  const same = { waylandOnly: false };
  assert.equal(
    secondInstanceAction(["opensky", "--stop", "--toggle"], same, false),
    "stop",
  );
  assert.equal(
    secondInstanceAction(["opensky", "--toggle"], same, false),
    "toggle",
  );
  assert.equal(secondInstanceAction(["opensky"], same, false), "show");
  assert.equal(secondInstanceAction(["opensky", "--login"], same, false), null);
  assert.equal(
    secondInstanceAction(["opensky", "--toggle"], { waylandOnly: true }, false),
    null,
  );
  assert.equal(
    secondInstanceAction(["opensky", "--toggle"], undefined, false),
    "toggle",
  );
});
