# SolarPunk brewing assistant

The public library prepares plans; this optional client runs the timer, voice assistant and account connection. Personal recipes, batch history, credentials and Discord messages are **not** published in this repository.

## Requirements

- Python 3.11+ for account commands and offline timer tests.
- [uv](https://docs.astral.sh/uv/) for the timer's optional dependencies (inline PEP 723 metadata).
- Voice output: `ffplay` (FFmpeg) or `spd-say`. Neural speech uses the external edge-tts service; the muted mode makes no speech requests.
- Microphone: Linux/PulseAudio `parec`, faster-whisper and WebRTC VAD. Recognition runs locally; Whisper may download its model on first use.
- Spoken questions: authenticated `claude` CLI (default model alias `haiku`). It uses the normal Claude CLI profile, or the `CLAUDE_CONFIG_DIR` you explicitly set. Only recipe, current timer state and recent conversation are sent to it; tool use is disabled. `--sin-jarvis` disables questions; the timer works without Claude.
- Discord is optional: your own bot token and owner ID. The assistant only sends messages to that configured owner's DM. No messages are sent by listing recipes or generating a plan.

## Install from the public main branch

```sh
git clone https://github.com/jfr4nc0/brew-core.git
cd brew-core
npm ci
npm run build
```

Account commands do not need Node or installed voice dependencies:

```sh
# Bash: read without displaying the token or placing it in shell history.
read -rs -p 'SolarPunk personal token: ' SOLARPUNK_TOKEN
export SOLARPUNK_TOKEN
python3 assistant/solarpunk.py recipes
python3 assistant/solarpunk.py batches
python3 assistant/solarpunk.py plan --recipe RECIPE_UUID --output timeline.json
```

Use a token created in https://www.solarpunkbrewing.com/brew/tools/cuenta. The client defaults to that site's canonical HTTPS origin; `SOLARPUNK_URL` may select another deployment. Tokens are read from the environment, never from command arguments or recipe JSON, and never logged. Cross-origin redirects are rejected. Account plans are also downloadable in **Mis recetas → Plan para el asistente**.

Once installed as an npm package, `brew-assistant` exposes the same account commands. It also generates a plan entirely offline in Node:

```sh
node bin/brew-assistant.mjs timeline --file recipe.json --output timeline.json
```

`recipe.json` is either `{ name, batchL, boilMin, fermentables, hops, mashProfile }` or an account recipe `{ name, data }`. `buildBrewTimeline` is also exported by the TypeScript library. Grain and extract beers are supported. Set `processKind: "mead"` or `"kombucha"` explicitly for their base preparation/inoculation flow; nutrients, acidity and product release require a process-specific plan. Unknown water volumes, readings and pitch temperatures are never filled in as facts. Missing mash schedules produce a **clearly labelled proposal** that must be reviewed before starting. `mashProfile` accepts timed rests, and `mashSteps` accepts `{ tempC, durationMin }`.

Whirlpool additions at the same time/temperature share one rest. Boil additions use **minutes remaining**; `additionBoilMinuteElapsed` on sugar/extract uses elapsed minutes. Dry-hop `contactDays` is explicit: a BeerXML `timeMin` is never silently read as days. The generated plan and aftercare are always planned instructions, not completed actions.

## Run a brew day

```sh
# Read-only account access; confirmations remain in local logs.
python3 assistant/solarpunk.py start --recipe RECIPE_UUID --sin-discord --sin-microfono

# Link to an existing batch, and explicitly synchronize user-confirmed work.
python3 assistant/solarpunk.py start --batch BATCH_UUID --sync --sin-discord --sin-microfono

# Or run an already reviewed JSON plan without account access.
uv run --script assistant/coccion.py timeline.json --sin-discord --sin-microfono
```

Use `watch` for a batch already fermenting. `start` rejects a finished brew day unless you explicitly resume an operation with `--desde PHASE_ID`. Create the batch in SolarPunk first and select it with `--batch`; it must belong to the authenticated account and reference a recipe. The plan is displayed for acceptance before the timer starts. Temperature-dependent stages still wait for `listo`. `--accept-plan` skips only the initial interactive review, not the stage confirmations.

Commands, typed in the terminal or sent to the configured Discord bot:

```text
listo
estado
pausa
seguir
repetir
nota The actual measured volume was 8 L in fermenter A
medicion sg=1.012 tempC=20 ph=4.3 fermentador=A
dryhop Citra 15 A
dryhop Cascade 12.5 A
salir
```

`medicion` records only the supplied readings; `sg` must be specific gravity, not raw post-fermentation Brix. Use separate `fermentador` labels for each vessel. `dryhop` records a **completed addition explicitly reported by the user**: name, grams and vessel. An acknowledgement confirms a step but does not invent a quantitative measurement or turn a planned dry hop into a completed addition. Announcements, timer expiry and model answers never become measurements.

For voice commands, say “Jarvis” followed by the command or question. The assistant receives the recipe and current timer state; when connected, it also receives the last synchronized batch guidance. Account write credentials are not included in the model prompt, and model responses cannot execute account operations.

Timer options include `--desde PHASE_ID`, `--voz es-AR-TomasNeural`, `--mudo`, `--sin-microfono`, `--sin-discord` and `--sin-jarvis`. `--speed 60` accelerates an offline rehearsal; synchronization is rejected unless speed is exactly 1 and the test flag is off.

## Fermentation and dry-hop reminders

```sh
python3 assistant/solarpunk.py watch --batch BATCH_UUID --once
python3 assistant/solarpunk.py watch --batch BATCH_UUID --interval 3600
# Explicitly enable phone reminders:
python3 assistant/solarpunk.py watch --batch BATCH_UUID --interval 86400 --discord
```

The watcher must stay running (terminal, tmux or a supervised process). It polls the account and emits reminders at the selected interval. Closing it stops reminders: the website and MCP do not secretly schedule a background service. Calendar age and airlock activity are not evidence of terminal gravity. The guidance tracks confirmed dry-hop grams against the plan, keeps unconfirmed additions pending, separates gravity series by fermenter, and checks recent readings after the latest dry hop. It never authorizes packaging. Check each fermenter, product stability and the real priming volume before packaging.

Discord configuration is read from the environment or `~/.config/solarpunk-discord.env`:

```text
DISCORD_BOT_TOKEN=<your-own-bot-token>
DISCORD_OWNER_ID=<your-own-user-id>
```

Protect configuration files with permissions 600. Keep personal tokens and bot credentials out of git.

## Connection failures

With `--sync`, confirmed events go to a local per-batch outbox before the network request. Failed requests keep their records; retry explicitly:

```sh
python3 assistant/solarpunk.py sync --batch BATCH_UUID
```

The server deduplicates `clientEventId` within a batch (SolarPunk migration 010). The client also checks recent events before retrying a lost response. Model answers and announcements are excluded. Logs and outboxes default to `~/.local/share/solarpunk-coccion`; `SOLARPUNK_STATE_DIR` overrides the cloud outbox/plan directory. The client does not change the batch status automatically.

## REST / MCP

- `GET /api/v1/recipes/:id/timeline` → reviewed recipe plan.
- `GET /api/v1/batches/:id/assistant` → plan + guidance from actual events.
- MCP `recipe_timeline({ id })` and `batch_assistant({ id })` are read-only and account-scoped.
- Existing event APIs record explicit measurements, notes and completed additions.

These account endpoints require the SolarPunk web application; the standalone core and offline JSON timer work independently.

## Tests

```sh
npm test
npm run test:assistant
```

Python checks use only the standard library and fake account responses: they do not contact production, microphones, speech services or Discord.
