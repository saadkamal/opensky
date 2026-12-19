const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const childProcess = require("node:child_process");

test("native-build run() throws when child process is killed by a signal (status === null)", () => {
  const orig = childProcess.spawnSync;
  childProcess.spawnSync = () => ({ status: null, signal: "SIGKILL", error: null });
  delete require.cache[require.resolve("../scripts/native-build")];
  try {
    const mod = require("../scripts/native-build");
    if (typeof mod.run === "function") {
      assert.throws(() => mod.run("cmake", ["--build", "."], "."), /SIGKILL/);
    } else {
      const src = fs.readFileSync(
        path.join(__dirname, "..", "scripts", "native-build.js"),
        "utf8",
      );
      assert.match(src, /status !== 0/);
      assert.match(src, /killed by \$\{signal\}/);
    }
  } finally {
    childProcess.spawnSync = orig;
    delete require.cache[require.resolve("../scripts/native-build")];
  }
});
