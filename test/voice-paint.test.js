const test = require("node:test");
const assert = require("node:assert/strict");
const { Guard } = require("../app/controls/guard");

const click = { action: "click", x: 500, y: 500 };
function example({
  change,
  enabled = true,
  match = true,
  stable = true,
  answer = true,
  known = true,
} = {}) {
  let win = 1,
    clicks = 0,
    strokes = 0;
  const events = [];
  const guard = new Guard({
    access: {
      close() {},
      run: async (method) => {
        if (method === "snapshot")
          return {
            window: "editor",
            controls: known
              ? [
                  {
                    id: "btn",
                    role: "button",
                    name: "OK",
                    x: 450,
                    y: 480,
                    width: 100,
                    height: 40,
                  },
                ]
              : [],
          };
        events.push(method);
        if (method === "matches") {
          if (change === "late input") strokes++;
          return match;
        }
        if (method === "press") return answer;
      },
    },
    bounds: () => ({ x: 0, y: 0, width: 1000, height: 1000 }),
    read: async () => {
      events.push("read");
      return events.length > 1 && stable ? "base" : "redraw";
    },
    patchMatches: (a, b) => a === b,
    reviewMode: () => "never",
    retryPaint: () => enabled,
    delay: async () => {
      if (change === "window") win++;
      if (change === "click") clicks++;
      if (change === "key") strokes++;
    },
    inFront: () => win,
    clicks: () => clicks,
    strokes: () => (change === "unknown" ? null : strokes),
  });
  return {
    events,
    run: async () => {
      await guard.observe("base");
      return guard.before(click, async () => {});
    },
  };
}
test("one transient paint allows a single activation after confirming the control", async () => {
  const { events, run } = example();
  await run();
  assert.deepEqual(events, ["read", "read", "matches", "press"]);
});
for (const [why, opt] of [
  ["persistent redraw", { stable: false }],
  ["click", { change: "click" }],
  ["key", { change: "key" }],
  ["window switch", { change: "window" }],
  ["input during confirmation", { change: "late input" }],
  ["different control", { match: false }],
  ["unconfirmed control", { match: "late" }],
  ["unknown input history", { change: "unknown" }],
  ["unlabelled target", { known: false }],
  ["disabled", { enabled: false }],
]) {
  test("a redraw never activates after " + why, async () => {
    const { events, run } = example(opt);
    await assert.rejects(run(), /target changed/);
    assert.ok(!events.includes("press"));
    assert.equal(
      events.filter((x) => x === "read").length,
      opt.stable === false || opt.match != null || opt.change === "late input"
        ? 2
        : 1,
    );
  });
}
test("a missing activation answer does not cause a second click", async () => {
  const { events, run } = example({ answer: false });
  await assert.rejects(run(), /No second click/);
  assert.deepEqual(events, ["read", "read", "matches", "press"]);
});
