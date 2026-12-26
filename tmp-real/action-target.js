const { app, BrowserWindow } = require("electron");
app.whenReady().then(async () => {
  const w = new BrowserWindow({ x: 20, y: 60, width: 560, height: 520, autoHideMenuBar: true, alwaysOnTop: true, title: "Target" });
  await w.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(`<body style="margin:0;background:#fff;font:15px sans-serif;overflow:hidden">
  <style>div.f{position:absolute;left:10px;width:250px;height:28px;line-height:28px;background:#eef;user-select:none}input,textarea{position:absolute;left:10px;font:16px sans-serif;width:330px}#menu,#sub{position:absolute;display:none;background:#ffe;border:1px solid #333;width:150px}#menu div,#sub div{height:30px;line-height:30px;padding-left:6px}#hover{position:absolute;left:300px;top:10px;width:150px;height:28px;line-height:28px;background:#dfd}#pages{position:absolute;left:10px;top:330px;width:330px;height:130px;overflow:auto;background:#fafafa}</style>
  <div class=f id=f1 style="top:10px">Holiday plan</div><div class=f id=f2 style="top:44px">Shopping list</div>
  <div id=hover>More choices</div><div id=sub style="left:300px;top:38px"><div>First choice</div><div id=second>Second choice</div></div>
  <input id=a aria-label="Name" style="top:90px"><input id=b aria-label="City" style="top:125px">
  <textarea id=t aria-label="Note" rows=6 style="top:165px;height:140px;resize:none"></textarea>
  <div id=pages tabindex=0></div><div id=menu><div id=copy>Copy</div><div id=del>Rename</div></div>
  <script>const $=(i)=>document.getElementById(i);log=[];const L=(...a)=>log.push(a.join(" "));
  for(let i=0;i<200;i++){const p=document.createElement("div");p.textContent="Line "+i+" "+(i*7919%9973).toString(36);$("pages").append(p)}
  for(const f of ["f1","f2"]){$(f).onclick=(e)=>L("click",f,e.detail);$(f).ondblclick=()=>{L("dblclick",f);$(f).textContent="Opened: "+f;$(f).style.background="#cfc"};$(f).oncontextmenu=(e)=>{e.preventDefault();L("menu",f);$("menu").style.cssText="display:block;left:"+(e.clientX+4)+"px;top:"+(e.clientY+4)+"px"}}
  $("copy").onclick=()=>{L("copy");$("menu").style.display="none";$("f2").textContent="Copied"};$("del").onclick=()=>{L("rename");$("menu").style.display="none";$("f2").textContent="Renamed"};
  $("hover").onmouseenter=()=>{L("hover");$("sub").style.display="block"};$("second").onclick=()=>{L("second");$("sub").style.display="none";$("hover").textContent="Second chosen"};
  addEventListener("keydown",(e)=>{L("key",[e.metaKey&&"meta",e.ctrlKey&&"ctrl",e.altKey&&"alt",e.shiftKey&&"shift",e.code].filter(Boolean).join("+"));if(e.code==="Enter"&&e.target===$("b")){$("hover").textContent="Sent "+$("a").value+" / "+$("b").value}if(e.code==="KeyK")$("hover").textContent="Shortcut"},true);
  reset=()=>{log=[];$("a").value=$("b").value=$("t").value="";$("f1").textContent="Holiday plan";$("f2").textContent="Shopping list";$("f1").style.background="";$("menu").style.display=$("sub").style.display="none";$("hover").textContent="More choices";$("pages").scrollTop=0;document.activeElement?.blur?.();return 1};
  </script>`));
  w.setAlwaysOnTop(true, "screen-saver"); w.focus(); app.focus({ steal: true });
});
