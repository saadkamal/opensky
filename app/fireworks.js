const { Compatible } = require("./compatible");
const { validModel } = require("./providers");

const base = "https://api.fireworks.ai";
const account = base + "/v1/accounts/fireworks/models";
const preferred = [
  "accounts/fireworks/models/glm-5p3-flash",
  "accounts/fireworks/models/deepseek-v4p1-flash-1017",
  "accounts/fireworks/models/hy4-flash",
  "accounts/fireworks/models/kimi-k3p1-pro",
];

class Fireworks extends Compatible {
  static stream = true;
  static label = "Fireworks";
  static endpoint = base + "/inference/v1/chat/completions";
}

// The inference /models route only lists IDs. The account catalog adds
// supportsImageInput and supportsTools, which desktop control needs.
async function fireworksModels(key, request = fetch) {
  const response = await request(account + "?filter=supports_serverless=true", {
    headers: { Authorization: "Bearer " + key },
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw Error("Fireworks model list unavailable.");
  const body = await response.json().catch(() => {
    throw Error("Fireworks model list unavailable.");
  });
  const models = Array.isArray(body?.models) ? body.models : [];
  const ids = [];
  for (const model of models) {
    const id = model?.name;
    if (
      typeof id !== "string" ||
      !id.startsWith("accounts/fireworks/models/") ||
      !validModel("fireworks", id)
    )
      continue;
    if (model.supportsImageInput !== true || model.supportsTools !== true)
      continue;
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

module.exports = { Fireworks, fireworksModels };
