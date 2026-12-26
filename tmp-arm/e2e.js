// The packaged x64 programs, chosen the way the app chooses them.
const { app } = require("electron");
const { join, relative } = require("node:path"), { readFileSync, mkdtempSync } = require("node:fs"), { tmpdir } = require("node:os");
const root = process.argv.at(-1);
const { WhisperServer } = require(join(root, "app.asar/app/whisper")), { OnDevice, model } = require(join(root, "app.asar/app/on-device")), LocalVision = require(join(root, "app.asar/app/local-vision"));
const { transcribe, usePackagedWhisper } = require(join(root, "app.asar/app/local-services"));
const translated = app.runningUnderARM64Translation;
app.whenReady().then(async () => {
  console.log(JSON.stringify({ version: app.getVersion(), arch: process.arch, translated }));
  const clip = "data:audio/wav;base64," + readFileSync("jfk.wav").toString("base64");
  for (const t of [translated, false]) {
    const s = new WhisperServer(join(root, "whisper"), { translated: t });
    if (!s.available()) throw Error("not available");
    usePackagedWhisper(s); let a = performance.now(); await s.start(); const up = performance.now() - a; const ms = [];
    for (let i = 0; i < 3; i++) { a = performance.now(); const text = await transcribe(clip, fetch, new AbortController().signal, "en"); if (!/ask not/i.test(text)) throw Error(text); ms.push(Math.round(performance.now() - a)); }
    console.log("speech", t ? "as built" : "x64 only", s.programs[0], "start", Math.round(up), "ms, 11 s of speech", ms.join(" "), "ms"); s.close();
  }
  const folder = mkdtempSync(join(tmpdir(), "qwen-")); const first = new OnDevice({ programs: join(root, "llama"), folder, translated }); await first.download();
  const sample = readFileSync("test/fixtures/circle-blue.jpg").toString("base64");
  for (const t of [translated, false]) {
    const device = new OnDevice({ programs: join(root, "llama"), folder, translated: t }); await device.resume?.(); const a = performance.now(); let answer;
    const c = new LocalVision(null, { provider: "here", model: model.id, preferences: "", server: () => device.server.start(), frame: async () => "data:image/jpeg;base64," + sample, arm() {}, status() {}, act: () => { throw Error("acted"); }, done: (x) => (answer = x), error: (e) => { throw Error(e); } });
    await device.server.start(); const up = performance.now(); await c.ask("What color is the large circle on the screen? Answer in one word.");
    console.log("private AI", t ? "as built" : "x64 only", device.server.programs[0], "start", Math.round(up - a), "ms, answer", JSON.stringify(answer), Math.round(performance.now() - up), "ms"); c.close(); device.close();
  }
  app.exit(0);
}).catch((e) => { console.log("FAILED", e.stack); app.exit(1); });
