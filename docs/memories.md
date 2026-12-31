# Memories — Design & Flow

This document describes how the memories system in BOLLOCKS works, who can do
what, and the intended refinements. It accompanies the code in `src/db.js`,
`src/server.js`, `src/generate.js` (injection), `src/memwriter.js` (extraction),
`public/memories.html`, and `public/app.js`.

## Concepts

There are two kinds of memory, distinguished by `origin`:

| Kind | `origin` | Created by | Scope | Lifetime |
|---|---|---|---|---|
| **Permanent** | `user` | User (always user-driven) | Room-shared or character (card) | Until user deletes it |
| **Smart** | `smart` | AI extraction | *Room only* (shared) | Capped (`mem_max`) / dormant — auto-*retired*, never deleted |

### Permanent memories (user-driven)

- Created explicitly by a user through the Memories UI or API.
- `type` defaults to `fact`; user can set `fact` / `event` / `relationship` / `preference`.
- Trigger keywords live as `memory_triggers` rows (one per word, lowercase); no rows = always inject, otherwise keyword-gated. The API speaks comma-separated strings at the boundary.
- Matching is whole-word (`wordHit` in `generate.js`): `"king"` fires on `"kings"`/`"king's"` but not inside `"looking"`. No substring matching.
- **Memory triggers scan message content only** — speaker-name prefixes and the replying card's fields are excluded, so a name fires only when actually said in chat (world-entry keys keep the wider haystack: history + card fields). A triggered memory needs ≥ `min(2, trigger count)` distinct keyword hits: a lone ambient word can't resurrect it, a single-keyword memory still fires on one hit.
- **Recency grace (`mem_recent`, default 3):** the newest N triggered memories inject regardless of keyword hits — "what just happened" is always in reach. Each row ages out of the window as fresher memories land, then behaves like the rest (trigger-gated). 0 disables; `state` rows have their own always-on block and canon needs no grace.
- Under `mem_budget` pressure, the cap keeps the **highest-hit then newest** candidates (previously oldest-first, which let stale memories crowd out fresh ones).
- **Ownership / edit rights:**
  - A user may edit/delete *character memories* for cards they *own* (`cards.owner_users_id_fk === user`).
  - A user may edit/delete *room (shared) memories* for any room they are a *member of*.
  - Permanent memories are never auto-created, never auto-capped, never auto-deleted.
- Card-scoped permanent memories travel with that character *within the room(s)* they were created in (linked via `room_memories` + `memory_cards`).

### Smart memories (AI-extracted)

- Created automatically by `maybeSummarize()` after every `mem_every` messages, when the room follows a profile.
- **Per-pass ceiling** — a pass stores up to **one memory per two messages** in its excerpt (`ceil(excerpt / 2)`, so a full 30-message window caps at 15); valid bullets past it are cut, and arc lines don't count against it. The ceiling is appended to whatever extraction prompt the profile uses, so a custom one inherits it.
- **Profile link:** a room follows a smart-memory profile via `rooms.mem_profiles_id_fk` — *the link itself is the on/off switch* (the profile dropdown; the old `auto_mem` column has been dropped). Profiles stay user-owned presets (`mem_profiles.users_id_fk`); a room may only follow a profile owned by the room's owner, and only the room owner can change the link (`POST /api/room/memsettings`). No link → smart memories are *off* (no fallback to a default profile). Deleting a profile re-points only the owner's own rooms at another of their profiles.
- Extraction runs only through the room owner's configured extraction profile (`extraction_api_profiles_id_fk` on the memory profile). No fallback: if it is unset, missing, or belongs to someone other than the room owner, extraction is skipped.
- **Smart memories belong to the chat (room) only** - they are always stored as shared room memories (no `memory_cards` row).
  - Rationale: deciding whether an extracted fact belongs to a specific character vs. the chat as a whole is ambiguous and error-prone. Keep smart memories room-scoped; users can promote a fact to a character's permanent memory manually if desired.
