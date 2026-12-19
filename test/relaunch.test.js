const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { relaunchWith } = require("../app/relaunch");

const fakeApp = () => {
  const calls = [];
  return {
    calls,
    relaunch: (opts) => calls.push(["relaunch", opts]),
    exit: () => calls.push(["exit"]),
  };
};

test("outside an AppImage it uses app.relaunch", () => {
  const app = fakeApp();
  relaunchWith(["--ozone-platform=x11"], {
    app,
    env: {},
    argv: ["/opt/opensky/opensky", "--no-sandbox"],
    execPath: "/opt/opensky/opensky",
    spawn: () => assert.fail("must not spawn"),
  });
  assert.deepEqual(app.calls, [
    [
      "relaunch",
      {
        execPath: "/opt/opensky/opensky",
        args: ["--no-sandbox", "--ozone-platform=x11"],
      },
    ],
    ["exit"],
  ]);
});

test("inside an AppImage it spawns the AppImage file and exits only after spawn", () => {
  const app = fakeApp();
  const child = new EventEmitter();
  let unrefs = 0;
  child.unref = () => unrefs++;
  let spawned;
  relaunchWith(["--ozone-platform=x11"], {
    app,
    env: { APPIMAGE: "/home/u/Opensky.AppImage" },
    argv: ["/tmp/.mount_OpenskX/opensky", "--no-sandbox"],
    execPath: "/tmp/.mount_OpenskX/opensky",
    spawn: (file, args, opts) => {
      spawned = { file, args, opts };
      return child;
    },
  });
  assert.equal(spawned.file, "/home/u/Opensky.AppImage");
  assert.doesNotMatch(spawned.file, /\.mount_/);
  assert.deepEqual(spawned.args, ["--no-sandbox", "--ozone-platform=x11"]);
  assert.equal(spawned.opts.detached, true);
  assert.deepEqual(app.calls, []); // parent must not exit before the child exists
  child.emit("spawn");
  assert.equal(unrefs, 1);
  assert.deepEqual(app.calls, [["exit"]]);
});
