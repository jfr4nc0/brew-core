"""SolarPunk account transport and durable confirmed-event outbox (standard library only)."""
from __future__ import annotations

import concurrent.futures
import fcntl
import json
import os
import threading
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError("API redirect rejected; configure the canonical account URL")


class AccountClient:
    def __init__(self, base: str | None = None, token: str | None = None):
        self.base = (base or os.environ.get("SOLARPUNK_URL", "https://www.solarpunkbrewing.com")).rstrip("/")
        url = urllib.parse.urlsplit(self.base)
        if url.username or url.password or url.query or url.fragment or url.path not in ("", "/"):
            raise ValueError("SOLARPUNK_URL must be an origin without credentials or path")
        if url.scheme != "https" and not (url.scheme == "http" and url.hostname in ("localhost", "127.0.0.1", "::1")):
            raise ValueError("Use HTTPS (HTTP is allowed only on localhost)")
        self.token = token or os.environ.get("SOLARPUNK_TOKEN", "")
        if not self.token:
            raise ValueError("Set SOLARPUNK_TOKEN to a personal token from Mi cuenta")
        self.opener = urllib.request.build_opener(NoRedirect)

    def request(self, path: str, method: str = "GET", body=None):
        if not path.startswith("/api/v1/") or ".." in path:
            raise ValueError("Invalid account API path")
        payload = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=payload, method=method, headers={
            "Authorization": "Bearer " + self.token, "Content-Type": "application/json",
            "Accept": "application/json", "User-Agent": "SolarPunkAssistant/0.2 (Mozilla/5.0)",
        })
        try:
            with self.opener.open(req, timeout=20) as response:
                return json.loads(response.read())
        except urllib.error.HTTPError as exc:
            raise RuntimeError(f"Account API HTTP {exc.code}; credentials and response body hidden") from None
        except (OSError, ValueError) as exc:
            raise RuntimeError(f"Account API unavailable ({type(exc).__name__}); pending records remain local") from None


def identifier(value: str) -> str:
    return str(uuid.UUID(value))


class CloudSession:
    """Only explicit user confirmations/notes/measurements are synchronized.

    Announcements, timer expiry and model answers never become measured facts.
    The outbox survives network failures and is retried explicitly with `sync`.
    """
    def __init__(self, client: AccountClient, batch_id: str, state_dir: Path | None = None):
        self.client, self.batch_id = client, identifier(batch_id)
        root = state_dir or Path(os.environ.get("SOLARPUNK_STATE_DIR", str(Path.home() / ".local/share/solarpunk-coccion")))
        root.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.path = root / f"outbox-{self.batch_id}.jsonl"
        self.lock_path = self.path.with_suffix(".lock")
        self.guard = threading.Lock()
        self.worker = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        self.summary = ""
        self.error = None

    def enqueue(self, kind: str, **fields):
        if kind not in ("gate", "ack", "note", "measurement", "addition"):
            return
        event_kind = "step" if kind in ("gate", "ack") else kind
        data = {**fields, "source": "brewing-assistant", "clientEventId": str(uuid.uuid4())}
        # Free-text notes stay notes; no extraction of invented pH/SG/temperature.
        if kind == "ack":
            data["note"] = "Confirmado por el usuario: " + " | ".join(fields.get("steps", []))
        if kind == "gate":
            data["note"] = "Condición de etapa confirmada por el usuario: " + fields.get("phase", "")
        if kind == "note":
            data["note"] = fields.get("text", "")
        event = {"kind": event_kind, "at": datetime.now(timezone.utc).isoformat(), "data": data}
        if len(json.dumps(data).encode()) > 4096:
            raise ValueError("Record too large; split the note into smaller entries")
        with self.guard, self.lock_path.open("a+") as lock:
            os.chmod(self.lock_path, 0o600)
            fcntl.flock(lock, fcntl.LOCK_EX)
            fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            with os.fdopen(fd, "a") as out:
                out.write(json.dumps(event) + "\n")
                out.flush()
                os.fsync(out.fileno())
        self.worker.submit(self.flush)

    def flush(self):
        try:
            with self.guard, self.lock_path.open("a+") as lock:
                os.chmod(self.lock_path, 0o600)
                fcntl.flock(lock, fcntl.LOCK_EX)
                pending = self.path.read_text().splitlines() if self.path.exists() else []
                if not pending:
                    return 0
                batch = self.client.request(f"/api/v1/batches/{self.batch_id}")
                known = {e["data"].get("clientEventId") for e in batch.get("events", [])}
                sent = 0
                for line in list(pending):
                    event = json.loads(line)
                    if event["data"]["clientEventId"] not in known:
                        self.client.request(f"/api/v1/batches/{self.batch_id}/events", "POST", event)
                    pending.pop(0)
                    # Remove an acknowledged item atomically; never discard later failures.
                    temp = self.path.with_suffix(".tmp")
                    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                    with os.fdopen(fd, "w") as out:
                        out.write("\n".join(pending) + ("\n" if pending else ""))
                        out.flush()
                        os.fsync(out.fileno())
                    temp.replace(self.path)
                    sent += 1
                self.error = None
                self.summary = json.dumps(self.client.request(f"/api/v1/batches/{self.batch_id}/assistant")["guidance"], ensure_ascii=False)
                return sent
        except Exception as exc:
            self.error = type(exc).__name__
            print(f"Sin sincronizar ({self.error}). Los registros pendientes siguen en {self.path}. Usá sync para reintentar.")
            return 0

    def close(self):
        self.worker.shutdown(wait=True)
