// Opt-in live check. It sends the app's icon and a fixed question through your own
// Copilot plan, with the token in COPILOT_GITHUB_TOKEN.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { copilot } = require("../app/connector");
const { Copilot, copilotCatalog, installCopilot } = require("../app/copilot");

const key = process.env.COPILOT_GITHUB_TOKEN;
const root = path.join(__dirname, "..");
const icon = fs.readFileSync(path.join(root, "assets/icon.png"), "base64");

async function check() {
  assert(key, "Set COPILOT_GITHUB_TOKEN first");
  copilot.use(path.join(root, "vendor/copilot"));
  await installCopilot();
  const models = await copilotCatalog(key);
  console.log(models.length + " models can see and use tools");
  const wanted = process.argv[2] || "gpt-6.1-terra";
  const { id } = models.find((m) => m.id === wanted) || models[0];
  const start = performance.now();
  const answer = await new Promise((done, failed) => {
    const client = new Copilot(key, {
      model: id,
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/png;base64," + icon,
      act: () => failed(Error("It tried to act")),
      done,
      error: (message) => failed(Error(message)),
    });
    client
      .ask("Name the dominant color of this icon in one word. Do not act.")
      .finally(() => client.close());
  });
  assert.match(answer, /blue/i);
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  console.log(`${id} named the icon's color after ${seconds} s`);
}
check().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
