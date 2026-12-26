// The signed app updates itself, on a throwaway machine that plays GitHub.
const https = require("node:https"), fs = require("node:fs"), os = require("node:os"), path = require("node:path"), { spawn, execFileSync } = require("node:child_process");
const [, , mode, files, certs] = process.argv; const mac = process.platform === "darwin"; const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0, prefsAfter = {}; const say = (ok, name, more = "") => { if (!ok) failed++; console.log((ok ? "PASS " : "FAIL ") + mode + " · " + name, more); };
const log = [];
https.createServer({ key: fs.readFileSync(certs + "/leaf.key"), cert: fs.readFileSync(certs + "/leaf.pem") }, (req, res) => {
  log.push(req.headers.host + req.url);
  if (req.headers.host === "api.github.com" && req.url.includes("/repos/saadkamal/opensky/releases")) { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify([{ tag_name: "v0.9.18", draft: false, prerelease: false, assets: fs.readdirSync(files).map((name) => ({ name, state: "uploaded" })) }])); }
  const file = path.join(files, path.basename(new URL(req.url, "https://x").pathname));
  if (!req.url.includes("/releases/") || !fs.existsSync(file)) { res.statusCode = 404; return res.end(); }
  res.setHeader("content-length", fs.statSync(file).size); fs.createReadStream(file).pipe(res);
}).listen(443, "0.0.0.0");
const exe = mac ? "/Applications/Opensky.app/Contents/MacOS/Opensky" : path.join(process.env.LOCALAPPDATA, "Programs", fs.readdirSync(path.join(process.env.LOCALAPPDATA, "Programs")).find((n) => /opensky/i.test(n)), "Opensky.exe");
const version = () => { try { return mac ? execFileSync("defaults", ["read", "/Applications/Opensky.app/Contents/Info", "CFBundleShortVersionString"]).toString().trim() : execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Item '${exe}').VersionInfo.ProductVersion`]).toString().trim(); } catch (e) { return "missing"; } };
const data = path.join(mac ? os.homedir() + "/Library/Application Support" : process.env.APPDATA, "Opensky");
const running = () => { try { return mac ? execFileSync("pgrep", ["-f", "Opensky.app/Contents/MacOS/Opensky"]).toString().trim() !== "" : /Opensky\.exe/i.test(execFileSync("tasklist", ["/FI", "IMAGENAME eq Opensky.exe"]).toString()); } catch { return false; } };
const kill = async () => { try { mac ? execFileSync("pkill", ["-9", "-f", "Opensky.app/Contents"]) : execFileSync("taskkill", ["/F", "/T", "/IM", "Opensky.exe"], { stdio: "ignore" }); } catch {} await wait(1500); };
const prefs = () => JSON.parse(fs.readFileSync(path.join(data, "preferences.json"), "utf8"));
let errors = "";
async function start() {
  const app = spawn(exe, ["--remote-debugging-port=9333", ...(mac ? [] : ["--inspect=9229"])], { env: { ...process.env, NODE_EXTRA_CA_CERTS: certs + "/ca.pem", NODE_USE_SYSTEM_CA: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  for (const s of [app.stdout, app.stderr]) s.on("data", (d) => (errors += d));
  for (let i = 0; i < 80; i++) { await wait(500);
    const p = await fetch("http://127.0.0.1:9333/json").then((r) => r.json()).then((l) => l.find((p) => p.url.endsWith("bar.html"))).catch(() => null); if (!p) continue;
    const ws = new WebSocket(p.webSocketDebuggerUrl); await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j))); let id = 0;
    return (expression) => new Promise((resolve) => { const mine = ++id; const done = (v) => resolve(v); ws.addEventListener("close", () => done("closed")); ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id === mine) done(m.result?.result?.value ?? m.result?.exceptionDetails?.exception?.description); }); ws.send(JSON.stringify({ id: mine, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } })); });
  } throw Error("the bar never opened " + errors.slice(-800));
}
const loaded = async (bar) => { const at = Date.now(); await until(async () => (await bar("typeof prefs === 'object' && prefs ? prefs.version : ''")) , 60000); console.log('loaded after', Date.now() - at, 'ms'); };
const sheet = (bar) => bar(`$("sheet").hidden ? "" : $("sheet").innerText`);
const until = async (f, ms) => { for (const end = Date.now() + ms; Date.now() < end; ) { const v = await f(); if (v) return v; await wait(400); } return false; };
(async () => {
  console.log("installed", version());
  await new Promise((r) => { const q = https.get({ host: "api.github.com", path: "/probe", ca: fs.readFileSync(certs + "/ca.pem") }, (x) => { console.log("probe", x.statusCode, q.socket?.remoteAddress); x.resume(); r(); }); q.on("error", (e) => { console.log("probe failed", e.code, e.message); r(); }); }); say(version().startsWith("0.9.17"), "starts on 0.9.17", version());
  fs.mkdirSync(data, { recursive: true });
  const quiet = mode !== "old";
  fs.writeFileSync(path.join(data, "preferences.json"), JSON.stringify({ onboarded: true, automaticUpdates: quiet, provider: "custom", customBaseUrl: "http://127.0.0.1:8765/v1", models: { custom: "made-up" }, reviewMode: "all", voice: false, asksLess: true }));
  let bar = await start(); await loaded(bar); await wait(3000);
  if (!quiet) {
    bar('sky.invoke("checkUpdates")');
    say(await until(async () => /0\.9\.18 is available/.test(await sheet(bar)), 20000), "0.9.17 offers 0.9.18", JSON.stringify(await sheet(bar)));
    await bar('$("sheet").querySelector(".pri").click();1');
    say(await until(async () => /is ready/.test(await sheet(bar)), 180000), "downloads and checks it", JSON.stringify(await sheet(bar)));
    bar('$("sheet").querySelector(".pri").click();1');
    say(await until(() => version().startsWith("0.9.18"), 150000), "installs it", version());
    say(await until(running, 60000), "opens again by itself");
    await wait(6000); await kill();
  } else {
    const round = async (pause) => {
      const ready = await until(async () => /is ready/.test(await sheet(bar)), 240000);
      say(ready, "downloads by itself and says so", JSON.stringify(await sheet(bar)));
      say(running() && version().startsWith("0.9.17"), "doesn't restart by itself", version());
      await bar('$("sheet").querySelector(".sec").click();1'); await wait(pause);
      if (mac) execFileSync("osascript", ["-e", 'quit app "Opensky"']);
      else {
        const l = await fetch("http://127.0.0.1:9229/json/list").then((r) => r.json()); const ws = new WebSocket(l[0].webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
        ws.onmessage = (e) => console.log("INFO quit", e.data.slice(0, 300));
        ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { includeCommandLineAPI: true, expression: 'setTimeout(() => (globalThis.require || process.mainModule.require)("electron").app.quit(), 300); "asked"' } }));
        await wait(150); ws.close();
      }
    };
    if (mode === "quick") {
      await round(0); const at = await until(() => version().startsWith("0.9.18"), 40000);
      console.log("INFO quick quit installed:", at, version());
      if (!at) { say(!running(), "closed"); bar = await start(); await loaded(bar); await round(20000); }
    } else await round(20000);
    say(await until(() => version().startsWith("0.9.18"), 150000), "installs when it quits", version());
    await wait(8000); say(!running(), "stays closed after that"); await kill();
  }
  bar = await start(); await loaded(bar); await wait(4000);
  const first = await sheet(bar), level = JSON.parse(await bar("JSON.stringify([prefs.reviewMode, prefs.version])"));
  say(level[1] === "0.9.18", "0.9.18 runs", JSON.stringify(level));
  say(level[0] === "all" && !/asks less/.test(first), "keeps the level somebody chose", JSON.stringify([level, first]));
  say(prefs().provider === "custom" && prefs().onboarded === true, "keeps the AI that was set up", JSON.stringify(prefs()).slice(0, 300));
  await kill(); bar = await start(); await loaded(bar); await wait(4000);
  say((await bar("prefs.reviewMode")) === "all" && (await bar("prefs.version")) === "0.9.18", "still 0.9.18 after another start", await bar("prefs.reviewMode"));
  await kill(); console.log("requests", [...new Set(log)].join(" ")); console.log(failed ? failed + " FAILED " + errors.slice(-1500) : "ALL PASSED"); process.exit(failed ? 1 : 0);
})().catch(async (e) => { console.log("FAIL", e.message, "\nrequests", log.join(" "), errors.slice(-1500)); await kill(); process.exit(1); });
