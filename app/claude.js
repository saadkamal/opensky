// Claude through the person's own Claude Code sign-in. Opensky runs the official
// `claude` program and never reads or copies its credentials. Claude gets no
// tools of its own: it can only answer, or return steps that Opensky checks and
// runs like any other model's.
const { spawn } = require("node:child_process");
const { existsSync } = require("node:fs");
const { homedir, tmpdir } = require("node:os");
const { join, delimiter } = require("node:path");
const { WhisperGateway } = require("./vercel");
const { desktopTool } = require("./zoom");

const endpoint = "claude-code:";
const maxOutput = 4 * 1024 * 1024;

function program() {
  const name = process.platform === "win32" ? "claude.exe" : "claude";
  const folders = [
    join(homedir(), ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    ...(process.env.PATH || "").split(delimiter),
  ];
  const found = folders
    .filter(Boolean)
    .map((folder) => join(folder, name))
    .find((file) => existsSync(file));
  if (!found) throw Error("Install Claude Code, then run claude auth login.");
  return found;
}

// An API key or the settings of a surrounding Claude Code session would change
// which account is used and how, so none of them reach the program.
function environment(env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) =>
        !/^(?:CLAUDE|ANTHROPIC)/i.test(name) || name === "CLAUDE_CONFIG_DIR",
    ),
  );
}

function run(args, { input = "", signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program(), args, {
      env: environment(),
      cwd: tmpdir(),
      signal,
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (text) => {
      output += text;
      if (output.length > maxOutput) child.kill();
    });
    child.once("error", (error) =>
      reject(signal?.aborted ? signal.reason : error),
    );
    child.once("close", (code) => resolve({ code, output }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

async function signedIn() {
  const { output } = await run(["auth", "status"], {
    signal: AbortSignal.timeout(15000),
  });
  try {
    return JSON.parse(output).loggedIn === true;
  } catch {
    return false;
  }
}

// One request holds the whole conversation, so write the earlier turns out.
function content(messages) {
  const blocks = [];
  const say = (text) => blocks.push({ type: "text", text });
  for (const { role, content, tool_calls } of messages) {
    if (role === "system") continue;
    if (role === "tool") say("Desktop result: " + content);
    else if (tool_calls)
      for (const call of tool_calls)
        say("You called desktop with " + call.function.arguments);
    else if (role === "assistant") say("You replied: " + content);
    else if (typeof content === "string") say("User: " + content);
    else
      for (const part of content) {
        if (part.type === "text") say("User: " + part.text);
        if (part.type !== "image_url") continue;
        const [, media_type, data] =
          /^data:(image\/[a-z]+);base64,(.*)$/.exec(part.image_url.url) || [];
        if (data)
          blocks.push({
            type: "image",
            source: { type: "base64", media_type, data },
          });
      }
  }
  return blocks;
}

function schema(parameters) {
  return {
    type: "object",
    properties: {
      steps: parameters.properties.steps,
      reply: { type: "string" },
    },
  };
}

function args({ model, system, format }) {
  return [
    "--print",
    ...["--model", model],
    ...["--effort", "low"],
    ...["--input-format", "stream-json"],
    ...["--output-format", "stream-json"],
    "--verbose",
    ...["--tools", ""],
    ...["--setting-sources", ""],
    "--strict-mcp-config",
    "--safe-mode",
    "--no-session-persistence",
    ...["--system-prompt", system],
    ...(format ? ["--json-schema", JSON.stringify(format)] : []),
  ];
}

// Turns Claude Code's result into the reply that ChatCompletions reads.
function message(output) {
  let result;
  for (const line of output.split("\n")) {
    try {
      const event = JSON.parse(line);
      if (event.type === "result") result = event;
    } catch {
      // Not every line has to be an event.
    }
  }
  if (!result) throw Error("Claude Code stopped without an answer.");
  if (result.is_error) {
    const reason = String(result.result || "");
    if (/log ?in|authenticat|OAuth/i.test(reason))
      throw Error("Sign in to Claude Code. Run claude auth login.");
    if (/limit/i.test(reason))
      throw Error("Claude Code usage limit reached. Try again later.");
    throw Error("Claude Code request failed. Check the model in Settings.");
  }
  const { steps, reply } = result.structured_output ?? {};
  if (Array.isArray(steps) && steps.length)
    return {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: result.uuid,
          type: "function",
          function: { name: "desktop", arguments: JSON.stringify({ steps }) },
        },
      ],
    };
  return {
    role: "assistant",
    content: result.structured_output ? reply || "" : result.result,
  };
}

async function request({ body, signal }) {
  const { model, messages, tools } = JSON.parse(body);
  const tool = tools?.[0].function;
  const system = [
    messages.find(({ role }) => role === "system")?.content,
    tool &&
      "You have no tools for the desktop. To act, return the actions in steps " +
        "and nothing in reply. Opensky runs them and sends you a new picture. " +
        "When the task is done, or to answer, return only reply. " +
        tool.description,
  ]
    .filter(Boolean)
    .join("\n\n");
  const input =
    JSON.stringify({
      type: "user",
      message: { role: "user", content: content(messages) },
    }) + "\n";
  const { output } = await run(
    args({ model, system, format: tool && schema(tool.parameters) }),
    { input, signal },
  );
  const reply = message(output);
  return Response.json({
    choices: [
      {
        message: reply,
        finish_reason: reply.tool_calls ? "tool_calls" : "stop",
      },
    ],
  });
}

class ClaudeCode extends WhisperGateway {
  static label = "Claude Code";
  static endpoint = endpoint;

  constructor(key, callbacks, fallback = fetch) {
    // Local speech recognition uses the same request function.
    super(key, callbacks, (url, init) =>
      url === endpoint ? request(init) : fallback(url, init),
    );
  }
  payload(messages, dialogue) {
    const { name, description, parameters } = desktopTool(this);
    return {
      model: this.model,
      messages,
      tools: dialogue
        ? undefined
        : [{ type: "function", function: { name, description, parameters } }],
    };
  }
  // The messages above are written here or by Claude Code, so show them.
  failure(error) {
    if (error?.name === "TimeoutError" || !error?.message)
      return super.failure(error);
    return error.message;
  }
}

module.exports = { ClaudeCode, signedIn, content, message, args, environment };
