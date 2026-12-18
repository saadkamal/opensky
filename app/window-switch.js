const { setTimeout: wait } = require("node:timers/promises");

// Resolve only a browser's top-level window. Titles, tabs and URLs aren't read.
let api;
function desktop() {
  if (api) return api;
  const ffi = require("koffi");
  const user = ffi.load("user32.dll");
  const kernel = ffi.load("kernel32.dll");
  const dwm = ffi.load("dwmapi.dll");
  const top = user.func("void *GetTopWindow(void *)");
  const get = user.func("void *GetWindow(void *, uint32_t)");
  const visible = user.func("int IsWindowVisible(void *)");
  const style = user.func("int32_t GetWindowLongW(void *, int)");
  const className = user.func("int GetClassNameW(void *, void *, int)");
  const owner = user.func(
    "uint32_t GetWindowThreadProcessId(void *, _Out_ uint32_t *)",
  );
  const attribute = dwm.func(
    "int32_t DwmGetWindowAttribute(void *, uint32_t, void *, uint32_t)",
  );
  const open = kernel.func("void *OpenProcess(uint32_t, int, uint32_t)");
  const close = kernel.func("int CloseHandle(void *)");
  const image = kernel.func(
    "int QueryFullProcessImageNameW(void *, uint32_t, void *, _Inout_ uint32_t *)",
  );
  const show = user.func("int ShowWindowAsync(void *, int)");
  return (api = {
    active: user.func("void *GetForegroundWindow()"),
    focus: user.func("int SetForegroundWindow(void *)"),
    minimized: user.func("int IsIconic(void *)"),
    restore: (h) => show(h, 9), // SW_RESTORE preserves the previous maximized state.
    *windows() {
      const seen = new Set();
      for (
        let h = top(null);
        h && !seen.has(h) && seen.size < 4096;
        h = get(h, 2)
      ) {
        seen.add(h);
        if (!visible(h) || get(h, 4) || style(h, -20) & 0x08000080) continue;
        const name = Buffer.alloc(128);
        const n = className(h, name, 64);
        if (name.toString("utf16le", 0, n * 2) !== "Chrome_WidgetWin_1")
          continue;
        const hidden = Buffer.alloc(4);
        if (attribute(h, 14, hidden, 4) === 0 && hidden.readUInt32LE())
          continue;
        yield h;
      }
    },
    program(h) {
      const pid = [0];
      if (!owner(h, pid) || !pid[0]) return null;
      const proc = open(0x1000, 0, pid[0]);
      if (!proc) return null;
      try {
        const buf = Buffer.alloc(4096),
          size = [2048];
        return image(proc, 0, buf, size)
          ? buf.toString("utf16le", 0, size[0] * 2).toLowerCase()
          : null;
      } finally {
        close(proc);
      }
    },
  });
}

// Use Z order, not the first chrome.exe process (most have no browser window).
// An existing window that Windows won't activate must never cause a second launch.
async function switchWindow(
  files,
  { win = desktop(), delay = wait, signal } = {},
) {
  signal?.throwIfAborted();
  const allowed = new Set(files.map((f) => f.toLowerCase()));
  for (const h of win.windows()) {
    const file = win.program(h);
    if (!file || !allowed.has(file)) continue;
    const active = () =>
      win.active() === h && !win.minimized(h) && win.program(h) === file;
    if (active()) return "active";
    signal?.throwIfAborted();
    if (win.minimized(h)) win.restore(h);
    signal?.throwIfAborted();
    if (win.program(h) !== file) return "blocked";
    win.focus(h);
    for (let i = 0; i < 16; i++) {
      signal?.throwIfAborted();
      if (active()) return "focused";
      await delay(25);
    }
    signal?.throwIfAborted();
    return active() ? "focused" : "blocked";
  }
  return "absent";
}
module.exports = { switchWindow };
