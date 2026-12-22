const { Compatible } = require("./compatible");

class Cerebras extends Compatible {
  static stream = true;
  static label = "Cerebras";
  static endpoint = "https://api.cerebras.ai/v1/chat/completions";
  // Both vision models think slowly unless this is turned down.
  options() {
    return { reasoning_effort: "none" };
  }
}

module.exports = { Cerebras };
