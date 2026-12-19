const { createReadStream } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { homepage, productName, version } = require("../package.json");

const repository = new URL(homepage).pathname.replace(/^\//, "");
const updateInformation = `gh-releases-zsync|${repository.replace("/", "|")}|latest|Opensky-*-linux-x64.AppImage.zsync`;
const artifactName = "Opensky-${version}-linux-x64.${ext}";
const releaseVersion = (file) => {
  const match = /^Opensky-(\d+\.\d+\.\d+)-linux-x64\.AppImage$/.exec(
    path.basename(file),
  );
  if (!match) throw Error("Expected a Linux x64 release AppImage.");
  return match[1];
};
const assetUrl = (file) =>
  `${homepage}/releases/download/v${releaseVersion(file)}/${path.basename(file)}`;

function desktopEntry(release = version) {
  return {
    "X-AppImage-Homepage": homepage,
    "X-AppImage-Name": productName,
    "X-AppImage-Version": release,
    "X-AppImage-Arch": "x86_64",
    "X-AppImage-UpdateURL": homepage,
  };
}

async function readAt(file, offset, length, end) {
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 0 ||
    offset + length > end ||
    length > 4 * 1024 * 1024
  )
    throw Error("Invalid AppImage section bounds.");
  const buffer = Buffer.alloc(length);
  if ((await file.read(buffer, 0, length, offset)).bytesRead !== length)
    throw Error("Truncated AppImage section.");
  return buffer;
}

// The type-2 x64 runtime reserves an ELF section for update information. Write
// inside that section instead of rebuilding the ELF and moving the SquashFS.
async function updateSection(file, end, changing = false) {
  const header = await readAt(file, 0, 64, end);
  if (
    header.toString("hex", 0, 6) !== "7f454c460201" ||
    header.toString("hex", 8, 11) !== "414902" ||
    header.readUInt16LE(18) !== 62 ||
    header.readUInt16LE(58) !== 64
  )
    throw Error("Expected a type-2 x64 AppImage.");
  const count = header.readUInt16LE(60);
  const namesIndex = header.readUInt16LE(62);
  if (!count || !namesIndex || namesIndex >= count)
    throw Error("Invalid AppImage section table.");
  const table = await readAt(
    file,
    Number(header.readBigUInt64LE(40)),
    count * 64,
    end,
  );
  const section = (index) => {
    const row = table.subarray(index * 64, (index + 1) * 64);
    return {
      name: row.readUInt32LE(0),
      type: row.readUInt32LE(4),
      offset: Number(row.readBigUInt64LE(24)),
      size: Number(row.readBigUInt64LE(32)),
    };
  };
  const names = section(namesIndex);
  if (names.type !== 3) throw Error("Invalid AppImage section names.");
  const strings = await readAt(file, names.offset, names.size, end);
  const matches = [];
  for (let index = 1; index < count; index++) {
    const row = section(index);
    const stop = strings.indexOf(0, row.name);
    if (stop < 0) throw Error("Invalid AppImage section name.");
    const name = strings.toString("ascii", row.name, stop);
    if (name === ".upd_info") matches.push(row);
    if (changing && name === ".sha256_sig") {
      const signature = await readAt(file, row.offset, row.size, end);
      if (signature.some((byte) => byte !== 0))
        throw Error("Cannot modify a signed AppImage.");
    }
  }
  if (
    matches.length !== 1 ||
    matches[0].type !== 1 ||
    matches[0].offset < 64 ||
    !matches[0].size
  )
    throw Error("AppImage has no usable update information section.");
  return matches[0];
}

async function hash(file, algorithm) {
  const digest = createHash(algorithm);
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest("hex");
}

async function verifyZsync(image) {
  const sidecar = await fs.open(image + ".zsync", "r");
  let header, length;
  try {
    length = (await sidecar.stat()).size;
    const start = await readAt(sidecar, 0, Math.min(length, 16384), length);
    const split = start.indexOf("\n\n");
    if (split < 0 || length <= split + 2)
      throw Error("Invalid zsync header or block checksums.");
    header = new Map(
      start
        .toString("utf8", 0, split)
        .split("\n")
        .map((line) => {
          const colon = line.indexOf(": ");
          return [line.slice(0, colon), line.slice(colon + 2)];
        }),
    );
    const size = (await fs.stat(image)).size;
    const blockSize = Number(header.get("Blocksize"));
    const hashes = header.get("Hash-Lengths")?.split(",").map(Number);
    if (
      !header.get("zsync") ||
      header.get("Filename") !== path.basename(image) ||
      header.get("URL") !== assetUrl(image) ||
      header.get("Length") !== String(size) ||
      !Number.isSafeInteger(blockSize) ||
      blockSize < 1 ||
      hashes?.length !== 3 ||
      !hashes.every((n) => Number.isSafeInteger(n) && n > 0) ||
      length - split - 2 !==
        Math.ceil(size / blockSize) * (hashes[1] + hashes[2])
    )
      throw Error("The zsync metadata does not match the AppImage.");
  } finally {
    await sidecar.close();
  }
  if (header.get("SHA-1") !== (await hash(image, "sha1")))
    throw Error("The zsync SHA-1 does not match the AppImage.");
}

