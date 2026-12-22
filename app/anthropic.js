const { WhisperGateway } = require("./vercel");
const { desktopTool } = require("./zoom");
const { events, IncompleteResponseError } = require("./chat-stream");
const { validModel } = require("./providers");

const base = "https://api.anthropic.com/v1";
const version = "2026-10-21";
const preferred = ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6"];

function imageBlock(url) {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(url || "");
  if (!match) return null;
  return {
    type: "image",
    source: { type: "base64", media_type: match[1], data: match[2] },
  };
}

function blocks(message) {
  if (message.role === "tool")
    return [
      {
        type: "tool_result",
        tool_use_id: message.tool_call_id,
        content:
          typeof message.content === "string"
            ? message.content
            : JSON.stringify(message.content ?? ""),
      },
    ];
  if (message.role === "assistant") {
    // A native response carries its thinking and tool blocks unchanged.
    // Within a tool loop Anthropic requires every block back in order.
    if (
      Array.isArray(message.anthropicContent) &&
      message.anthropicContent.length
    )
      return message.anthropicContent;
    const out = [];
    if (typeof message.content === "string" && message.content)
      out.push({ type: "text", text: message.content });
    for (const call of message.tool_calls || []) {
      let input = {};
      try {
        input = JSON.parse(call.function?.arguments || "{}");
      } catch {
        input = {};
      }
      out.push({
        type: "tool_use",
        id: call.id,
        name: call.function?.name,
        input: input && typeof input === "object" ? input : {},
      });
    }
    return out;
  }
  if (typeof message.content === "string")
    return [{ type: "text", text: message.content }];
  if (!Array.isArray(message.content)) return [];
  return message.content.flatMap((part) => {
    if (part?.type === "text")
      return [{ type: "text", text: String(part.text ?? "") }];
    if (part?.type === "image_url") {
      const image = imageBlock(part.image_url?.url);
      return image ? [image] : [];
    }
    return [];
  });
}

function nativeMessage(message) {
  const system = message.system || undefined;
  const turns = [];
  for (const item of message.messages || []) {
    if (item.role === "system") continue;
    const content = blocks(item);
    if (!content.length) continue;
    const role = item.role === "tool" ? "user" : item.role;
    const last = turns.at(-1);
    if (last?.role === role) last.content.push(...content);
    else turns.push({ role, content });
  }
  return {
    model: message.model,
    max_tokens: 8192,
    stream: true,
    ...(system ? { system } : {}),
    messages: turns,
    ...(message.tools ? { tools: message.tools } : {}),
  };
}

// Convert Anthropic content blocks into the assistant message shape used by
// the chat loop, while keeping the original blocks for tool round-trips.
function finishContent(ordered, label) {
  const raw = [];
  const calls = [];
  for (const block of ordered) {
    if (block?.type === "text") {
      raw.push({ type: "text", text: block.text });
    } else if (block?.type === "thinking") {
      raw.push({
        type: "thinking",
        thinking: block.thinking,
        signature: block.signature,
      });
    } else if (block?.type === "redacted_thinking") {
      raw.push({ type: "redacted_thinking", data: block.data });
    } else if (block?.type === "tool_use") {
      if (
        typeof block.id !== "string" ||
        !block.id.trim() ||
        typeof block.name !== "string" ||
        !block.name.trim() ||
        !block.inputParsed ||
        typeof block.input !== "object" ||
        Array.isArray(block.input)
      )
        throw Error(label + " sent invalid tool arguments.");
      const call = {
        type: "tool_use",
        id: block.id,
        name: block.name,
        input: block.input,
      };
      raw.push(call);
      calls.push(call);
    }
  }
  return { raw, calls };
}

function resultMessage(result, label = "Anthropic") {
  if (!result || result.type === "error" || !Array.isArray(result.content))
    throw Error("The model sent an invalid response.");
  const ordered = [];
  for (const block of result.content) {
    if (block?.type === "text") {
      if (typeof block.text !== "string")
        throw Error("The model sent an invalid response.");
      ordered.push(block);
    } else if (block?.type === "thinking") {
      ordered.push({
        type: "thinking",
        thinking: typeof block.thinking === "string" ? block.thinking : "",
        signature: typeof block.signature === "string" ? block.signature : "",
      });
    } else if (block?.type === "redacted_thinking") {
      ordered.push({ type: "redacted_thinking", data: block.data });
    } else if (block?.type === "tool_use") {
      ordered.push({ ...block, inputParsed: true });
    }
  }
  const { raw, calls } = finishContent(ordered, label);
  const text = raw
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
  if (result.stop_reason === "tool_use") {
    if (calls.length !== 1) throw Error("Unsupported tool request.");
    const call = calls[0];
    return {
      role: "assistant",
      content: text || null,
      anthropicContent: raw,
      tool_calls: [
        {
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.input) },
        },
      ],
    };
  }
  if (result.stop_reason === "end_turn") {
    if (!text.trim()) throw Error("No answer from this model.");
    return { role: "assistant", content: text };
  }
  if (
    ["max_tokens", "model_context_window_exceeded"].includes(result.stop_reason)
  )
    throw new IncompleteResponseError(
      "The response from " + label + " ended early.",
    );
  if (result.stop_reason === "refusal")
    throw Error(label + " refused this request.");
  throw Error(label + " sent an invalid response.");
}

