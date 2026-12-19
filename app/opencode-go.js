const { randomUUID } = require("node:crypto");
const { WhisperGateway } = require("./vercel");
const { validModel } = require("./providers");

const base = "https://opencode.ai/inference/go/openai/v1";
// OpenCode Go is a subscription for coding agents. Its harness rules ask for
// a stable session header per conversation and the client's own User-Agent,
// so one id is made per connection and reused for every request on it.
const sessionHeaders = (session) => ({
  "x-opencode-session": session,
  "User-Agent": "Opensky",
});
async function opencodeGoModels(key, request = fetch) {
  if (!key) return [];
  const response = await request(base + "/models", {
    headers: {
      Authorization: "Bearer " + key,
      ...sessionHeaders(randomUUID()),
    },
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw Error("OpenCode Go model list unavailable.");
  const { data } = await response.json();
  if (!Array.isArray(data)) throw Error("OpenCode Go model list unavailable.");
  return data
    .filter(
      (m) =>
        validModel("opencodego", m?.id) &&
        m.type === "chat" &&
        m.recommended_api === "chat-completions" &&
        Array.isArray(m.modalities?.input) &&
        m.modalities.input.some(
          (input) => typeof input === "string" && input.startsWith("image"),
        ) &&
        m.capabilities?.tools?.supported === true,
    )
    .map(({ id }) => ({ id }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

class OpenCodeGo extends WhisperGateway {
  static stream = true;
  static label = "OpenCode Go";
  static endpoint = base + "/chat/completions";

  constructor(...args) {
    super(...args);
    this.session = randomUUID();
  }
  requestHeaders() {
    return sessionHeaders(this.session);
  }
}
module.exports = { OpenCodeGo, opencodeGoModels, sessionHeaders };
