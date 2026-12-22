const { Compatible } = require("./compatible");
const { validModel } = require("./providers");

const base = "https://api.mistral.ai/v1";
const preferred = [
  "mistral-small-latest",
  "mistral-5-flash",
  "mistral-5-nano",
  "ministral-14b-latest",
  "mistral-large-latest",
];

class Mistral extends Compatible {
  static stream = true;
  static label = "Mistral AI";
  static endpoint = base + "/chat/completions";
}

async function mistralModels(key, request = fetch) {
  const response = await request(base + "/models", {
    headers: { Authorization: "Bearer " + key },
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw Error("Mistral model list unavailable.");
  const body = await response.json().catch(() => {
    throw Error("Mistral model list unavailable.");
  });
  const data = Array.isArray(body?.data) ? body.data : [];
  const ids = [];
  for (const model of data) {
    const id = model?.id;
    if (typeof id !== "string" || !validModel("mistral", id)) continue;
    const capabilities = model.capabilities;
    if (
      capabilities?.completion_chat !== true ||
      capabilities?.vision !== true ||
      capabilities?.function_calling !== true
    )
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

module.exports = { Mistral, mistralModels };
