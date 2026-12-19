const test = require("node:test");
const assert = require("node:assert/strict");
const { loudness } = require("../app/wave.js");

test("loudness reads only the provided typed-array slice and handles unaligned offsets", () => {
  const backing = new Uint8Array(4096);
  backing.fill(0x7f, 0, 2048);
  const silentSlice = backing.subarray(2048, 2688);
  assert.equal(loudness(silentSlice), 0);

  const plain = new ArrayBuffer(640);
  const plainView = new DataView(plain);
  for (let i = 0; i < 320; i++)
    plainView.setInt16(i * 2, (i % 2 ? 1 : -1) * 4000, true);

  const oddBacking = new Uint8Array(641);
  oddBacking.set(new Uint8Array(plain), 1);
  const oddSlice = oddBacking.subarray(1, 641);
  assert.equal(loudness(oddSlice), loudness(plain));
});

test("loudness returns 0 instead of NaN on empty input", () => {
  assert.equal(loudness(new Uint8Array(0)), 0);
  assert.equal(loudness(new ArrayBuffer(0)), 0);
});
