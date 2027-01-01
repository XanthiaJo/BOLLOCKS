# Context & recall architecture

An orientation map of how a message becomes a reply, and how the model
reaches back for information that wasn't in the prompt. Detail lives in
the linked docs — this shows how the pieces fit, not how each works.

## The two stores

Everything the model can know about the chat lives in two places:

- **`messages`** — the transcript. `send_date` + `sys`/`stype` flags +
  `for_users_id_fk` targeting. The `history` tool reads it; the prompt's
  chat-history section is a slice of it.
- **`memories`** (+ `room_memories`, `memory_cards`, `memory_triggers`,
  `room_arcs`) — the extracted store, written by background passes.
  Injection and `memory_search` read it.

Recent prompt history is *not* long-term memory: the transcript slice
scrolls away as new messages land; a memory only exists if a background
pass wrote one — or a human created it by hand.

## Building a reply

```mermaid
sequenceDiagram
    autonumber
    participant In as message / tool-result
    participant Srv as chat route
    participant Gen as generateReply
    participant LLM as chat/completions
    participant Tool as runTool

    In->>Srv: lands
    Srv->>Srv: trigger gate (should a card reply?)
    Srv->>Gen: generateReply(roomId, card)
    Gen->>Gen: assemble system prompt in PROMPT_BLOCKS order<br/>(stable → volatile, for prefix caching)
    Note over Gen: card sheet · roster · canon [always] · world [key hits]<br/>memories [fired] · arcs [open+past] · scene [snapshot]<br/>tool_use [bound] · instructions
    Gen->>Gen: history marker → newest 30 transcript rows<br/>+ include_time block (optional)
    Gen->>LLM: POST system prompt + history
    LLM-->>Gen: reply text or tool call
    alt tool call in reply
        Gen->>Tool: runTool(name, args)
        Tool-->>Srv: result lands as a sys line
        Gen->>LLM: re-ask with tool result
        LLM-->>Gen: reply
    end
    Gen->>Srv: posted message
```

Every block is optional — an empty one drops out. A prompt_profile's
`prompt_order` can reorder. Sources and their trigger conditions:

| Block | Source | When it appears |
|---|---|---|
| `main`, `description`, `personality`, `scenario`, `examples` | card fields | when the card field is filled |
| `roster` | other room member cards | when the room has other members |
| `canon` | memories with **no** trigger words (`type != 'state'`, live) | always-on background truth, `mem_canon_budget`-capped |
| `world` | lorebook entries in books linked to the room | constant entries always; keyed entries when a key word appears in history/card text |
| `memories` | live, unfolded memories **with** triggers | when a trigger word hits the recent scan window — "What happened here" (shared) + "Things \<card\> remembers" (card-scoped) |
| `arcs` | `room_arcs` | open threads always (headline + beats timeline); closed arcs when a title word resurfaces in chat or a folded memory's trigger fires |
| `scene` | `type='state'` memory rows | the scene snapshot when present, stamped with its age |
| `tool_use` | connection's bound tools ∩ registry + custom tools | policy + bound tool names; schemas served on demand |
| `instructions` | built-in steering + card's `post_history_instructions` appended | always (card part when filled) |
| history slice | `messages` | newest 30; `for_users` lines and (when `history` is bound) stale tool echoes excluded |
| `time` | `include_time` profile flag | clock block below history |

Detailed block reference: `docs/prompts.md`. Memory kinds/trigger
rules/visibility: `docs/memories.md`. Call plumbing + failure logging:
`docs/backend.md` (`generate.js`, `lib/llm.js`).

## Retrieving what wasn't injected

Injection is push: the prompt gets what the assembly rules selected.
Retrieval is pull: the model calls a bound tool and the result posts
as a `sys` line in the room (visible to humans too — so everyone sees
what was asked).

```mermaid
flowchart TB
    model["model"] -- "use_tool" --> dispatch["runTool"]
    dispatch --> hist["history"] & ms["memory_search"] & ws["web_search<br/>web_fetch"] & gh["github"] & gt["get_time"] & ct["custom tools"]
    hist --> msg[("messages<br/>conversation log")]
    ms --> mem[("memories + arcs<br/>memory store")]
    ws & gh & ct --> world["outside world"]
```

