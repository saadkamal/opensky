const { app, BrowserWindow } = require("electron");
app.commandLine.appendSwitch("force-renderer-accessibility");
app.whenReady().then(async () => {
  const win = new BrowserWindow({ x: 100, y: 200, width: 500, height: 300, alwaysOnTop: true, title: "Target" });
  await win.loadURL("data:text/html,<title>Target</title><button id=a onclick='document.title=`Pressed ` + ++n'>Save draft</button><button>Cancel</button><input type=checkbox aria-label='Remember me'><script>var n=0</script>");
  win.on("page-title-updated", (_, t) => console.log("TARGET " + t));
  win.show(); win.focus(); console.log("TARGET ready");
});
