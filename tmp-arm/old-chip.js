// Turn every dot-product instruction into one no processor accepts, as an ARM
// processor without them would treat it.
const fs = require("node:fs");
for (const file of process.argv.slice(2)) {
  const b = fs.readFileSync(file), pe = b.readUInt32LE(0x3c), n = b.readUInt16LE(pe + 6), first = pe + 24 + b.readUInt16LE(pe + 20);
  if (b.readUInt16LE(pe + 4) !== 0xaa64) throw Error("not ARM64");
  let count = 0;
  for (let i = 0; i < n; i++) {
    const s = first + 40 * i; if (!(b.readUInt32LE(s + 36) & 0x20000000)) continue;
    const at = b.readUInt32LE(s + 20), size = Math.min(b.readUInt32LE(s + 16), b.readUInt32LE(s + 8));
    for (let o = at; o + 4 <= at + size; o += 4) { const w = b.readUInt32LE(o);
      if (((w & 0x9fe0fc00) >>> 0) === 0x0e809400 || ((w & 0x9fc0f400) >>> 0) === 0x0f80e000) { b.writeUInt32LE(0, o); count++; } }
  }
  if (!count) throw Error("nothing to replace in " + file);
  fs.writeFileSync(file, b); console.log("old chip", file, count, "instructions");
}