async function makeZsync(image) {
  const name = path.basename(image);
  await promisify(execFile)(
    "zsyncmake",
    ["-u", assetUrl(image), "-o", name + ".zsync", name],
    { cwd: path.dirname(path.resolve(image)) },
  );
}

async function completeAppImage(event, generateZsync = makeZsync) {
  if (event.target?.name !== "appImage") return;
  const image = event.file;
  releaseVersion(image);
  const file = await fs.open(image, "r+");
  try {
    const size = (await file.stat()).size;
    const blockMapSize = event.updateInfo?.blockMapSize;
    if (
      !Number.isSafeInteger(blockMapSize) ||
      blockMapSize < 1 ||
      size !== event.updateInfo.size ||
      size <= blockMapSize + 4 ||
      (await readAt(file, size - 4, 4, size)).readUInt32BE(0) !== blockMapSize
    )
      throw Error("Invalid electron-builder AppImage block map.");
    const payloadEnd = size - blockMapSize - 4;
    const section = await updateSection(file, payloadEnd, true);
    const current = await readAt(
      file,
      section.offset,
      section.size,
      payloadEnd,
    );
    const value = Buffer.from(updateInformation);
    if (value.length >= section.size || current.some((byte) => byte !== 0))
      throw Error(
        "Cannot write AppImage update information into its reserved section.",
      );
    value.copy(current);
    if (
      (await file.write(current, 0, current.length, section.offset))
        .bytesWritten !== current.length
    )
      throw Error("Could not write AppImage update information.");
    await file.truncate(payloadEnd);
  } finally {
    await file.close();
  }
  // electron-builder 26 appends its own block map before this hook. Rebuild it
  // and replace the event's digest before the publisher creates latest-linux.yml.
  const {
    appendBlockmap,
  } = require("app-builder-lib/out/targets/differentialUpdateInfoBuilder");
  event.updateInfo = await appendBlockmap(image);
  await generateZsync(image);
  await verifyZsync(image);
}

async function verifyAppImage(image, desktop) {
  const release = releaseVersion(image);
  const file = await fs.open(image, "r");
  try {
    const end = (await file.stat()).size;
    const section = await updateSection(file, end);
    const data = await readAt(file, section.offset, section.size, end);
    const value = Buffer.from(updateInformation);
    if (
      data.length <= value.length ||
      !data.subarray(0, value.length).equals(value) ||
      data.subarray(value.length).some((byte) => byte !== 0)
    )
      throw Error("Incorrect embedded AppImage update information.");
  } finally {
    await file.close();
  }
  const lines = (await fs.readFile(desktop, "utf8")).split(/\r?\n/);
  for (const [key, value] of Object.entries(desktopEntry(release))) {
    if (
      lines.filter((line) => line.startsWith(key + "=")).join() !==
      `${key}=${value}`
    )
      throw Error(`Incorrect AppImage desktop entry: ${key}`);
  }
  await verifyZsync(image);
}

async function buildLinux(
  { build, Platform, Arch } = require("electron-builder"),
) {
  await build({
    targets: Platform.LINUX.createTarget("AppImage", Arch.x64),
    publish: "never",
    config: {
      appImage: { artifactName, desktop: { entry: desktopEntry() } },
      artifactBuildCompleted: completeAppImage,
    },
  });
  await build({
    targets: Platform.LINUX.createTarget("tar.gz", Arch.x64),
    publish: "never",
  });
}

if (require.main === module) {
  const [command, image, desktop] = process.argv.slice(2);
  const run =
    command === "build"
      ? buildLinux()
      : command === "verify" && image && desktop
        ? verifyAppImage(image, desktop)
        : Promise.reject(
            Error("Use build or verify <AppImage> <desktop file>."),
          );
  run.catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  desktopEntry,
  updateInformation,
  completeAppImage,
  verifyAppImage,
  buildLinux,
};
