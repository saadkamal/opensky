// GitHub Copilot answers through a program from GitHub, which Opensky downloads
// and starts. It's made for coding: on its own it runs commands, edits files and
// keeps every conversation. Here the AI gets the desktop tool and nothing else,
// and what's said and shown stays in memory until the request ends.
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const { serviceError, wholeMessage } = require("./chat-stream");
const { oneAtATime, tool } = require("./commands");
const { Refused } = require("./connections");
const { copilot: connector } = require("./connector");
const { copilotModels, takeProviderEnvironment } = require("./providers");
const { followProxy, proxyVariables } = require("./proxy");
const { WhisperGateway } = require("./vercel");
const { desktopTool } = require("./zoom");

const label = "GitHub Copilot";
const stopped = "GitHub Copilot stopped. Try again.";
const noConnector = "GitHub Copilot needs its connector.";
const notAllowed =
  "GitHub Copilot refused the request. Your plan or organization may not allow it.";

// GitHub's own words can hold addresses and request numbers. Keep only what
// kind of trouble it is.
const kinds = {
  authentication: 401,
  quota: 402,
  authorization: 403,
  policy: 403,
  rate_limit: 429,
  capacity: 503,
};
class Failure extends Error {
  constructor({ message = "", errorType, statusCode }) {
    super(stopped);
    const [, code] = /\b([45]\d\d) [A-Z]/.exec(message) ?? [];
    this.status = kinds[errorType] ?? statusCode ?? (code && Number(code));
    this.unreachable =
      !this.status && /network|error sending request/i.test(message);
  }
}

