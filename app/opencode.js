const { randomUUID } = require("node:crypto");
const { Compatible, catalogIds } = require("./compatible");

const base = "https://opencode.ai/inference";
const preferred = [
  "deepseek-v4.1-flash",
  "claude-haiku-5-5",
  "gemini-3.8-flash",
];
// OpenCode asks clients to identify themselves and send a stable session ID
// so conversations can be routed consistently and their prompt cache reused.
const userAgent = "Opensky/" + require("../package.json").version;

async function listed(key, url, request = fetch) {
  const response = await request(url, {
    headers: key ? { Authorization: "Bearer " + key } : {},
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw Error("OpenCode model list unavailable.");
  return response.json();
}

// Paid pay-as-you-go models only. Free chat models are limited to OpenCode.
async function opencodeModels(key, request = fetch) {
  const data = await listed(key, base + "/v1/models", request);
  return catalogIds(data, { preferred, paidOnly: true }).map((id) => ({ id }));
}

// Go models draw from the subscription's monthly allowance.
async function opencodeGoModels(key, request = fetch) {
  const data = await listed(key, base + "/go/v1/models", request);
  return catalogIds(data, { preferred, paidOnly: true }).map((id) => ({ id }));
}

class OpenCode extends Compatible {
  static stream = true;
  static label = "OpenCode";
  static endpoint = base + "/openai/v1/chat/completions";
  static headers = { "User-Agent": userAgent };
  constructor(...args) {
    super(...args);
    this.headers = {
      "x-opencode-session": (this.sessionId ??=
        "ses_" + randomUUID().replace(/-/g, "")),
    };
  }
}

class OpenCodeGo extends OpenCode {
  static label = "OpenCode Go";
  static endpoint = base + "/go/openai/v1/chat/completions";
}

module.exports = { OpenCode, OpenCodeGo, opencodeModels, opencodeGoModels };
