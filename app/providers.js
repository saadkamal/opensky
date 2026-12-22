const { languageCode } = require("./languages");
const { localModel, studioId } = require("./local-services");
const { normalizeBaseUrl } = require("./gateway-url");
// “clicks” is from earlier versions. Settings no longer offers it.
const reviewModes = ["matters", "all", "never"];
// Earlier versions also had “clicks”, or saved no answer at all. Both ask only
// when it matters, like a new setup.
const reviewLevel = (config) =>
  reviewModes.includes(config.reviewMode) ? config.reviewMode : "matters";
// 0.8.0 saved “all” for everyone, so it doesn't show what somebody wants. Move
// it once. `asksLess` is false until the bar has said so, and true after that or
// after any choice in Settings, which then stays.
const askLess = (config) =>
  config.reviewMode === "all" && config.asksLess === undefined
    ? { ...config, reviewMode: "matters", asksLess: false }
    : config;
// Opening the bar starts listening, unless someone turned that off. A live
// conversation sends sound and the screen away, so there it waits for a yes.
const listensOnOpen = (config, { voiceHere, direct }) =>
  config.voice !== false && (config.autoListen ?? (voiceHere && !direct));
const names = {
  openai: "OpenAI",
  google: "Google",
  api: "OpenAI",
  vercel: "Vercel AI Gateway",
  deepseek: "DeepSeek",
  custom: "OpenAI-compatible API",
  openrouter: "OpenRouter",
  trustedrouter: "TrustedRouter",
  anthropic: "Anthropic",
  xai: "xAI",
  mistral: "Mistral AI",
  groq: "Groq",
  together: "Together AI",
  fireworks: "Fireworks",
  cerebras: "Cerebras",
  deepinfra: "DeepInfra",
  opencode: "OpenCode",
  opencodego: "OpenCode Go",
  routerlive: "OpenRouter",
  gemini: "Google",
};
// Two ways to use one service share its key.
const slots = {
  openai: "secret",
  google: "geminiSecret",
  api: "secret",
  vercel: "gatewaySecret",
  deepseek: "deepseekSecret",
  custom: "customSecret",
  openrouter: "routerSecret",
  trustedrouter: "trustedRouterSecret",
  anthropic: "anthropicSecret",
  xai: "xaiSecret",
  mistral: "mistralSecret",
  groq: "groqSecret",
  together: "togetherSecret",
  fireworks: "fireworksSecret",
  cerebras: "cerebrasSecret",
  deepinfra: "deepInfraSecret",
  opencode: "openCodeSecret",
  opencodego: "openCodeSecret",
  routerlive: "routerSecret",
  gemini: "geminiSecret",
};
const variables = {
  openai: "OPENAI_API_KEY",
  google: "GEMINI_API_KEY",
  api: "OPENAI_API_KEY",
  vercel: "AI_GATEWAY_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  custom: "OPENSKY_CUSTOM_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  trustedrouter: "TRUSTEDROUTER_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  xai: "XAI_API_KEY",
  mistral: "MISTRAL_API_KEY",
  groq: "GROQ_API_KEY",
  together: "TOGETHER_API_KEY",
  fireworks: "FIREWORKS_API_KEY",
  cerebras: "CEREBRAS_API_KEY",
  deepinfra: "DEEPINFRA_API_KEY",
  opencode: "OPENCODE_API_KEY",
  opencodego: "OPENCODE_GO_API_KEY",
  routerlive: "OPENROUTER_API_KEY",
  gemini: "GEMINI_API_KEY",
};
// Read only the provider settings we use. Keep credentials out of the
// environment inherited by helpers, browsers and other apps we start.
function takeProviderEnvironment(env) {
  const settings = Object.create(null);
  const names = new Set(Object.values(variables));
  for (const name of [...names, "OPENSKY_CUSTOM_BASE_URL", "OPENSKY_MODEL"]) {
    if (env[name] !== undefined) settings[name] = env[name];
  }
  // Windows names are case-insensitive. A spread copy of process.env isn't.
  for (const name of Object.keys(env)) {
    if (names.has(name.toUpperCase()) || /_API_KEY$/i.test(name))
      delete env[name];
  }
  return settings;
}
const liveModels = {
  gemini: ["gemini-4-live", "gemini-3.8-live"],
  routerlive: ["google/gemini-3.8-live"],
};
const defaults = {
  openai: "gpt-6.1-terra",
  google: "gemini-4-neon",
  api: "gpt-realtime-2.1",
  vercel: "openai/gpt-6.1-terra",
  deepseek: "deepseek-flash",
  custom: "",
  openrouter: "openai/gpt-6.1-terra",
  trustedrouter: "anthropic/claude-haiku-5.5",
  anthropic: "claude-haiku-5-5",
  xai: "grok-4.3",
  mistral: "mistral-small-latest",
  groq: "qwen/qwen3.8-27b",
  together: "Qwen/Qwen3.5-9B",
  fireworks: "accounts/fireworks/models/glm-5p3-flash",
  cerebras: "inkling-2-small",
  deepinfra: "Qwen/Qwen3.5-9B",
  opencode: "deepseek-v4.1-flash",
  opencodego: "deepseek-v4.1-flash",
  gemini: liveModels.gemini[0],
  routerlive: liveModels.routerlive[0],
  here: "qwen3-vl-2b",
  ollama: "qwen3-vl:2b-instruct",
  studio: "",
  minicpm: "MiniCPM-o 4.5",
  chatgpt: "",
};

