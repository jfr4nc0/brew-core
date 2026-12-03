"""Voice assistant for the brew-day timer.

Listens on the microphone, detects speech with WebRTC VAD, transcribes it
locally with faster-whisper and reacts when the brewer says "Jarvis":
  - "Jarvis" alone            -> "¿Sí, jefe?" and listens for the next phrase
  - "Jarvis, listo/pausa/..." -> timer command
  - "Jarvis, <question>"      -> answer from Claude (claude -p, Haiku) with the
                                 recipe and the live timer state as context
Nothing is recorded to disk; audio is dropped while the timer itself speaks.
"""
from __future__ import annotations

import asyncio
import os
import re
import shutil
import subprocess
import threading
import time
import unicodedata
from collections import deque
from pathlib import Path

RATE = 16000
FRAME_MS = 30
FRAME_BYTES = RATE * FRAME_MS // 1000 * 2
WAKE = re.compile(r"\b(jarvis|yarvis|jarbis|yarbis|harvis|charvis|jarvi|yarvi|llarvis)\b[\s,.:;!?¿¡]*", re.I)
# Whisper's classic phantom phrases on noise/silence
HALLUCINATION = re.compile(r"suscr[ií]bete|subt[ií]tulos|gracias por ver|thank you|amara\.org|^\W*\w{0,4}\W*$", re.I)
WHISPER_PROMPT = "Jarvis, cocción de cerveza: lúpulo, Cascade, Citra, whirlpool, hervor, macerado, mash-out, Brix, densidad, levadura, listo, pausa."

COMMANDS = [
    (re.compile(r"^(listo|lista|ya esta|ya lo hice|hecho|ok|okay|dale|ya)\b"), "listo"),
    (re.compile(r"^(pausa|pausa el timer|pausalo|para el timer|frena)\b"), "pausa"),
    (re.compile(r"^(segui|seguir|continua|continuar|arranca de nuevo)\b"), "seguir"),
    (re.compile(r"^(repeti|repetir|repetime|que dijiste)\b"), "repetir"),
]
NOTE = re.compile(r"^(nota|anota|anotá|anotame)\b[:,]?\s*(.+)", re.I)


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s.lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    return re.sub(r"[^\w\s]", " ", s).strip()


def to_command(text: str) -> str | None:
    if text.strip().lower().startswith(("medicion ", "dryhop ")):
        return text.strip()
    n = norm(text)
    m = NOTE.match(text.strip()) or NOTE.match(n)
    if m:
        return "nota " + m.group(2)
    for rx, cmd in COMMANDS:
        if rx.match(n) and len(n.split()) <= 4:
            return cmd
    return None


SYSTEM = """Sos Jarvis, el asistente de voz de la cervecería casera SolarPunk Brewing. Hablás en castellano rioplatense (voseo), con calma y precisión, como un mayordomo eficiente; tratás al cervecero de "jefe".
Tus respuestas se leen en voz alta: 1 a 3 oraciones cortas (máximo 45 palabras), sin markdown, sin listas, sin emojis. Escribí los números como se dicen ("diecisiete gramos", "uno cero cuatro dos" para densidades si ayuda). Si no sabés algo o no está en la receta, decilo y sugerí qué medir.
No inventes cantidades: usá la receta y el estado del timer que te paso. No podés ejecutar acciones: si te piden pausar o confirmar, indicá que digan "Jarvis, pausa" o "Jarvis, listo".
Seguridad primero: ante dudas de higiene, quemaduras, gas o presión, recomendá la opción segura."""


class Assistant:
    def __init__(self, recipe_context: str, model: str = "haiku"):
        self.recipe = recipe_context
        self.model = model
        self.history: deque[tuple[str, str]] = deque(maxlen=6)
        self.env = dict(os.environ)
        # Respect the caller's profile or the CLI's normal default; do not force a
        # SolarPunk developer's personal profile on other users of the public client.
        self.claude = shutil.which("claude") or str(Path.home() / ".local/bin/claude")

    def ask(self, question: str, state: str) -> str:
        hist = "\n".join(f"Cervecero: {q}\nJarvis: {a}" for q, a in self.history)
        prompt = f"RECETA:\n{self.recipe}\n\nESTADO DEL TIMER AHORA:\n{state}\n\n" + (f"CONVERSACIÓN PREVIA:\n{hist}\n\n" if hist else "") + f"PREGUNTA DEL CERVECERO: {question}"
        try:
            r = subprocess.run(
                [self.claude, "-p", "--model", self.model, "--tools", "", "--no-session-persistence",
                 "--strict-mcp-config", "--setting-sources", "", "--system-prompt", SYSTEM],
                input=prompt, capture_output=True, text=True, timeout=60, env=self.env, cwd="/tmp")
            answer = r.stdout.strip() or "No pude pensar la respuesta, jefe. Probá de nuevo."
        except (subprocess.TimeoutExpired, OSError):
            answer = "Tardé demasiado en responder, jefe. Probá de nuevo."
        answer = re.sub(r"[*_#`]", "", answer)
        self.history.append((question, answer))
        return answer


