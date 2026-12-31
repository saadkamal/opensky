const { WhisperGateway } = require("./vercel");
const { validModel } = require("./providers");

const base = "https://api.fluence.cloud/v1";

async function fluenceModels(request = fetch) {
  const response = await request(base + "/models", {
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw Error("Fluence model list unavailable.");
  const data = (await response.json())?.data;
  if (!Array.isArray(data)) throw Error("Fluence model list unavailable.");
  return [
    ...new Set(
      data
        .filter(
          (model) =>
            validModel("fluence", model?.id) &&
            model.tools === true &&
            Array.isArray(model.protocols) &&
            model.protocols.includes("chat/completions"),
        )
        .map(({ id }) => id),
    ),
  ]
    .sort((a, b) => a.localeCompare(b))
    .map((id) => ({ id }));
}

class Fluence extends WhisperGateway {
  static stream = true;
  static label = "Fluence";
  static endpoint = base + "/chat/completions";
}

module.exports = { Fluence, fluenceModels };
