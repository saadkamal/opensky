const { spawn } = require("node:child_process");
const { accessSync, constants } = require("node:fs");

const binary = "/usr/bin/espeak-ng";
function available() {
  try {
    accessSync(binary, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// A reply is untrusted plain text. Skip code blocks, URLs and eSpeak controls.
function spokenText(text) {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/[\p{Cc}*[\]`#_]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 2000);
}

class SpokenReplies {
  constructor(start = spawn) {
    this.start = start;
  }

  get active() {
    return !!this.child;
  }

  stop() {
    if (this.child && !this.child.killed) this.child.kill();
  }

  speak(message, onEnd) {
    this.stop();
    const text = spokenText(message);
    if (!text) return;
    const voice = /\p{Script=Han}/u.test(text) ? "cmn" : "en";
    const { HOME, XDG_RUNTIME_DIR } = process.env;
    let child;
    try {
      child = this.start(binary, ["--stdin", "-v", voice, "-s", "155"], {
        env: { HOME, XDG_RUNTIME_DIR, LANG: "C.UTF-8" },
        stdio: ["pipe", "ignore", "ignore"],
      });
    } catch {
      return onEnd(true);
    }
    this.child = child;
    // A stalled sound server must not leave voice input blocked indefinitely.
    const timeout = setTimeout(() => child.kill(), 180000);
    const ended = (code) => {
      clearTimeout(timeout);
      if (this.child !== child) return;
      this.child = null;
      onEnd(code !== 0 && !child.killed);
    };
    child.once("error", ended);
    child.once("close", ended);
    // Stop can close the pipe while the reply is still being written.
    child.stdin.on("error", () => {});
    child.stdin.end(text);
  }
}
module.exports = { SpokenReplies, available };
