// voice-reply-main.js — v12 fast voice (Edge-block memory) — ADDITIVE module, touches no existing Opensky code.
// Main-process helper: turns reply text into speech audio and returns MP3
// bytes to the renderer over one new IPC channel.
// Primary: Microsoft Edge neural voices (bn-IN female Bangla, en-US female
// English) via the already-bundled `ws` dependency, with Sec-MS-GEC token.
// Fallback: Google Translate TTS (bn/en) — Edge read-aloud now rejects the
// v1 Sec-MS-GEC token with HTTP 403 in many regions (since Oct 2026), so any
// Edge failure transparently falls through to Google instead of going silent.
"use strict";
const crypto = require("crypto");
const https = require("https");

const TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const VOICES = { bn: "bn-BD-NabanitaNeural", en: "en-US-AriaNeural" };
const FALLBACK = { bn: "bn-IN-TanishaaNeural", en: "en-US-JennyNeural" };
let clockSkewMs = 0; // corrected from the server Date header on a 403
let lastProvider = "";
let edgeBlockedUntil = 0; // v12: Edge 403 on this PC/IP; do not retry every chunk
const cache = new Map(); // text+lang -> Buffer, so prefetches/repeats are instant

function secMsGec() {
  // Edge read-aloud anti-abuse token: SHA-256 of 5-minute-rounded
  // Windows file-time ticks concatenated with the trusted client token.
  let ticks = Math.floor((Date.now() + clockSkewMs) / 1000) + 11644473600;
  ticks -= ticks % 300;
  ticks *= 10000000;
  return crypto
    .createHash("sha256")
    .update(`${ticks}${TOKEN}`, "ascii")
    .digest("hex")
    .toUpperCase();
}

function esc(s) {
  return s.replace(/[<>&'"]/g, (c) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c],
  );
}

function edgeSynthesize(text, lang, voiceOverride) {
  return new Promise((resolve, reject) => {
    let WebSocket;
    try {
      WebSocket = require("ws");
    } catch {
      return reject(new Error("ws dependency not available"));
    }
    const voice = voiceOverride || VOICES[lang] || VOICES.en;
    const url =
      "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1" +
      `?TrustedClientToken=${TOKEN}&Sec-MS-GEC=${secMsGec()}` +
      `&Sec-MS-GEC-Version=1-143.0.3650.75&ConnectionId=${crypto.randomUUID().replace(/-/g, "")}`;
    const ws = new WebSocket(url, {
      headers: {
        Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
        Cookie: `muid=${crypto.randomBytes(16).toString("hex").toUpperCase()};`,
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
          "(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
      },
    });
    const chunks = [];
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      fn(val);
    };
    const timer = setTimeout(() => done(reject, new Error("neural TTS timed out")), 20000);
    ws.on("open", () => {
      ws.send(
        "X-Timestamp:" + new Date().toISOString() + "\r\n" +
          "Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n" +
          JSON.stringify({
            context: {
              synthesis: {
                audio: {
                  metadataoptions: { sentenceBoundaryEnabled: false, wordBoundaryEnabled: false },
                  outputFormat: "audio-24khz-48kbitrate-mono-mp3",
                },
              },
            },
          }),
      );
      const ssml =
        `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${voice.slice(0, 5)}">` +
        `<voice name="${voice}"><prosody rate="-2%" pitch="+2%">${esc(text)}</prosody></voice></speak>`;
      ws.send(
        `X-RequestId:${crypto.randomUUID().replace(/-/g, "")}\r\n` +
          "Content-Type:application/ssml+xml\r\n" +
          "X-Timestamp:" + new Date().toISOString() + "Z\r\nPath:ssml\r\n\r\n" + ssml,
      );
    });
    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        const headerLen = data.readUInt16BE(0);
        chunks.push(data.subarray(2 + headerLen));
      } else if (String(data).includes("Path:turn.end")) {
        const audio = Buffer.concat(chunks);
        if (audio.length) done(resolve, audio);
        else done(reject, new Error("neural TTS returned no audio"));
      }
    });
    ws.on("error", (err) => done(reject, err));
    ws.on("unexpected-response", (_req, res) => {
      const serverDate = Date.parse(res.headers && res.headers.date);
      if (serverDate) clockSkewMs = serverDate - Date.now(); // v11: fix token clock
      done(reject, new Error(`Edge TTS HTTP ${res.statusCode}`));
    });
  });
}

