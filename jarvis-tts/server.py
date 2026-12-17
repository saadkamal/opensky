import asyncio
import re
import threading
import urllib.request
from pathlib import Path

import edge_tts
import miniaudio
import numpy as np
import sounddevice as sd
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

ROOT = Path(__file__).parent
MODEL_PATH = ROOT / "kokoro-v1.0.onnx"
VOICES_PATH = ROOT / "voices-v1.0.bin"

MODEL_URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx"
VOICES_URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin"

kokoro = None
_lock = threading.Lock()
_stop_event = threading.Event()
_speaking = False


def _init_kokoro():
    global kokoro
    try:
        from kokoro_onnx import Kokoro

        if not MODEL_PATH.exists():
            urllib.request.urlretrieve(MODEL_URL, MODEL_PATH)
        if not VOICES_PATH.exists():
            urllib.request.urlretrieve(VOICES_URL, VOICES_PATH)
        k = Kokoro(str(MODEL_PATH), str(VOICES_PATH))
        k.create("Ready.", voice="bm_george", speed=1.08, lang="en-gb")
        kokoro = k
        print("Kokoro-82M (bm_george) loaded!")
    except Exception as exc:
        print(f"Kokoro init fallback to edge-tts: {exc}")


threading.Thread(target=_init_kokoro, daemon=True).start()

app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class SpeakRequest(BaseModel):
    text: str
    voice: str = "bm_george"
    speed: float = 1.08


def _clean_text(text: str) -> str:
    text = re.sub(r"```[\s\S]*?```", " ", text)
    text = re.sub(r"[`*_#>\[\]]", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:800]


def _play_pcm(samples: np.ndarray, sample_rate: int):
    if _stop_event.is_set():
        return
    sd.play(samples, sample_rate, blocking=False)
    duration = len(samples) / float(sample_rate)
    waited = 0.0
    while waited < duration:
        if _stop_event.is_set():
            sd.stop()
            return
        sd.sleep(35)
        waited += 0.035


async def _edge_tts_bytes(text: str, voice: str, rate: str = "+10%") -> bytes:
    communicate = edge_tts.Communicate(text, voice, rate=rate)
    chunks = []
    async for chunk in communicate.stream():
        if _stop_event.is_set():
            return b""
        if chunk["type"] == "audio":
            chunks.append(chunk["data"])
    return b"".join(chunks)


def _split_clauses(text: str) -> list[str]:
    parts = [s.strip() for s in re.split(r"(?<=[।.!?])\s+|\s*,\s*(?=\S{12,})", text) if s.strip()]
    return parts or [text]


def _fetch_edge_pcm(text: str, voice: str):
    mp3 = asyncio.run(_edge_tts_bytes(text, voice, rate="+14%"))
    if not mp3 or _stop_event.is_set():
        return None
    decoded = miniaudio.decode(
        mp3, output_format=miniaudio.SampleFormat.FLOAT32, nchannels=1, sample_rate=24000
    )
    return np.frombuffer(decoded.samples, dtype=np.float32), decoded.sample_rate


def _play_edge(text: str, voice: str):
    from concurrent.futures import ThreadPoolExecutor

    clauses = _split_clauses(text)
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(_fetch_edge_pcm, c, voice) for c in clauses]
        for fut in futures:
            if _stop_event.is_set():
                break
            res = fut.result()
            if not res or _stop_event.is_set():
                break
            _play_pcm(res[0], res[1])


def _play_worker(text: str, voice: str, speed: float):
    global _speaking
    _speaking = True
    try:
        _stop_event.clear()
        cleaned = _clean_text(text)
        if not cleaned:
            return
        has_bengali = bool(re.search(r"[\u0980-\u09FF]", cleaned))
        if has_bengali:
            _play_edge(cleaned, "bn-BD-PradeepNeural")
            return
        if kokoro is None:
            _play_edge(cleaned, "en-GB-RyanNeural")
            return
        sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", cleaned) if s.strip()]
        if not sentences:
            sentences = [cleaned]
        for sentence in sentences:
            if _stop_event.is_set():
                break
            samples, sample_rate = kokoro.create(
                sentence, voice=voice, speed=speed, lang="en-gb"
            )
            _play_pcm(np.asarray(samples, dtype=np.float32), sample_rate)
    finally:
        _speaking = False


@app.post("/speak")
def speak(req: SpeakRequest):
    _stop_event.set()
    sd.stop()
    with _lock:
        threading.Thread(
            target=_play_worker, args=(req.text, req.voice, req.speed), daemon=True
        ).start()
    return {"ok": True}


@app.post("/stop")
def stop():
    global _speaking
    _stop_event.set()
    _speaking = False
    sd.stop()
    return {"ok": True}


@app.get("/health")
def health():
    return {
        "ok": True,
        "speaking": _speaking,
        "bengali": "bn-BD-PradeepNeural",
        "english": "kokoro-82m" if kokoro is not None else "en-GB-RyanNeural",
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8780, log_level="warning")
