// The wake word. While the bar is hidden, short bursts of sound are turned into
// text on this computer and compared with one phrase. Nothing else happens with
// them: they aren't saved, and they never go to an AI.
const { Room, wave } = require("./speech");

const defaultPhrase = "Opensky";
// Counted in 20 ms blocks of 16 kHz PCM16.
const rate = 16000;
const leadBlocks = 10;
const gapBlocks = 25;
const shortestBlocks = 8;
// A phrase takes a second or two. Past this, only the start is read.
const longestBlocks = 150;

const plain = (text) =>
  String(text)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "");

const validPhrase = (value) =>
  typeof value === "string" &&
  value === value.trim() &&
  value.length <= 40 &&
  /^[\p{L}\p{M}\p{N}'’ -]+$/u.test(value) &&
  plain(value).length >= 3;

// Whether one letter added, dropped or changed makes these the same.
function close(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const rest = (text, skip) => text.slice(i + skip);
  return (
    rest(a, 1) === rest(b, 1) ||
    rest(a, 1) === rest(b, 0) ||
    rest(a, 0) === rest(b, 1)
  );
}

// The phrase has to come first, with or without “Hey”. Whisper writes made-up
// names in several ways, so spaces and punctuation don't count, and in a longer
// phrase neither does one wrong letter.
function woke(text, phrase) {
  const heard = plain(text);
  const wanted = plain(phrase);
  if (!wanted) return false;
  return [wanted, "hey" + wanted].some((target) =>
    [-1, 0, 1].some((extra) => {
      const start = heard.slice(0, target.length + extra);
      return start === target || (wanted.length >= 6 && close(start, target));
    }),
  );
}

class Wake {
  constructor({ phrase, transcribe, heard }) {
    Object.assign(this, { phrase, transcribe, heard });
    this.room = new Room();
    this.controller = new AbortController();
    this.lead = [];
    this.clip = null;
    this.reading = false;
  }
  audio(bytes) {
    if (this.controller.signal.aborted) return;
    const block = Buffer.from(bytes);
    if (block.length !== rate / 25) return;
    const loud = this.room.loud(block, !this.clip);
    if (!this.clip) {
      this.lead.push(block);
      if (this.lead.length > leadBlocks) this.lead.shift();
      if (loud) this.clip = { parts: this.lead.splice(0), loud: 1, quiet: 0 };
      return;
    }
    const { clip } = this;
    clip.loud += loud;
    clip.quiet = loud ? 0 : clip.quiet + 1;
    if (!clip.read) clip.parts.push(block);
    const over = clip.quiet >= gapBlocks;
    if (!clip.read && (over || clip.parts.length >= longestBlocks)) {
      clip.read = true;
      if (clip.loud >= shortestBlocks) this.read(clip.parts);
    }
    // Wait for quiet, so one long noise is read only once.
    if (over) this.clip = null;
  }
  async read(parts) {
    // One clip at a time. A busy computer drops sound instead of queueing it.
    if (this.reading) return;
    this.reading = true;
    const { signal } = this.controller;
    try {
      const audio = wave(Buffer.concat(parts), rate);
      const text = await this.transcribe(audio, signal);
      if (!signal.aborted && woke(text, this.phrase)) {
        this.close();
        this.heard();
      }
    } catch {
      // Not heard. Saying it again is all it takes.
    } finally {
      this.reading = false;
    }
  }
  close() {
    this.controller.abort();
    this.clip = null;
    this.lead = [];
  }
}

module.exports = { Wake, woke, validPhrase, defaultPhrase };
