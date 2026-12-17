// Only restore a window we parked ourselves. User-initiated hides take priority.
const _cp = require("child_process");
// xprop prints the client list comma-separated and window ids without
// leading zeros. Parse it into bare ids; compare numerically against the
// native handle, which carries the same id in little-endian byte order.
const parseClientList = (out) =>
  out
    .replace("_NET_CLIENT_LIST(WINDOW): window id #", "")
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
// Async: never blocks the loop. Resolves to null when there is no X tooling.
const xinfoAsync = (win) =>
  new Promise((resolve) => {
    if (process.platform !== "linux" || !win.getNativeWindowHandle)
      return resolve(null);
    _cp.execFile(
      "xprop",
      ["-root", "_NET_CLIENT_LIST"],
      { encoding: "utf8", timeout: 2000 },
      (err, out) => {
        if (err) return resolve(null);
        const hex = win.getNativeWindowHandle().toString("hex");
        resolve({ hex, list: parseClientList(out) });
      },
    );
  });
// The native handle is the X id in native (little-endian) byte order.
const xidOfHex = (hex) => {
  if (!/^[0-9a-f]{8}$/.test(hex)) return null;
  const bytes = hex.match(/../g);
  return parseInt(bytes.slice().reverse().join(""), 16);
};
class Visibility {
  constructor(win) {
    this.win = win;
    // Called after a heal re-adopts the window: the compositor drops the
    // level it had given the window, so the owner can ask for it again.
    this.top = null;
  }
  // Automatic listening can hand focus back before the first paint on Windows.
  showOnReady(activate, listening, platform = process.platform) {
    if (platform !== "win32" || !listening) {
      // First launch is a show too: a compositor that never adopts the
      // window would otherwise leave the bar invisible until some restore.
      const shown = activate();
      this.ensureManaged(this.win, 1);
      return shown;
    }
    if (!this.parked && !this.win.isDestroyed() && !this.win.isVisible())
      this.win.showInactive();
    this.ensureManaged(this.win, 1);
  }
  park(point) {
    const w = this.win;
    if (w.isDestroyed() || !w.isVisible() || w.isFocused()) {
      return false;
    }
    if (point) {
      const b = w.getBounds();
      if (
        point.x < b.x ||
        point.y < b.y ||
        point.x >= b.x + b.width ||
        point.y >= b.y + b.height
      ) {
        return false;
      }
    }
    this.parked = true;
    w.hide();
    return true;
  }
  // Temporarily reveal a bar we hid for capture. Hide it again before
  // rechecking the target, unless the user has taken focus.
  review(visible) {
    if (!this.parked || this.win.isDestroyed()) {
      return;
    }
    if (visible) {
      this.win.showInactive();
    } else if (!this.win.isFocused()) {
      this.win.hide();
    }
  }
  restore() {
    if (!this.parked) {
      return;
    }
    this.parked = false;
    if (!this.win.isDestroyed() && !this.win.isVisible()) {
      this.win.showInactive();
      this.ensureManaged(this.win, 1);
    }
  }
  // KWin can drop an XWayland toolbar window from management when it hides
  // and then ignore the map that brings it back: Electron reports the window
  // visible while it never re-enters _NET_CLIENT_LIST, so nothing composites
  // it and the bar vanishes. Verify after showing, and force a fresh
  // unmap/map cycle when the window manager never took the window back.
  ensureManaged(win, attempt, verifyOnly = false) {
    if (process.platform !== "linux") return;
    setTimeout(async () => {
      if (win.isDestroyed()) return;
      if (this.parked || !win.isVisible()) return;
      const xi = await xinfoAsync(win);
      if (!xi) return; // No X tooling here: nothing to verify with.
      const id = xidOfHex(xi.hex);
      if (id == null || xi.list.some((v) => Number(v) === id)) return;
      if (verifyOnly) {
        return;
      }
      win.hide();
      setTimeout(() => {
        if (win.isDestroyed()) return;
        win.showInactive();
        this.top?.();
        if (attempt < 2) this.ensureManaged(win, attempt + 1);
        else this.ensureManaged(win, attempt + 1, true);
      }, 150);
    }, 400);
  }
}

// On every desktop and over full-screen apps. By default this also turns a Mac
// app into one without a Dock icon, each time. Opensky's windows are panels,
// which macOS shows over full-screen apps either way.
function everywhere(win) {
  win.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  });
}

function watchActiveWindow(win, onActive, intervalMs = 200) {
  const timer = setInterval(() => {
    if (win.isDestroyed()) {
      clearInterval(timer);
      return;
    }
    if (!win.isFocused()) onActive();
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

function letGo(win, target, focus, platform = process.platform) {
  win.blur();
  if (target) focus?.(target);
  if (platform !== "win32" || !win.isVisible() || !win.isFocused())
    return false;
  win.hide();
  win.showInactive();
  if (target) focus?.(target);
  return true;
}

function mail(page) {
  let waiting = [];
  page.once("did-finish-load", () => {
    const early = waiting;
    waiting = null;
    for (const message of early) page.send(...message);
  });
  return (...message) =>
    waiting ? void waiting.push(message) : page.send(...message);
}

module.exports = {
  Visibility,
  everywhere,
  letGo,
  mail,
  watchActiveWindow,
  parseClientList,
  xidOfHex,
};
