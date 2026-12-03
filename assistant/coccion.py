#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "edge-tts",
#     "faster-whisper",
#     "webrtcvad-wheels",
# ]
# ///
"""Brew-day voice timer: speaks each step in Spanish on this machine and pings
the brewer's phone through a Discord DM (text + the same audio as an attachment).

Phases are gated: the timer waits for "listo" (typed here or replied in the
Discord DM) before starting temperature-dependent phases (strike reached, boil
started, ...). Inside a phase, steps fire on the minute with a 5-minute
heads-up; steps marked "ack" repeat until you answer "listo".

Commands (terminal or Discord DM): listo | estado | pausa | seguir |
  nota <texto> | repetir | salir. Anything else is a question for Jarvis;
  by voice, say "Jarvis" first (see jarvis.py).

Usage:
  ~/.local/share/solarpunk-coccion/venv/bin/python scripts/brewday/coccion.py \
      scripts/brewday/timelines/sp-sipa-001-v6.json [--speed 60 --mudo] [--sin-discord]
      [--desde <phase-id>] [--voz es-AR-ElenaNeural]

Env (~/.config/solarpunk-discord.env): DISCORD_BOT_TOKEN, DISCORD_OWNER_ID.
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import shlex
import math
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from jarvis import to_command  # noqa: E402

HOME = Path.home() / ".local/share/solarpunk-coccion"
CACHE = HOME / "audio"
LOGS = HOME / "logs"
ENV_FILE = Path.home() / ".config/solarpunk-discord.env"
API = "https://discord.com/api/v10"
UA = "SolarPunkCoccion (https://www.solarpunkbrewing.com, 1)"

LOCAL_REPEAT_S = 60      # unanswered step: speak again every minute
PHONE_REPEAT_S = 180     # ...and ping the phone every 3 minutes
POLL_S = 3               # Discord DM poll interval


def load_env() -> None:
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text().splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"'))


def hhmm() -> str:
    return datetime.now().strftime("%H:%M:%S")


# ---------------------------------------------------------------- audio

class Voice:
    def __init__(self, voice: str, mute: bool = False, pitch: str = "+0Hz", rate: str = "-5%", ai_filter: bool = False):
        self.voice, self.mute, self.pitch, self.rate, self.ai_filter = voice, mute, pitch, rate, ai_filter
        self.lock = threading.Lock()
        self.speaking = False
        CACHE.mkdir(parents=True, exist_ok=True)

    def path(self, text: str) -> Path:
        h = hashlib.sha1(f"{self.voice}|{self.pitch}|{self.rate}|{self.ai_filter}|{text}".encode()).hexdigest()[:16]
        return CACHE / f"{h}.mp3"

    async def render(self, text: str) -> Path | None:
        if self.mute:
            return None
        p = self.path(text)
        if p.exists() and p.stat().st_size > 0:
            return p
        try:
            import edge_tts  # type: ignore
            raw = p.with_suffix(".raw.mp3") if self.ai_filter else p
            await edge_tts.Communicate(text, self.voice, rate=self.rate, pitch=self.pitch).save(str(raw))
            if self.ai_filter:
                # light "assistant" colour: trimmed lows/highs, short slap echo, presence boost
                af = "highpass=f=90,lowpass=f=9000,aecho=0.8:0.6:28:0.18,equalizer=f=3000:t=q:w=1:g=3"
                subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", str(raw), "-af", af, str(p)], check=True)
                raw.unlink(missing_ok=True)
            return p
        except Exception as e:  # offline or service down: fall back to spd-say
            print(f"  (voz neural no disponible: {e.__class__.__name__}; uso spd-say)")
            return None

    def _play(self, text: str, mp3: Path | None) -> None:
        if self.mute:
            return
        with self.lock:
            self.speaking = True
            try:
                if mp3 and shutil.which("ffplay"):
                    subprocess.run(["ffplay", "-nodisp", "-autoexit", "-loglevel", "quiet", str(mp3)])
                elif shutil.which("spd-say"):
                    subprocess.run(["spd-say", "-w", "-l", "es", "-r", "-10", text])
                else:
                    print("\a", end="", flush=True)
            finally:
                self.speaking = False

    async def say(self, text: str) -> Path | None:
        mp3 = await self.render(text)
        await asyncio.to_thread(self._play, text, mp3)
        return mp3


# ---------------------------------------------------------------- discord

class Discord:
    def __init__(self, token: str, owner: str):
        self.token, self.owner = token, owner
        self.channel: str | None = None
        self.bot_id: str | None = None
        self.last_id: str | None = None

    def _req(self, method: str, path: str, body: bytes | None = None, ctype: str = "application/json"):
        req = urllib.request.Request(API + path, data=body, method=method,
                                     headers={"Authorization": f"Bot {self.token}", "User-Agent": UA, "Content-Type": ctype})
        for _ in range(3):
            try:
                with urllib.request.urlopen(req, timeout=20) as r:
                    raw = r.read()
                    return json.loads(raw) if raw else None
            except urllib.error.HTTPError as e:
                if e.code == 429:
                    time.sleep(float(json.loads(e.read() or b"{}").get("retry_after", 1)))
                    continue
                raise
        return None

    def open(self) -> None:
        self.bot_id = self._req("GET", "/users/@me")["id"]
        self.channel = self._req("POST", "/users/@me/channels", json.dumps({"recipient_id": self.owner}).encode())["id"]
        msgs = self._req("GET", f"/channels/{self.channel}/messages?limit=1") or []
        self.last_id = msgs[0]["id"] if msgs else None

    def send(self, text: str, mp3: Path | None = None) -> None:
        payload = json.dumps({"content": text[:1900]})
        if not mp3:
            self._req("POST", f"/channels/{self.channel}/messages", payload.encode())
            return
        b = uuid.uuid4().hex
        parts = [
            f'--{b}\r\nContent-Disposition: form-data; name="payload_json"\r\nContent-Type: application/json\r\n\r\n{payload}\r\n'.encode(),
            f'--{b}\r\nContent-Disposition: form-data; name="files[0]"; filename="aviso.mp3"\r\nContent-Type: audio/mpeg\r\n\r\n'.encode(),
            mp3.read_bytes(), f"\r\n--{b}--\r\n".encode(),
        ]
        self._req("POST", f"/channels/{self.channel}/messages", b"".join(parts), f"multipart/form-data; boundary={b}")

    def poll(self) -> list[str]:
        q = f"?limit=20&after={self.last_id}" if self.last_id else "?limit=1"
        msgs = self._req("GET", f"/channels/{self.channel}/messages{q}") or []
        msgs.sort(key=lambda m: int(m["id"]))
        if msgs:
            self.last_id = msgs[-1]["id"]
        return [m["content"] for m in msgs if m["author"]["id"] != self.bot_id]


# ---------------------------------------------------------------- engine

BASIC = {"listo", "ok", "ya", "hecho", "dale", "l", "estado", "pausa", "seguir", "repetir", "salir"}


def is_command(text: str) -> bool:
    low = text.strip().lower().strip(" .!¡")
    return low in BASIC or low.startswith(("nota", "medicion ", "dryhop ")) or to_command(text) is not None

class Timer:
    def __init__(self, timeline: dict, voice: Voice, discord: Discord | None, speed: float, start_at: str | None):
        self.t = timeline
        self.voice, self.dc, self.speed = voice, discord, speed
        self.phases = timeline["phases"]
        self.idx = next((i for i, p in enumerate(self.phases) if p["id"] == start_at), 0) if start_at else 0
        self.cmds: asyncio.Queue[str] = asyncio.Queue()
        self.pending: list[dict] = []         # steps waiting for "listo"
        self.waiting_gate = False
        self.gate_event = asyncio.Event()
        self.phase_t0: float | None = None
        self.paused_at: float | None = None
        self.last_text = ""
        self.done = False
        self.jarvis = None
        self.cloud = None
        self.stop_event = asyncio.Event()
        self.cur_events: list[tuple[float, str, dict | None]] = []
        self.notes: list[str] = []
        LOGS.mkdir(parents=True, exist_ok=True)
        title = "".join(c if c.isalnum() or c in "-_" else "_" for c in str(timeline.get('title', 'coccion')))[:100]
        self.log_path = LOGS / f"{datetime.now():%Y-%m-%d_%H%M}_{title}.jsonl"

    def log(self, kind: str, **kw) -> None:
        with self.log_path.open("a") as f:
            f.write(json.dumps({"ts": datetime.now().isoformat(timespec="seconds"), "kind": kind, **kw}, ensure_ascii=False) + "\n")
        if self.cloud:
            try:
                self.cloud.enqueue(kind, **kw)
            except ValueError as exc:
                print(f"Registro conservado en el log local, sin sincronizar: {exc}")

    def mins(self, m: float) -> float:
        return m * 60 / self.speed

    def elapsed_min(self) -> float:
        if self.phase_t0 is None:
            return 0.0
        now = self.paused_at or time.monotonic()
        return (now - self.phase_t0) * self.speed / 60

    async def announce(self, text: str, phone: bool = True, prefix: str = "") -> None:
        self.last_text = text
        print(f"\n[{hhmm()}] {prefix}{text}")
        mp3 = await self.voice.render(text)
        if phone and self.dc:
            try:
                await asyncio.to_thread(self.dc.send, f"🍺 **{prefix.strip() or 'Cocción'}** {text}", mp3)
            except Exception as e:
                print(f"  (no pude mandar a Discord: {e})")
        await asyncio.to_thread(self.voice._play, text, mp3)

    async def sleep_until(self, minute: float) -> None:
        """Sleep until phase minute `minute`, honouring pauses."""
        while True:
            if self.paused_at is not None:
                await asyncio.sleep(0.5)
                continue
            remaining = self.mins(minute) - (time.monotonic() - self.phase_t0)
            if remaining <= 0:
                return
            await asyncio.sleep(min(remaining, 0.5))

    async def remind_loop(self) -> None:
        last_local = last_phone = 0.0
        while not self.done:
            await asyncio.sleep(1)
            if not self.pending or self.paused_at is not None:
                last_local = last_phone = time.monotonic()
                continue
            now = time.monotonic()
            step = self.pending[0]
            if now - last_local >= LOCAL_REPEAT_S / self.speed:
                phone = now - last_phone >= PHONE_REPEAT_S / self.speed
                await self.announce(f"Recordatorio: {step['text']} Decime listo cuando lo hagas.", phone=phone, prefix="⏰ ")
                last_local = time.monotonic()
                if phone:
                    last_phone = last_local

    async def gate_remind_loop(self, minutes: float, text: str) -> None:
        while self.waiting_gate:
            await asyncio.sleep(self.mins(minutes))
            if self.waiting_gate and not self.pending:
                await self.announce(f"Sigo esperando. {text}", phone=True, prefix="⏳ ")

    async def run_phase(self, p: dict) -> None:
        if p.get("gate"):
            self.waiting_gate = True
            self.gate_event.clear()
            await self.announce(p["gate"], prefix="▶ ")
            reminder = asyncio.create_task(self.gate_remind_loop(p.get("gateRemindMin", 10), p["gate"]))
            await self.gate_event.wait()
            reminder.cancel()
            self.log("gate", phase=p["id"])
        self.phase_t0 = time.monotonic()
        self.paused_at = None
        dur = p.get("durationMin", 0)
        if p.get("start"):
            await self.announce(p["start"], prefix=f"⏱ {p['id']} · ")
            if p.get("startAck"):
                self.pending.append({"text": p["start"], "phase": p["id"], "at": 0})
        events: list[tuple[float, str, dict | None]] = []
        for s in p.get("steps", []):
            if s.get("warn") and s["atMin"] >= 5:
                events.append((s["atMin"] - 5, "warn", s))
            events.append((s["atMin"], "step", s))
        if p.get("warnEnd") and dur >= 5:
            events.append((dur - 5, "warnEnd", None))
        events.sort(key=lambda e: (e[0], e[1] != "warn"))
        self.cur_events = events
        for at, kind, s in events:
            await self.sleep_until(at)
            if kind == "warn":
                await self.announce(s["warn"], prefix="🔔 en 5 min · ")
            elif kind == "warnEnd":
                await self.announce(p["warnEnd"], prefix="🔔 en 5 min · ")
            else:
                await self.announce(s["text"], prefix=f"⏱ {p['id']} min {at:g} · ")
                self.log("step", phase=p["id"], at=at, text=s["text"])
                if s.get("ack"):
                    self.pending.append({"text": s["text"], "phase": p["id"], "at": at})
        await self.sleep_until(dur)
        self.log("phase_end", phase=p["id"])

    def state_summary(self) -> str:
        lines = [f"Hora: {datetime.now():%H:%M}. Receta: {self.t['title']}."]
        if self.idx >= len(self.phases):
            lines.append("El día de cocción terminó.")
        else:
            p = self.phases[self.idx]
            ids = [x["id"] for x in self.phases]
            lines.append(f"Etapas: {', '.join(ids)}. Etapa actual: {p['id']} ({self.idx + 1} de {len(ids)}).")
            if self.waiting_gate:
                lines.append(f"Esperando que el cervecero diga 'listo' para arrancar {p['id']}. Indicación dada: {p.get('gate', '')}")
            elif self.phase_t0 is not None:
                el = self.elapsed_min()
                dur = p.get("durationMin", 0)
                lines.append(f"Van {el:.0f} min de {dur} min de {p['id']}; faltan {max(dur - el, 0):.0f} min." + (" EN PAUSA." if self.paused_at else ""))
                nxt = [(at, (s or {}).get("warn") if k == "warn" else (s or {}).get("text") if k == "step" else p.get("warnEnd")) for at, k, s in self.cur_events if at > el and k != "warn"]
                for at, txt in nxt[:3]:
                    lines.append(f"Próximo en {at - el:.0f} min (minuto {at:g}): {txt}")
                lines.append(f"Al terminar {p['id']} sigue: {self.phases[self.idx + 1]['id'] if self.idx + 1 < len(self.phases) else 'fin'}.")
        if self.pending:
            lines.append("Pasos sin confirmar: " + " | ".join(x["text"] for x in self.pending))
        if self.notes:
            lines.append("Notas/mediciones del día: " + "; ".join(self.notes))
        if self.cloud and self.cloud.summary:
            lines.append("Seguimiento del lote (última sincronización): " + self.cloud.summary)
        return "\n".join(lines)

    async def reply_phone(self, text: str) -> None:
        print(f"\n[{hhmm()}] 🤖 (Discord) {text}")
        if self.dc:
            mp3 = await self.voice.render(text)
            try:
                await asyncio.to_thread(self.dc.send, f"🤖 {text}", mp3)
            except Exception as e:
                print(f"  (no pude mandar a Discord: {e})")

    async def handle(self, raw: str) -> None:
        cmd = raw.strip()
        low = cmd.lower().strip(" .!¡")
        if not low:
            return
        if low in ("listo", "ok", "ya", "hecho", "dale", "l"):
            if self.pending:
                n = len(self.pending)
                self.log("ack", steps=[s["text"] for s in self.pending])
                self.pending.clear()
                msg = "Anotado." if n == 1 else f"Anotados {n} pasos."
                if self.waiting_gate:
                    msg += " Cuando esté lo otro, decime listo de nuevo."
                await self.announce(msg, phone=False)
            elif self.waiting_gate:
                self.waiting_gate = False
                self.gate_event.set()
            else:
                await self.announce("No hay nada pendiente. Sigo contando.", phone=False)
        elif low == "estado":
            p = self.phases[self.idx] if self.idx < len(self.phases) else None
            if not p:
                return
            if self.waiting_gate:
                txt = f"Esperando que me digas listo para arrancar {p['id']}."
            else:
                el = self.elapsed_min()
                left = max(p.get("durationMin", 0) - el, 0)
                txt = f"{p['id'].capitalize()}: van {int(el)} minutos, faltan {int(round(left))}."
            if self.pending:
                txt += f" Hay {len(self.pending)} paso sin confirmar."
            await self.announce(txt, phone=True)
        elif low == "pausa" and self.paused_at is None:
            self.paused_at = time.monotonic()
            self.log("pause")
            await self.announce("Pausado. Decime seguir para continuar.")
        elif low == "seguir" and self.paused_at is not None:
            if self.phase_t0 is not None:
                self.phase_t0 += time.monotonic() - self.paused_at
            self.paused_at = None
            self.log("resume")
            await self.announce("Sigo contando.")
        elif low.startswith("nota"):
            self.notes.append(f"{hhmm()} {cmd[4:].strip()}")
            self.log("note", text=cmd[4:].strip())
            await self.announce("Nota guardada.", phone=False)
        elif low.startswith("medicion "):
            try:
                fields = dict(part.split("=", 1) for part in shlex.split(cmd)[1:])
                if set(fields) - {"sg", "tempC", "ph", "fermentador"}:
                    raise ValueError("Campo desconocido")
                data = {}
                for key, lo, hi in (("sg", 0.98, 1.2), ("tempC", -10, 110), ("ph", 0, 14)):
                    if key in fields:
                        value = float(fields[key].replace(",", "."))
                        if not math.isfinite(value) or not lo <= value <= hi:
                            raise ValueError("Valor fuera de rango")
                        data[key] = value
                if not data:
                    raise ValueError("Falta una medición")
                if "fermentador" in fields:
                    data["fermenterId"] = fields["fermentador"][:80]
                self.log("measurement", **data)
                self.notes.append("Medición confirmada: " + json.dumps(data))
                await self.announce("Medición registrada.", phone=False)
            except ValueError:
                await self.announce("Usá medicion sg=1.010 tempC=20 ph=4.3 fermentador=A, con los valores que mediste.", phone=False)
        elif low.startswith("dryhop "):
            try:
                _, hop, grams, fermenter = shlex.split(cmd)
                amount = float(grams.replace(",", "."))
                if not math.isfinite(amount) or amount <= 0 or amount > 100_000:
                    raise ValueError("Gramos fuera de rango")
                self.log("addition", use="dryhop", name=hop[:160], amountG=amount, fermenterId=fermenter[:80], note=f"Dry hop realizado confirmado: {amount} g {hop}, fermentador {fermenter}")
                await self.announce("Dry hop registrado como realizado.", phone=False)
            except ValueError:
                await self.announce('Para registrar una adición realizada: dryhop Citra 15 A. Indicá lúpulo, gramos y fermentador.', phone=False)
        elif low == "repetir" and self.last_text:
            await self.announce(self.last_text, phone=False)
        elif low == "salir":
            self.log("quit")
            self.done = True
            self.stop_event.set()
        elif self.jarvis:
            await self.jarvis.answer(cmd, speak=True, phone=False)
        else:
            print("  comandos: listo | estado | pausa | seguir | nota <texto> | repetir | salir")

    async def command_loop(self) -> None:
        while True:
            await self.handle(await self.cmds.get())

    async def discord_loop(self) -> None:
        while self.dc and not self.done:
            try:
                for m in await asyncio.to_thread(self.dc.poll):
                    print(f"\n[{hhmm()}] 📱 {m}")
                    if self.jarvis and not is_command(m):
                        asyncio.create_task(self.jarvis.answer(m, speak=False, phone=True))
                    else:
                        await self.cmds.put(to_command(m) or m)
            except Exception as e:
                print(f"  (Discord poll falló: {e.__class__.__name__})")
            await asyncio.sleep(POLL_S)

    def stdin_thread(self, loop: asyncio.AbstractEventLoop) -> None:
        for line in sys.stdin:
            loop.call_soon_threadsafe(self.cmds.put_nowait, line)

    async def prerender(self) -> None:
        if self.voice.mute:
            return
        texts = []
        for p in self.phases:
            texts += [p.get("gate"), p.get("start"), p.get("warnEnd")]
            for s in p.get("steps", []):
                texts += [s.get("warn"), s.get("text")]
        texts = [t for t in texts if t]
        print(f"Preparando {len(texts)} audios…")
        await asyncio.gather(*(self.voice.render(t) for t in texts))

    async def main(self) -> None:
        loop = asyncio.get_running_loop()
        threading.Thread(target=self.stdin_thread, args=(loop,), daemon=True).start()
        await self.prerender()
        tasks = [asyncio.create_task(self.command_loop()), asyncio.create_task(self.remind_loop())]
        if self.jarvis and self.jarvis_mic:
            tasks.append(asyncio.create_task(self.jarvis.run()))
        if self.dc:
            tasks.append(asyncio.create_task(self.discord_loop()))
            await asyncio.to_thread(self.dc.send, f"🍺 Arranca el timer de cocción: **{self.t['title']}**. Respondé acá `listo`, `estado`, `pausa`, `seguir`, `nota …` o preguntame lo que quieras de la receta.")
        self.log("start", title=self.t["title"], speed=self.speed)
        print(f"Log: {self.log_path}\nComandos: listo | estado | pausa | seguir | nota <texto> | repetir | salir")
        stop = asyncio.create_task(self.stop_event.wait())
        try:
            while self.idx < len(self.phases) and not self.done:
                phase = asyncio.create_task(self.run_phase(self.phases[self.idx]))
                completed, _ = await asyncio.wait((phase, stop), return_when=asyncio.FIRST_COMPLETED)
                if stop in completed:
                    phase.cancel()
                    break
                await phase
                self.idx += 1
            while self.pending and not self.done:
                await asyncio.sleep(0.2)
            self.done = True
            self.log("end")
            print(f"\nFin. Log en {self.log_path}")
        finally:
            stop.cancel()
            for t in tasks:
                t.cancel()
            if self.cloud:
                await asyncio.to_thread(self.cloud.close)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("timeline")
    ap.add_argument("--speed", type=float, default=1.0, help="time factor for testing: 1 = real time, 60 = one brew minute per second")
    ap.add_argument("--mudo", action="store_true", help="no audio (testing)")
    ap.add_argument("--sin-discord", action="store_true")
    ap.add_argument("--desde", help="phase id to start from")
    ap.add_argument("--voz", default=os.environ.get("COCCION_VOZ", "es-AR-TomasNeural"))
    ap.add_argument("--tono", default=os.environ.get("COCCION_TONO", "+0Hz"), help="pitch, e.g. -8Hz")
    ap.add_argument("--ritmo", default=os.environ.get("COCCION_RITMO", "-5%"), help="rate, e.g. -8%%")
    ap.add_argument("--filtro-ia", action="store_true", default=os.environ.get("COCCION_FILTRO_IA") == "1")
    ap.add_argument("--probar", action="store_true", help="speak + ping a test message and exit")
    ap.add_argument("--sin-jarvis", action="store_true", help="no voice/Discord questions")
    ap.add_argument("--sin-microfono", action="store_true", help="Jarvis only through terminal/Discord")
    ap.add_argument("--mic", help="PulseAudio source name (default: system default)")
    ap.add_argument("--debug-voz", action="store_true", help="print everything the mic transcribes")
    ap.add_argument("--batch", help="SolarPunk account batch UUID")
    ap.add_argument("--sync", action="store_true", help="Synchronize explicit confirmations, notes and measurements")
    a = ap.parse_args()
    if not math.isfinite(a.speed) or a.speed <= 0:
        ap.error("--speed must be positive")
    if a.sync and (not a.batch or a.speed != 1 or a.probar):
        ap.error("--sync needs --batch, real-time speed=1 and no test mode")
    load_env()
    timeline = json.loads(Path(a.timeline).read_text())
    phases = timeline.get("phases", [])
    if not phases or any(not isinstance(p, dict) or not isinstance(p.get("durationMin", 0), (float, int)) or not math.isfinite(p.get("durationMin", 0)) or p.get("durationMin", 0) < 0 for p in phases):
        ap.error("Invalid timeline phases")
    if a.desde and not any(p.get("id") == a.desde for p in phases):
        ap.error("Unknown --desde phase")
    dc = None
    if not a.sin_discord:
        token, owner = os.environ.get("DISCORD_BOT_TOKEN"), os.environ.get("DISCORD_OWNER_ID")
        if token and owner:
            dc = Discord(token, owner)
            dc.open()
        else:
            print("Sin DISCORD_BOT_TOKEN/DISCORD_OWNER_ID: solo audio local.")
    v = Voice(a.voz, mute=a.mudo, pitch=a.tono, rate=a.ritmo, ai_filter=a.filtro_ia)
    if a.probar:
        async def probe():
            text = "Hola, soy el timer de cocción de SolarPunk. Si me escuchás bien, estamos listos."
            mp3 = await v.say(text)
            if dc:
                dc.send(f"🍺 Prueba del timer: {text}", mp3)
        asyncio.run(probe())
        return
    timer = Timer(timeline, v, dc, a.speed, a.desde)
    if a.sync:
        from cloud import AccountClient, CloudSession
        client = AccountClient()
        state = client.request(f"/api/v1/batches/{a.batch}/assistant")
        timer.cloud = CloudSession(client, a.batch)
        timer.cloud.summary = json.dumps(state["guidance"], ensure_ascii=False)
    timer.jarvis_mic = not a.sin_microfono
    if not a.sin_jarvis:
        from jarvis import Jarvis
        timer.jarvis = Jarvis(timer, timeline.get("context", ""), device=a.mic, debug=a.debug_voz)
    try:
        asyncio.run(timer.main())
    except KeyboardInterrupt:
        print("\nCortado.")


if __name__ == "__main__":
    main()
