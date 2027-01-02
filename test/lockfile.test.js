const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { resolve } = require("node:path");
const { checkLockfile, checkProject } = require("../scripts/check-lockfile");

const resolved = "https://registry.npmjs.org/@example/tool/-/tool-1.2.3.tgz";
const integrity = "sha512-" + Buffer.alloc(64).toString("base64");

function fixture(changes = {}) {
  return {
    lockfileVersion: 3,
    packages: {
      "": {},
      "node_modules/parent/node_modules/@example/tool": {
        version: "1.2.3",
        resolved,
        integrity,
        ...changes,
      },
    },
  };
}

test("the project and nested scoped registry packages pass before install", () => {
  checkProject();
  checkLockfile({}, fixture());
});

test("an old Node gets setup instructions before building or loading Electron", () => {
  function run(script, version) {
    // Exercise both entry points without starting the app or downloading it.
    const setup = `
      Object.defineProperty(process.versions, "node", { value: process.argv[2] });
      require("./scripts/windows-helper").build = () => process.exit(42);
      require("node:module").runMain();
    `;
    return spawnSync(
      process.execPath,
      ["-e", setup, resolve(__dirname, "../scripts", script), version],
      {
        cwd: resolve(__dirname, ".."),
        encoding: "utf8",
        windowsHide: true,
      },
    );
  }
  for (const script of ["check-lockfile.js", "start.js"]) {
    for (const version of ["18.19.1", "22.12.0"]) {
      const { status, stderr } = run(script, version);
      assert.equal(status, 1, script);
      assert(stderr.includes(version));
      assert.match(stderr, /Node\.js 24/);
      assert.match(stderr, /node scripts\/check-lockfile\.js/);
    }
    for (const version of ["22.13.0", "24.0.0"]) {
      const { status, stderr } = run(script, version);
      assert.equal(status, script === "start.js" ? 42 : 0, stderr);
    }
  }
});

test("a dependency must match its own registry tarball and digest format", () => {
  for (const change of [
    { resolved: "file:../tool" },
    { resolved: resolved.replace(".org/", ".org.example/") },
    { resolved: resolved.replace("@example/", "@other/") },
    { resolved: resolved + "?extra" },
    { version: "1.2.4" },
    { link: true },
    { integrity: undefined },
    { integrity: "sha512-short" },
    { integrity: integrity.replace("sha512", "sha1") },
  ])
    assert.throws(() => checkLockfile({}, fixture(change)), /registry tarball/);
});

test("project and transitive install hooks require explicit review", () => {
  for (const hook of ["preinstall", "postinstall", "prepare"])
    assert.throws(
      () => checkLockfile({ scripts: { [hook]: "echo test" } }, fixture()),
      /project install hook/,
    );
  assert.throws(
    () => checkLockfile({}, fixture({ hasInstallScript: true })),
    /dependency install hook/,
  );
});

test("a missing package map or older lockfile cannot skip the checks", () => {
  assert.throws(
    () => checkLockfile({}, { lockfileVersion: 3 }),
    /root package/,
  );
  assert.throws(
    () => checkLockfile({}, { ...fixture(), lockfileVersion: 2 }),
    /v3 lockfile/,
  );
});