// Keep existing fallback priority so adding another key does not reroute requests.
function availableKey(config, env = process.env) {
  return [
    "gemini",
    "api",
    "openrouter",
    "vercel",
    "deepseek",
    "trustedrouter",
    "anthropic",
    "xai",
    "mistral",
    "groq",
    "together",
    "fireworks",
    "cerebras",
    "deepinfra",
    "opencode",
    "opencodego",
  ].find((id) => env[variables[id]] || config[slots[id]]);
}
function modelSettings(config, env = process.env) {
  return {
    ...defaults,
    ollama: config.model || defaults.ollama,
    api: env.OPENSKY_MODEL || defaults.api,
    ...config.models,
  };
}
// A custom key only applies to its configured root, including any tenant path.
function customEnvRoot(env) {
  if (!env.OPENSKY_CUSTOM_API_KEY || !env.OPENSKY_CUSTOM_BASE_URL) return "";
  try {
    return normalizeBaseUrl(env.OPENSKY_CUSTOM_BASE_URL);
  } catch {
    return "";
  }
}
function activeVariable(id, config, env) {
  if (
    id === "custom" &&
    (!config.customBaseUrl || config.customBaseUrl !== customEnvRoot(env))
  )
    return null;
  return env[variables[id]] ? variables[id] : null;
}
function credentials(config, env = process.env) {
  const result = Object.fromEntries(
    Object.keys(slots).map((id) => [
      id,
      {
        saved: Boolean(config[slots[id]]),
        env: activeVariable(id, config, env),
      },
    ]),
  );
  result.custom.envBaseUrl = customEnvRoot(env);
  return result;
}
function readKey(id, config, storage, env = process.env) {
  if (!Object.hasOwn(slots, id)) return null;
  const variable = activeVariable(id, config, env);
  if (variable) return env[variable];
  const value = config[slots[id]];
  if (!value) return "";
  const secret = storage.decryptString(Buffer.from(value, "base64"));
  if (id !== "custom") return secret;
  // Also check at use time in case the preferences file was edited directly.
  const prefix = config.customBaseUrl + "\n";
  return secret.startsWith(prefix) ? secret.slice(prefix.length) : "";
}

