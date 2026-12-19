const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { inflateRawSync } = require("node:zlib");
const {
  appendBlockmap,
} = require("app-builder-lib/out/targets/differentialUpdateInfoBuilder");
const {
  desktopEntry,
  updateInformation,
  completeAppImage,
  verifyAppImage,
  buildLinux,
} = require("../scripts/appimage-update");

const release = "1.2.3";
const name = `Opensky-${release}-linux-x64.AppImage`;
const sectionOffset = 128;
const sectionSize = 256;

// An ELF64 type-2 header, reserved update section, section names, and a payload.
// Use the same embedded block map builder that electron-builder uses on Linux.
function runtime() {
  const data = Buffer.alloc(4096, 0x42);
  data.fill(0, 0, 1024);
  Buffer.from("7f454c4602010100414902", "hex").copy(data);
  data.writeUInt16LE(62, 18);
  data.writeBigUInt64LE(512n, 40);
  data.writeUInt16LE(64, 58);
  data.writeUInt16LE(3, 60);
  data.writeUInt16LE(2, 62);
  const strings = Buffer.from("\0.upd_info\0.shstrtab\0");
  strings.copy(data, 384);
  const update = data.subarray(576, 640);
  update.writeUInt32LE(1, 0);
  update.writeUInt32LE(1, 4);
  update.writeBigUInt64LE(BigInt(sectionOffset), 24);
  update.writeBigUInt64LE(BigInt(sectionSize), 32);
  const names = data.subarray(640, 704);
  names.writeUInt32LE(11, 0);
  names.writeUInt32LE(3, 4);
  names.writeBigUInt64LE(384n, 24);
  names.writeBigUInt64LE(BigInt(strings.length), 32);
  return data;
}

async function fixture(t, data = runtime()) {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "opensky-appimage-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const image = path.join(directory, name);
  const desktop = path.join(directory, "opensky.desktop");
  await fs.writeFile(image, data);
  await fs.writeFile(
    desktop,
    "[Desktop Entry]\n" +
      Object.entries(desktopEntry(release))
        .map(([key, value]) => `${key}=${value}`)
        .join("\n"),
  );
  const updateInfo = await appendBlockmap(image);
  return {
    image,
    desktop,
    event: { file: image, target: { name: "appImage" }, updateInfo },
  };
}

// A synthetic sidecar exercises validation without installing zsyncmake on the
// test host. The Linux build runs the actual tool and verifies the output.
async function syntheticZsync(image, changes = {}) {
  const data = await fs.readFile(image);
  const fields = {
    zsync: "0.6.2",
    Filename: name,
    Blocksize: 2048,
    Length: data.length,
    "Hash-Lengths": "2,2,4",
    URL: `https://github.com/saadkamal/opensky/releases/download/v${release}/${name}`,
    "SHA-1": createHash("sha1").update(data).digest("hex"),
    ...changes,
  };
  const header = Buffer.from(
    Object.entries(fields)
      .map(([key, value]) => `${key}: ${value}`)
      .join("\n") + "\n\n",
  );
  await fs.writeFile(
    image + ".zsync",
    Buffer.concat([header, Buffer.alloc(Math.ceil(data.length / 2048) * 6)]),
  );
}

test("AppImage release metadata uses the actual version and the stable x64 GitHub asset pattern", () => {
  assert.deepEqual(desktopEntry(release), {
    "X-AppImage-Homepage": "https://github.com/saadkamal/opensky",
    "X-AppImage-Name": "Opensky",
    "X-AppImage-Version": release,
    "X-AppImage-Arch": "x86_64",
    "X-AppImage-UpdateURL": "https://github.com/saadkamal/opensky",
  });
  assert.equal(
    desktopEntry()["X-AppImage-Version"],
    require("../package.json").version,
  );
  assert.equal(
    updateInformation,
    "gh-releases-zsync|saadkamal|opensky|latest|Opensky-*-linux-x64.AppImage.zsync",
  );
});

test("the Linux release build configures the AppImage hook and preserves the independent archive build", async () => {
  const { Platform, Arch } = require("electron-builder");
  const calls = [];
  await buildLinux({
    Platform,
    Arch,
    build: async (options) => calls.push(options),
  });
  assert.deepEqual(
    calls.map(({ targets }) => targets.get(Platform.LINUX).get(Arch.x64)),
    [["AppImage"], ["tar.gz"]],
  );
  assert.deepEqual(
    calls.map(({ publish }) => publish),
    ["never", "never"],
  );
  assert.deepEqual(calls[0].config.appImage.desktop.entry, desktopEntry());
  assert.equal(calls[0].config.artifactBuildCompleted, completeAppImage);
  assert.equal(calls[1].config, undefined);
});

