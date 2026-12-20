const { WhisperGateway } = require("./vercel");
const { validModel } = require("./providers");

const base = "https://gisoo.pro/api/v1";

// The public catalog needs no key. Keep chat models that see images and call tools.
async function gisooModels(request = fetch) {
  const response = await request(base + "/models", {
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw Error("Gisoo model list unavailable.");
  const data = (await response.json())?.data;
  if (!Array.isArray(data)) throw Error("Gisoo model list unavailable.");
  const ids = new Set(
    data
      .filter(
        (m) =>
          validModel("gisoo", m?.id) &&
          m.type === "chat" &&
          m.capabilities?.vision === true &&
          m.capabilities?.tools === true &&
          !/(?:-|:|\/)batch$/.test(m.id),
      )
      .map(({ id }) => id),
  );
  return [...ids].sort((a, b) => a.localeCompare(b)).map((id) => ({ id }));
}

class Gisoo extends WhisperGateway {
  static stream = true;
  static label = "Gisoo";
  static endpoint = base + "/chat/completions";
}

module.exports = { Gisoo, gisooModels };
