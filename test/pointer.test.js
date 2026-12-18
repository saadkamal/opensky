const test = require("node:test");
const assert = require("node:assert/strict");
const { Pointer, Unseen } = require("../app/pointer");

// One real pointer, moved by Opensky and by a hand. No desktop.
function desk({ hand = () => {}, pressing = () => false } = {}) {
  const state = { at: { x: 10, y: 20 }, log: [], waits: 0 };
  const driver = {
    move(p) {
      state.at = { ...p };
      state.log.push(["move", p.x, p.y]);
    },
    pressing: () => pressing(state),
  };
  const pointer = new Pointer({
    driver,
    cursor: () => ({ ...state.at }),
    delay: async () => hand(state, ++state.waits),
  });
  return Object.assign(state, { pointer });
}
const target = { x: 500, y: 300 };
const fine = async () => {};

test("a click borrows the mouse and puts it back", async () => {
  const d = desk();
  await d.pointer.borrow(target, fine, (p) => d.log.push(["click", p.x, p.y]));
  assert.deepEqual(d.log, [
    ["move", 500, 300],
    ["click", 500, 300],
    ["move", 10, 20],
  ]);
});

test("a moving hand doesn't stop the click, and keeps its movement", async () => {
  const d = desk({
    hand: (state) => (state.at = { x: state.at.x + 40, y: state.at.y - 5 }),
  });
  const clicks = [];
  await d.pointer.borrow(target, fine, (p) => clicks.push([p.x, p.y, d.at.x]));
  // It went back on target first, and the click happened once.
  assert.deepEqual(clicks, [[500, 300, 500]]);
  assert.deepEqual(d.at, { x: 50, y: 15 });
});

test("Stop while the mouse is borrowed sends no click and gives it back", async () => {
  const d = desk();
  let checks = 0;
  const check = async () => {
    if (++checks === 2) throw Error("Cancelled");
  };
  await assert.rejects(
    d.pointer.borrow(target, check, () => assert.fail("clicked")),
    /Cancelled/,
  );
  assert.deepEqual(d.at, { x: 10, y: 20 });
});

test("a failed click isn't repeated, and the mouse still goes back", async () => {
  const d = desk();
  let clicks = 0;
  await assert.rejects(
    d.pointer.borrow(target, fine, () => {
      clicks++;
      throw Error("blocked");
    }),
    /blocked/,
  );
  assert.equal(clicks, 1);
  assert.deepEqual(d.at, { x: 10, y: 20 });
});

test("Windows holds it on the target and always lets go", async () => {
  for (const fails of [false, true]) {
    const d = desk();
    const { driver } = d.pointer;
    driver.pin = (p) => d.log.push(["pin", p.x, p.y]);
    driver.unpin = () => d.log.push(["unpin"]);
    await d.pointer
      .borrow(target, fine, () => {
        d.log.push(["click"]);
        if (fails) throw Error("blocked");
      })
      .catch(() => {});
    assert.deepEqual(
      d.log.map(([name]) => name),
      ["move", "pin", "click", "unpin", "move"],
    );
  }
});

test("a late position never throws the mouse across the screen", async () => {
  const d = desk();
  const moves = [];
  // macOS can report the old position just after a move.
  d.pointer.cursor = () => ({ x: 10, y: 20 });
  d.pointer.driver.move = (p) => moves.push([p.x, p.y]);
  await d.pointer.borrow(target, fine, () => {});
  assert.deepEqual(moves.at(-1), [10, 20]);
});

test("it waits for a drag to end, and gives up without touching the mouse", async () => {
  const d = desk({ pressing: (state) => state.waits < 3 });
  await d.pointer.borrow(target, fine, () => d.log.push(["click"]));
  assert.equal(d.waits, 5);
  const stuck = desk({ pressing: () => true });
  await assert.rejects(
    stuck.pointer.borrow(target, fine, () => assert.fail("clicked")),
    /You took control/,
  );
  assert.deepEqual(stuck.log, []);
});

