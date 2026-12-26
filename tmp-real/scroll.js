// The real app, a made-up AI and a made-up window, on a throwaway machine.
const { spawn } = require("node:child_process");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), http = require("node:http");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const [, , dir, scale = ""] = process.argv; const exe = process.env.EXE || "";
const out = path.resolve("shots/" + path.basename(path.resolve(dir)) + scale); fs.mkdirSync(out, { recursive: true });
let failed = 0; const say = (ok, name, more = "") => { if (!ok) failed++; console.log((ok ? "PASS " : "FAIL ") + path.basename(path.resolve(dir)).slice(0,5) + " " + name + (scale && " @" + scale), more); };
let plan = [], n = 0; const dump = path.resolve("dump"); fs.mkdirSync(dump, { recursive: true });
http.createServer((req, res) => {
  let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
    const body = JSON.parse(b || "{}"); const all = JSON.stringify(body.messages || "").match(/data:image\/jpeg;base64,([^"]+)/g) || [];
    if (0) fs.writeFileSync(path.join(out, ++n + ".jpg"), Buffer.from(all.at(-1).split(",")[1], "base64"));
    const steps = plan.shift();
    const message = steps ? { role: "assistant", content: null, tool_calls: [{ id: "c" + Date.now(), type: "function", function: { name: "desktop", arguments: JSON.stringify({ steps }) } }] } : { role: "assistant", content: "All finished." };
    setTimeout(() => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ choices: [{ index: 0, finish_reason: steps ? "tool_calls" : "stop", message }] })); }, steps ? 0 : 2500);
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
  const target = spawn(electron, [path.resolve("tmp-real/scroll-target.js"), "--remote-debugging-port=9444", "--user-data-dir=" + fs.mkdtempSync(path.join(os.tmpdir(), "tgt-")), ...extra], { stdio: "ignore" });
  const t = await page(9444, "data:text/html"); await wait(1500);
  let errors = "";
  const app = spawn(exe || electron, [...(exe ? [] : [path.resolve(dir)]), "--user-data-dir=" + data, "--remote-debugging-port=9333", ...extra], { stdio: ["ignore", "pipe", "pipe"], cwd: exe ? path.dirname(exe) : path.resolve(dir), env: { ...process.env, DUMP: out, LATE_DUMP: dump, ELECTRON_ENABLE_LOGGING: "1" } });
  for (const s of [app.stdout, app.stderr]) s.on("data", (d) => (errors += d));
  const bar = await page(9333, "bar.html"); await wait(4000); console.log("moving", process.env.MOVE || "no", "app", exe || "source", await bar("prefs.version"));
  const at = async (dx, dy) => { const s = JSON.parse(await t("JSON.stringify([screenX+(outerWidth-innerWidth)/2,screenY+outerHeight-innerHeight-(outerWidth-innerWidth)/2,screen.width,screen.height])")); return { x: ((s[0] + dx) * 1000) / s[2], y: ((s[1] + dy) * 1000) / s[3] }; };
  console.log("permissions", await bar("JSON.stringify(prefs.permissions)"), "platform", os.release(), "button", JSON.stringify(await at(190, 50)), await t("JSON.stringify([devicePixelRatio,screen.width,screen.height])"));
  const ask = async (text, steps, until = 25000) => {
    plan = steps; await bar("closeSheet();closeSettings?.();show('idle');1");
    await bar(`input.focus();input.value=${JSON.stringify(text)};$("command").requestSubmit();1`);
    const seen = []; const end = Date.now() + until; let last = "";
    while (Date.now() < end) { await wait(120); last = await bar(`JSON.stringify([mode, said, $("sheet").hidden ? "" : $("sheet").innerText.slice(0,160)])`); if (seen.at(-1) !== last) seen.push(last); const [mode] = JSON.parse(last); if (seen.length > 1 && ["idle", "done", "paused"].includes(mode)) break; if (mode === "waiting") break; }
    return seen;
  };
  if (process.env.MOVE) await t(`(()=>{const x=c.getContext("2d");const d=document.createElement("div");d.style.cssText="position:absolute;left:10px;top:204px;height:40px;width:350px";document.body.append(d);let i=0;setInterval(()=>{i++;for(const [l,t,w,h] of [[0,0,78,100],[302,0,78,100],[80,0,220,18],[80,82,220,18]]){x.fillStyle="hsl("+((i*7+l)%360)+" 80% 70%)";x.fillRect(l,t,w,h);}d.style.background="hsl("+(i*9%360)+" 80% 70%)";},33);return 1})()`);
  const b = await at(190, 50), box = await at(180, 155);
  const type = (n) => ({ action: "type", text: "Hello " + n, effect: "none" }), first = { action: "click", ...box, effect: "none" };
  const at2 = await at(300, 50);
  if (process.env.DIRECT) { const { driver, native } = (() => { const n = require(path.resolve("app/native.js")); return { driver: n.driver || n, native: n }; })(); console.log("NATIVE", Object.keys(native).join(",").slice(0, 200));
    await t('list.style.display="block";list.scrollTop=500;late=0;log=[];all=[];1'); const s = JSON.parse(await t("JSON.stringify([screenX+(outerWidth-innerWidth)/2,screenY+outerHeight-innerHeight-(outerWidth-innerWidth)/2])")); await wait(500);
    for (const dy of [120, 120, 60, -120, 300]) { await t("all=[];1"); try { driver.move({ x: Math.round(s[0] + 190), y: Math.round(s[1] + 50) }); } catch (e) { console.log("move", e.message); } await wait(300); try { driver.scroll(dy); } catch (e) { console.log("scroll", e.message); } await wait(900); console.log("DIRECT", dy, await t("JSON.stringify(all)"), "top", await t("list.scrollTop")); } }
  for (const [kind, place, dys] of [["one scroll", b, [120]], ["two scrolls", b, [120, 120]], ["down and up", b, [120, -120]], ["beside the words", at2, [120, 100]], ["short", b, [60, 60, 60]], ["never", b, [120]]]) for (let i = 0; i < 8; i++) {
    await t(`log=[];late=${kind === "never" ? 9999 : 0};box.value="";box.blur();list.style.display="block";list.scrollTop=500;all=[];1`); await wait(900);
    const seen = await ask("Please do " + kind + i, dys.map((dy) => [{ action: "scroll", ...place, dy, effect: "none" }]));
    const top = await t("list.scrollTop"), did = JSON.parse(await t("JSON.stringify(log)")); const last = JSON.parse(seen.at(-1));
    const done = last[0] === "done", unsure = /Did that work/.test(last[2]);
    const exact = process.platform === 'linux' || did.length === dys.length; if (kind !== "never" && !exact) console.log("WRONG COUNT"); say(kind === "never" ? unsure : done && exact, kind, (done ? "done" : unsure ? "DID THAT WORK?" : seen.at(-1)) + " wheels " + did.length + " moved " + (top - 500) + " " + await t("JSON.stringify(all)") + " SENT " + (() => { try { const x = fs.readFileSync("sends.log", "utf8"); fs.unlinkSync("sends.log"); return x; } catch { return ""; } })()); await wait(700);
  }
  try { console.log(fs.readFileSync(path.join(out, "why.log"), "utf8").split("\n").map((l) => "WHY " + l).join("\n")); } catch {} const odd = errors.split("\n").filter((l) => /TypeError|Uncaught|Unhandled/.test(l)); if (odd.length) console.log("ERRORS", odd.slice(0, 5).join("\n"));
  console.log(failed ? failed + " FAILED" : "ALL PASSED"); app.kill(); target.kill(); process.exit(failed ? 1 : 0);
})().catch((e) => { console.log("FAIL", e.message); process.exit(1); });