class Listener:
    """Mic -> VAD segments -> asyncio queue of float32 numpy arrays."""

    def __init__(self, loop: asyncio.AbstractEventLoop, out: asyncio.Queue, is_speaking, device: str | None = None):
        import webrtcvad  # type: ignore
        self.vad = webrtcvad.Vad(2)
        self.loop, self.out, self.is_speaking, self.device = loop, out, is_speaking, device
        self.proc: subprocess.Popen | None = None

    def start(self) -> None:
        cmd = ["parec", f"--rate={RATE}", "--channels=1", "--format=s16le", "--raw", "--latency-msec=30"]
        if self.device:
            cmd.append(f"--device={self.device}")
        self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        threading.Thread(target=self._run, daemon=True).start()

    def _run(self) -> None:
        import numpy as np
        ring: deque[bool] = deque(maxlen=10)
        buf: list[bytes] = []
        pre: deque[bytes] = deque(maxlen=10)       # 300 ms pre-roll
        silence = 0
        quiet_until = 0.0
        active = False
        assert self.proc and self.proc.stdout
        while True:
            frame = self.proc.stdout.read(FRAME_BYTES)
            if len(frame) < FRAME_BYTES:
                return
            if self.is_speaking():
                quiet_until = time.monotonic() + 0.4
                active, buf, silence = False, [], 0
                ring.clear()
                continue
            if time.monotonic() < quiet_until:
                continue
            voiced = self.vad.is_speech(frame, RATE)
            if not active:
                pre.append(frame)
                ring.append(voiced)
                if sum(ring) >= 7:
                    active, buf, silence = True, list(pre), 0
                    ring.clear()
                continue
            buf.append(frame)
            silence = 0 if voiced else silence + 1
            dur_s = len(buf) * FRAME_MS / 1000
            if silence >= 27 or dur_s >= 15:       # ~0.8 s of silence ends the phrase
                active = False
                if dur_s >= 0.35:
                    audio = np.frombuffer(b"".join(buf), np.int16).astype(np.float32) / 32768
                    audio = audio * (0.9 / max(float(np.abs(audio).max()), 1e-3))   # far/quiet mic: normalise gain
                    self.loop.call_soon_threadsafe(self.out.put_nowait, audio)
                buf, silence = [], 0


class Jarvis:
    def __init__(self, timer, recipe_context: str, device: str | None = None, model_size: str = "small", debug: bool = False):
        self.timer, self.debug = timer, debug
        self.assistant = Assistant(recipe_context)
        self.device = device
        self.model_size = model_size
        self.awake_until = 0.0
        self.segments: asyncio.Queue = asyncio.Queue()

    def _load_model(self):
        from faster_whisper import WhisperModel  # type: ignore
        return WhisperModel(self.model_size, device="cpu", compute_type="int8", cpu_threads=max(2, (os.cpu_count() or 4) // 2))

    def _transcribe(self, audio) -> str:
        segs, _ = self.model.transcribe(audio, language="es", beam_size=3, vad_filter=False,
                                        initial_prompt=WHISPER_PROMPT, condition_on_previous_text=False)
        good = [s for s in segs if s.no_speech_prob < 0.6 and s.avg_logprob > -1.0]
        text = "".join(s.text for s in good).strip()
        return "" if HALLUCINATION.search(text) and not WAKE.search(text) else text

    async def run(self) -> None:
        print("Cargando reconocimiento de voz…")
        self.model = await asyncio.to_thread(self._load_model)
        Listener(asyncio.get_running_loop(), self.segments, lambda: self.timer.voice.speaking, self.device).start()
        print('🎙  Jarvis escuchando. Decí "Jarvis" y tu pregunta o comando.')
        while True:
            audio = await self.segments.get()
            text = await asyncio.to_thread(self._transcribe, audio)
            if not text:
                continue
            if self.debug:
                print(f"  · oí: {text}")
            m = WAKE.search(text)
            now = time.monotonic()
            if m:
                rest = text[m.end():].strip(" ,.;:!?¿¡")
                print(f"\n🎙  {text}")
                if len(norm(rest)) < 3:
                    self.awake_until = now + 10
                    await self.timer.announce("¿Sí, jefe?", phone=False)
                    self.awake_until = time.monotonic() + 10
                    continue
                await self.process(rest)
            elif now < self.awake_until:
                print(f"\n🎙  {text}")
                self.awake_until = 0
                await self.process(text)

    async def process(self, text: str) -> None:
        cmd = to_command(text)
        if cmd:
            await self.timer.cmds.put(cmd)
            return
        await self.answer(text, speak=True, phone=False)

    async def answer(self, question: str, speak: bool, phone: bool) -> None:
        self.timer.log("question", text=question)
        answer = await asyncio.to_thread(self.assistant.ask, question, self.timer.state_summary())
        self.timer.log("answer", text=answer)
        if speak:
            await self.timer.announce(answer, phone=phone, prefix="🤖 ")
        else:
            await self.timer.reply_phone(answer)
