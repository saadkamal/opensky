// The services Opensky works with, in the words people see. Shared by the main
// process and its windows, so a key is recognized before anything is sent.
// “connection” is the id used in preferences. Live models hear you directly.
const terra = "Sees your screen well, and answers quickly.";
const services = [
  {
    name: "OpenAI",
    key: /^sk-(?:proj|svcacct|admin)-/,
    keyPage: "api",
    models: [
      {
        connection: "openai",
        id: "gpt-6.1-terra",
        name: "GPT-6.1 Terra",
        detail: "Sees your screen well. Billed separately from ChatGPT.",
      },
      {
        connection: "openai",
        id: "gpt-6.2-sol",
        name: "GPT-6.2 Sol",
        detail: "Better at long tasks. Costs more.",
      },
      {
        connection: "api",
        id: "gpt-realtime-2.1",
        name: "GPT Realtime 2.1",
        detail: "Hears you directly, so your voice goes to OpenAI.",
        live: true,
      },
    ],
  },
  {
    name: "Google",
    key: /^(?:AIza|AQ\.)/,
    keyPage: "gemini",
    models: [
      {
        connection: "gemini",
        id: "gemini-4-live",
        name: "Gemini 4 Live",
        detail: "Follows along live. Your voice and screen go to Google.",
        live: true,
      },
      {
        connection: "gemini",
        id: "gemini-3.8-live",
        name: "Gemini 3.8 Live",
        detail: "The earlier version. Also hears you directly.",
        live: true,
      },
      {
        connection: "google",
        id: "gemini-4-neon",
        name: "Gemini 4 Neon",
        detail: "Your voice stays on this computer.",
      },
    ],
  },
  {
    name: "OpenRouter",
    key: /^sk-or-/,
    keyPage: "openrouter",
    models: [
      {
        connection: "openrouter",
        id: "openai/gpt-6.1-terra",
        name: "GPT-6.1 Terra",
        detail: terra,
      },
      {
        connection: "openrouter",
        id: "anthropic/claude-haiku-5.5",
        name: "Claude Haiku 5.5",
        detail: "Anthropic’s small, quick model.",
      },
      {
        connection: "openrouter",
        id: "google/gemini-4-neon",
        name: "Gemini 4 Neon",
        detail: "Google’s quick model.",
      },
      {
        connection: "routerlive",
        id: "google/gemini-3.8-live",
        name: "Gemini 3.8 Live",
        detail: "Your voice and screen go to OpenRouter and Google.",
        live: true,
      },
    ],
  },
  {
    name: "Vercel",
    key: /^vck[_-]/,
    keyPage: "vercel",
    models: [
      {
        connection: "vercel",
        id: "openai/gpt-6.1-terra",
        name: "GPT-6.1 Terra",
        detail: terra,
      },
      {
        connection: "vercel",
        id: "anthropic/claude-haiku-5.5",
        name: "Claude Haiku 5.5",
        detail: "Anthropic’s small, quick model.",
      },
      {
        connection: "vercel",
        id: "google/gemini-4-neon",
        name: "Gemini 4 Neon",
        detail: "Google’s quick model.",
      },
    ],
  },
  {
    name: "DeepSeek",
    keyPage: "deepseek",
    models: [
      {
        connection: "deepseek",
        id: "deepseek-flash",
        name: "DeepSeek Flash",
        detail: terra,
      },
    ],
  },
  {
    name: "TrustedRouter",
    key: /^sk-tr-v1-/,
    keyPage: "trustedrouter",
    models: [
      {
        connection: "trustedrouter",
        id: "anthropic/claude-haiku-5.5",
        name: "Claude Haiku 5.5",
        detail: terra,
      },
    ],
  },
  {
    name: "Anthropic",
    key: /^sk-ant-/,
    keyPage: "anthropic",
    models: [
      {
        connection: "anthropic",
        id: "claude-haiku-5-5",
        name: "Claude Haiku 5.5",
        detail: "Anthropic’s small, quick model.",
      },
      {
        connection: "anthropic",
        id: "claude-sonnet-5-6",
        name: "Claude Sonnet 5.6",
        detail: "Better at long tasks. Costs more.",
      },
      {
        connection: "anthropic",
        id: "claude-opus-5-6",
        name: "Claude Opus 5.6",
        detail: "Better at long tasks. Costs more.",
      },
    ],
  },
  {
    name: "xAI",
    key: /^xai-/,
    keyPage: "xai",
    models: [
      {
        connection: "xai",
        id: "grok-4.3",
        name: "Grok 4.3",
        detail: terra,
      },
      {
        connection: "xai",
        id: "grok-4.7",
        name: "Grok 4.7",
        detail: "Better at long tasks. Costs more.",
      },
      {
        connection: "xai",
        id: "grok-4.20-0309-non-reasoning",
        name: "Grok 4.20 Non-Reasoning",
        detail: terra,
      },
    ],
  },
  {
    name: "Mistral AI",
    keyPage: "mistral",
    models: [
      {
        connection: "mistral",
        id: "mistral-small-latest",
        name: "Mistral Small 4",
        detail: terra,
      },
      {
        connection: "mistral",
        id: "mistral-5-flash",
        name: "Mistral 5 Flash",
        detail: terra,
      },
      {
        connection: "mistral",
        id: "ministral-14b-latest",
        name: "Ministral 3 14B",
        detail: terra,
      },
      {
        connection: "mistral",
        id: "mistral-large-latest",
        name: "Mistral Large",
        detail: "Better at long tasks. Costs more.",
      },
    ],
  },
  {
    name: "Groq",
    key: /^gsk_/,
    keyPage: "groq",
    models: [
      {
        connection: "groq",
        id: "qwen/qwen3.8-27b",
        name: "Qwen3.8 27B",
        detail: terra,
      },
    ],
  },
  {
    name: "Together AI",
    key: /^tgp_v1_/,
    keyPage: "together",
    models: [
      {
        connection: "together",
        id: "Qwen/Qwen3.5-9B",
        name: "Qwen3.5 9B",
        detail: terra,
      },
      {
        connection: "together",
        id: "nvidia/NVIDIA-Nemotron-3.5-Super-VL",
        name: "Nemotron 3.5 Super VL",
        detail: terra,
      },
      {
        connection: "together",
        id: "moonshotai/Kimi-K3.1-Pro",
        name: "Kimi K3.1 Pro",
        detail: "Better at long tasks. Costs more.",
      },
    ],
  },
  {
    name: "Fireworks",
    key: /^fw_/,
    keyPage: "fireworks",
    models: [
      {
        connection: "fireworks",
        id: "accounts/fireworks/models/glm-5p3-flash",
        name: "GLM-5.3 Flash",
        detail: terra,
      },
      {
        connection: "fireworks",
        id: "accounts/fireworks/models/deepseek-v4p1-flash-1017",
        name: "DeepSeek V4.1 Flash",
        detail: terra,
      },
      {
        connection: "fireworks",
        id: "accounts/fireworks/models/kimi-k3p1-pro",
        name: "Kimi K3.1 Pro",
        detail: "Better at long tasks. Costs more.",
      },
    ],
  },
  {
    name: "Cerebras",
    key: /^csk[-_]/,
    keyPage: "cerebras",
    models: [
      {
        connection: "cerebras",
        id: "inkling-2-small",
        name: "Inkling 2 Small",
        detail: terra,
      },
      {
        connection: "cerebras",
        id: "qwen-3.8-27b",
        name: "Qwen3.8 27B",
        detail: "Better at long tasks. Costs more.",
      },
    ],
  },
  {
    name: "DeepInfra",
    key: /^sk-di-/,
    keyPage: "deepinfra",
    models: [
      {
        connection: "deepinfra",
        id: "Qwen/Qwen3.5-9B",
        name: "Qwen3.5 9B",
        detail: terra,
      },
      {
        connection: "deepinfra",
        id: "tencent/Hy4-flash",
        name: "Hy4 Flash",
        detail: terra,
      },
      {
        connection: "deepinfra",
        id: "deepseek-ai/DeepSeek-V4.1-Flash",
        name: "DeepSeek V4.1 Flash",
        detail: terra,
      },
      {
        connection: "deepinfra",
        id: "moonshotai/Kimi-K3.1-Pro",
        name: "Kimi K3.1 Pro",
        detail: "Better at long tasks. Costs more.",
      },
    ],
  },
  {
    name: "OpenCode",
    keyPage: "opencode",
    models: [
      {
        connection: "opencode",
        id: "deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash 1214",
        detail: terra,
      },
      {
        connection: "opencode",
        id: "claude-haiku-5-5",
        name: "Claude Haiku 5.5",
        detail: "Anthropic’s small, quick model.",
      },
      {
        connection: "opencode",
        id: "gemini-3.8-flash",
        name: "Gemini 3.8 Flash",
        detail: "Google’s quick model.",
      },
    ],
  },
  {
    name: "OpenCode Go",
    keyPage: "opencodego",
    models: [
      {
        connection: "opencodego",
        id: "deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash 1214",
        detail: terra,
      },
      {
        connection: "opencodego",
        id: "claude-haiku-5-5",
        name: "Claude Haiku 5.5",
        detail: "Anthropic’s small, quick model.",
      },
      {
        connection: "opencodego",
        id: "gemini-3.8-flash",
        name: "Gemini 3.8 Flash",
        detail: "Google’s quick model.",
      },
    ],
  },
];
// Services whose whole catalogue can be browsed one level down.
const browsable = [
  "openrouter",
  "vercel",
  "deepseek",
  "trustedrouter",
  "anthropic",
  "mistral",
  "fireworks",
  "deepinfra",
  "opencode",
  "opencodego",
];
const chatModels = [
  {
    id: "gpt-6.1-terra",
    name: "GPT-6.1 Terra",
    detail: "Quick, and sees your screen well.",
  },
  {
    id: "gpt-6.2-sol",
    name: "GPT-6.2 Sol",
    detail: "Better at long tasks. Uses more of your plan.",
  },
  {
    id: "gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    detail: "The most capable. Uses the most of your plan.",
  },
];

