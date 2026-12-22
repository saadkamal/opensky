const { Compatible } = require("./compatible");

class Groq extends Compatible {
  static stream = true;
  static label = "Groq";
  static endpoint = "https://api.groq.com/openai/v1/chat/completions";
}

module.exports = { Groq };
