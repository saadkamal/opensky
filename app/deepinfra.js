const { Compatible } = require("./compatible");
const { validModel } = require("./providers");

const base = "https://api.deepinfra.com/v1/openai";
const preferred = [
  "Qwen/Qwen3.5-9B",
  "tencent/Hy4-flash",
  "deepseek-ai/DeepSeek-V4.1-Flash",
  "moonshotai/Kimi-K3.1-Pro",
];

class DeepInfra extends Compatible {
  static stream = true;
  static label = "DeepInfra";
  static endpoint = base + "/chat/completions";
}

// The public catalog tags which text models accept images and tools.
async function deepinfraModels(request = fetch) {
  const response = await request("https://api.deepinfra.com/models/list", {
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw Error("DeepInfra model list unavailable.");
  const data = await response.json().catch(() => {
    throw Error("DeepInfra model list unavailable.");
  });
  if (!Array.isArray(data)) throw Error("DeepInfra model list unavailable.");
  const ids = [];
  for (const model of data) {
    const id = model?.model_name;
    if (typeof id !== "string" || !validModel("deepinfra", id)) continue;
    if (model.type !== "text-generation") continue;
    const tags = Array.isArray(model.tags) ? model.tags : [];
    if (!tags.includes("tools") || !tags.includes("multimodal")) continue;
    if (!ids.includes(id)) ids.push(id);
  }
  const rank = (id) => {
    const at = preferred.indexOf(id);
    return at === -1 ? preferred.length : at;
  };
  return ids
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .map((id) => ({ id }));
}

module.exports = { DeepInfra, deepinfraModels };