// ---- Google Translate TTS fallback (no key; ~200 chars per request) ----
function splitChunks(text, max = 180) {
  const parts = [];
  let rest = text.replace(/\s+/g, " ").trim();
  while (rest.length > max) {
    let cut = Math.max(
      rest.lastIndexOf("।", max),
      rest.lastIndexOf(".", max),
      rest.lastIndexOf("!", max),
      rest.lastIndexOf("?", max),
      rest.lastIndexOf(",", max),
      rest.lastIndexOf(" ", max),
    );
    if (cut < 40) cut = max;
    else cut += 1;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

function httpsGet(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
          Referer: "https://translate.google.com/",
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (d) => chunks.push(d));
        res.on("end", () => {
          const body = Buffer.concat(chunks);
          if (res.statusCode === 200 && body.length > 500) resolve(body);
          else reject(new Error(`Google TTS HTTP ${res.statusCode} (${body.length} bytes)`));
        });
      },
    );
    req.setTimeout(20000, () => req.destroy(new Error("Google TTS timed out")));
    req.on("error", reject);
  });
}

async function googleSynthesize(text, lang) {
  const tl = lang === "bn" ? "bn" : "en";
  const chunks = splitChunks(text);
  // v11: fetch every chunk in parallel (prefetch), keep order, no serial gaps.
  const audios = await Promise.all(
    chunks.map((chunk, i) =>
      httpsGet(
        "https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob" +
          `&tl=${tl}&total=${chunks.length}&idx=${i}&textlen=${chunk.length}` +
          `&q=${encodeURIComponent(chunk)}`,
      ),
    ),
  );
  return Buffer.concat(audios);
}

async function synthesize(text, lang) {
  const l = lang === "bn" ? "bn" : "en";
  const key = l + ":" + text;
  if (cache.has(key)) { lastProvider = "cache"; return cache.get(key); }
  let audio;
  // v12 speed: Edge neural is 403-blocked on this PC/IP (measured ~480ms per
  // failed attempt, 3 attempts = ~2s before Google even starts). Try Edge
  // once; on failure remember it for 30 minutes and go straight to Google
  // (~250ms measured) so voice replies start fast. Edge is retried after
  // the block window in case it unblocks.
  if (process.env.OPENSKY_EDGE_TTS === "1" && Date.now() >= edgeBlockedUntil) { // v14: Edge 403-blocked here; Google direct, no retry delay
    try {
      audio = await edgeSynthesize(text, l);
      lastProvider = "edge:" + VOICES[l];
    } catch {
      edgeBlockedUntil = Date.now() + 30 * 60 * 1000;
    }
  }
  if (!audio) {
    audio = await googleSynthesize(text, l);
    lastProvider = "google";
  }
  if (cache.size > 40) cache.clear();
  cache.set(key, audio);
  return audio;
}

// Call once from app/main.js: require("./voice-reply-main").install(ipcMain);
function install(ipcMain) {
  ipcMain.handle("voiceReply", async (_event, text, lang) => {
    const clean = String(text || "").slice(0, 1200);
    if (!clean.trim()) return null;
    const audio = await synthesize(clean, lang === "bn" ? "bn" : "en");
    return audio.toString("base64"); // renderer plays it as audio/mpeg
  });
}

module.exports = { install, synthesize, edgeSynthesize, googleSynthesize, VOICES, get lastProvider() { return lastProvider; } };