// The program writes every conversation to files, with all pictures in it. They
// are kept here instead, and end with the request. A folder has no content.
const gone = { error: { code: "ENOENT", message: "Not found" } };
function inside(files, folder) {
  const start = folder.replace(/\/*$/, "/");
  return [...files.keys()]
    .filter((name) => name.startsWith(start) && name !== start)
    .map((name) => name.slice(start.length))
    .filter((name) => !name.includes("/"))
    .map((name) => ({
      name,
      type: files.get(start + name) === null ? "directory" : "file",
    }));
}
const storage = {
  "sessionFs.readFile": (files, { path }) =>
    typeof files.get(path) === "string"
      ? { content: files.get(path) }
      : { content: "", ...gone },
  "sessionFs.writeFile": (files, { path, content }) => {
    files.set(path, content);
  },
  "sessionFs.appendFile": (files, { path, content }) => {
    files.set(path, (files.get(path) ?? "") + content);
  },
  "sessionFs.exists": (files, { path }) => ({ exists: files.has(path) }),
  "sessionFs.stat": (files, { path }) => {
    const time = new Date().toISOString();
    return {
      isFile: typeof files.get(path) === "string",
      isDirectory: files.get(path) === null,
      size: files.get(path)?.length ?? 0,
      mtime: time,
      birthtime: time,
      ...(!files.has(path) && gone),
    };
  },
  "sessionFs.mkdir": (files, { path }) => {
    files.set(path, null);
  },
  "sessionFs.readdir": (files, { path }) => ({
    entries: inside(files, path).map(({ name }) => name),
  }),
  "sessionFs.readdirWithTypes": (files, { path }) => ({
    entries: inside(files, path),
  }),
  "sessionFs.rm": (files, { path }) => {
    for (const name of [...files.keys()])
      if (name === path || name.startsWith(path + "/")) files.delete(name);
  },
  "sessionFs.rename": (files, { src, dest }) => {
    files.set(dest, files.get(src));
    files.delete(src);
  },
};

class Runtime {
  constructor() {
    const program = connector.path();
    if (!program) throw Error(noConnector);
    const env = { ...process.env };
    takeProviderEnvironment(env);
    // Settings of the person's own Copilot, such as another server, and tokens
    // meant for other programs.
    for (const name of Object.keys(env))
      if (/^(?:COPILOT|GH|GITHUB|OTEL)_/i.test(name)) delete env[name];
    const folder = dirname(program);
    Object.assign(env, proxyVariables(env), {
      COPILOT_HOME: join(folder, "home"),
      COPILOT_CACHE_HOME: join(folder, "cache"),
      COPILOT_DISABLE_KEYTAR: "1",
      COPILOT_TELEMETRY_DISABLED: "true",
    });
    this.child = spawn(
      program,
      ["--headless", "--stdio", "--no-auto-update", "--no-auto-login"],
      {
        env,
        cwd: tmpdir(),
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      },
    );
    this.pending = new Map();
    this.sessions = new Map();
    this.seq = 0;
    this.rest = Buffer.alloc(0);
    const ended = () => this.close(stopped);
    this.child.once("error", ended);
    this.child.once("exit", ended);
    this.child.stdin.on("error", ended);
    this.child.stdout.on("error", ended);
    this.child.stdout.once("close", ended);
    this.child.stdout.on("data", (chunk) => this.receive(chunk));
    this.ready = this.request("connect").then(() =>
      this.request("sessionFs.setProvider", {
        initialCwd: "/",
        sessionStatePath: "/session",
        conventions: "posix",
      }),
    );
    this.ready.catch(() => {});
  }
  // Each message starts with its length in bytes. Any of it can be split.
  receive(chunk) {
    this.rest = Buffer.concat([this.rest, chunk]);
    while (!this.closed) {
      const end = this.rest.indexOf("\r\n\r\n");
      if (end < 0) return;
      const head = this.rest.toString("latin1", 0, end);
      const length = Number(/^content-length: *(\d+)$/im.exec(head)?.[1]);
      if (!length) return this.close(stopped);
      const next = end + 4 + length;
      if (this.rest.length < next) return;
      const body = this.rest.toString("utf8", end + 4, next);
      this.rest = this.rest.subarray(next);
      try {
        this.handle(JSON.parse(body));
      } catch {
        // It broke its own protocol, so nothing else it sends can be trusted.
        return this.close(stopped);
      }
    }
  }
  handle({ id, method, params, result, error }) {
    if (!method) return this.pending.get(id)?.(error, result);
    const session = this.sessions.get(params?.sessionId);
    if (id === undefined) {
      if (method === "session.event") session?.handle(params.event);
      return;
    }
    const answer = session && storage[method];
    this.send(
      answer
        ? { id, result: answer(session.files, params) ?? null }
        : { id, error: { code: -32601, message: "Unsupported request" } },
    );
  }
  send(message) {
    if (this.closed) return;
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
    this.child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.child.stdin.write(body);
  }
  request(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(Error(stopped));
      const id = ++this.seq;
      const timer = setTimeout(() => this.pending.get(id)?.({}), 30000);
      this.pending.set(id, (error, result) => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (error) reject(new Failure(error));
        else resolve(result);
      });
      this.send({ id, method, params });
    });
  }
  // The reason is only given when it ended by itself.
  close(reason) {
    if (this.closed) return;
    this.closed = true;
    for (const settle of [...this.pending.values()]) settle({});
    for (const session of this.sessions.values())
      session.settle(Error(stopped));
    this.sessions.clear();
    this.child.stdin.end();
    this.child.kill();
    if (reason) this.onStop?.(reason);
  }
}

// Everything else the program could do by itself. It stays off, also if the
// person's own Copilot has it on.
const alone = {
  enableConfigDiscovery: false,
  experiments: { enableExperimentalMode: false },
  extensions: { enabled: false },
  skills: { enabled: false },
  agents: { includedBuiltinAgents: [], localDiscoveryOnly: true },
  mcp: { servers: {}, oauthTokenStorage: "in-memory" },
  hooks: { enableRepositoryHooks: false, enableHostHooks: false },
  instructions: { onDemandDiscovery: false },
  git: { enableHostGitOperations: false },
  state: {
    enableCrossSessionStore: false,
    embeddingCacheStorage: "in-memory",
    memory: { enabled: false },
    skipEmbeddingRetrieval: true,
    // An old picture costs as much as the new one, and only misleads.
    maxImagesRetained: 1,
  },
  // Nobody is asked, so whatever needs a permission is refused.
  permissions: { request: false },
};
// These can only be changed once a session exists.
const aloneToo = {
  instructions: { skipCustomInstructions: true },
  plugins: { installed: [] },
  skills: { includedBuiltinSkills: [] },
};

const picture = (url) => {
  const [, mimeType, data] = /^data:([^;]+);base64,(.*)$/s.exec(url);
  return { data, mimeType };
};
// Stop, or a request that takes too long, never waits for the program.
const within = (signal, work) =>
  new Promise((resolve, reject) => {
    const leave = () => reject(signal.reason);
    if (signal.aborted) leave();
    signal.addEventListener("abort", leave, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", leave));
  });

// One request, from the first picture to the answer. It starts from nothing and
// ends for good, so a late event or call can't reach the next one.
class Session {
  constructor(program, turn) {
    Object.assign(this, { program, turn, id: randomUUID() });
    this.files = new Map([["/", null]]);
    program.sessions.set(this.id, this);
    this.begin();
  }
  // A reply can come in several messages. The AI wrote all of them before it saw
  // another picture, so together they get one call.
  begin() {
    this.part = this.gap = "";
    this.first = this.finish = undefined;
    this.called = this.used = false;
  }
  // Messages of one reply are paragraphs. An answer that was too long for one
  // goes on in the next, in the middle of a sentence.
  joined(more) {
    return this.text && more ? this.text + this.gap + more : this.text || more;
  }
  // Wait for the program, but only until Stop.
  until(signal, work) {
    this.work = work.catch(() => {});
    return within(signal, work);
  }
  request(method, params) {
    return this.program.request(method, { sessionId: this.id, ...params });
  }
  async open({ key, model, system, tools }) {
    await this.program.ready;
    await this.request("session.create", {
      ...alone,
      clientName: "opensky",
      // Without a name, the program can ask a model to make up a title.
      name: "Opensky",
      model,
      workingDirectory: "/",
      github: { token: key, telemetryEnabled: false },
      inference: { reasoningEffort: "low", allowMultipleToolCalls: false },
      systemMessage: { mode: "replace", content: system },
      events: { streaming: true, includeSubAgentStreamingEvents: false },
      tools: {
        definitions: tools.map(({ name, description, parameters }) => ({
          name,
          description,
          parameters,
          hasHandler: true,
          // Opensky checks every step itself, and asks in its own window.
          skipPermission: true,
        })),
        availableTools: tools.map(({ name }) => "custom:" + name),
      },
    });
    await this.request("session.options.update", aloneToo);
  }
  // Get ready for the next reply before asking for it. It can come at once.
  expect() {
    this.text = "";
    this.refused = 0;
    this.reply = Promise.withResolvers();
    this.reply.promise.catch(() => {});
  }
  async say(prompt, image) {
    this.expect();
    await this.request("session.send", {
      prompt,
      attachments: image ? [{ type: "blob", ...picture(image) }] : [],
    });
  }
  async answer(text, image, failed) {
    const { call } = this;
    this.call = null;
    this.expect();
    const { success } = await this.result(call, text, image, failed);
    if (!success) throw Error(stopped);
  }
  result(requestId, text, image, failed) {
    return this.request("session.tools.handlePendingToolCall", {
      requestId,
      result: {
        textResultForLlm: text,
        resultType: failed ? "failure" : "success",
        ...(image && {
          binaryResultsForLlm: [{ type: "image", ...picture(image) }],
        }),
      },
    });
  }
  settle(error, message) {
    if (error) this.reply?.reject(error);
    else this.reply?.resolve({ finish_reason: this.finish, message });
  }
  handle({ type, data, agentId }) {
    if (this.ended || agentId) return;
    if (type === "assistant.turn_start") {
      // The program refuses a broken call itself, and would ask for another one
      // without end. Every AI gets one more chance here.
      if (this.called && !this.used && ++this.refused > 1)
        this.settle(Error("Unsupported tool request."));
      // Words that come with a call only say what it's for.
      if (this.called) this.text = "";
      this.begin();
    }
    if (type === "assistant.message_delta") {
      // After a lost connection the program asks for the whole reply again.
      if (data.messageId !== this.messageId) this.part = "";
      this.messageId = data.messageId;
      this.part += data.deltaContent;
      this.onText?.(this.joined(this.part));
    }
    if (type === "assistant.usage") this.finish = data.finishReason;
    if (type === "assistant.message") {
      const { content, toolRequests = [] } = data;
      this.called ||= !!toolRequests.length;
      this.text = this.joined(content);
      if (content) this.gap = "\n\n";
      this.part = "";
      this.first ??= toolRequests.find(
        ({ name }) => name === tool.name,
      )?.toolCallId;
    }
    if (type === "external_tool.requested") {
      const { requestId, toolCallId, toolName } = data;
      if (this.used || toolCallId !== this.first || toolName !== tool.name) {
        this.result(requestId, oneAtATime, null, true).catch(() => {});
        return;
      }
      this.used = true;
      this.call = requestId;
      this.settle(null, {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: toolCallId,
            type: "function",
            function: {
              name: toolName,
              arguments: JSON.stringify(data.arguments ?? null),
            },
          },
        ],
      });
    }
    // It calls an empty reply an error. The AI can be asked again, like any other.
    if (type === "session.error" && data.errorCode !== "empty_turn")
      this.settle(new Failure(data));
    // Half an answer isn't one, if nothing came after it.
    if (type === "session.idle")
      this.settle(null, { role: "assistant", content: this.gap && this.text });
  }
  end() {
    if (this.ended) return;
    this.ended = true;
    const leave = (method) => this.request(method).catch(() => {});
    leave("session.abort")
      // It may still have been taking in a message, and would answer it now.
      .then(() => this.work)
      .then(() => leave("session.abort"))
      .then(() => leave("session.detach"))
      .then(() => this.program.sessions.delete(this.id));
  }
}

// What was said before. It comes with the request, because a session has no
// memory of the one before.
const said = (history) =>
  history.length
    ? [
        "Earlier in this conversation:",
        ...history.map(
          ({ role, content }) =>
            (role === "user" ? "User: " : "You: ") + content,
        ),
        "The user now says:",
      ]
    : [];

class Copilot extends WhisperGateway {
  static label = label;
  constructor(key, callbacks, request, Program = Runtime) {
    super(key, callbacks, request);
    this.program = new Program();
    this.program.onStop = (reason) => this.fail(reason);
  }
  async ask(...args) {
    const asked = super.ask(...args);
    const { turn } = this;
    try {
      await asked;
    } finally {
      if (this.session?.turn === turn) {
        this.session.end();
        this.session = null;
      }
    }
  }
  payload(messages, dialogue) {
    return { messages, dialogue: !!dialogue };
  }
  async send(_, { body, signal }) {
    const { turn, key, model } = this;
    const { messages, dialogue } = JSON.parse(body);
    const [{ content: system }, ...earlier] = messages;
    const { content } = earlier.pop();
    const parts = Array.isArray(content) ? content : [{ text: content }];
    const words = parts.map(({ text }) => text).filter(Boolean);
    const image = parts.find((part) => part.image_url)?.image_url.url;
    let { session } = this;
    if (session?.turn !== turn) {
      session?.end();
      session = this.session = new Session(this.program, turn);
      const tools = dialogue ? [] : [desktopTool(this)];
      await session.until(signal, session.open({ key, model, system, tools }));
      session.count = messages.length;
      const prompt = [...said(earlier), ...words].join("\n\n");
      await session.until(signal, session.say(prompt, image));
      return { ok: true, session };
    }
    let next;
    if (session.count !== messages.length) {
      const result = earlier.at(-1).content;
      next = session.answer([result, ...words].join("\n"), image);
    } else {
      // The last reply couldn't be used. The AI only needs to hear why, because
      // it still has the picture.
      const why = words.at(-1);
      next = session.call ? session.answer(why, null, true) : session.say(why);
    }
    session.count = messages.length;
    await session.until(signal, next);
    return { ok: true, session };
  }
  async read({ session }, signal, onText) {
    session.onText = onText;
    const choice = await within(signal, session.reply.promise).catch(
      (error) => {
        throw error instanceof Failure ? Error(this.failure(error)) : error;
      },
    );
    // Whether a reply is finished is decided in one place for every service.
    return wholeMessage({ choices: [choice] }, label);
  }
  failure(error) {
    if (error.unreachable)
      return super.failure({ cause: { code: "ENETUNREACH" } });
    if (error.status === 403) return notAllowed;
    if (error.status) return serviceError(label, error.status).message;
    return error.name === "TimeoutError" ? super.failure(error) : error.message;
  }
  close() {
    super.close();
    this.program.close();
  }
}

// Every model on the person's plan that can see the screen and use a tool.
// Reading the list costs nothing and carries no voice, screen or request.
async function copilotCatalog(key, Program = Runtime) {
  // The program keeps the route it starts with. Its download can have used another.
  await followProxy("copilot");
  const program = new Program();
  try {
    await program.ready;
    const { models } = await program.request("models.list", {
      gitHubToken: key,
    });
    return copilotModels(models);
  } catch ({ status, unreachable }) {
    throw new Refused(
      status === 401
        ? "{service} didn’t accept this key. Copy the whole key and try again."
        : status === 403 || status === 404
          ? "GitHub doesn’t let this key use Copilot. Check your plan and the key’s “Copilot Requests” permission."
          : status === 402 || status === 429
            ? "{service} accepted the key, but the account is out of credit or over its limit."
            : unreachable
              ? "Couldn’t reach {service}. Check your internet connection, then try again."
              : "{service} isn’t answering. Try again soon.",
      { service: label },
    );
  } finally {
    program.close();
  }
}

// Prove that a key works before it replaces the AI somebody has.
async function checkCopilot(model, key, Program = Runtime) {
  const models = await copilotCatalog(key, Program);
  if (!models.some(({ id }) => id === model))
    throw new Refused("This key can’t use that model. Choose another one.");
}

// The program is only fetched after somebody chose Copilot and went on.
async function installCopilot(options) {
  await connector.install(options).catch((error) => {
    throw new Refused(
      {
        space:
          "There isn’t enough free space for the GitHub Copilot connector.",
        changed:
          "The GitHub Copilot connector didn’t arrive intact, so Opensky threw it away. Try again.",
        certificate:
          "Opensky couldn’t verify the server’s certificate. Check this computer’s clock, or ask whoever runs your network.",
      }[error.kind] ||
        "The GitHub Copilot connector couldn’t be downloaded. Check your internet connection.",
    );
  });
}

module.exports = {
  Copilot,
  Runtime,
  copilotCatalog,
  checkCopilot,
  installCopilot,
  noConnector,
};
