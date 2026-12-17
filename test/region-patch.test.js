const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

// Regression test for the live "Paused · The target changed" on KDE Wayland
// (drag episode): region() handed the WHOLE frame to patchMatches for any
// action that was not a click, so a drag failed on unrelated desktop motion.
// A drag presses where a click presses and must compare the same local patch.

// Fake screens: RGBA pixel buffers behind data URLs, like nativeImage.
const frames = new Map();
let serial = 0;
class FakeImage {
  constructor(width, height, pixels) {
    this.width = width;
    this.height = height;
    this.pixels = pixels;
  }
  getSize() {
    return { width: this.width, height: this.height };
  }
  isEmpty() {
    return !this.width || !this.height;
  }
  toBitmap() {
    return this.pixels;
  }
  toDataURL() {
    return this.url;
  }
  crop({ x, y, width, height }) {
    const pixels = new Uint8Array(width * height * 4);
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const from = ((y + row) * this.width + (x + col)) * 4;
        pixels.set(
          this.pixels.subarray(from, from + 4),
          (row * width + col) * 4,
        );
      }
    }
    return new FakeImage(width, height, pixels);
  }
}
function makeFrame(width, height) {
  const url = `data:image/png;base64,REG${serial++}`;
  const image = new FakeImage(
    width,
    height,
    new Uint8Array(width * height * 4),
  );
  image.url = url;
  frames.set(url, image);
  return url;
}
function loadReview() {
  const filename = join(__dirname, "../app/controls/review.js");
  const context = vm.createContext({
    require(name) {
      if (name === "electron")
        return {
          nativeImage: {
            createFromDataURL: (url) =>
              frames.get(url) ?? new FakeImage(0, 0, new Uint8Array(0)),
          },
          BrowserWindow: class {},
          ipcMain: { on() {}, handle() {}, off() {} },
          globalShortcut: { register() {}, unregister() {} },
          screen: {
            getPrimaryDisplay: () => ({
              workAreaSize: { width: 1000, height: 1000 },
            }),
          },
        };
      if (name === "node:path") return require("node:path");
      if (name === "./question") return require("../app/controls/question");
      if (name === "../visibility") return require("../app/visibility");
      throw new Error("Unexpected require: " + name);
    },
    module: { exports: {} },
    exports: {},
    process: { platform: "linux" },
    setTimeout,
    clearTimeout,
    console,
    __dirname: join(__dirname, "../app/controls"),
  });
  vm.runInContext(readFileSync(filename, "utf8"), context, { filename });
  return context.module.exports;
}
const { patchMatches } = loadReview();

const WIDTH = 1000;
const HEIGHT = 1000;
// A press at (500, 500) per-mille patches x 380..619, y 446..553 (240x108).
const drag = { action: "drag", x: 500, y: 500, toX: 200, toY: 500 };
const click = { action: "click", x: 500, y: 500 };
function twoFrames() {
  return [makeFrame(WIDTH, HEIGHT), makeFrame(WIDTH, HEIGHT)];
}
function paint(url, x, y, count) {
  const { pixels } = frames.get(url);
  for (let i = 0; i < count; i++) {
    const at = (y * WIDTH + x + i) * 4;
    pixels[at] = 255;
    pixels[at + 1] = 255;
    pixels[at + 2] = 255;
  }
}

test("a drag compares only its local patch: motion elsewhere is ignored", () => {
  const [old, now] = twoFrames();
  paint(now, 0, 0, 400);
  assert.equal(patchMatches(old, now, drag), true);
});
test("a drag still fails when its own patch changes", () => {
  const [old, now] = twoFrames();
  paintBlock(old, 400, 460, 40, 40);
  assert.equal(patchMatches(old, now, drag), false);
});
test("a click keeps the same local patch behaviour", () => {
  const [old, now] = twoFrames();
  paint(now, 0, 0, 400);
  assert.equal(patchMatches(old, now, click), true);
});
test("actions that do not press still compare whole frames", () => {
  const [old, now] = twoFrames();
  paint(now, 0, 0, 400);
  assert.equal(patchMatches(old, now, { action: "type", text: "a" }), false);
});

function paintBlock(url, x, y, w, h) {
  const { pixels } = frames.get(url);
  for (let row = 0; row < h; row++) {
    for (let col = 0; col < w; col++) {
      const at = ((y + row) * WIDTH + (x + col)) * 4;
      pixels[at] = 255;
      pixels[at + 1] = 255;
      pixels[at + 2] = 255;
    }
  }
}

test("a drag tolerates a compact transient glyph at the start point", () => {
  const [old, now] = twoFrames();
  paintBlock(now, 480, 490, 24, 24);
  assert.equal(patchMatches(old, now, drag), true);
});
test("a drag still fails on a spread diff: the target moved", () => {
  const [old, now] = twoFrames();
  paintBlock(now, 480, 446, 10, 108);
  assert.equal(patchMatches(old, now, drag), false);
});
test("the transient allowance does not extend to clicks", () => {
  const [old, now] = twoFrames();
  paintBlock(now, 480, 490, 24, 24);
  assert.equal(patchMatches(old, now, click), false);
});
