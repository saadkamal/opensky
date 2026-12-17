const { spawn } = require("node:child_process");
const { isGnomeWayland } = require("../app/gnome");
const { isSwayWayland } = require("../app/sway");
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const compositor =
  isGnomeWayland(env) ||
  Boolean(env.HYPRLAND_INSTANCE_SIGNATURE) ||
  (env.OPENSKY_WAYLAND_LOCAL !== "1" && isSwayWayland(env));
const child = spawn(
  require("electron"),
  [
    // Pass this here so the app doesn't have to relaunch and leave the terminal.
    ...(process.platform === "linux" && compositor
      ? ["--ozone-platform=x11"]
      : []),
    process.argv[2] || ".",
    ...process.argv.slice(3),
  ],
  {
    env,
    stdio: "inherit",
  },
);
child.on("exit", (code) => (process.exitCode = code ?? 1));