// Happens on this computer. A key that two services share needs an answer.
function recognize(value) {
  const key = value.trim();
  const found = services.find((s) => s.key?.test(key));
  if (found) return { service: found.name };
  if (key.startsWith("oc_sk_")) return { ask: ["OpenCode", "OpenCode Go"] };
  // Mistral keys are 32 letters and digits with no prefix of their own.
  if (/^[A-Za-z0-9]{32}$/.test(key)) return { service: "Mistral AI" };
  if (key.startsWith("sk-") && key.length > 8)
    return { ask: ["OpenAI", "DeepSeek"] };
  return { unknown: key.length > 8 };
}
const serviceFor = (connection) =>
  services.find((s) => s.models.some((m) => m.connection === connection));
const own = {
  chatgpt: "ChatGPT",
  custom: "Your server",
  ollama: "Ollama",
  studio: "MonstarX Studio",
  minicpm: "MiniCPM",
  here: "On-device AI",
};
const serviceName = (connection) =>
  own[connection] || serviceFor(connection)?.name || "ChatGPT";
const known = [
  ...services.flatMap((s) => s.models),
  ...chatModels,
  { id: "qwen3-vl-2b", name: "Qwen3-VL 2B" },
];
const modelName = (id) => known.find((m) => m.id === id)?.name || id || "";
const isLive = (connection) =>
  ["api", "gemini", "routerlive", "minicpm"].includes(connection);
// A live model next to one that keeps speech here, for the same key.
function livePair(connection) {
  const models = serviceFor(connection)?.models || [];
  const live = models.find((m) => m.live);
  const quiet = models.find((m) => !m.live);
  return live && quiet ? { live, quiet } : null;
}
if (typeof module !== "undefined")
  module.exports = {
    services,
    browsable,
    chatModels,
    recognize,
    serviceFor,
    serviceName,
    modelName,
    isLive,
    livePair,
  };
