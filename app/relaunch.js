// Restart Opensky with extra arguments. Inside an AppImage, Electron's
// app.relaunch() leaves a helper running from the /tmp/.mount_* FUSE dir; the
// mount goes away when this process exits, so the helper dies before it can
// start the new instance. Spawn the AppImage file itself instead: it lives
// outside the mount and is already exec'd when "spawn" fires.
const { spawn: nodeSpawn } = require("node:child_process");

function relaunchWith(
  extra,
  {
    app,
    env = process.env,
    argv = process.argv,
    execPath = process.execPath,
    spawn = nodeSpawn,
  },
) {
  const args = [...argv.slice(1), ...extra];
  if (!env.APPIMAGE) {
    app.relaunch({ execPath, args });
    app.exit();
    return;
  }
  const child = spawn(env.APPIMAGE, args, {
    detached: true,
    stdio: "ignore",
    env,
  });
  child.once("error", () => {
    app.relaunch({ execPath, args });
    app.exit();
  });
  child.once("spawn", () => {
    child.unref();
    app.exit();
  });
}

module.exports = { relaunchWith };