test("the hook changes only the reserved ELF section, rebuilds the original updater blockmap and generates a sidecar from final bytes", async (t) => {
  const original = runtime();
  const { image, desktop, event } = await fixture(t, original);
  const oldInfo = event.updateInfo;
  await completeAppImage(event, syntheticZsync);
  const data = await fs.readFile(image);
  const expected = Buffer.from(original);
  expected.write(updateInformation, sectionOffset);
  assert.deepEqual(data.subarray(0, original.length), expected);
  const expectedImage = path.join(path.dirname(image), "expected.bin");
  await fs.writeFile(expectedImage, expected);
  assert.deepEqual(event.updateInfo, await appendBlockmap(expectedImage));
  assert.deepEqual(data, await fs.readFile(expectedImage));
  assert.notEqual(event.updateInfo.sha512, oldInfo.sha512);
  assert.equal(
    event.updateInfo.sha512,
    createHash("sha512").update(data).digest("base64"),
  );
  assert.equal(event.updateInfo.size, data.length);
  const blockMapSize = data.readUInt32BE(data.length - 4);
  assert.equal(event.updateInfo.blockMapSize, blockMapSize);
  const blockMap = JSON.parse(
    inflateRawSync(
      data.subarray(data.length - blockMapSize - 4, data.length - 4),
    ),
  );
  assert.equal(
    blockMap.files[0].sizes.reduce((sum, size) => sum + size, 0),
    original.length,
  );
  await verifyAppImage(image, desktop);
});

test("invalid image or blockmap fails before editing or generating a sidecar", async (t) => {
  const bad = runtime();
  bad.writeBigUInt64LE(999999n, 576 + 24);
  const { image, event } = await fixture(t, bad);
  const before = await fs.readFile(image);
  await assert.rejects(completeAppImage(event, assert.fail), /section bounds/);
  assert.deepEqual(await fs.readFile(image), before);
  const valid = await fixture(t);
  valid.event.updateInfo.blockMapSize++;
  await assert.rejects(completeAppImage(valid.event, assert.fail), /block map/);
});

test("the hook ignores other artifacts and refuses to overwrite existing update information", async (t) => {
  await completeAppImage({ target: { name: "tar.gz" } }, assert.fail);
  const data = runtime();
  data.write("other-update-destination", sectionOffset);
  const { event, image } = await fixture(t, data);
  const before = await fs.readFile(image);
  await assert.rejects(
    completeAppImage(event, assert.fail),
    /reserved section/,
  );
  assert.deepEqual(await fs.readFile(image), before);
});

test("a signed AppImage is rejected before any byte changes", async (t) => {
  const data = runtime();
  const names = Buffer.from("\0.upd_info\0.shstrtab\0.sha256_sig\0");
  names.copy(data, 384);
  data.writeBigUInt64LE(BigInt(names.length), 640 + 32);
  data.writeUInt16LE(4, 60);
  data.writeUInt32LE(21, 704);
  data.writeUInt32LE(1, 704 + 4);
  data.writeBigUInt64LE(896n, 704 + 24);
  data.writeBigUInt64LE(16n, 704 + 32);
  data[896] = 1;
  const { event, image } = await fixture(t, data);
  const before = await fs.readFile(image);
  await assert.rejects(completeAppImage(event, assert.fail), /signed AppImage/);
  assert.deepEqual(await fs.readFile(image), before);
});

test("verification rejects stale zsync data and an incorrect desktop version", async (t) => {
  const { image, event, desktop } = await fixture(t);
  await completeAppImage(event, syntheticZsync);
  await syntheticZsync(image, { "SHA-1": "0".repeat(40) });
  await assert.rejects(verifyAppImage(image, desktop), /SHA-1/);
  await syntheticZsync(image, {
    URL: "https://example.invalid/other.AppImage",
  });
  await assert.rejects(verifyAppImage(image, desktop), /metadata/);
  await syntheticZsync(image);
  await fs.writeFile(desktop, "[Desktop Entry]\nX-AppImage-Version=old\n");
  await assert.rejects(verifyAppImage(image, desktop), /desktop entry/);
});
