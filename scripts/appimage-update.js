const { createReadStream } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const manifest = require("../package.json");

function releaseHomepage(value) {
  const url = new URL(value);
  const repository = /^\/([\w-]+)\/([\w.-]+)\/?$/.exec(url.pathname);
  if (
    url.origin !== "https://github.com" ||
    !repository ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    repository[2].endsWith(".git")
  )
    throw Error("Expected a GitHub repository homepage for AppImage updates.");
  return `${url.origin}/${repository[1]}/${repository[2]}`;
}

const homepage = releaseHomepage(manifest.homepage);
const { productName, version } = manifest;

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
async function updateSection(
  file,
  end,
  { changing = false, optional = false } = {},
) {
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
  const tableOffset = Number(header.readBigUInt64LE(40));
  const table = await readAt(file, tableOffset, count * 64, end);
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
  const sections = [];
  for (let index = 1; index < count; index++) {
    const row = section(index);
    sections.push(row);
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
  if (!matches.length && optional) return null;
  if (
    matches.length !== 1 ||
    matches[0].type !== 1 ||
    matches[0].offset < 64 ||
    !matches[0].size
  )
    throw Error("AppImage has no usable update information section.");
  const update = matches[0];
  const updateEnd = update.offset + update.size;
  // A corrupt section table must not turn the in-place metadata write into a
  // write over another section or the ELF tables themselves.
  const otherRegions = [
    { offset: tableOffset, size: table.length },
    {
      offset: Number(header.readBigUInt64LE(32)),
      size: header.readUInt16LE(54) * header.readUInt16LE(56),
    },
    ...sections.filter(
      (row) => row !== update && row.type !== 0 && row.type !== 8,
    ),
  ];
  if (
    !Number.isSafeInteger(updateEnd) ||
    updateEnd > end ||
    otherRegions.some(
      (row) =>
        row.size > 0 &&
        update.offset < row.offset + row.size &&
        row.offset < updateEnd,
    )
  )
    throw Error("Invalid AppImage section bounds.");
  return update;
}

async function hash(file, algorithm) {
  const digest = createHash(algorithm);
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest("hex");
}

async function verifyZsync(image) {
  const sidecar = await fs.open(image + ".zsync", "r").catch((error) => {
    if (error.code === "ENOENT")
      throw Error("Missing AppImage .zsync sidecar.");
    throw error;
  });
  let header, length;
  try {
    length = (await sidecar.stat()).size;
    const start = await readAt(sidecar, 0, Math.min(length, 16384), length);
    const split = start.indexOf("\n\n");
    if (split < 0 || length <= split + 2)
      throw Error("Invalid zsync header or block checksums.");
    header = new Map();
    const lines = start.toString("utf8", 0, split).split("\n");
    if (!lines[0].startsWith("zsync: ")) throw Error("Invalid zsync header.");
    for (const line of lines) {
      const colon = line.indexOf(": ");
      const key = line.slice(0, colon);
      // Our sidecars specify one release URL. Reject duplicates rather than
      // silently allowing a client to fetch from a second location.
      if (colon <= 0 || header.has(key) || key === "Z-URL" || key === "Z-Map2")
        throw Error("Invalid or duplicate zsync header.");
      header.set(key, line.slice(colon + 2));
    }
    const size = (await fs.stat(image)).size;
    const blockSize = Number(header.get("Blocksize"));
    const lengths = /^(1|2),([1-4]),([1-9]|[12]\d|3[0-2])$/.exec(
      header.get("Hash-Lengths") || "",
    );
    if (
      !header.get("zsync") ||
      header.get("Filename") !== path.basename(image) ||
      header.get("URL") !== assetUrl(image) ||
      header.get("Length") !== String(size) ||
      !Number.isSafeInteger(blockSize) ||
      blockSize < 1 ||
      !Number.isInteger(Math.log2(blockSize)) ||
      !lengths ||
      length - split - 2 !==
        Math.ceil(size / blockSize) * (Number(lengths[2]) + Number(lengths[3]))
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
  let changed = false;
  try {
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
      const section = await updateSection(file, payloadEnd, { changing: true });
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
      changed = true;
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
    const updateInfo = await appendBlockmap(image);
    await generateZsync(image);
    await verifyZsync(image);
    event.updateInfo = updateInfo;
  } catch (error) {
    // The builder's artifact event only fires after this hook. A failure after
    // editing must also leave no incomplete package or stale control file in dist.
    if (changed) {
      const results = await Promise.allSettled([
        fs.rm(image, { force: true }),
        fs.rm(image + ".zsync", { force: true }),
      ]);
      const cleanup = results.find((result) => result.status === "rejected");
      if (cleanup)
        throw Error(
          `${error.message}; could not clean up the AppImage output: ${cleanup.reason.message}`,
          { cause: error },
        );
    }
    throw error;
  }
}

async function verifyAppImage(image, desktop, { allowLegacy = false } = {}) {
  const release = releaseVersion(image);
  const lines = (await fs.readFile(desktop, "utf8")).split(/\r?\n/);
  const file = await fs.open(image, "r");
  try {
    const end = (await file.stat()).size;
    const section = await updateSection(file, end, { optional: allowLegacy });
    const data = section
      ? await readAt(file, section.offset, section.size, end)
      : Buffer.alloc(0);
    if (allowLegacy && !data.some((byte) => byte !== 0)) {
      // Older AppImages may have an empty reserved section (or none). This
      // exception must not hide an advertised update whose sidecar is missing.
      const present = await fs.stat(image + ".zsync").then(
        () => true,
        (error) => {
          if (error.code === "ENOENT") return false;
          throw error;
        },
      );
      if (
        !present &&
        !lines.some((line) => line.startsWith("X-AppImage-UpdateURL="))
      )
        return;
    }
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
  const [command, image, desktop, flag] = process.argv.slice(2);
  const run =
    command === "build"
      ? buildLinux()
      : command === "verify" &&
          image &&
          desktop &&
          (!flag || flag === "--allow-legacy")
        ? verifyAppImage(image, desktop, {
            allowLegacy: flag === "--allow-legacy",
          })
        : Promise.reject(
            Error(
              "Use build or verify <AppImage> <desktop file> [--allow-legacy].",
            ),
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
  releaseHomepage,
};
