const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { linux } = require("../app/linux");
const { isGnomeWayland, needsX11Relaunch } = require("../app/gnome");

const cosmic = { WAYLAND_DISPLAY: "wayland-1", XDG_CURRENT_DESKTOP: "COSMIC" };

test("COSMIC shares the screen through the portal, not Hyprland’s tools", () => {
  assert(isGnomeWayland(cosmic));
  assert(needsX11Relaunch(cosmic, [], "linux"));
  const driver = linux(cosmic, () => assert.fail("started another program"));
  assert(driver.gnome);
  assert(!driver.unsupported);
  assert(driver.portal.cosmic);
  assert(!linux({ ...cosmic, XDG_CURRENT_DESKTOP: "GNOME" }).portal.cosmic);
  // Its X11 session and a nested Hyprland keep their own drivers.
  assert(!isGnomeWayland({ XDG_CURRENT_DESKTOP: "COSMIC", DISPLAY: ":0" }));
  assert(!isGnomeWayland({ ...cosmic, HYPRLAND_INSTANCE_SIGNATURE: "x" }));
});

test(
  "the helper notices the person and finds keys on COSMIC",
  { skip: process.platform !== "linux" && "COSMIC only runs on Linux" },
  () => {
    const result = spawnSync(
      "python3",
      ["-I", "-B", path.join(__dirname, "cosmic.py")],
      { timeout: 20000 },
    );
    assert.equal(result.status, 0, String(result.stderr));
  },
);
