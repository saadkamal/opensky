const test = require("node:test");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

test("Codex inherits the proxy resolved for helper processes", (t) => {
  // Let command() find a placeholder CLI. spawn is replaced, so nothing runs.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-codex-proxy-"));
  const cli = path.join(
    dir,
    process.platform === "win32" ? "codex.exe" : "codex",
  );
  fs.writeFileSync(cli, "");
  const proxy = require("../app/proxy");
  let applied = 0;
  proxy.useSystemProxy = (env) => {
    applied++;
    env.HTTPS_PROXY = "http://127.0.0.1:17891";
    return env;
  };
  const saved = { ...process.env };
  process.env.PATH = dir + path.delimiter + (saved.PATH || "");
  let env;
  const spawn = childProcess.spawn;
  childProcess.spawn = (_program, _args, options) => {
    env = options.env;
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.kill = () => {};
    return child;
  };
  t.after(() => {
    childProcess.spawn = spawn;
    for (const key of Object.keys(process.env))
      if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { Server } = require("../app/codex");
  new Server().close();
  assert.ok(env);
  assert.equal(applied, 1);
  assert.equal(env.HTTPS_PROXY, "http://127.0.0.1:17891");
});
