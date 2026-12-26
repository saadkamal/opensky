const { app, BrowserWindow, screen } = require("electron");
app.whenReady().then(async () => {
  const w = new BrowserWindow({ x: 20, y: 60, width: 400, height: 250, autoHideMenuBar: true, alwaysOnTop: true, title: "Target" });
  await w.loadURL("data:text/html," + encodeURIComponent(`<body style="margin:0;background:#fff;overflow:hidden"><canvas id=c width=380 height=100 aria-hidden=true></canvas><textarea id=t aria-label="Note" style="position:absolute;left:10px;top:110px;font:18px sans-serif;width:350px;height:${process.env.TALL || 90}px;resize:none"></textarea><script>
  log=[];on=false;const x=c.getContext("2d");const draw=h=>{x.fillStyle=on?"#2a2":"#36c";x.fillRect(80,20,220,60);x.fillStyle=h?"#fd0":"#fff";x.font="24px sans-serif";x.fillText(on?"Pressed":"Press me",130,58)};draw(0);
  c.onmousemove=e=>draw(e.offsetX>80&&e.offsetX<300&&e.offsetY>20&&e.offsetY<80);
  c.onclick=e=>{log.push([e.offsetX,e.offsetY]);on=!on;draw(0)};</script>`));
  w.setAlwaysOnTop(true, "screen-saver"); w.focus(); app.focus({ steal: true });
});
