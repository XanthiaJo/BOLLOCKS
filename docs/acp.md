# ACP agent members

A card with an **Agent command** set is a live agent, not an LLM
character — the server spawns the command as a subprocess and speaks the
[Agent Client Protocol](https://agentclientprotocol.com/) (JSON-RPC over
stdio) to it. `devin acp`, `gemini --acp`, `codex acp`,
`ssh user@host devin acp` — anything that implements ACP works, on the
same host or over SSH.

## Setup

Characters page → edit (or create) a card → **Agent** section:

- **Agent command** — the spawn line, run through `sh -c` on the BOLLOCKS
  host. `devin acp` for a Devin CLI installed next to the server;
  `ssh user@tablet devin acp` to drive an agent on another machine
  reachable over LAN/tailnet.
- **Working directory** — the agent's workspace, on the agent's host. Its
  `fs/*` file access is confined to it and its terminals spawn there.
  For a remote command (`nc`/`ssh`) this dir only has to exist where the
  agent runs — the local spawn ignores it when it doesn't exist here.
  Empty = the server's own cwd.
- **Permissions** — `auto` (approves everything without asking) is the
  only selectable option right now. `ask` (each `session/request_permission`
  posts a sys line answered with `/allow` or `/deny`; unanswered for 5
  minutes = denied) is disabled in the editor — a hung `session/prompt`
  wedges the session's serialised queue permanently (#481).

Seat the card in a room like any other member. `ai_trigger: named` +
mentioning its name is the usual trigger; `all` and `roundrobin` work
too, and so does the NPC ▸ generate button.

## What lands in the room

- The reply → a normal AI message under the card's name.
- Tool calls → `Name → <verb> → <title>` sys lines (verb from the call's
  kind: run/read/edit/…), updated in place with the outcome. They're
  stype `tool`, so the per-device sys toggles cover them.
- Plans → a `Name → plan → …` line; thinking → one `Name → thought → …`
  line per turn.
- Permission prompts → `Name → permission → <title> — reply /allow or
  /deny`, updated in place with the answer.

`/stop` sends `session/cancel` to the room's agents.

## How it works

One ACP session per (room, card), kept alive in `src/lib/acp.js` — the
agent holds its own context; BOLLOCKS sends only the messages the session
hasn't seen yet, as the room's `Name: text` transcript format, with a
one-time orientation preamble on the first turn. Turns are serialized per
session — a say mid-task queues as the next prompt.

The server is the ACP *client*: it answers the agent's
`fs/read_text_file`/`fs/write_text_file` (confined to the working
directory) and `terminal/*` calls itself, so the agent acts on whatever
host BOLLOCKS runs on — a laptop, a VPS, the Android server app, or
Termux on a tablet.

## Limits

- **No regen rewind** — the room can't truncate the agent's own context;
  a swipe/regen re-asks ("answer again differently") instead of replaying
  history.
- **Sessions are in-memory** — a server restart ends them; the agent
  starts a fresh session on the next prompt (`session/load` isn't used).
- **No streaming text yet** — reply chunks accumulate into the final
  message; live progress shows through the tool-call and plan sys lines.