function validModel(id, model) {
  if (typeof model !== "string") return false;
  if (id === "studio") return studioId(model);
  if (id === "minicpm" || id === "here") return model === defaults[id];
  // A custom ID is sent as a JSON string. Gateways can use names like @org/model+vision.
  if (id === "custom")
    return !!model.trim() && /^[^\p{Cc}]{1,256}$/u.test(model);
  return /^[~a-zA-Z0-9._:/-]{1,160}$/.test(model);
}
function saveConfig(config, prefs, storage, env = process.env) {
  const { provider: id, model, key, remove } = prefs;
  if (!Object.hasOwn(defaults, id)) throw Error("Unknown connection.");
  if (!validModel(id, model)) throw Error("Choose a model first.");
  if (id === "ollama" && !localModel(model))
    throw Error("Use a locally installed model.");
  if (liveModels[id] && !liveModels[id].includes(model))
    throw Error("Select a supported Gemini Live model.");
  // Settings resubmits the previous approval level on every save. A new
  // connection or custom API root must not inherit it silently.
  const customRoot = id === "custom" ? normalizeBaseUrl(prefs.baseUrl) : null;
  const connectionChanged =
    !!config.provider &&
    (id !== config.provider ||
      (id === "custom" && customRoot !== config.customBaseUrl));
  const next = {
    ...config,
    provider: id,
    models: { ...config.models, [id]: model },
    slow: !!prefs.slow,
    reviewMode: reviewModes.includes(prefs.reviewMode)
      ? prefs.reviewMode
      : reviewLevel(config),
    shareControls: id !== "minicpm" && prefs.shareControls === true,
    localVoice:
      id === "chatgpt" && typeof prefs.localVoice === "boolean"
        ? prefs.localVoice
        : !!config.localVoice,
    speed:
      id === "chatgpt"
        ? ["priority", "ultrafast"].includes(prefs.speed)
          ? prefs.speed
          : ""
        : config.speed,
    language: languageCode(prefs.language ?? config.language),
    preferences: prefs.preferences.slice(0, 3000),
    onboarded: true,
    autoListen:
      typeof prefs.autoListen === "boolean"
        ? prefs.autoListen
        : config.autoListen,
  };
  if (connectionChanged && next.reviewMode === "never")
    next.reviewMode = "matters";
  if (id === "custom") {
    next.customBaseUrl = customRoot;
    if (config.customBaseUrl !== next.customBaseUrl) {
      delete next[slots.custom];
      if (config.customBaseUrl) next.shareControls = false;
      if (config.customBaseUrl) next.autoListen = false;
    }
  }
  if (slots[id]) {
    const slot = slots[id];
    if (remove) delete next[slot];
    if (key) {
      if (activeVariable(id, next, env))
        throw Error("The environment key is active.");
      if (
        id !== "trustedrouter" &&
        id !== "custom" &&
        key.startsWith("sk-tr-v1-")
      )
        throw Error("Choose TrustedRouter for this key.");
      if (id !== "vercel" && id !== "custom" && /^vck[_-]/.test(key))
        throw Error("Choose Vercel AI Gateway for this key.");
      if (id === "vercel" && /^(sk-|AIza|AQ\.|vcp_)/.test(key))
        throw Error("Use a Vercel AI Gateway API key.");
      if (
        ["openai", "api", "deepseek", "trustedrouter"].includes(id) &&
        key.startsWith("sk-or-")
      )
        throw Error("Choose OpenRouter for this key.");
      if (
        ["deepseek", "trustedrouter"].includes(id) &&
        key.startsWith("sk-proj-")
      )
        throw Error("Choose OpenAI for this key.");
      if (slot === "routerSecret" && !key.startsWith("sk-or-"))
        throw Error("Use an OpenRouter key beginning with sk-or-.");
      if (["gemini", "google"].includes(id) && key.startsWith("sk-"))
        throw Error("Use a Gemini API key from Google AI Studio.");
      if (
        ["openai", "api", "deepseek", "trustedrouter"].includes(id) &&
        /^(AIza|AQ\.)/.test(key)
      )
        throw Error("Choose Google for this key.");
      if (["opencode", "opencodego"].includes(id) && !key.startsWith("oc_sk_"))
        throw Error("Use an OpenCode API key.");
      if (
        !["opencode", "opencodego", "custom"].includes(id) &&
        key.startsWith("oc_sk_")
      )
        throw Error("Choose OpenCode for this key.");
      if (
        ["opencode", "opencodego"].includes(id) &&
        (key.startsWith("sk-or-") ||
          key.startsWith("sk-tr-v1-") ||
          key.startsWith("sk-proj-") ||
          /^vck[_-]/.test(key) ||
          /^(AIza|AQ\.)/.test(key))
      )
        throw Error("Use an OpenCode API key.");
      if (id !== "anthropic" && id !== "custom" && key.startsWith("sk-ant-"))
        throw Error("Choose Anthropic for this key.");
      if (id !== "xai" && id !== "custom" && key.startsWith("xai-"))
        throw Error("Choose xAI for this key.");
      if (id !== "groq" && id !== "custom" && key.startsWith("gsk_"))
        throw Error("Choose Groq for this key.");
      if (id !== "together" && id !== "custom" && key.startsWith("tgp_v1_"))
        throw Error("Choose Together AI for this key.");
      if (id !== "fireworks" && id !== "custom" && key.startsWith("fw_"))
        throw Error("Choose Fireworks for this key.");
      if (id !== "cerebras" && id !== "custom" && /^csk[-_]/.test(key))
        throw Error("Choose Cerebras for this key.");
      if (id !== "deepinfra" && id !== "custom" && key.startsWith("sk-di-"))
        throw Error("Choose DeepInfra for this key.");
      if (
        [
          "anthropic",
          "xai",
          "mistral",
          "groq",
          "together",
          "fireworks",
          "cerebras",
          "deepinfra",
        ].includes(id)
      ) {
        if (key.startsWith("sk-or-"))
          throw Error("Choose OpenRouter for this key.");
        if (key.startsWith("sk-tr-v1-"))
          throw Error("Choose TrustedRouter for this key.");
        if (/^vck[_-]/.test(key))
          throw Error("Choose Vercel AI Gateway for this key.");
        if (key.startsWith("sk-proj-"))
          throw Error("Choose OpenAI for this key.");
        if (/^(AIza|AQ\.)/.test(key))
          throw Error("Choose Google for this key.");
      }
      if (
        !storage.isEncryptionAvailable() ||
        (typeof storage.getSelectedStorageBackend === "function" &&
          storage.getSelectedStorageBackend() === "basic_text")
      )
        throw Error(
          id === "custom"
            ? "Unlock the system key store or set both OPENSKY_CUSTOM_BASE_URL and OPENSKY_CUSTOM_API_KEY."
            : "Unlock the system key store or set " + variables[id] + ".",
        );
      const secret = id === "custom" ? next.customBaseUrl + "\n" + key : key;
      next[slot] = storage.encryptString(secret).toString("base64");
    }
    if (id !== "custom" && !env[variables[id]] && !next[slot] && !remove)
      throw Error("Enter your " + names[id] + " API key.");
    if (remove && !key) next.autoListen = false;
  }
  return next;
}
function codexModels(data) {
  if (!Array.isArray(data)) return [];
  return data
    .filter(
      (m) =>
        validModel("chatgpt", m?.model) &&
        hasCapability(m.inputModalities, "image") &&
        !m.hidden,
    )
    .map((m) => ({
      id: m.model,
      audio: m.inputModalities.includes("audio"),
      preferred: m.isDefault === true,
      tiers: (Array.isArray(m.serviceTiers) ? m.serviceTiers : [])
        .filter((t) => ["priority", "ultrafast"].includes(t?.id))
        .map((t) => ({
          id: t.id,
          name: typeof t.name === "string" ? t.name : t.id,
        })),
    }))
    .sort(
      (a, b) =>
        Number(b.audio) - Number(a.audio) ||
        Number(b.preferred) - Number(a.preferred),
    );
}
// One malformed catalog entry should not hide the other models. Strings also
// have includes(), but only an array can declare individual capabilities.
function hasCapability(list, name) {
  return Array.isArray(list) && list.includes(name);
}
function routerModels(data) {
  return data
    .filter(
      (m) =>
        validModel("openrouter", m?.id) &&
        hasCapability(m.architecture?.input_modalities, "image") &&
        hasCapability(m.supported_parameters, "tools") &&
        !m.id.endsWith(":batch"),
    )
    .map((m) => ({
      id: m.id,
      audio: m.architecture.input_modalities.includes("audio"),
    }))
    .sort(
      (a, b) => Number(b.audio) - Number(a.audio) || a.id.localeCompare(b.id),
    );
}
module.exports = {
  takeProviderEnvironment,
  availableKey,
  modelSettings,
  credentials,
  readKey,
  saveConfig,
  validModel,
  hasCapability,
  codexModels,
  routerModels,
  liveModels,
  defaults,
  slots,
  reviewModes,
  reviewLevel,
  askLess,
  listensOnOpen,
};
