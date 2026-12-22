const { Compatible } = require("./compatible");

class Together extends Compatible {
  static stream = true;
  static label = "Together AI";
  static endpoint = "https://api.together.ai/v1/chat/completions";
}

module.exports = { Together };