test("it fades its pointer for a picture where Windows can't leave it out", async () => {
  const log = [];
  const win = {
    isDestroyed: () => false,
    setOpacity: (value) => log.push(value),
  };
  const delay = async () => log.push("wait");
  const read = async () => (log.push("read"), "picture");
  // Windows 11 and macOS leave the window out, so nothing flickers.
  let unseen = new Unseen({ win, needed: false, showing: () => true, delay });
  assert.equal(await unseen.read(read), "picture");
  unseen = new Unseen({ win, needed: true, showing: () => false, delay });
  assert.equal(await unseen.read(read), "picture");
  assert.deepEqual(log.splice(0), ["read", "read"]);

  unseen = new Unseen({ win, needed: true, showing: () => true, delay });
  assert.equal(await unseen.read(read), "picture");
  assert.deepEqual(log.splice(0), [0, "wait", "read", 1]);
  // It comes back after a failure, and only after the last of two pictures.
  const failed = unseen.read(() => Promise.reject(Error("no screen")));
  const other = unseen.read(read);
  await assert.rejects(failed, /no screen/);
  await other;
  assert.deepEqual(
    log.filter((entry) => typeof entry === "number"),
    [0, 1],
  );
});

test("waits for delayed macOS moves before clicking and returning", async () => {
  let at = { x: 10, y: 20 },
    pending,
    polls = 0;
  const log = [];
  const pointer = new Pointer({
    settleMoves: true,
    cursor: () => ({ ...at }),
    driver: {
      pressing: () => false,
      move: (p) => {
        assert.equal(pending, undefined);
        pending = { ...p };
        polls = 0;
        log.push(["move", p.x, p.y]);
      },
    },
    delay: async (ms) => {
      if (ms === 8 && pending && ++polls === 3) {
        at = pending;
        pending = undefined;
      }
    },
  });
  await pointer.borrow(target, fine, (p) => {
    assert.deepEqual(at, target);
    log.push(["click", p.x, p.y]);
  });
  assert.deepEqual(at, { x: 10, y: 20 });
  assert.equal(pending, undefined);
  assert.deepEqual(log, [
    ["move", 500, 300],
    ["click", 500, 300],
    ["move", 10, 20],
  ]);
});

test("does not click when a queued move never arrives", async () => {
  const d = desk();
  d.pointer.settleMoves = true;
  d.pointer.driver.move = (p) => d.log.push(["move", p.x, p.y]);
  await assert.rejects(
    d.pointer.borrow(target, fine, () => assert.fail("clicked")),
    /did not reach/,
  );
  assert.deepEqual(d.log, [["move", 500, 300]]);
});

test("stops on unexpected movement while waiting for a move", async () => {
  const d = desk();
  d.pointer.settleMoves = true;
  d.pointer.driver.move = (p) => d.log.push(["move", p.x, p.y]);
  d.pointer.delay = async () => {
    d.at = { x: 100, y: 100 };
  };
  await assert.rejects(
    d.pointer.borrow(target, fine, () => assert.fail("clicked")),
    /moved off target/,
  );
  assert.deepEqual(d.log, [["move", 500, 300]]);
});

test("honors cancellation while waiting for a move", async () => {
  const d = desk();
  let checks = 0;
  d.pointer.settleMoves = true;
  d.pointer.driver.move = (p) => d.log.push(["move", p.x, p.y]);
  const check = async () => {
    if (++checks === 3) throw Error("cancelled");
  };
  await assert.rejects(
    d.pointer.borrow(target, check, () => assert.fail("clicked")),
    /cancelled/,
  );
  assert.deepEqual(d.log, [["move", 500, 300]]);
});

test("does not post a no-op macOS move", async () => {
  const d = desk();
  d.pointer.settleMoves = true;
  await d.pointer.borrow({ x: 10, y: 20 }, fine, (p) =>
    d.log.push(["click", p.x, p.y]),
  );
  assert.deepEqual(d.log, [["click", 10, 20]]);
});

test("does not replay the click if restoring the pointer times out", async () => {
  const d = desk();
  let moves = 0;
  d.pointer.settleMoves = true;
  d.pointer.driver.move = (p) => {
    d.log.push(["move", p.x, p.y]);
    if (++moves === 1) d.at = { ...p };
  };
  await assert.rejects(
    d.pointer.borrow(target, fine, (p) => d.log.push(["click", p.x, p.y])),
    /did not reach/,
  );
  assert.deepEqual(d.log, [
    ["move", 500, 300],
    ["click", 500, 300],
    ["move", 10, 20],
  ]);
});
