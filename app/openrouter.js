const ChatCompletions = require("./chat-completions");
const { WhisperGateway } = require("./vercel");
const { routerModels } = require("./providers");

// Some organizations may only send requests to OpenRouter's EU address.
// Only OpenRouter's own addresses are allowed, so a key never leaves it.
const roots = { eu: "https://eu.openrouter.ai/api/v1" };
function routerRoot(region) {
  const name = typeof region === "string" ? region.trim().toLowerCase() : "";
  return Object.hasOwn(roots, name)
    ? roots[name]
    : "https://openrouter.ai/api/v1";
}

async function catalog(request = fetch, region) {
  const response = await request(routerRoot(region) + "/models", {
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw Error("OpenRouter model list unavailable.");
  return routerModels((await response.json()).data);
}

// Short answers matter more than long thinking for one click at a time.
const quick = (model) =>
  ["google/gemini-3.5-flash", "google/gemini-4-neon"].includes(model) ||
  model.startsWith("openai/gpt-6")
    ? { reasoning: { effort: "low" } }
    : {};

class OpenRouter extends ChatCompletions {
  static stream = true;
  static label = "OpenRouter";
  static headers = { "X-Title": "Opensky" };
  static rate = 24000;
  constructor(key, options, request) {
    super(key, options, request);
    this.endpoint = routerRoot(options?.region) + "/chat/completions";
  }
  options() {
    return quick(this.model);
  }
  async voiceReady() {
    if (!this.audioEnabled)
      throw Error("Choose an OpenRouter model with audio input in Settings.");
  }
}
// The same service, with speech turned into text on this computer. It works
// with every model that can see the screen, not only those that hear audio.
class OpenRouterText extends WhisperGateway {
  static stream = true;
  static label = OpenRouter.label;
  static headers = OpenRouter.headers;
  constructor(key, options, request) {
    super(key, options, request);
    this.endpoint = routerRoot(options?.region) + "/chat/completions";
  }
  options() {
    return quick(this.model);
  }
}
module.exports = { OpenRouter, OpenRouterText, catalog, routerRoot };
