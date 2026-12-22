const { WhisperGateway } = require("./vercel");
const { validModel } = require("./providers");

// Shared building blocks for OpenAI-compatible services. A provider only
// needs its address, label and any extra headers; requests and local speech
// behave like the other gateways.
class Compatible extends WhisperGateway {}

function hasImageInput(model) {
  const input = model?.modalities?.input;
  return (
    Array.isArray(input) &&
    input.some(
      (kind) =>
        kind === "image" ||
        (typeof kind === "string" && kind.startsWith("image/")),
    )
  );
}

function hasTextOutput(model) {
  const output = model?.modalities?.output;
  return Array.isArray(output) && output.includes("text");
}

function hasTools(model) {
  const tools = model?.capabilities?.tools;
  if (tools === true || tools?.supported === true) return true;
  if (Array.isArray(tools)) return tools.includes("tools");
  const parameters = model?.supported_parameters;
  return Array.isArray(parameters) && parameters.includes("tools");
}

// Free chat models on OpenCode are restricted to the OpenCode client. A
// paid preset should only offer models its key can actually call.
function isFree(model) {
  const price = model?.cost?.text?.input?.price;
  return (
    (typeof model?.id === "string" && model.id.endsWith("-free")) ||
    (typeof model?.name === "string" && /\bfree\b/i.test(model.name)) ||
    price === 0
  );
}

// Turn a catalog shaped like OpenCode's public model list into usable IDs.
function catalogIds(data, { preferred = [], paidOnly = false } = {}) {
  const items = Array.isArray(data?.data) ? data.data : [];
  const ids = [];
  for (const model of items) {
    const id = model?.id;
    if (typeof id !== "string" || !validModel("openai", id)) continue;
    if (model.type !== undefined && model.type !== "chat") continue;
    if (!hasImageInput(model) || !hasTextOutput(model) || !hasTools(model))
      continue;
    if (paidOnly && isFree(model)) continue;
    if (!ids.includes(id)) ids.push(id);
  }
  const rank = (id) => {
    const at = preferred.indexOf(id);
    return at === -1 ? preferred.length : at;
  };
  return ids.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

module.exports = {
  Compatible,
  catalogIds,
  hasImageInput,
  hasTextOutput,
  hasTools,
  isFree,
};