- **`history`** — pages/searches the transcript itself:
  `days`/`since`/`until` (date windows on `send_date`), `before`/`after`
  (message-id paging), `search` (text), `count` (N limiter, off
  by default — anchored at the range's bound: oldest-N paging forward
  from `days`/`since`/`after`, newest-N back from `before`/`until`).
  Output is `#id`-tagged so results can be paged again.
- **`memory_search`** — the replying card's accessible set (room-shared
  + its own card-scoped rows + folded arc beats, retired/superseded
  marked). Whole-word scoring on content + triggers + arc title; same
  `days`/`since`/`until` windows bound `created`; a bare window works
  with no query. Each hit carries `chat #N` — the message it was stored
  after — a `history` breadcrumb back to the source transcript.
- Scope rules ride inside the tools: `memory_search` never returns
  another card's private rows; `history` never returns another user's
  targeted (`for_users`) lines.
- Tool *discovery* is separate from tool *use*: `use_tool` with no name
  returns the enabled catalog + schemas, then the model picks — the
  `tool_use` prompt block carries just the policy + the bound names. A
  connection flagged for **direct** call style
  (the `api_profiles.tool_direct` flag, Tools → call style settings) skips the
  envelope entirely: the real defs ride the request's `tools` field and
  the model calls them by name in one hop — names + parameter schemas
  only, the function-level description prose is stripped (`describe:true`
  still serves it on demand).

## Updating the store — the background loop

Extraction, injection, and retrieval are three separate paths. This is
the write side — it runs off message cadence, not reply demand:

```mermaid
flowchart LR
    msg[("messages")] --> ex["extraction pass<br/>every N eligible msgs / context %<br/>pure-ADD · [arc] tags · insert dedupe"]
    msg --> st["scene-state pass<br/>every K msgs · stale >30min re-pass<br/>(pre-reply + on room open) · state_key diff"]
    mem[("memories +<br/>room_arcs")] --> sw["LLM sweep + state audit<br/>dedupe · thread proposals · fix/retract"]
    msg --> arc["arc close/drop → consolidateArc<br/>span summary + retitle + word-gated fold"]
    ex --> mem
    st --> mem
    sw --> mem
    arc --> mem
    mem -. "canon · fired triggers ·<br/>arc headlines · scene" .-> inj["reply-time<br/>prompt injection"]
    msg -. "newest 30" .-> inj
```

Resulting shapes:

- A **live memory** injects via triggers or canon, or is found via
  `memory_search`.
- A **folded memory** rides its arc — it stops injecting standalone and
  surfaces through the arc headline (open: always; closed: when a folded
  trigger fires) — arcs organise memories; they aren't memories.
- A **superseded/retired** memory never injects but stays searchable
  (marked), so an old version can't silently pass for current truth.
- **`mem` activity lines** post pass outcomes into the room when the
  profile's activity toggle is on — extraction/state/sweep/audit/arc
  notes, each at the pass's own `mem_act_*` level (off → detail; state
  also offers a `diffs` level listing only changed keys).

Other recurring writes: `user_tldr` catch-up recaps post targeted
`Catch-up for <handle>` lines on room open; `chatsweep` posts
spontaneous replies after silence (generation, not memory).

## Boundaries that hold everywhere

- `for_users_id_fk` lines (catch-ups, targeted notices) are invisible to
  other members' views, streams, unread counts, and generation history.
- Card-scoped memories reach only that card's prompts and that card's
  `memory_search` results — never the shared haystack.
- The LLM never sees credentials: all model calls are server-side;
  tool bindings are per-connection via `tools/conns`.
- A tool result is a `sys` line — humans can hide a `stype` per device,
  and `history`-bound connections drop stale echoes from prompt
  history (re-fetchable via the tool).

## Where the detail lives

| Topic | Doc |
|---|---|
| Memory kinds, triggers, dedupe, arcs, state | `docs/memories.md` |
| Prompt blocks, profiles, overrides | `docs/prompts.md` |
| Routes, schema, generation plumbing | `docs/backend.md` + `docs/database.md` |
| Behavior tuning notes (chat / memory) | `docs/iteration-chat.md` / `docs/iteration-memory.md` |
