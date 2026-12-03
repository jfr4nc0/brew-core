#!/usr/bin/env python3
"""Account-connected brewing assistant. Account/list/plan/watch need only Python 3.11+."""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

from cloud import AccountClient, CloudSession, identifier


def select(client, args):
    if args.batch:
        batch_id = identifier(args.batch)
        state = client.request(f"/api/v1/batches/{batch_id}/assistant")
        return state["timeline"], batch_id, state["guidance"]["status"]
    recipe_id = identifier(args.recipe)
    return client.request(f"/api/v1/recipes/{recipe_id}/timeline"), None, None


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("recipes", help="List account recipes")
    commands.add_parser("batches", help="List account batches")
    for name in ("plan", "start"):
        p = commands.add_parser(name)
        choice = p.add_mutually_exclusive_group(required=True)
        choice.add_argument("--recipe")
        choice.add_argument("--batch")
        p.add_argument("--output", type=Path)
        if name == "start":
            p.add_argument("--sync", action="store_true", help="Record explicit confirmations in the selected batch")
            p.add_argument("--accept-plan", action="store_true", help="Accept the displayed plan before starting; phase gates still require confirmation")
    w = commands.add_parser("watch", help="Poll batch guidance; process must stay running for alerts")
    w.add_argument("--batch", required=True)
    w.add_argument("--interval", type=float, default=3600)
    w.add_argument("--once", action="store_true")
    w.add_argument("--discord", action="store_true", help="Explicitly send reminders to the configured Discord owner")
    s = commands.add_parser("sync", help="Retry locally pending confirmed records")
    s.add_argument("--batch", required=True)
    args, timer_args = parser.parse_known_args(argv)
    if timer_args and args.command != "start":
        parser.error("Unknown arguments: " + " ".join(timer_args))
    client = AccountClient()
    if args.command in ("recipes", "batches"):
        print(json.dumps(client.request("/api/v1/" + args.command), ensure_ascii=False, indent=2))
        return
    if args.command == "sync":
        session = CloudSession(client, args.batch)
        session.flush()
        session.close()
        if session.error:
            raise RuntimeError("Pending records remain unsynchronized")
        return
    if args.command == "watch":
        if args.interval < 60:
            parser.error("--interval must be at least 60 seconds")
        dc = None
        if args.discord:
            from coccion import Discord, load_env
            load_env()
            token, owner = os.environ.get("DISCORD_BOT_TOKEN"), os.environ.get("DISCORD_OWNER_ID")
            if not token or not owner:
                raise ValueError("Discord reminders require DISCORD_BOT_TOKEN and DISCORD_OWNER_ID")
            dc = Discord(token, owner)
            dc.open()
        while True:
            try:
                state = client.request(f"/api/v1/batches/{identifier(args.batch)}/assistant")
                guidance = state["guidance"]
                text = json.dumps(guidance, ensure_ascii=False, indent=2)
                print(text, flush=True)
                if dc:
                    dry = guidance["dryHop"]
                    pending = "; ".join(f'{h["remainingG"]} g {h["name"]}' for h in dry["remaining"] if h['remainingG'] > 0)
                    message = f'Seguimiento del lote ({guidance["status"]}). '
                    message += f'Dry hop pendiente: {pending}. ' if dry["pending"] else 'Revisá las adiciones y mediciones del lote. '
                    message += 'Medí densidad por fermentador; no envasar por calendario. '
                    message += 'Lecturas: ' + json.dumps(guidance["gravity"], ensure_ascii=False)
                    dc.send(message)
                if args.once:
                    return
            except RuntimeError as exc:
                if args.once:
                    raise
                print(str(exc), file=sys.stderr, flush=True)
            time.sleep(args.interval)
    timeline, batch_id, batch_status = select(client, args)
    if args.command == "plan":
        rendered = json.dumps(timeline, ensure_ascii=False, indent=2)
        if args.output:
            args.output.write_text(rendered)
            print(f"Plan guardado en {args.output}")
        else:
            print(rendered)
        return
    if batch_status not in (None, "planned", "brewing") and "--desde" not in timer_args:
        parser.error("This batch is already past brew day. Use watch for fermentation, or --desde PHASE_ID to explicitly resume a specific operation.")
    print(timeline["title"])
    for warning in timeline.get("warnings", []):
        print("REVISAR:", warning)
    for phase in timeline["phases"]:
        print(f'{phase["id"]}: {phase["durationMin"]} min — {phase["start"]}')
    for instruction in timeline.get("aftercare", {}).get("instructions", []):
        print(instruction)
    if not args.accept_plan and input("¿Revisaste y aceptás este plan? Escribí SI: ").strip().upper() not in ("SI", "SÍ"):
        print("Plan sin iniciar.")
        return
    if args.sync and not batch_id:
        parser.error("--sync requires --batch; create/select a batch in SolarPunk first")
    root = Path(os.environ.get("SOLARPUNK_STATE_DIR", str(Path.home() / ".local/share/solarpunk-coccion")))
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    plan_path = root / "current-timeline.json"
    fd = os.open(plan_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as out:
        json.dump(timeline, out, ensure_ascii=False)
    if args.sync:
        timer_args += ["--batch", batch_id, "--sync"]
    # uv installs the timer's optional voice dependencies from its inline metadata.
    subprocess.run(["uv", "run", "--script", str(Path(__file__).with_name("coccion.py")), str(plan_path), *timer_args], check=True)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, OSError, subprocess.CalledProcessError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        raise SystemExit(1) from None
