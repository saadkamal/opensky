// voice-reply.js — v14: no-repeat, fast voice.
// Fixes vs v13:
//  1) Sentence-level dedupe: a sentence already spoken (or queued) in this
//     reply is NEVER spoken again, even if the sheet/live text is rewritten
//     mid-stream (v13 re-spoke the whole reply when the new text was not a
//     strict prefix of the old — that was the "same line twice" bug).
//  2) Only settled text is spoken: text must be stable for 700ms, so partial
//     streaming fragments are not spoken and then repeated in final form.
//  3) Faster speech: playbackRate bn 1.30x / en 1.35x, pitch preserved.
//  4) Observer watches only #sheet/#live (v13 watched the whole body subtree,
//     firing on every overlay/cursor mutation and slowing the app).
//  5) All chunks prefetched in parallel at queue time.
(function () {
  "use strict";
  function detectLang(text) { return /[ঀ-৿]/.test(text) ? "bn" : "en"; }
  function clean(text) {
    return String(text || "").replace(/```[\s\S]*?```/g, " ")
      .replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim().slice(0, 1200);
  }
  function sentencesOf(text) {
    return (text.match(/[^।.!?]+[।.!?]+["')\]]*\s*|[^।.!?]+$/g) || [text])
      .map((s) => s.trim()).filter(Boolean);
  }
  function chunkText(text) {
    const chunks = []; let cur = "";
    for (const s of sentencesOf(text)) {
      const limit = chunks.length === 0 ? 120 : 180;
      if (cur && (cur + " " + s).length > limit) { chunks.push(cur.trim()); cur = s; }
      else cur = cur ? cur + " " + s : s;
      while (cur.length > 360) {
        let cut = Math.max(cur.lastIndexOf(",", 360), cur.lastIndexOf(" ", 360));
        if (cut < 120) cut = 360;
        chunks.push(cur.slice(0, cut).trim()); cur = cur.slice(cut).trim();
      }
    }
    if (cur.trim()) chunks.push(cur.trim());
    return chunks.filter(Boolean);
  }
  function keyOf(s) {
    return s.toLowerCase().replace(/[।.!?,;:"')\]]+/g, " ").replace(/\s+/g, " ").trim();
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { detectLang, clean, chunkText, sentencesOf, keyOf }; return;
  }
  const KEY = "opensky-voice-reply";
  let enabled = localStorage.getItem(KEY) !== "off";
  let debounce = null, generation = 0;
  let spokenKeys = new Set(), lastReplyKey = "";
  const player = new Audio(); player.preload = "auto";
  let queue = [], playing = false, currentUrl = null;
  const btn = document.createElement("button");
  btn.type = "button"; btn.className = "rnd"; btn.title = "Voice reply on/off";
  btn.setAttribute("aria-label", "Voice reply on/off");
  const paint = () => (btn.textContent = enabled ? "🔊" : "🔇"); paint();
  btn.addEventListener("click", () => {
    enabled = !enabled; localStorage.setItem(KEY, enabled ? "on" : "off"); paint();
    if (!enabled) stop();
  });
  const gear = document.getElementById("gear");
  if (gear && gear.parentNode) gear.parentNode.insertBefore(btn, gear);
  function stop() {
    generation++; queue = []; playing = false;
    try { player.pause(); player.removeAttribute("src"); player.load(); } catch {}
    if (currentUrl) { URL.revokeObjectURL(currentUrl); currentUrl = null; }
    if (window.speechSynthesis) speechSynthesis.cancel();
  }
  function fetchChunk(item) {
    if (!item.urlPromise) {
      item.urlPromise = (async () => {
        const b64 = await window.sky.invoke("voiceReply", item.text, item.lang);
        if (!b64) throw new Error("neural unavailable");
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        return URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
      })();
      item.urlPromise.catch(() => {});
    }
    return item.urlPromise;
  }
  async function playNext(gen) {
    if (gen !== generation) return;
    const item = queue.shift();
    if (!item) { playing = false; return; }
    playing = true;
    try {
      const url = await fetchChunk(item);
      if (gen !== generation) { URL.revokeObjectURL(url); return; }
      currentUrl = url; player.src = url; player.preservesPitch = true;
      const rate = item.lang === "bn" ? 1.3 : 1.35;
      player.playbackRate = rate;
      // Chromium may reset rate to 1.0 when new src loads; re-apply on play.
      player.onplaying = () => { player.playbackRate = rate; };
      await player.play();
      await new Promise((r) => { player.onended = r; player.onerror = r; });
      if (currentUrl === url) currentUrl = null;
      URL.revokeObjectURL(url);
    } catch (err) {
      console.warn("[voice-reply] chunk failed, local voice", err);
      await fallbackSpeak(item.text, item.lang);
    }
    if (gen === generation) playNext(gen);
  }
  function fallbackSpeak(text, lang) {
    return new Promise((resolve) => {
      if (!window.speechSynthesis) return resolve();
      const voices = speechSynthesis.getVoices();
      const want = lang === "bn" ? /^bn/i : /^en/i;
      const female = /nabanita|aria|jenny|zira|female|natural|online/i;
      const voice = voices.find((v) => want.test(v.lang) && female.test(v.name)) ||
        voices.find((v) => want.test(v.lang)) ||
        voices.find((v) => /^en/i.test(v.lang) && female.test(v.name)) || voices[0];
      const u = new SpeechSynthesisUtterance(text);
      u.lang = lang === "bn" ? "bn-BD" : "en-US";
      if (voice) u.voice = voice;
      u.rate = lang === "bn" ? 1.28 : 1.32;
      u.onend = resolve; u.onerror = resolve;
      speechSynthesis.speak(u);
    });
  }
  function speak(text) {
    if (!enabled || !text) return;
    const replyKey = keyOf(text.slice(0, 80));
    if (!playing && queue.length === 0 && replyKey !== lastReplyKey) spokenKeys = new Set();
    lastReplyKey = replyKey;
    const fresh = sentencesOf(text).filter((s) => {
      const k = keyOf(s);
      if (!k || spokenKeys.has(k)) return false;
      spokenKeys.add(k); return true;
    });
    if (!fresh.length) return;
    const freshText = fresh.join(" ");
    const lang = detectLang(freshText);
    for (const part of chunkText(freshText)) queue.push({ text: part, lang });
    for (const item of queue) fetchChunk(item);
    if (!playing) playNext(generation);
  }
  const STATUS = /^(connecting|listening|thinking|working|opening|stop|carry on|clicking|typing|pressing|scrolling|moving)/i;
  let lastSeen = "";
  function readText() {
    const sheet = document.getElementById("sheet");
    const live = document.getElementById("live");
    return clean((sheet && !sheet.hidden && sheet.textContent) || (live && live.textContent) || "");
  }
  function consider() {
    const text = readText();
    if (text.length < 2 || STATUS.test(text) || text === lastSeen) return;
    lastSeen = text;
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      const settled = readText();
      if (settled && !STATUS.test(settled)) speak(settled);
    }, 700);
  }
  const observer = new MutationObserver(() => consider());
  const watch = () => {
    let found = false;
    for (const id of ["sheet", "live"]) {
      const el = document.getElementById(id);
      if (el) { observer.observe(el, { childList: true, subtree: true, characterData: true }); found = true; }
    }
    if (!found) setTimeout(watch, 1000);
  };
  watch();
})();