- Capped to `mem_max` per room (oldest live `origin='smart'` rows *retire* — see Retirement below). Under cap pressure the room runs a *consolidation sweep first* (`dedupeRoom` — merges retold events into chains) so duplicates free slots before any real memory retires. Permanent memories are never subject to the cap.
- **Dormancy pruning:** with `mem_prune_messages > 0` on the profile (new profiles default to 50; existing profiles stay 0/off after upgrade), a triggered smart memory that hasn't reached a prompt within the last N room messages retires itself. Injection stamps `last_fired_messages_id_fk` + `last_fired_at` on every memory that actually makes the prompt (budget-capped rows that never make the cut are precisely what the sweep retires). A memory gets the full window from creation before it can be retired. Canon (no triggers) is exempt — always injected by design — as are `state` rows, folded arc rows, and permanent memories.
- Watermark (`mem_last_messages_id_fk`) advances only after a successful extraction.
- **Extraction-run provenance (`mem_runs`):** every pass records the exact message window it read plus a hash of those texts, and each stored memory carries `memories.mem_runs_id_fk`. When a message's displayed text changes (swipe variant, variant flip, edit), `reextractForMessage` rehashes every run window containing it: a **match** reactivates that run's memories verbatim (flip-back restores, no LLM call); a **mismatch** retracts every containing run (self-supersede tombstone + `retracted` bookkeeping flag, so lifecycle tombstones never revive) and re-reads the window against current texts. If the room can no longer extract (no profile/conn) the stale run stays live — stale coverage beats none; and an LLM failure mid-rewrite restores the last run rather than leaving a hole. A pass that notices canon moved mid-read hands straight to the rewrite path. Arcs and their baked beats/summaries are *not* re-done — a thread opened off a swiped-away variant stays until its normal lifecycle.

## Scoping model

```
memory (memories)  -- standalone entity; no room/card FKs
├── origin  'user' | 'smart'
├── room_memories (junction, many-to-many)  -- which chats this memory is available in
│   └── rooms_id_fk → room
└── memory_cards (junction, many-to-many)  -- which characters this memory belongs to
    └── cards_id_fk → card (character memory; absent => shared room memory)
```

- A memory is *shared room memory* iff it has no `memory_cards` row.
- A memory is *character memory* iff it has one or more `memory_cards` rows.
- A memory can span multiple rooms (cross-chat) and multiple cards.
- Smart memories are room-scoped (linked to one room) by design.

Injection at generation time (see `generateReply`):
1. Shared room memories (no `memory_cards` row, trigger-filtered, budget-capped).
2. This card's own memories (linked via `memory_cards`, trigger-filtered, budget-capped against remaining budget).
3. Budget = `mem_budget` on the room's followed `mem_profiles` row.

