const test = require("node:test");
const assert = require("node:assert/strict");
const { OpenRouterText } = require("../app/openrouter");
const LocalVision = require("../app/local-vision");
const { TargetError, recoverTarget } = require("../app/voice-target");

for (const [provider, Client] of [
  ["openrouter", OpenRouterText],
  ["here", LocalVision],
]) {
  test(
    provider + " accepts a new spoken command after dropping a stale target",
    async (t) => {
      const events = [];
      const client = new Client(
        "",
        {
          provider,
          language: "en",
          arm() {},
          status() {},
          error: assert.fail,
          voiceActive: () => true,
          targetPaused: (message) => events.push(message),
          cancel: () => events.push("cancel"),
          done: () => events.push("done"),
          act: async ([step]) => {
            events.push(step.text);
            if (step.text === "calculator") throw new TargetError("changed");
          },
        },
        assert.fail,
      );
      t.after(() => client.close());
      const ask = (text) =>
        client.ask(null, "audio", {
          controller: new AbortController(),
          result: Promise.resolve(text),
        });
      await ask("open calculator");
      await ask("open browser");
      assert.deepEqual(events, [
        "calculator",
        "cancel",
        "changed",
        "browser",
        "done",
      ]);
      assert(!client.closed);
    },
  );
}

test("a takeover, a server message or a stopped voice session cannot resume listening", () => {
  const client = {
    voiceActive: () => true,
    interrupt: assert.fail,
    targetPaused: assert.fail,
  };
  assert.equal(
    recoverTarget(client, Error("Paused · You took control")),
    false,
  );
  assert.equal(
    recoverTarget(client, Error("Paused · The target changed. Ask again.")),
    false,
  );
  client.voiceActive = () => false;
  assert.equal(recoverTarget(client, new TargetError("changed")), false);
});
