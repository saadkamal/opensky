// Interrupting a reply that's being read aloud. The microphone stays on, so
// words that are part of the reply are Opensky hearing itself and are dropped.
// Any other words stop the voice.
const tail = 5000;
let reply = "",
  until = 0,
  interrupt = () => {};

const words = (text) =>
  String(text)
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

// Mostly the same words count too, because Whisper rarely gets an echo exactly.
function isEcho(heard, said) {
  const found = words(heard);
  if (!found.length) return false;
  // “Stop” is always let through. At worst it stops the voice.
  if (found.length === 1 && found[0] === "stop") return false;
  if (words(said).join("").includes(found.join(""))) return true;
  const known = new Set(words(said));
  return (
    found.length >= 3 &&
    found.filter((word) => known.has(word)).length >= found.length * 0.8
  );
}

module.exports = {
  isEcho,
  onInterrupt(fn) {
    interrupt = fn;
  },
  reading(text) {
    reply = text;
    until = Infinity;
  },
  // The last words can be recognized a little after the voice has ended.
  finished(now = Date.now()) {
    if (until === Infinity) until = now + tail;
  },
  active: (now = Date.now()) => now < until,
  // What was heard, or nothing if it was the reply itself.
  hear(text, now = Date.now()) {
    if (!text || now >= until) return text;
    if (isEcho(text, reply)) return "";
    interrupt();
    return text;
  },
};