The `memory_search` tool (#271) is the pull counterpart: a bound model
(or `/tool memory_search [<card>]`) queries this same accessible set —
room-shared + the caller card's rows, folded arc beats included. Content
recall + ranking is FTS5 (`memories_fts`, a porter-stemmed shadow synced
by SQL triggers on `memories`): query terms are AND'd — every word must
hit — with an OR pass only when the strict query found nothing, and
`bm25()` weighs rare words heavy so a name used constantly can't flood
the tail. Trigger words and arc titles aren't in the index — rows
matching only there join as extras after the ranked hits. Retired and
superseded rows are searchable too, marked `(retired)`/`(superseded)` so
a stale version can't pass for current truth. `days`/`since`/`until`
bound `created` the same way `history` bounds `send_date` — a bare window
works without a query ("what do I remember from last week"). Results
default to the top 50 — `count` widens.

## Ownership & permissions

| Action | Permanent (manual) | Smart (auto) |
|---|---|---|
| Create | User (via UI/API) | System (extraction) |
| Read | Room members / card owners | Room members |
| Edit content/type/triggers | Card owner or room member | Room member |
| Delete | Card owner or room member | Room member (or auto-capped) |
| Move between scopes (card ↔ shared) | User (via move) | No |

**Room membership** is determined by `room_members` (junction) plus the room's existence. A user is considered a member of a room if they appear in `room_members` for that room, or are the room owner/creator.

## Flow chart

```mermaid
flowchart TD
    Start([User opens Memories page]) --> Auth{Authenticated?}
    Auth -- no --> Login[Login page]
    Auth -- yes --> LoadRooms[Load rooms user is member of]
    LoadRooms --> SelectRoom["Select room (self-heal stale id)"]
    SelectRoom --> Tabs{Tab}

    Tabs -->|Permanent| PermList["Show manual memories<br/>room-shared + card-scoped"]
    Tabs -->|Smart| SmartList["Show auto memories + room profile picker<br/>room-scoped only"]

    %% Permanent creation
    PermList --> AddMem{Add memory}
    AddMem --> Scope{Scope}
    Scope -->|Shared room| InsShared["INSERT memories (no memory_cards row)"]
    Scope -->|"Character card (owned)"| InsCard["INSERT memories + memory_cards row"]
    InsShared --> PermList
    InsCard --> PermList

    %% Permanent editing
    PermList --> Edit{Edit/delete?}
    Edit -->|Owner or room member| Update["UPDATE/DELETE memory"]
    Edit -->|Not owner/member| Deny["403 Forbidden"]
    Update --> PermList

    %% Smart extraction
    Chat([Chat message sent]) --> MaybeSum["MaybeSummarize room"]
    MaybeSum --> CheckAuto{follows a profile?}
    CheckAuto -- no --> Skip[Skip]
    CheckAuto -- yes --> CheckInterval{"messages since watermark >= mem_every?"}
    CheckInterval -- no --> Skip
    CheckInterval -- yes --> Extract["LLM extracts facts<br/>room owner's configured profile"]
    Extract --> StoreShared["INSERT as shared room memory + triggers<br/>[arc*] tags upsert room_arcs<br/>(outgoing summary → beats)"]
    StoreShared --> Cap["Cap + dormancy sweep<br/>retire (tombstone), never delete"]
    Cap --> ArcCap{"open arcs > mem_max_arcs?"}
    ArcCap -- yes --> ArcDrop["Oldest-touched → dropped<br/>close anchored at last activity"]
    ArcCap -- no --> Watermark
    ArcDrop --> Consolidate["consolidateArc: close summary +<br/>member-select folds in-window beats"]
    Consolidate --> Watermark
    Watermark[Advance watermark] --> SmartList

    %% Injection
    Gen([Generate reply for card]) --> Inject["Load shared + card memories<br/>trigger-filtered, budget-capped"]
    Inject --> Prompt["Inject into system prompt"]

    %% Move
    PermList --> Move{Move memory?}
    Move -->|User owns target scope| MoveMem["add/remove memory_cards row"]
    MoveMem --> PermList
```

## API contract (intended)

| Endpoint | Method | Auth | Notes |
|---|---|---|---|
| `/api/memories?card=&room=` | GET | user | List memories. `card=-1` all in room; `card=0` shared only; `card>0` that card. |
| `/api/memories` | POST | user + ownership | Create. `{cardId, room, content, type?, triggers?}`. `cardId=0`/null = shared. Requires card ownership or room membership. |
| `/api/memories/delete` | POST | user + ownership | `{id}`. Delete if owner/member. |
| `/api/memories/update` | POST | user + ownership | `{id, content?, type?, triggers?}`. |
| `/api/memories/move` | POST | user + ownership | `{id, cardId}`. Move between card and shared. |
| `/api/room/memsettings` | POST | room owner only | `{room, memProfile}`. Point the room at one of the owner's own `mem_profiles` (0 clears). Also accepts `{activity, actExtract, actState, actSweep, actAudit, actArc}` — the System tab's per-pass selects (right of the mem_* toggles), which write the followed profile's `mem_activity`/`mem_act_*` fields (validated per pass). |
| `/api/lastmem?room=` | GET | user | Latest `origin='smart'` memory in room. |

## Known issues

Tracked on GitHub rather than in this doc — see the
[issue list](https://github.com/XanthiaJo/BOLLOCKS/issues). The historical
list that used to live here was stale on review: the `world_books_id_pk`
fallback ([#149](https://github.com/XanthiaJo/BOLLOCKS/issues/149))
is still open; the auth gaps, trigger filter, `set_profile`,
`type`/`triggers` acceptance, and `updated`/`owner` audit columns
([#150](https://github.com/XanthiaJo/BOLLOCKS/issues/150)) were all fixed since.

## Open design questions

- Should permanent card memories be visible across rooms if the same card is in multiple rooms? Currently scoped per room. Leaning: keep per-room (matches smart memories; avoids cross-room leakage).
- Should smart memories ever be attributed to a character? Decided no — room-scoped only, to avoid ambiguity. Users can promote manually.
- "Global character memory" (ST-style) — deferred, tracked as [#144](https://github.com/XanthiaJo/BOLLOCKS/issues/144).

## Canon & arcs

The `.ph` sections on the Memory profiles settings page sketch a richer
memory system. Two of them — *canon* and *arcs* — are implemented
end-to-end. UI structure: the Memories page has *Manual* (permanent) and
*Smart* (extracted) tabs, and story threads live on their own *Stories*
page with the same Manual/Smart split (by who opened them). Designed for
minimal API cost.

Terms: **canon** = always-true facts ("never contradict this") — defined
mechanically as a memory with *no trigger keywords*, not a flag; **arcs** =
open story threads with a lifecycle ("this is unfolding — advance it").
Canon is static; arcs open, progress, close.

**Scene state** = `type='state'` smart memories holding a "what is true
right now" snapshot — locations, held objects, ongoing conditions. A
dedicated memory-writer pass (`mem_state` on the profile, every
`mem_state_every` extraction runs, paced by `rooms.mem_extract_count`)
emits the scene as a *keyed JSON set* — one `subject → state` entry per
thing worth tracking (`{"Wren":"in the kitchen","blue tin":"on the
counter"}`) — and the script owns the diff against the *live* rows
(`superseded_by IS NULL`, keyed by `memories.state_key`): a subject's new
value stores a fresh row and points the old row's `superseded_by` at it,
subjects absent from the set are retracted as tombstones
(`superseded_by = self` — retired with no successor), unchanged entries
keep their rows. Contradictory states can't stack — the live set is
always exactly one row per subject, and the superseded chain is the
subject's history (browsable per entry in the State accordion). The model
sees the current set so it carries unchanged keys forward. State rows
carry no triggers, never fold into arcs, are excluded from the canon query
and the global `mem_max` cap, and inject as their own `Scene:` prompt
block (capped by `mem_state_budget`).

**Occupant claims are inverted, never stored on the container.** A row
like `duvet — covering Ellie, Buddy` is occupants' locations keyed
backwards — if a member left, only a full-value rewrite could fix it,
which the model won't reliably do. So when a non-member key's value names
room members with containment phrasing (`covering`/`has`/`seats`/…), the
writer re-keys the fact per member (`Ellie — under the duvet`) and drops
the container row; a departure then supersedes the member's own key like
any other location change. The model's own entry for a member wins over
the inversion, and a value naming no member ("fire: burned low") stays a
plain container row.

Outside the cadence, `refreshStaleState` re-runs the pass when the
snapshot is >30min stale — before every reply (`generate.js`) and on
`GET /api/room` (`rooms.js`), so post-silence replies don't read last
night's scene and a room left mid-action doesn't stay frozen for the
reader either. A view with no new chat only earns the pass once the
silence itself is ≥45min. When the silence is long (≥45min between the
newest message and the one before it, or up to the view), the pass gets
a time-lapse note (`MEM_STATE_LAPSE`):
the elapsed gap and an instruction to advance subjects to where they
plausibly settled — characters may have moved, finished activities, or
turned in. Characters "moving themselves" during quiet hours is therefore
canonical state, not improvisation: every member reads the same drifted
snapshot, so answers to "where are you?" stay consistent.

**Supersede** = `memories.superseded_by_memories_id_fk` marks a smart
memory retired by a newer one. Extraction is **pure-ADD** — the pass
that reads fresh text never retires anything; it sees the room's current
smart memories as context only (so it doesn't re-write what is already
known), and every retirement decision lives in the compare stage. A
bullet whose text is already live in the room (normalized identical,
any type) is skipped at insert and logged in the `mem` ops row — the
check runs before the retelling sweep below, which only compares
`event` rows.
Retellings are caught there: each new smart `event` is compared against
the room's live events by IDF-weighted trigger overlap (`memdedupe.js`,
shared rare words count, ubiquitous room vocabulary doesn't) and scores
above `DEDUPE_MIN` chain the same way — `POST /api/memories/dedupe`
re-runs that sweep pairwise for cleanup. Retellings the scorer can't see
(fully paraphrased triggers) fall to the optional *LLM sweep*
(`mem_sweep`/`mem_sweep_every` on the memory profile —
[#141](https://github.com/XanthiaJo/BOLLOCKS/issues/141)): every N
extraction runs the model reviews the live list and emits
multi-`[supersede N]` merge lines. With arc tracking on (`mem_max_arcs
> 0`) the same pass also scans for *retrospective threads* — event
clusters that form one situation, including stories that opened and
closed inside a single extraction window (which forward extraction can
never tag). The model names one with its cited member rows:
`[arc-open N, M] Title — pending` opens a smart arc, while
`[arc-done N, M] Title — settled` lands a resolved chapter with the
cited members folded under it ([#157](https://github.com/XanthiaJo/BOLLOCKS/issues/157)).
A done line naming an *already-open* thread resolves it in place (exact
title match only — no variant matching) and folds its cited beats; one
naming a closed thread is a stale proposal and does nothing.
On the same cadence a **state audit** re-checks each live `state` row
against recent chat ([#303](https://github.com/XanthiaJo/BOLLOCKS/issues/303)) —
the state pass sees its own previous set and can anchor on a wrong row, so
the audit decides per row: `[fix]` supersedes it with the chat's truth,
`[retract]` tombstones a row the chat ended. Unmentioned rows stay —
silence isn't a contradiction. The audit call spends the same
**generation budget** as every other memory-pipeline call (the profile's
*Generation budget* setting, the `0` "no limit" sentinel when the
profile opts into unlimited — `applyCeilings` never sends a non-positive
`max_tokens`; the connection's `max_response` ceiling still applies) —
there is no separate cap.
Or drag one live card onto another
on the Memories page — `POST /api/memories/link` merges the two chains
with the newest-`created` head staying live. The inverse works too:
drag a dimmed history card out of a chain and `POST /api/memories/unlink`
detaches it back to live (or re-points it under a target's head when
dropped on another card). Hand-arranged rows get `user_sorted=1`, which
makes them invisible to `dedupeNew`/`dedupeRoom` in both roles — the
sweep never re-sorts what a user placed. Superseded rows stop injecting
everywhere (memory block, canon, arc details), don't occupy the
per-type/`mem_max` cap slots, and collapse under the replacement's
`history ▸` toggle for audit. The FK is `ON DELETE SET NULL` — deleting
the replacement revives the original. Only `origin='smart'` rows are
offered or swept as targets; user memories are never retired.

**Retirement** = the same tombstone (`superseded_by = self`) used when
the *system* retires a memory rather than a newer version replacing it —
cap overflow and dormancy pruning both retire this way instead of the
old hard `DELETE`. Self-tombstoned rows leave every live query and sit
in the Retracted accordion on the Memories page. Deleting one stays
deleted (no successor to revive), but deleting a retired *chain head*
still `SET NULL`s its drafts' pointers — the drafts revive to live, the
same undo hatch as deleting a supersede replacement.

### Who does what

Two cost centers behave differently: *generation calls* (background LLM
jobs — a cheap/local profile works fine) and *injection* (every prompt block
bills input tokens on the *main* model every reply — only budgets control it).

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant S as Server
    participant W as Memory-writer<br/>(mem_extraction_profile)
    participant D as SQLite
    participant R as Reply LLM<br/>(card's api_profile)

    U->>S: POST /api/say
    alt chat line
        S->>D: INSERT message
    else /roll or /ruling
        S->>S: resolve server-side<br/>(crypto dice / owner check)
        S->>D: INSERT system message<br/>(cards_id_fk NULL)
    end

    Note over S,W: WRITE path — background, cheap/local model OK
    S->>S: maybeSummarize(room)
    alt every mem_every msgs OR ctx threshold hit
        S->>W: excerpt + roster (authoritative state)
        W-->>S: "[type] memory" / "[arc-open]" / "[arc-close]"
        S->>D: INSERT memories + triggers<br/>UPSERT room_arcs (outgoing summary → beats)<br/>memory links under the first arc line that follows it
        S->>D: advance watermark, enforce caps<br/>over-cap arcs drop (close anchored at last activity)
        S->>W: consolidateArc on threads leaving open
        W-->>S: chapter summary + "Members: n, m" picks<br/>(candidates bounded to open→close window)
        S->>D: UPDATE arc summary (old → beats)<br/>fold picked memories under it
    end
    alt every mem_sweep_every runs
        S->>W: live smart list (dedupe + retrospective threads)
        W-->>S: "[supersede N] merged" / "[arc-open]" / "[arc-done] Title"
        S->>D: merge chains; open new arc,<br/>or resolve matching open arc + fold cited beats
        S->>W: state audit — live state rows vs recent chat (#303)
        W-->>S: "[fix] subject — corrected" / "[retract] subject"
        S->>D: supersede contradicted rows,<br/>tombstone ended ones
    end

    Note over S,R: READ path — every reply, main model
    loop each picked AI (rolled order, one chain per room)
        S->>S: generateReply(room, card)
        S->>D: canon (always) + constant/triggered world<br/>+ memories (trigger-gated, budget-capped)<br/>+ open arcs (budget-capped)<br/>+ history (includes earlier replies this chain)
        S->>R: system prompt (stable → volatile) + history + nudge
        R-->>S: reply text
        S->>D: INSERT message + prompt_logs row
        S-->>U: SSE {type:'message'}
    end
```

Canon lives entirely in the read path — pure SQL, no model call. Arcs exist
on both sides: written by the memory-writer, injected on every reply.

### Conflict resolution conventions

Multiplayer rooms can contradict themselves — two humans describe the same
thing differently, or an outcome is genuinely contested. The convention, in
precedence order:

1. **Rulings win.** `/ruling <decision>` (room owner only) posts a system
   message `Ruling: …` that extraction and the scene-state pass treat as
   authoritative. System lines carry a `sys` flag: mechanical echoes (tool
   results, notices — `sys=1`) are skipped by every extraction window, while
   adjudication (`sys=2` — rulings and roll results) stays in.
2. **Rolls settle contests.** `/roll NdS±K [vs TARGET]` is resolved by the
   server (`node:crypto`, not the model) and posted as a system message like
   `Blake rolls 1d20+5 → 17 (12 + 5) vs 15 — success`. The command line
   itself is never stored — the *result* is the chat history.
3. **Recency wins otherwise.** Ordinary contradictions resolve to the most
   recent message — both extraction prompts state this explicitly.

System messages flow through the same pipeline as normal chat: SSE fan-out,
AI triggers, memory extraction, scene snapshots — a ruling or roll result
reaches context exactly the way a spoken line does.

Chat images reach extraction the same way they reach text models: through
the cached caption. Every excerpt builder (`maybeSummarize`, the scene-state
pass, arc consolidation) appends ` [image: <image_desc>]` to a message line
when a caption exists, and the token-count that gates extraction counts it.
Captions are mandatory — the describe fires eagerly at upload through the
uploader's bound worker; only a failed describe leaves the extractor with the
message's text alone.

### Schema

```sql
-- canon is "no memory_triggers rows" — no flag column (the old canon=1
-- era predates the schema baseline; see the CREATE TABLE block in db.js).
ALTER TABLE mem_profiles ADD COLUMN mem_canon_budget INTEGER DEFAULT 800;

CREATE TABLE IF NOT EXISTS room_arcs (
    room_arcs_id_pk INTEGER PRIMARY KEY AUTOINCREMENT,
    rooms_id_fk INTEGER NOT NULL REFERENCES rooms(rooms_id_pk),
    title TEXT NOT NULL,
    summary TEXT DEFAULT '',           -- latest note; writer updates as it progresses
    beats TEXT NOT NULL DEFAULT '',    -- #145: outgoing summaries shift here, dated, capped
    status TEXT DEFAULT 'open'
        CHECK(status IN ('open','resolved','dropped')),
    origin TEXT DEFAULT 'user' CHECK(origin IN ('user','smart')),
                                   -- 'user' (Stories page) | 'smart' (extraction)
    opened_messages_id_fk INTEGER REFERENCES messages(messages_id_pk) ON DELETE SET NULL,
    closed_messages_id_fk INTEGER REFERENCES messages(messages_id_pk) ON DELETE SET NULL,
    created TEXT DEFAULT (datetime('now')),
    updated TEXT DEFAULT (datetime('now'))
);

ALTER TABLE mem_profiles ADD COLUMN mem_max_arcs INTEGER DEFAULT 10;
ALTER TABLE mem_profiles ADD COLUMN mem_arc_budget INTEGER DEFAULT 700;
ALTER TABLE mem_profiles ADD COLUMN arc_api_profiles_id_fk INTEGER
    REFERENCES api_profiles(api_profiles_id_pk) ON DELETE SET NULL;
-- NULL = share extraction_api_profiles_id_fk; non-NULL = dedicated pass
-- (reserved, must still belong to the room owner). NULLed on
-- api_profile/user delete.

-- Scene-state set + supersede (both NULLable, memories only):
ALTER TABLE memories ADD COLUMN state_key TEXT;
-- subject key for type='state' rows — the diff handle
ALTER TABLE memories ADD COLUMN superseded_by_memories_id_fk INTEGER
    REFERENCES memories(memories_id_pk) ON DELETE SET NULL;

-- Dormancy tracking (memories) + prune window (mem_profiles):
ALTER TABLE memories ADD COLUMN last_fired_messages_id_fk INTEGER;
ALTER TABLE memories ADD COLUMN last_fired_at TEXT;
ALTER TABLE mem_profiles ADD COLUMN mem_prune_messages INTEGER DEFAULT 0;

-- Arc folding (smart rows consolidate under their thread) + manual curation:
ALTER TABLE memories ADD COLUMN room_arcs_id_fk INTEGER
    REFERENCES room_arcs(room_arcs_id_pk) ON DELETE SET NULL;
ALTER TABLE memories ADD COLUMN user_sorted INTEGER DEFAULT 0;
-- 1 = drag-arranged by a user; excluded from dedupe sweeps in both roles
```

These ALTERs document the additions column-by-column; the canonical
shape lives in the `CREATE TABLE` block at the top of `db.js` (the schema
baseline — pre-baseline migration machinery was retired at `user_version` 8).
New `mem_*` columns ride `MEM_PROFILE_FIELDS`; `room_arcs` is covered by
`deleteRoomCascade`.

### Canon (injection-only, no extra LLM calls)

- **Canon = no trigger keywords.** A memory with an empty trigger list is
  always injected; adding keywords makes it contextual. There is no flag —
  clearing the triggers field in the editor is how you promote a memory.
  Canon is a **manual-only** feature: the writer refuses any `origin='smart'`
  line that arrives without keywords (extraction and the LLM sweep both
  hard-drop keyless bullets — a smart memory can never be canon).
- `generateReply` injects canon under the `canon` PROMPT_BLOCKS key (default
  position: after `roster`, before `world` — very stable, cache-friendly).
  Bypasses the `mem_refresh` counter; capped by `mem_canon_budget`.
  Untriggered rows are excluded from the regular memory block so they don't
  inject twice (the regular block now requires ≥1 trigger row). Shared canon
  + the card's own apply.
- Display: untriggered rows get a `canon` badge in the lists; the editor's
  triggers field carries an "empty = canon" placeholder.
- Caps note: canon smart memories still count toward the per-type/`mem_max`
  eviction caps — promote truly permanent facts to `origin='user'` (→ manual).

### Arcs (room_arcs + [arc\*] extraction tags)

- Routes: `GET /api/arcs?room=`; `POST /api/arcs` / `arcs/update` /
  `arcs/resolve` / `arcs/delete` — all `roomMember`-gated. `origin` splits the
  Stories page tabs: `user` rows come from the API, `smart` rows from
  `[arc-open]` extraction tags.
- Injection: open arcs render under the `arcs` PROMPT_BLOCKS key (default:
  after `memories`), `title — summary` per line plus the arc's `beats` as
  indented dated sub-lines, all inside `mem_arc_budget`.
- Extraction: when `mem_max_arcs > 0`, the built-in extraction prompt gains
  `MEM_ARCS_SUFFIX` plus the room's current open titles for grounding.
  `[arc-open] Title — summary` inserts/updates, `[arc] Title — beat` updates
  the summary (the outgoing line becomes a dated `beats` entry instead of
  being lost), `[arc-close] Title` resolves — matched case-insensitively on
  title. Arc lines don't count against the per-pass memory ceiling. Each
  memory files under the arc line that **immediately follows it** — the
  prompt asks the model to put a thread's arc line right after the memory
  that narrates its beat, before the next bullet — so every memory in a
  multi-memory pass lands under its own storyline. An arc line that
  immediately *precedes* a memory claims it instead (the shape custom
  prompts tend to produce); a memory with no adjacent arc line stays
  top-level. Titles are capped at
  ~80 chars at parse: a model that skips the ` — ` delimiter and writes a
  prose line gets its overflow moved into the summary rather than storing
  a paragraph-length title (which would break fuzzy matching and make the
  closed headline inject on every shared word). `[arc-close]` keeps the
  `— how it settles` text as the arc's summary — a later chronicler
  summary overwrites it, a failed one leaves it in place.
- Open arcs over `mem_max_arcs` drop to `dropped`, least-recently-touched
  first — the drop anchors `closed_messages_id_fk` to the last message at
  or before the arc's `updated`, so the consolidation fold window ends at
  the thread's last activity rather than running open→now.
- **Consolidation (`consolidateArc`)** — when an arc leaves `open` (resolve,
  drop-by-cap, `[arc-close]`, or `arcs/update` status change), a chronicler
  pass summarizes the arc's message span (open→close anchors, head+tail
  truncated) into `room_arcs.summary` (the outgoing line shifts to `beats`
  here as well); missing anchors are derived from
  `arc.created`/`arc.updated` rather than widening the span to the room's
  whole history, and the chronicler's closing `Title:` line renames the
  record to what the thread actually became (beats drift; titles stay
  put otherwise). Then a member-selection pass
  (`MEM_ARC_MEMBERS_PROMPT`) names which of the candidate memories fold
  under it via `memories.room_arcs_id_fk` (`ON DELETE SET NULL` — deleting
  an arc unfolds them). Most folds never reach this pass: extraction links
  the run's memory bullet to the first `[arc*]` line that follows it the
  moment it's written — the model is naming the thread while the excerpt
  is still in front of it, which is more reliable than re-picking from a
  numbered list at close. The close pass then only mops up what the
  write-time link missed: candidates are `origin='smart'`, triggered,
  not-yet-folded memories created inside the span (`>= spanStart`, `<=
  close + 1 day` — the slack covers extraction lag), newest first, capped
  at 100 — but a bare time window clumps unrelated scenes under the first
  arc to close, so the model picks which candidates narrate beats of THIS
  thread ("Members: n, m"); an unparseable reply folds nothing. The
  outcome logs to the console (`[mem] arc N close: …`) and to the prompt
  log (kind `mem`) so empty folds are distinguishable from empty pools in
  the Log tab. Each extraction pass also ends with a `mem` prompt-log
  row listing what it did — stored/filed/refused/retired — since the
  `extract` row's raw model text alone doesn't say what landed. Canon stays top-level. Both calls use
  `arc_api_profiles_id_fk`, falling back to `extraction_api_profiles_id_fk`,
  owner-owned as usual — no profile configured = consolidation off — and
  both spend the profile's generation budget like every other
  memory-pipeline call (a reasoning model's thinking used to eat the
  fixed 300/100 caps before the answer landed, which read as empty or
  unparseable folds).
- **Reopening re-anchors the span** — flipping a closed arc back to `open`
  (the Stories Reopen button via `arcs/update`, or an `[arc]` tag on a
  closed thread) resets `opened_messages_id_fk` to the latest message and
  clears the stale close anchor. A second consolidation therefore covers
  only the continuation — without it, a re-close would re-summarize the
  whole history since the original open and fold unrelated memories
  extracted in the meantime into the arc.
- Injection: closed arcs with summaries render `Earlier events:` under the
  same `arcs` block when a title word reappears in context *or* a folded
  memory's trigger fires — matching details ride under the headline as
  indented sub-lines. Folded memories never inject standalone, so a closed
  chapter's details collapse into one line until re-evoked.

### Parser fix folded in

Leading `[tag]` stripping now loops (up to 3 tags): type tags set `type`,
`[arc*]` tags drive `room_arcs`, anything else (`[Name]`/`[shared]`) is
stripped. The old single-strip order flattened every
`[event]`/`[preference]`/`[relationship]` line to `fact` — types now land
correctly.

### Open decisions

- Canon semantics — settled: *untriggered = canon* (no flag, no separate
  concept). Chosen over an explicit flag after the "scar doesn't need
  injecting every turn" critique — keyword gating stays the relevance
  mechanism, canon is just its absence.
- Arc `summary` overwrite vs. append — settled: append. `arcBeatShift`
  moves each outgoing summary into `room_arcs.beats` (date-stamped, newest
  last, `ARC_BEATS_MAX` cap) on every write path — advance, close,
  consolidate, manual edit — and open-arc injection renders the beats as
  sub-lines inside `mem_arc_budget` ([#145](https://github.com/XanthiaJo/BOLLOCKS/issues/145)).
- `arc_api_profiles_id_fk` — now drives `consolidateArc` (chapter summaries
  on close), with `extraction_api_profiles_id_fk` as fallback. A separate
  arc *extraction* pass is conditional work: [#146](https://github.com/XanthiaJo/BOLLOCKS/issues/146).
