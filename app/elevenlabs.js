// Reading replies aloud with ElevenLabs. Only the words of a reply go there,
// and only while somebody has turned this on and saved their own key.
const host = "https://api.elevenlabs.io";
const model = "eleven_flash_v2_5";
// A reply is short. This keeps a runaway one from using up somebody's credits.
const longest = 2000;

const validKey = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{16,200}$/.test(value);
const validVoice = (value) =>
  typeof value === "string" && /^[A-Za-z0-9]{8,64}$/.test(value);

// Without the marks of a formatted reply, which would be read out as words.
function spoken(text) {
  return String(text)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>|]+/g, "")
    .trim()
    .slice(0, longest);
}

async function ask(request, url, key, signal, options = {}) {
  const response = await request(url, {
    ...options,
    headers: { "xi-api-key": key, ...options.headers },
    redirect: "error",
    signal: AbortSignal.any([
      AbortSignal.timeout(20000),
      ...(signal ? [signal] : []),
    ]),
  });
  if (!response.ok)
    throw Error(
      response.status === 401
        ? "ElevenLabs didn’t accept your key."
        : "ElevenLabs didn’t answer. Try again.",
    );
  return response;
}

async function voices(key, request = fetch) {
  const response = await ask(request, host + "/v2/voices?page_size=100", key);
  const { voices: found = [] } = await response.json();
  return found
    .filter((voice) => validVoice(voice.voice_id))
    .map((voice) => ({
      id: voice.voice_id,
      name: String(voice.name || voice.voice_id).slice(0, 80),
    }));
}

// MP3 of the reply, or nothing when there are no words in it.
async function speech(text, { key, voice, signal, request = fetch }) {
  const words = spoken(text);
  if (!words || !validVoice(voice)) return;
  const response = await ask(
    request,
    `${host}/v1/text-to-speech/${voice}?output_format=mp3_44100_128`,
    key,
    signal,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: words,
        model_id: model,
        apply_text_normalization: "on",
      }),
    },
  );
  return Buffer.from(await response.arrayBuffer());
}

module.exports = { speech, voices, spoken, validKey, validVoice };
