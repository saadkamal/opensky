const { Compatible } = require("./compatible");
const { readMessage } = require("./chat-stream");

// xAI documents stop, end_turn and tool call terminations differently
// across models, so accept its full set of clean finish reasons.
const finish = {
  text: ["stop", "end_turn"],
  tools: ["tool_calls", "stop", "end_turn"],
};

class Xai extends Compatible {
  static stream = true;
  static label = "xAI";
  static endpoint = "https://api.grok.com/v1/chat/completions";

  read(response, signal, onText, label) {
    return readMessage(response, signal, onText, label, finish);
  }
}

module.exports = { Xai };