async function readNative(response, signal, onText, label = "Anthropic") {
  const type = response.headers?.get?.("content-type") ?? "";
  if (!/^\s*text\/event-stream\s*(?:;|$)/i.test(type)) {
    signal?.throwIfAborted();
    let result;
    try {
      result = await response.json();
    } catch {
      signal?.throwIfAborted();
      throw Error("Invalid response from " + label + ".");
    }
    signal?.throwIfAborted();
    return resultMessage(result, label);
  }
  const content = new Map();
  let stopReason = null;
  let done = false;
  let text = "";
  for await (const event of events(response.body, signal)) {
    if (!event || typeof event !== "object") continue;
    switch (event.type) {
      case "content_block_start": {
        const block = event.content_block;
        const index = event.index;
        if (block?.type === "text") {
          const initial = typeof block.text === "string" ? block.text : "";
          content.set(index, { type: "text", text: initial });
          if (initial) {
            text += initial;
            onText?.(text);
          }
        } else if (block?.type === "thinking") {
          content.set(index, {
            type: "thinking",
            thinking: typeof block.thinking === "string" ? block.thinking : "",
            signature: "",
          });
        } else if (block?.type === "redacted_thinking") {
          content.set(index, {
            type: "redacted_thinking",
            data: block.data,
          });
        } else if (block?.type === "tool_use") {
          content.set(index, {
            type: "tool_use",
            id: block.id,
            name: block.name,
            json: "",
            initial: block.input,
          });
        }
        break;
      }
      case "content_block_delta": {
        const delta = event.delta;
        const block = content.get(event.index);
        if (delta?.type === "text_delta" && block?.type === "text") {
          if (typeof delta.text !== "string")
            throw Error("The model sent an invalid response.");
          block.text += delta.text;
          text += delta.text;
          onText?.(text);
        } else if (
          delta?.type === "thinking_delta" &&
          block?.type === "thinking"
        ) {
          if (typeof delta.thinking === "string")
            block.thinking += delta.thinking;
        } else if (
          delta?.type === "signature_delta" &&
          block?.type === "thinking"
        ) {
          if (typeof delta.signature === "string")
            block.signature += delta.signature;
        } else if (
          delta?.type === "input_json_delta" &&
          block?.type === "tool_use"
        ) {
          if (typeof delta.partial_json !== "string")
            throw Error("The model sent an invalid response.");
          block.json += delta.partial_json;
        }
        break;
      }
      case "message_delta":
        if (event.delta?.stop_reason) stopReason = event.delta.stop_reason;
        break;
      case "message_stop":
        done = true;
        break;
      case "error":
        throw Error("Anthropic stream failed.");
      default:
        break;
    }
    if (done) break;
  }
  if (!done) throw new IncompleteResponseError();
  const ordered = [...content.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, block]) => block);
  for (const block of ordered) {
    if (block.type !== "tool_use") continue;
    try {
      const raw =
        block.json ||
        (block.initial && Object.keys(block.initial).length
          ? JSON.stringify(block.initial)
          : "{}");
      block.input = JSON.parse(raw);
      block.inputParsed = true;
    } catch {
      throw Error("Anthropic sent invalid tool arguments.");
    }
  }
  const { raw, calls } = finishContent(ordered, label);
  const finalText = raw
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
  if (stopReason === "tool_use") {
    if (calls.length !== 1) throw Error("Unsupported tool request.");
    const call = calls[0];
    return {
      role: "assistant",
      content: finalText || null,
      anthropicContent: raw,
      tool_calls: [
        {
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.input) },
        },
      ],
    };
  }
  if (stopReason === "end_turn") {
    if (!finalText.trim()) throw Error("No answer from this model.");
    return { role: "assistant", content: finalText };
  }
  if (["max_tokens", "model_context_window_exceeded"].includes(stopReason))
    throw new IncompleteResponseError();
  if (stopReason === "refusal") throw Error("Anthropic refused this request.");
  throw Error("Anthropic sent an invalid response.");
}

class Anthropic extends WhisperGateway {
  static label = "Anthropic";
  static endpoint = base + "/messages";
  static authHeader = "x-api-key";
  static headers = { "anthropic-version": version };

  payload(messages, dialogue) {
    const { name, description, parameters } = desktopTool(this);
    const system = messages
      .filter((message) => message.role === "system")
      .map((message) =>
        typeof message.content === "string"
          ? message.content
          : Array.isArray(message.content)
            ? message.content
                .map((part) => (part?.type === "text" ? part.text : ""))
                .join("")
            : "",
      )
      .filter(Boolean)
      .join("\n\n");
    return nativeMessage({
      model: this.model,
      system,
      messages,
      ...(dialogue
        ? {}
        : {
            tools: [{ name, description, input_schema: parameters }],
          }),
    });
  }

  read(response, signal, onText, label) {
    return readNative(response, signal, onText, label);
  }
}

// Native Claude model list. The API marks image input support; all current
// Claude models also accept client-side tool calls.
async function anthropicModels(key, request = fetch) {
  const response = await request(base + "/models", {
    headers: {
      "x-api-key": key,
      "anthropic-version": version,
    },
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw Error("Anthropic model list unavailable.");
  const body = await response.json().catch(() => {
    throw Error("Anthropic model list unavailable.");
  });
  const data = Array.isArray(body?.data) ? body.data : [];
  const ids = [
    ...new Set(
      data
        .filter(
          (model) =>
            typeof model?.id === "string" &&
            model.id.startsWith("claude-") &&
            validModel("anthropic", model.id) &&
            model.capabilities?.image_input?.supported !== false,
        )
        .map((model) => model.id),
    ),
  ];
  const rank = (id) => {
    const at = preferred.indexOf(id);
    return at === -1 ? preferred.length : at;
  };
  return ids
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .map((id) => ({ id }));
}

module.exports = { Anthropic, anthropicModels };
