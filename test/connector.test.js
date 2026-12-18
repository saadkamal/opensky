// The ChatGPT connector needs both of the programs it ships with.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { gzipSync } = require("node:zlib");
const connector = require("../app/connector");
const { command } = require("../app/codex");

const ext = process.platform === "win32" ? ".exe" : "";
const codex = "codex" + ext;
const host = "codex-code-mode-host" + ext;
// Opensky only fetches the connector for Mac and Windows.
const skip = !["darwin", "win32"].includes(process.platform);

// A connector folder as 0.9.2 left it: codex alone.
function incomplete(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-connector-"));
  t.after(() => {
    connector.useConnectorFolder("");
    fs.rmSync(dir, { recursive: true, force: true });
  });
  connector.useConnectorFolder(dir);
  const own = connector.connectorPath();
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(own, "program");
  return own;
}

test("a connector without its code-mode host isn't used", (t) => {
  const own = incomplete(t);
  let found = "";
  try {
    found = command()[0];
  } catch (error) {
    assert.match(error.message, /Sign in with ChatGPT/);
  }
  assert.notEqual(found, own);
  fs.writeFileSync(path.join(path.dirname(own), host), "host");
  assert.equal(command()[0], own);
});

test(
  "a connector without its code-mode host is fetched again",
  { skip },
  async (t) => {
    incomplete(t);
    let requests = 0;
    await assert.rejects(
      connector.installConnector({
        request: async () => {
          requests++;
          throw Error("offline");
        },
      }),
    );
    assert.ok(requests > 0);
  },
);

function tar(entries) {
  const blocks = entries.map(([name, text]) => {
    const data = Buffer.from(text);
    const header = Buffer.alloc(512);
    header.write(name);
    header.write(data.length.toString(8).padStart(11, "0"), 124);
    header.write("0", 156);
    return Buffer.concat([
      header,
      data,
      Buffer.alloc((512 - (data.length % 512)) % 512),
    ]);
  });
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

test("both programs are unpacked, and one already there is left alone", async (t) => {
  const own = incomplete(t);
  const dir = path.dirname(own);
  const archive = path.join(dir, "connector.tgz");
  fs.writeFileSync(
    archive,
    tar([
      [`package/vendor/target/bin/${codex}`, "new program"],
      [`package/vendor/target/bin/${host}`, "host"],
      ["package/vendor/target/bin/other", "no"],
    ]),
  );
  await connector.unpack(archive, "target");
  assert.equal(fs.readFileSync(own, "utf8"), "program");
  assert.equal(fs.readFileSync(path.join(dir, host), "utf8"), "host");
  assert.deepEqual(
    fs.readdirSync(dir).sort(),
    [codex, host, "connector.tgz"].sort(),
  );
});
