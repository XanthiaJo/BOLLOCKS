# ACP agent members

A card with an **Agent command** set is a live agent, not an LLM
character — the server spawns the command as a subprocess and speaks the
[Agent Client Protocol](https://agentclientprotocol.com/) (JSON-RPC over
stdio) to it. `devin acp`, `gemini --acp`, `codex acp`,
`ssh user@host devin acp` — anything that implements ACP works, on the
same host or over SSH.

## Setup

Agents page → **+ New agent** (or pick an existing agent). The page is the
whole surface for `acp_command` cards — name, description, personality,
spawn fields and permission mode. Session liveness is self-healing: a dead
or wedged transport is killed and respawned on the next trigger.

- **Agent command** — the spawn line, run through `sh -c` on the BOLLOCKS
  host. `devin acp` for a Devin CLI installed next to the server;
  `ssh user@tablet devin acp` to drive an agent on another machine
  reachable over LAN/tailnet.
- **Working directory** — the agent's workspace, on the agent's host. Its
  `fs/*` file access is confined to it and its terminals spawn there.
  For a remote command (`nc`/`ssh`) this dir only has to exist where the
  agent runs — the local spawn ignores it when it doesn't exist here.
  Empty = the server's own cwd.
- **Permissions** — `auto` approves everything without asking. `ask`
  posts each `session/request_permission` as a sys line answered with
  `/allow` or `/deny`; unanswered for 5 minutes = denied. Both are
  selectable on the Agents page.
- **System prompt / Post-history note** — steering that wraps *every*
  room turn, not just session start: the system prompt goes ahead of
  the new lines, the post-history note after them. Both optional.

Seat the card in a room like any other member — but an agent room is
**strictly 1:1** (#500). There is no "ACP room" flag to set: a room
*is* an agent room because it has an `acp_command` member, and
`POST /api/members` enforces it — seating a second non-persona card
into an agent room is refused, and so is seating an agent into a room
that already has a non-persona AI (personas unaffected). `ai_trigger:
named` + mentioning its name is the usual trigger; `all` and
`roundrobin` work too, and so does the NPC ▸ generate button. A room
whose non-persona members are **all** agents drops its auto-bound
default memory profile (agents never read its output — #500) and
re-binds it when the last agent leaves; deliberately binding a
different profile to an agent room keeps it. The room Options tab
dims the prompt-only controls (world, smart memory, chat profile,
max prompt tokens) while an agent is seated, and the Log tab
(prompt use/log, last saved memory) disables — none of them feed the
agent, which builds no prompt; the members list marks agent rows
with an `acp` flag so the client can render them as such (agent tag
+ Agents-page link, no talkativeness slider). The spontaneous chat
sweep never fires an agent either — an idle roll would be an
unprompted work session for a guest process (#500); it only ever
speaks when spoken to.

## What lands in the room

- The reply → a normal AI message under the card's name. Text the agent
  emits *between* tool calls posts in order as it arrives — a turn that
  talks, works, then talks again lands as separate in-order messages,
  not one lump at the end.
- Tool calls → `Name → <verb> → <title>` sys lines (verb from the call's
  kind: run/read/edit/…; the title carries the actual command line or
  file paths — `ls src/`, `— /work/app.js, /work/util.js`), updated in
  place with the outcome. They're stype `tool`, so the per-device sys
  toggles cover them.
- Plans → a `Name → plan → …` line; thinking → `Name → thought → …`
  lines, one per segment — flushed whenever a tool call interrupts, so
  thoughts land in the order they were written.
- Permission prompts → `Name → permission → <title> — reply /allow or
  /deny`, updated in place with the answer. Concurrent prompts queue —
  `/allow`/`/deny` answer the oldest waiting one first.

`/stop` sends `session/cancel` to the room's agents — the typing indicator carries a **Stop** button while an agent's turn is live, and an agent's typing entry doesn't auto-expire (the button is the escape for a hung turn).

## How it works

One ACP session per (room, card), kept alive in `src/lib/acp.js` — the
agent holds its own context (a remote agent — `nc`/`ssh` — keeps the
room's whole history, so a fresh bollocks-side session seeds to just
before the newest line rather than replaying scrollback); each turn
sends the newest-30 undelivered lines, chronological, as the room's
`Name: text` transcript format. Every turn
is framed, not just the first: the debut carries the full orientation
preamble (room name, who the agent is, the line format), later turns open
with `[New room messages — reply as <name>, a member of this chat.]` so a
bare transcript line after task work still reads as conversation. The
card's `system_prompt` wraps ahead of the lines and its
`post_history_instructions` after them, on every turn. Turns are
serialized per session — a say mid-task queues as the next prompt
(the room's `genBusy` doesn't swallow it: says during a generation fold
into a retrigger that re-evaluates when the chain drains).

The server is the ACP *client*. For a **local** card (`acp_cwd` exists
here) it answers the agent's `fs/read_text_file`/`fs/write_text_file`
(confined to the working directory) and `terminal/*` calls itself, so
the agent acts on the host BOLLOCKS runs on — a laptop, a VPS, the
Android server app, or Termux on a tablet. For a **remote** card
(`acp_cwd` doesn't exist locally — e.g. an `nc`/`ssh` command reaching
another machine) neither capability is advertised, so the agent falls
back to its own filesystem and shell tools: BOLLOCKS is then just the
text pipe and the agent's work all happens on its own host.

A wedged turn can't mute the card forever: `session/prompt` runs under a
two-stage watchdog (`BOLLOCKS_ACP_TURN_TIMEOUT_MS`, default 15 minutes).
Stage one posts `Name → turn timed out — cancelling the turn` and sends
`session/cancel` — a turn that's merely stuck on a lost wakeup can still
abort and keep its session (and context) alive. Only a turn that ignores
the cancel for the grace window (`BOLLOCKS_ACP_CANCEL_GRACE_MS`, default
15s) gets the subprocess killed and the session dropped, so the next
trigger spawns fresh. It's an absolute per-turn cap — streamed updates
don't reset it — so agents with legitimately long tasks may want the env
raised. A separate dead-transport case (an `nc`/`ssh` whose remote died
while stdin stays open leaves a zombie session behind) is checked lazily:
on each trigger an **idle** session gets a spec-legal `bollocks/probe`
request — any reply, even `-32601`, proves liveness; silence within
`BOLLOCKS_ACP_PROBE_MS` (default 5s) means the pipe is dead, so the
session is killed and respawned for that say. In-flight turns are never
probed (the watchdog owns them) so a long healthy turn can't be
probe-killed by a queued say.

## Limits

- **No regen rewind** — the room can't truncate the agent's own context;
  a swipe/regen re-asks ("answer again differently") instead of replaying
  history.
- **Sessions are in-memory** — a server restart (or the watchdog killing
  a wedged turn) ends them; the agent starts a fresh session on the next
  prompt (`session/load` isn't used). A respawned session re-sees the
  recent room lines but loses whatever context the agent held
  internally.
- **Streaming is segment-granular, not token-granular** — reply text
  still accumulates, but each run of text between tool calls posts as
  soon as the next tool call (or the turn end) arrives. Live progress
  between those beats shows through the tool-call and plan sys lines.
