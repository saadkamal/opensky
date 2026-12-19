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
  releaseHomepage,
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
  const {
    getConfig,
    validateConfiguration,
  } = require("app-builder-lib/out/util/config/config");
  const { DebugLogger } = require("builder-util");
  const config = await getConfig(
    path.join(__dirname, ".."),
    null,
    calls[0].config,
  );
  await validateConfiguration(config, new DebugLogger(false));
  assert.deepEqual(config.appImage.desktop.entry, desktopEntry());
  assert.equal(config.artifactBuildCompleted, completeAppImage);
  assert.equal(config.afterPack, require("../package.json").build.afterPack);
  assert.deepEqual(config.publish, require("../package.json").build.publish);
});

test("AppImage release URLs normalize GitHub homepage slashes and reject other destinations", () => {
  assert.equal(
    releaseHomepage("https://github.com/fork-owner/opensky/"),
    "https://github.com/fork-owner/opensky",
  );
  for (const homepage of [
    "http://github.com/owner/repo",
    "https://example.invalid/owner/repo",
    "https://github.com/owner",
    "https://github.com/owner/repo/releases",
    "https://github.com/owner/repo.git",
    "https://github.com/owner/repo?download=1",
    "https://user@github.com/owner/repo",
    "https://github.com/owner/repo#readme",
  ])
    assert.throws(
      () => releaseHomepage(homepage),
      /GitHub repository homepage/,
    );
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

test("electron-builder creates latest-linux.yml from the finalized artifact event", async (t) => {
  const { Packager, Platform, Arch } = require("electron-builder");
  const {
    createUpdateInfoTasks,
    writeUpdateInfoFiles,
  } = require("app-builder-lib/out/publish/updateInfoBuilder");
  const { load } = require("js-yaml");
  const { image, event } = await fixture(t);
  const directory = path.dirname(image);
  const oldHash = event.updateInfo.sha512;
  const packager = new Packager({ projectDir: directory });
  event.target.outDir = directory;
  event.arch = Arch.x64;
  event.packager = {
    platform: Platform.LINUX,
    platformSpecificBuildOptions: {},
    config: {},
    appInfo: { version: release },
    getResource: async () => null,
  };
  packager.eventEmitter.on(
    "artifactBuildCompleted",
    (artifact) => completeAppImage(artifact, syntheticZsync),
    "user",
  );
  packager.onArtifactCreated(async (artifact) => {
    const tasks = await createUpdateInfoTasks(artifact, [
      require("../package.json").build.publish,
    ]);
    await writeUpdateInfoFiles(tasks, { emitArtifactCreated: async () => {} });
  });
  await packager.emitArtifactBuildCompleted(event);
  const manifest = load(
    await fs.readFile(path.join(directory, "latest-linux.yml"), "utf8"),
  );
  const bytes = await fs.readFile(image);
  assert.equal(manifest.version, release);
  assert.equal(manifest.path, name);
  assert.equal(
    manifest.sha512,
    createHash("sha512").update(bytes).digest("base64"),
  );
  assert.notEqual(manifest.sha512, oldHash);
  assert.deepEqual(manifest.files, [{ url: name, ...event.updateInfo }]);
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
  await syntheticZsync(image, { Blocksize: 2000 });
  await assert.rejects(verifyAppImage(image, desktop), /metadata/);
  await syntheticZsync(image, { "Hash-Lengths": "3,2,4" });
  await assert.rejects(verifyAppImage(image, desktop), /metadata/);
  await syntheticZsync(image);
  await fs.writeFile(desktop, "[Desktop Entry]\nX-AppImage-Version=old\n");
  await assert.rejects(verifyAppImage(image, desktop), /desktop entry/);
});

test("verification rejects a second zsync download URL", async (t) => {
  const { image, event, desktop } = await fixture(t);
  await completeAppImage(event, syntheticZsync);
  const sidecar = image + ".zsync";
  const data = await fs.readFile(sidecar);
  // The first URL would be eligible for selection by a zsync client. The
  // expected URL is last, so a Map that silently overwrites keys misses it.
  const firstUrl = data.indexOf("URL: ");
  await fs.writeFile(
    sidecar,
    Buffer.concat([
      data.subarray(0, firstUrl),
      Buffer.from("URL: https://example.invalid/other.AppImage\n"),
      data.subarray(firstUrl),
    ]),
  );
  await assert.rejects(verifyAppImage(image, desktop), /zsync header/);
});

test("historical verification permits an empty locator but requires a sidecar for an updated image", async (t) => {
  const { image, event, desktop } = await fixture(t);
  const modernDesktop = await fs.readFile(desktop);
  await assert.rejects(
    verifyAppImage(image, desktop, { allowLegacy: true }),
    /embedded/,
  );
  await fs.writeFile(desktop, "[Desktop Entry]\nX-AppImage-Version=1.2.3\n");
  await verifyAppImage(image, desktop, { allowLegacy: true });
  await completeAppImage(event, syntheticZsync);
  await fs.writeFile(desktop, modernDesktop);
  await fs.unlink(image + ".zsync");
  await assert.rejects(
    verifyAppImage(image, desktop, { allowLegacy: true }),
    /zsync/,
  );
  const withoutSection = runtime();
  withoutSection.writeUInt32LE(11, 576);
  const legacy = await fixture(t, withoutSection);
  await fs.writeFile(
    legacy.desktop,
    "[Desktop Entry]\nX-AppImage-Version=1.2.3\n",
  );
  await verifyAppImage(legacy.image, legacy.desktop, { allowLegacy: true });
  await assert.rejects(verifyAppImage(legacy.image, legacy.desktop), /section/);
});

test("a reserved section overlapping the ELF section table is rejected before writing", async (t) => {
  const data = runtime();
  data.writeUInt16LE(5, 60);
  data.writeBigUInt64LE(704n, 576 + 24);
  data.writeBigUInt64LE(128n, 576 + 32);
  const { image, event } = await fixture(t, data);
  const before = await fs.readFile(image);
  await assert.rejects(
    completeAppImage(event, syntheticZsync),
    /section bounds/,
  );
  assert.deepEqual(await fs.readFile(image), before);
});

test("a failed sidecar generation leaves no partially finalized AppImage or stale sidecar", async (t) => {
  const { image, event } = await fixture(t);
  await fs.writeFile(image + ".zsync", "old sidecar");
  await assert.rejects(
    completeAppImage(event, async () => {
      throw Error("zsyncmake failed");
    }),
    /zsyncmake failed/,
  );
  await assert.rejects(fs.stat(image), { code: "ENOENT" });
  await assert.rejects(fs.stat(image + ".zsync"), { code: "ENOENT" });
});
