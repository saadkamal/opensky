const test = require("node:test");
const assert = require("node:assert/strict");
const { modelTool, validate, InvalidPlan } = require("../app/commands");
const { View } = require("../app/zoom");
const { needsReview, mutates, upToNextLook } = require("../app/controls/guard");

test("desktop tool exposes drag and validates start/end coordinates", () => {
  const tool = modelTool({});
  const properties = tool.parameters.properties.steps.items.properties;
  assert.ok(properties.action.enum.includes("drag"));
  assert.ok(properties.toX && properties.toY);
  assert.match(tool.description, /drag/i);
  const step = {
    action: "drag",
    x: 320,
    y: 340,
    toX: 680,
    toY: 720,
    effect: "none",
  };
  const steps = [step];
  assert.equal(validate(steps), steps);
});

test("drag accepts fromX/fromY aliases and rejects missing starts", () => {
  const step = {
    fromX: 300,
    fromY: 450,
    toX: 700,
    toY: 450,
    action: "drag",
  };
  validate([step]);
  assert.equal(step.x, 300);
  assert.equal(step.y, 450);
  assert.throws(
    () => validate([{ action: "drag", toX: 700, toY: 450 }]),
    /Invalid position|Invalid drag target/,
  );
});

test("drag rejects end points outside 0-1000 or missing", () => {
  assert.throws(
    () => validate([{ action: "drag", x: 10, y: 10, toX: 1001, toY: 20 }]),
    (error) =>
      error instanceof InvalidPlan && /Invalid drag target/.test(error.message),
  );
  assert.throws(
    () => validate([{ action: "drag", x: 10, y: 10 }]),
    (error) =>
      error instanceof InvalidPlan && /Invalid drag target/.test(error.message),
  );
});

test("zoom resolve maps drag start and end points and checks bounds", () => {
  const view = new View({});
  view.region = { x: 100, y: 200, w: 400, h: 500 };
  const resolved = view.resolve([
    { action: "drag", x: 250, y: 100, toX: 750, toY: 900, effect: "none" },
  ]);
  assert.deepEqual(resolved.steps, [
    { action: "drag", x: 200, y: 250, toX: 400, toY: 650, effect: "none" },
  ]);

  assert.throws(
    () =>
      view.resolve([
        { action: "drag", x: -10, y: 100, toX: 500, toY: 500, effect: "none" },
      ]),
    /Invalid position/,
  );
  assert.throws(
    () =>
      view.resolve([
        { action: "drag", x: 100, y: 100, toX: 1200, toY: 500, effect: "none" },
      ]),
    /Invalid drag target|Invalid position/,
  );
});

test("guard treats drag as mutating, reviewable, and needing a fresh look", () => {
  const drag = { action: "drag", x: 100, y: 100, toX: 400, toY: 400 };
  const click = { action: "click", x: 500, y: 500 };
  assert.equal(needsReview(drag), true);
  assert.equal(mutates(drag), true);

  const afterDrag = upToNextLook([drag, click]);
  assert.deepEqual(afterDrag.steps, [drag]);
  assert.match(afterDrag.note, /not sent/i);

  const afterClick = upToNextLook([click, drag]);
  assert.deepEqual(afterClick.steps, [click]);
  assert.match(afterClick.note, /not sent/i);
});
