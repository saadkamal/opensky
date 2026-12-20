// Gemini Live uses two different WebSocket protocols. Keep the Google key on
// Google's endpoint and the OpenRouter bearer token on OpenRouter's endpoint.
const { tool } = require("./commands");
const { instructions } = require("./realtime");
const { dashscopeRegions, validWorkspace } = require("./providers");

function prompt(preferences) {
  return (
    instructions +
    "\nYou receive a live desktop view. Wait for a spoken or typed request. Never act on a screen change alone. Call desktop immediately without narration. Wait for its result and the new screen before the next batch. For a single action, call the tool once. Do not repeat a scroll, keypress, click or label while the interface is updating. After success reply with one short sentence.\nUser preferences: " +
    (preferences || "")
  );
}

function google(key, model, preferences) {
  return {
    url:
      "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=" +
      encodeURIComponent(key),
    rate: 16000,
    setup: (handle) => ({
      setup: {
        model: "models/" + model,
        generationConfig: { responseModalities: ["AUDIO"] },
        systemInstruction: { parts: [{ text: prompt(preferences) }] },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        realtimeInputConfig: {
          automaticActivityDetection: { silenceDurationMs: 260 },
        },
        contextWindowCompression: { slidingWindow: {} },
        sessionResumption: handle ? { handle } : {},
        tools: [
          {
            functionDeclarations: [
              {
                name: tool.name,
                description: tool.description,
                parametersJsonSchema: tool.parameters,
                behavior: "NON_BLOCKING",
              },
            ],
          },
        ],
      },
    }),
    audio: (data) => ({
      realtimeInput: { audio: { mimeType: "audio/pcm;rate=16000", data } },
    }),
    image: (data) => ({
      realtimeInput: { video: { mimeType: "image/jpeg", data } },
    }),
    // Realtime audio/video streams can be reordered. For a typed command,
    // deliver the exact screen and prompt together as an ordered user turn.
    text: (text, data) => [
      {
        clientContent: {
          turns: [
            {
              role: "user",
              parts: [
                { inlineData: { mimeType: "image/jpeg", data } },
                { text },
              ],
            },
          ],
          turnComplete: true,
        },
      },
    ],
    results: (calls, data, finished = false) => {
      if (finished) for (const call of calls) call.scheduling = "SILENT";
      else
        calls.at(-1).parts = [{ inlineData: { mimeType: "image/jpeg", data } }];
      return [{ toolResponse: { functionResponses: calls } }];
    },
    read(e) {
      const content = e.serverContent;
      return {
        ready: !!e.setupComplete,
        resume: e.sessionResumptionUpdate,
        renew: !!e.goAway,
        started: e.voiceActivity?.type === "ACTIVITY_START",
        spoken:
          e.voiceActivity?.type === "ACTIVITY_END" ||
          !!content?.inputTranscription?.text?.trim(),
        transcript: content?.inputTranscription?.text,
        interrupted: content?.interrupted,
        cancelled: e.toolCallCancellation?.ids,
        delta: content?.outputTranscription?.text,
        calls: e.toolCall?.functionCalls,
        done:
          content?.turnComplete && content.interactionStatus !== "IN_PROGRESS",
        error: !!e.error,
      };
    },
  };
}

