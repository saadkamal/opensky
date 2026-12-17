const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");

test(
  "a symlinked npm Codex can use Node outside the Mac GUI PATH",
  { skip: process.platform !== "darwin" },
  (t) => {
    const home = "/example";
    const cli = home + "/.local/bin/codex";
    const script = "/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js";
    const files = new Set([cli, "/usr/local/bin/node"]);
    const path = process.env.PATH;
    t.after(() => {
      process.env.PATH = path;
    });
    process.env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
    t.mock.method(os, "homedir", () => home);
    t.mock.method(fs, "existsSync", (file) => files.has(file));
    t.mock.method(fs, "accessSync", (file) => {
      if (!files.has(file)) throw Error("Missing");
    });
    const realpath = fs.realpathSync;
    t.mock.method(fs, "realpathSync", (file, ...args) =>
      file === cli ? script : realpath(file, ...args),
    );
    const { command } = require("../app/codex");
    assert.deepEqual(command(), ["/usr/local/bin/node", [script]]);
    files.add("/usr/bin/node");
    assert.deepEqual(command(), ["/usr/bin/node", [script]]);
    files.add(home + "/.local/bin/node");
    assert.deepEqual(command(), [home + "/.local/bin/node", [script]]);
  },
);
