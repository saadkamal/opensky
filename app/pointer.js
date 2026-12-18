// Opensky shows its own pointer and leaves the person's mouse alone. macOS and
// Windows have one real pointer and send a click to whatever is under it. So
// Opensky borrows it for a few hundredths of a second and puts it back where
// the hand would have left it.
const { setTimeout: wait } = require("node:timers/promises");

class Pointer {
  constructor({
    driver,
    cursor,
    toScreen = (p) => p,
    delay = wait,
    settleMoves = false,
  }) {
    Object.assign(this, { driver, cursor, toScreen, delay, settleMoves });
  }
  // Quartz can report the pre-move position briefly after posting a move.
  // Wait for it once; never replay a move that may still be queued.
  async move(target, check = async () => {}) {
    const origin = this.cursor();
    if (this.settleMoves && origin.x === target.x && origin.y === target.y)
      return;
    await this.driver.move(this.toScreen(target));
    if (!this.settleMoves) return;
    for (let i = 0; i <= 10; i++) {
      await check();
      const now = this.cursor();
      if (now.x !== origin.x || now.y !== origin.y) {
        if (Math.hypot(now.x - target.x, now.y - target.y) > 5)
          throw Error("Paused - The pointer moved off target");
        return;
      }
      if (i < 10) await this.delay(8);
    }
    throw Error("Paused - The pointer did not reach the target");
  }

  // Never click in the middle of somebody's drag.
  async free(check) {
    for (let i = 0; i < 100; i++) {
      await check();
      if (!this.driver.pressing?.()) return;
      await this.delay(50);
    }
    throw Error("Paused · You took control");
  }
  // `act` sends the input. It runs at most once, right after the last check.
  async borrow(target, check, act) {
    await this.free(check);
    const home = this.cursor();
    const place = this.toScreen(target);
    await this.move(target, check);
    try {
      // Windows can keep it there, whatever the hand does.
      this.driver.pin?.(place);
      // Apps need a moment to notice what is under the pointer.
      await this.delay(15);
      await check();
      // A hand on the mouse may have moved it meanwhile. Moving again is safe.
      // The click itself says where it belongs.
      const now = this.cursor();
      if (now.x !== target.x || now.y !== target.y)
        await this.move(target, check);
      await act(place);
      await this.delay(30);
    } finally {
      this.driver.unpin?.();
      const now = this.cursor();
      const hand = { x: now.x - target.x, y: now.y - target.y };
      // No hand gets that far in this time. The position wasn't up to date.
      if (Math.hypot(hand.x, hand.y) > 200) hand.x = hand.y = 0;
      await this.move({
        x: Math.round(home.x + hand.x),
        y: Math.round(home.y + hand.y),
      });
    }
  }
}

// Opensky checks that nothing changed at a target before it clicks, and its own
// pointer is right there. macOS and Windows 11 leave it out of pictures of the
// screen. Windows 10 can't do that for a see-through window, so it fades there
// until the picture is taken.
class Unseen {
  constructor({ win, needed, showing, delay = wait }) {
    Object.assign(this, { win, needed, showing, delay, reading: 0 });
  }
  async read(picture) {
    if (!this.needed || !this.showing() || this.win.isDestroyed())
      return picture();
    if (!this.reading++) this.win.setOpacity(0);
    try {
      // A shared screen sends 24 pictures a second. Wait for a fresh one.
      await this.delay(120);
      return await picture();
    } finally {
      if (!--this.reading && !this.win.isDestroyed()) this.win.setOpacity(1);
    }
  }
}

module.exports = { Pointer, Unseen };