function router(key, model, preferences) {
  const item = (item) => ({ type: "conversation.item.create", item });
  const message = (part) =>
    item({ type: "message", role: "user", content: [part] });
  const respond = { type: "response.create" };
  return {
    url:
      "wss://openrouter.ai/api/alpha/realtime?model=" +
      encodeURIComponent(model),
    headers: { Authorization: "Bearer " + key, "X-Title": "Opensky" },
    rate: 24000,
    setup: () => ({
      type: "session.update",
      session: {
        type: "realtime",
        output_modalities: ["audio"],
        instructions: prompt(preferences),
        tools: [tool],
        audio: {
          input: {
            format: { type: "audio/pcm", rate: 24000 },
            turn_detection: { type: "server_vad", silence_duration_ms: 260 },
          },
        },
      },
    }),
    audio: (audio) => ({ type: "input_audio_buffer.append", audio }),
    image: (data) =>
      message({
        type: "input_image",
        image_url: "data:image/jpeg;base64," + data,
      }),
    text: (text) => [message({ type: "input_text", text }), respond],
    results: (calls, _data, finished = false) => [
      ...calls.map((c) =>
        item({
          type: "function_call_output",
          call_id: c.id,
          output: c.response.output,
        }),
      ),
      ...(finished ? [] : [respond]),
    ],
    read(e) {
      switch (e.type) {
        case "session.created":
          return { setup: true };
        case "session.updated":
          return { ready: true };
        case "input_audio_buffer.speech_started":
          return { started: true };
        case "input_audio_buffer.speech_stopped":
          return { spoken: true };
        case "conversation.item.input_audio_transcription.completed":
          return { spoken: !!e.transcript?.trim(), transcript: e.transcript };
        case "response.output_audio_transcript.delta":
        case "response.output_text.delta":
          return { delta: e.delta };
        case "response.done": {
          if (e.response.status === "cancelled") return { interrupted: true };
          if (e.response.status !== "completed") return { error: true };
          const calls = e.response.output?.filter(
            (i) => i.type === "function_call",
          );
          if (!calls?.length) return { done: true };
          return {
            calls: calls.map((c) => ({
              id: c.call_id,
              name: c.name,
              args: c.status === "completed" ? JSON.parse(c.arguments) : null,
            })),
          };
        }
        case "error":
          return { error: true };
        case "openrouter.session.cost":
          return { cost: e.cost_dollars };
        default:
          return {};
      }
    },
  };
}
function dashscope(key, model, preferences, options = {}) {
  const workspace = String(options.workspace ?? "").trim();
  const region = String(options.region ?? "cn-beijing").trim();
  if (!validWorkspace(workspace))
    throw Error("Enter your DashScope workspace ID.");
  if (!dashscopeRegions.includes(region))
    throw Error("Choose a DashScope region.");
  const item = (item) => ({ type: "conversation.item.create", item });
  const message = (part) =>
    item({ type: "message", role: "user", content: [part] });
  const respond = { type: "response.create" };
  const vad = () => ({ type: "semantic_vad", silence_duration_ms: 800 });
  // DashScope needs 20 ms of audio before an image and rejects manual commits
  // while server VAD is active. A screenshot turn switches to manual mode,
  // commits silence plus the image, then restores VAD for live speech.
  const silence = Buffer.alloc(640).toString("base64");
  let heard = false;
  let pending = null;
  const validImage = (data) =>
    typeof data === "string" && data.length > 0 && data.length <= 256 * 1024;
  const manual = () => [
    { type: "input_audio_buffer.clear" },
    { type: "session.update", session: { turn_detection: null } },
  ];
  const capture = (data) => [
    { type: "input_audio_buffer.append", audio: silence },
    { type: "input_image_buffer.append", image: data },
    { type: "input_audio_buffer.commit" },
  ];
  const listen = () => ({
    type: "session.update",
    session: { turn_detection: vad() },
  });
  // Wait for the commit acknowledgement before asking for a reply and turning
  // server VAD back on. Audio can arrive while the commit is in flight.
  const resume = () => {
    pending = [{ type: "input_audio_buffer.clear" }, respond, listen()];
  };
  return {
    url:
      "wss://" +
      workspace +
      "." +
      region +
      ".maas.aliyuncs.com/api-ws/v1/realtime?model=" +
      encodeURIComponent(model),
    headers: { Authorization: "Bearer " + key },
    rate: 16000,
    setup: () => ({
      type: "session.update",
      session: {
        modalities: ["text"],
        instructions: prompt(preferences),
        audio: {
          input: { format: { type: "pcm", sample_rate: 16000 } },
          output: { format: { type: "pcm", sample_rate: 24000 } },
        },
        input_audio_transcription: { model: "qwen3-asr-flash-realtime" },
        turn_detection: vad(),
        tools: [
          {
            type: "function",
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
            },
          },
        ],
      },
    }),
    audio: (data) => {
      heard = true;
      return { type: "input_audio_buffer.append", audio: data };
    },
    image: (data) => {
      if (!heard || !validImage(data)) return null;
      return { type: "input_image_buffer.append", image: data };
    },
    text: (text, data) => {
      if (!validImage(data))
        return [message({ type: "input_text", text }), respond];
      resume();
      return [
        ...manual(),
        ...capture(data),
        message({ type: "input_text", text }),
      ];
    },
    results: (calls, data, finished = false) => {
      const outputs = calls.map((c) =>
        item({
          type: "function_call_output",
          call_id: c.id,
          output: c.response.output,
        }),
      );
      if (finished) return outputs;
      if (!validImage(data)) return [...outputs, respond];
      resume();
      return [...manual(), ...outputs, ...capture(data)];
    },
    read(e) {
      switch (e.type) {
        case "session.created":
          return { setup: true };
        case "session.updated":
          return { ready: true };
        case "input_audio_buffer.speech_started":
          return { started: true };
        case "input_audio_buffer.speech_stopped":
          return { spoken: true };
        case "input_audio_buffer.committed": {
          if (!pending) return {};
          const send = pending;
          pending = null;
          return { send };
        }
        case "conversation.item.input_audio_transcription.delta": {
          const preview = (e.text || "") + (e.stash || "");
          return preview ? { transcript: preview } : {};
        }
        case "conversation.item.input_audio_transcription.completed":
          return {
            spoken: !!e.transcript?.trim(),
            transcript: e.transcript || "",
          };
        case "conversation.item.input_audio_transcription.failed":
          return {};
        case "response.text.delta":
        case "response.audio_transcript.delta":
          return e.delta ? { delta: e.delta } : {};
        case "response.done": {
          const response = e.response || {};
          if (response.status === "cancelled") return { interrupted: true };
          if (response.status !== "completed") return { error: true };
          const calls = (response.output || []).filter(
            (i) => i?.type === "function_call",
          );
          if (!calls.length) return { done: true };
          return {
            calls: calls.map((c) => ({
              id: c.call_id,
              name: c.name,
              args: c.status === "completed" ? JSON.parse(c.arguments) : null,
            })),
          };
        }
        case "error":
          return { error: true };
        default:
          return {};
      }
    },
  };
}
module.exports = { google, router, dashscope };
