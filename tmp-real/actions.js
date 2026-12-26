// The real app, a made-up AI and a made-up window, on a throwaway machine.
const { spawn } = require("node:child_process");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), http = require("node:http");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const [, , dir, scale = ""] = process.argv; const exe = process.env.EXE || "";
const out = path.resolve("shots/" + path.basename(path.resolve(dir)) + scale); fs.mkdirSync(out, { recursive: true });
let failed = 0; const say = (ok, name, more = "") => { if (!ok) failed++; console.log((ok ? "PASS " : "FAIL ") + path.basename(path.resolve(dir)).slice(0,5) + " " + name + (scale && " @" + scale), more); };
let plan = [], n = 0, heard = [], pics = []; const dump = path.resolve("dump"); fs.mkdirSync(dump, { recursive: true });
http.createServer((req, res) => {
  let b = ""; req.on("data", (d) => (b += d)); req.on("end", async () => {
    const body = JSON.parse(b || "{}"); const all = JSON.stringify(body.messages || "").match(/data:image\/jpeg;base64,([^"]+)/g) || [];
    heard.push(Date.now() + " " + JSON.stringify((body.messages || []).slice(-3).map((m) => [m.role, typeof m.content === "string" ? m.content.slice(0, 400) : (m.content || []).filter((c) => c.type === "text").map((c) => c.text.slice(0, 400))]))); if (all.length) pics.push(Buffer.from(all.at(-1).split(",")[1], "base64"));
    let steps = plan.shift(); if (typeof steps === "function") steps = await steps(); steps = steps?.map((s) => ({ effect: "none", ...s }));
    const message = steps ? { role: "assistant", content: null, tool_calls: [{ id: "c" + Date.now(), type: "function", function: { name: "desktop", arguments: JSON.stringify({ steps }) } }] } : { role: "assistant", content: "All finished." };
    setTimeout(() => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ choices: [{ index: 0, finish_reason: steps ? "tool_calls" : "stop", message }] })); }, 0);
  });
}).listen(8765, "127.0.0.1");
async function page(port, match) {
  for (let i = 0; i < 80; i++) { await wait(500);
    const p = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((p) => p.url.includes(match))).catch(() => null);
    if (!p) continue;
    const ws = new WebSocket(p.webSocketDebuggerUrl); await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
    let id = 0; return (expression) => new Promise((resolve) => { const mine = ++id; const f = (e) => { const m = JSON.parse(e.data); if (m.id !== mine) return; ws.removeEventListener("message", f); resolve(m.result?.result?.value ?? m.result?.exceptionDetails?.exception?.description); }; ws.addEventListener("message", f); ws.send(JSON.stringify({ id: mine, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } })); });
  }
  throw Error("No page " + match);
}
(async () => {
  const extra = scale ? ["--force-device-scale-factor=" + scale] : [];
  const electron = require("electron");
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "osky-"));
  fs.writeFileSync(path.join(data, "preferences.json"), JSON.stringify({ onboarded: true, automaticUpdates: false, provider: "custom", customBaseUrl: "http://127.0.0.1:8765/v1", models: { custom: "made-up" }, reviewMode: "never", asksLess: true, voice: false }));
  const target = spawn(electron, [path.resolve("tmp-real/action-target.js"), "--remote-debugging-port=9444", "--user-data-dir=" + fs.mkdtempSync(path.join(os.tmpdir(), "tgt-")), ...extra], { stdio: "ignore" });
  const t = await page(9444, "data:text/html"); await wait(1500);
  let errors = "";
  const app = spawn(exe || electron, [...(exe ? [] : [path.resolve(dir)]), "--user-data-dir=" + data, "--remote-debugging-port=9333", ...extra], { stdio: ["ignore", "pipe", "pipe"], cwd: exe ? path.dirname(exe) : path.resolve(dir), env: { ...process.env, DUMP: out, LATE_DUMP: dump, ELECTRON_ENABLE_LOGGING: "1" } });
  for (const s of [app.stdout, app.stderr]) s.on("data", (d) => (errors += d));
  const bar = await page(9333, "bar.html"); await wait(4000); console.log("moving", process.env.MOVE || "no", "app", exe || "source", await bar("prefs.version"));
  const at = async (dx, dy) => { const s = JSON.parse(await t("JSON.stringify([screenX+(outerWidth-innerWidth)/2,screenY+outerHeight-innerHeight-(outerWidth-innerWidth)/2,screen.width,screen.height])")); return { x: ((s[0] + dx) * 1000) / s[2], y: ((s[1] + dy) * 1000) / s[3] }; };
  console.log("permissions", await bar("JSON.stringify(prefs.permissions)"), "platform", os.release(), "button", JSON.stringify(await at(1, 1)), await t("JSON.stringify([devicePixelRatio,screen.width,screen.height])"));
  const ask = async (text, steps, until = 25000) => {
    plan = [...steps]; await bar("closeSheet();closeSettings?.();show('idle');1");
    await bar(`input.focus();input.value=${JSON.stringify(text)};$("command").requestSubmit();1`);
    const seen = []; const end = Date.now() + until; let last = "";
    while (Date.now() < end) { await wait(120); last = await bar(`JSON.stringify([mode, said, $("sheet").hidden ? "" : $("sheet").innerText.slice(0,160)])`); if (seen.at(-1) !== last) seen.push(last); const [mode] = JSON.parse(last); if (seen.length > 1 && ["idle", "done", "paused"].includes(mode)) break; if (mode === "waiting") break; }
    return seen;
  };
  if (process.env.MOVE) await t(`(()=>{const x=c.getContext("2d");const d=document.createElement("div");d.style.cssText="position:absolute;left:10px;top:204px;height:40px;width:350px";document.body.append(d);let i=0;setInterval(()=>{i++;for(const [l,t,w,h] of [[0,0,78,100],[302,0,78,100],[80,0,220,18],[80,82,220,18]]){x.fillStyle="hsl("+((i*7+l)%360)+" 80% 70%)";x.fillRect(l,t,w,h);}d.style.background="hsl("+(i*9%360)+" 80% 70%)";},33);return 1})()`);
  const T = async (id, dx = 60) => { const r = JSON.parse(await t(`JSON.stringify((({left,top,height})=>[left,top+height/2])($("${id}").getBoundingClientRect()))`)); return at(r[0] + dx, r[1]); };
  const mod = process.platform === "darwin" ? "meta" : "ctrl"; const mk = (o) => ({ effect: "none", ...o });
  const text1 = "Grüße, José 李 😀 — “quotes” $5 #1 @x {y}\nSecond line; 50% & <ok>", long = Array.from({ length: 60 }, (_, i) => "word" + i + (i % 9 ? "" : ",")).join(" ");
  const cases = {
    "double click": [[[{ action: "double_click", ...(await T("f1")) }]], async (v) => v.log.join("|") === "click f1 1|click f1 2|dblclick f1"],
    "right click, then choose": [[[{ action: "right_click", ...(await T("f2")) }], async () => [{ action: "click", ...(await T("del", 30)) }]], async (v) => v.log.join("|") === "menu f2|rename"],
    "hover, then choose": [[[{ action: "move", ...(await T("pages")) }, { action: "move", ...(await T("hover")) }], async () => [{ action: "click", ...(await T("second", 40)) }]], async (v) => v.log.filter((l) => l !== "hover").join("|") === "second"],
    "replace text": [[[{ action: "click", ...(await T("a")) }, { action: "press", text: "primary+a" }, { action: "type", text: "New name" }]], async (v) => v.a === "New name", '$("a").value="Old name"'],
    "keys in a text": [[[{ action: "click", ...(await T("a")) }, { action: "type", text: "abcd" }, { action: "press", text: "backspace" }, { action: "press", text: "home" }, { action: "type", text: "x" }]], async (v) => v.a === "xabc"],
    "a form": [[[{ action: "click", ...(await T("a")) }, { action: "type", text: "Aiko" }, { action: "press", text: "tab" }, { action: "type", text: "Kyoto" }, { action: "press", text: "enter" }]], async (v) => v.a === "Aiko" && v.b === "Kyoto" && v.hover === "Sent Aiko / Kyoto"],
    "a shortcut": [[[{ action: "press", text: "primary+shift+k" }]], async (v) => v.log.some((l) => l.endsWith(mod + "+shift+KeyK"))],
    "page down": [[[{ action: "click", ...(await T("pages")) }, { action: "press", text: "pagedown" }]], async (v) => v.top > 50 && v.top < 200],
    "special letters": [[[{ action: "click", ...(await T("t")) }, { action: "type", text: text1 }]], async (v) => v.t === text1],
    "a long text": [[[{ action: "click", ...(await T("t")) }, { action: "type", text: long }]], async (v) => v.t === long],
    "select and replace a word": [[[{ action: "double_click", ...(await T("a", 25)) }, { action: "type", text: "Bye" }]], async (v) => v.a === "Bye there" || (process.platform === "win32" && v.a === "Byethere"), '$("a").value="Hello there"'],
  };
  for (let round = 0; round < +(process.env.ROUNDS || 1); round++) for (const [name, [plans, right, before]] of Object.entries(cases)) if (!process.env.ONLY || process.env.ONLY.split("|").includes(name)) for (let i = 0; i < +(process.env.N || 4); i++) {
    heard = []; pics = [];
    await t("reset()"); if (before) await t(before + ";1"); await wait(900);
    const t0 = Date.now(); const seen = await ask("Please do " + name + " " + i, plans); const took = Date.now() - t0;
    const v = JSON.parse(await t('JSON.stringify({log,a:$("a").value,b:$("b").value,t:$("t").value,top:$("pages").scrollTop,hover:$("hover").textContent})')); const last = JSON.parse(seen.at(-1)); const ok = await right(v);
    say(ok && last[0] === "done", name, took + " ms " + (last[0] === "done" ? "done" : seen.at(-1)) + (ok ? "" : " GOT " + JSON.stringify({ ...v, log: v.log.slice(-12) }).slice(0, 700))); if (!(ok && last[0] === "done")) { for (const h of heard) console.log("   heard", h.slice(0, 1200)); pics.forEach((p, k) => fs.writeFileSync(path.join(out, name.replaceAll(" ", "-") + "-" + i + "-" + k + ".jpg"), p)); console.log("   seen", seen.join(" ; ").slice(0, 600)); await wait(3000); console.log("   later", await bar(`JSON.stringify([mode, said, $("sheet").hidden ? "" : $("sheet").innerText.slice(0,160)])`), await t('JSON.stringify({log,a:$("a").value})')); console.log("   app says", errors.slice(-6000)); } await wait(500);
  }
  try { console.log(fs.readFileSync(path.join(out, "why.log"), "utf8").split("\n").map((l) => "WHY " + l).join("\n")); } catch {} const odd = errors.split("\n").filter((l) => /TypeError|Uncaught|Unhandled/.test(l)); if (odd.length) console.log("ERRORS", odd.slice(0, 5).join("\n"));
  console.log(failed ? failed + " FAILED" : "ALL PASSED"); app.kill(); target.kill(); process.exit(failed ? 1 : 0);
})().catch((e) => { console.log("FAIL", e.message); process.exit(1); });
