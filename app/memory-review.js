const path = require("node:path");
function reviewMemory({ BrowserWindow, ipcMain }, data, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return resolve(null);
    const panel = new BrowserWindow({
      width: 372,
      height: data.previous && data.text ? 510 : 386,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        preload: path.join(__dirname, "memory-review-preload.js"),
      },
    });
    let closed = false;
    function finish(answer, error) {
      if (closed) return;
      closed = true;
      ipcMain.off("memoryDecision", respond);
      signal.removeEventListener("abort", cancel);
      if (!panel.isDestroyed()) panel.destroy();
      if (error) reject(error);
      else resolve(answer);
    }
    function cancel() {
      finish(null);
    }
    function respond(event, answer) {
      if (
        panel.isDestroyed() ||
        event.sender !== panel.webContents ||
        event.senderFrame !== panel.webContents.mainFrame
      )
        return;
      finish(answer);
    }
    panel.once("closed", cancel);
    panel.webContents.once("render-process-gone", cancel);
    panel.webContents.on("will-navigate", (event) => event.preventDefault());
    panel.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    signal.addEventListener("abort", cancel, { once: true });
    ipcMain.on("memoryDecision", respond);
    panel
      .loadFile(path.join(__dirname, "memory-review.html"))
      .then(() => {
        if (closed) return;
        panel.webContents.send("memoryDraft", data);
        panel.show();
      })
      .catch(() => finish(null, Error("Could not open memory review.")));
  });
}
module.exports = { reviewMemory };
