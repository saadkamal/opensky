const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { gzipSync } = require("node:zlib");

function makeTar(filePath, content) {
  const data = Buffer.from(content);
  const header = Buffer.alloc(512);
  header.write(filePath, 0, "utf8");
  header.write("0000755\0", 100, "ascii");
  header.write("0000000\0", 108, "ascii");
  header.write("0000000\0", 116, "ascii");
  header.write(data.length.toString(8).padStart(11, "0") + "\0", 124, "ascii");
  header.write("00000000000\0", 136, "ascii");
  header.fill(0x20, 148, 156);
  header[156] = "0".charCodeAt(0);
  let sum = 0;
  for (const b of header) sum += b;
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  const pad = (512 - (data.length % 512)) % 512;
  return gzipSync(
    Buffer.concat([header, data, Buffer.alloc(pad + 1024)]),
  );
}

test("concurrent installConnector calls share one download and fan out progress", async () => {
  const downloadPath = require.resolve("../app/download");
  const connectorPath = require.resolve("../app/connector");
  const origDownload = require(downloadPath);

  let downloads = 0;
  let releaseDownload;
  const gate = new Promise((r) => {
    releaseDownload = r;
  });

  require.cache[downloadPath] = {
    id: downloadPath,
    filename: downloadPath,
    loaded: true,
    exports: {
      ...origDownload,
      download: async (_spec, archive, { progress } = {}) => {
        downloads++;
        progress?.(0.25);
        await gate;
        const target =
          {
            "darwin-arm64": "aarch64-apple-darwin",
            "darwin-x64": "x86_64-apple-darwin",
            "win32-x64": "x86_64-pc-windows-msvc",
            "win32-arm64": "aarch64-pc-windows-msvc",
          }[process.platform + "-" + process.arch] || "x86_64-pc-windows-msvc";
        const program = process.platform === "win32" ? "codex.exe" : "codex";
        fs.mkdirSync(path.dirname(archive), { recursive: true });
        fs.writeFileSync(
          archive,
          makeTar(`package/vendor/${target}/bin/${program}`, "binary-ok"),
        );
        progress?.(1);
      },
    },
  };
  delete require.cache[connectorPath];

  const connector = require("../app/connector");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-connector-"));
  connector.useConnectorFolder(dir);

  try {
    const p1 = [];
    const p2 = [];
    const first = connector.installConnector({ progress: (v) => p1.push(v) });
    await new Promise((r) => setTimeout(r, 10));
    const second = connector.installConnector({ progress: (v) => p2.push(v) });
    releaseDownload();
    const [out1, out2] = await Promise.all([first, second]);
    assert.equal(out1, out2);
    assert.equal(downloads, 1);
    assert.ok(fs.existsSync(out1));
    assert.deepEqual(p1, [0.25, 1]);
    assert.deepEqual(p2, [1]);
  } finally {
    delete require.cache[connectorPath];
    require.cache[downloadPath].exports = origDownload;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
