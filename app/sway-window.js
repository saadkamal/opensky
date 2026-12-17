const { setTimeout: delay } = require("node:timers/promises");

// Sway creates a new container whenever an XWayland window is mapped, so
// floating and sticky state must be reapplied after every hide and show.
function stickOnShow(
  win,
  sticky,
  { attempts = 20, interval = 50, wait = delay } = {},
) {
  let version = 0;
  async function apply() {
    const token = ++version;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (win.isDestroyed() || token !== version) return;
      let handle;
      try {
        handle = win.getNativeWindowHandle();
        if (await sticky(handle)) return;
      } catch {
        // The XWayland window may not be mapped yet. Retry briefly.
      }
      if (attempt + 1 < attempts) await wait(interval);
    }
  }
  const show = () => {
    apply().catch(() => {});
  };
  const hide = () => {
    version++;
  };
  win.on("show", show);
  win.on("hide", hide);
  win.on("closed", hide);
  return () => {
    version++;
    win.removeListener("show", show);
    win.removeListener("hide", hide);
    win.removeListener("closed", hide);
  };
}

module.exports = { stickOnShow };
