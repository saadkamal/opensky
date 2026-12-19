const { spawn } = require("node:child_process");
const { existsSync } = require("node:fs");
const { join } = require("node:path");
const { wave } = require("./speech");

function localVoice(root) {
  const engine = join(root, "piper", "piper.exe");
  const model = join(root, "en_US-lessac-medium.onnx");
  let busy = false;
  return async (text) => {
    if (
      busy ||
      typeof text !== "string" ||
      !text.trim() ||
      text.length > 600 ||
      ![engine, model, model + ".json"].every(existsSync)
    )
      return null;
    busy = true;
    try {
      return await new Promise((resolve) => {
        const child = spawn(engine, ["--model", model, "--output_raw"], {
          cwd: join(root, "piper"),
          windowsHide: true,
          stdio: ["pipe", "pipe", "ignore"],
        });
        const chunks = [];
        let size = 0;
        const finish = (result) => {
          clearTimeout(timer);
          resolve(result);
        };
        const timer = setTimeout(() => {
          child.kill();
          finish(null);
        }, 12000);
        child.stdout.on("data", (chunk) => {
          size += chunk.length;
          if (size > 3 * 1024 * 1024) {
            child.kill();
            finish(null);
          } else chunks.push(chunk);
        });
        child.stdin.on("error", () => finish(null));
        child.on("error", () => finish(null));
        child.on("close", (code) => {
          finish(
            code === 0 && size > 0 && size % 2 === 0
              ? Buffer.from(
                  wave(Buffer.concat(chunks), 22050).split(",")[1],
                  "base64",
                )
              : null,
          );
        });
        child.stdin.end(text.replace(/\s+/g, " ") + "\n", "utf8");
      });
    } finally {
      busy = false;
    }
  };
}
module.exports = { localVoice };
