# Database

Single SQLite file (`data/app.db` via `node:sqlite`). The `CREATE TABLE`
block at the top of `src/db.js` is the canonical baseline — these diagrams
are the map, the code is the truth. FKs are enforced
(`PRAGMA foreign_keys=ON`); declared `ON DELETE` actions backstop the
ordered delete chains in `src/lib/cascade.js`.

## Schema

### Chat core

```mermaid
erDiagram
    USERS {
        int users_id_pk PK
        string handle
        string password_hash
        string salt
        string email
        int admin
        string settings
    }
    SESSIONS {
        string sessions_token_pk PK
        int users_id_fk FK
    }
    API_PROFILES {
        int api_profiles_id_pk PK
        int users_id_fk FK
        string api_url
        string model
        string key
        int active
        string sampling "per-conn knobs JSON (was settings.conn_sampling)"
        string chat "reply budgets JSON (was settings.conn_chat)"
        int tool_direct "ships real defs (was settings.tool_direct)"
        int img_worker "caption worker flag (was settings.img_worker)"
    }
    CARDS {
        int cards_id_pk PK
        int owner_users_id_fk FK
        string name
        int is_persona
        int api_profiles_id_fk FK "optional pin"
    }
    ROOMS {
        int rooms_id_pk PK
        string name
        string ai_trigger
        int max_context
        int img_keep "per-room chat-image retention; 0 = keep all"
        int tool_msgs "legacy — posting gate removed; kept for schema compat"
        int owner_users_id_fk FK
    }
    ROOM_MEMBERS {
        int rooms_id_fk PK,FK
        int cards_id_fk PK,FK
        int talkativeness
    }
    MESSAGES {
        int messages_id_pk PK
        int rooms_id_fk FK
        int cards_id_fk FK "null = system"
        string text "active variant"
        int swipe_idx "points at message_swipes"
        int sys "0 speech, 1 mechanical, 2 adjudication"
        string image "msgimg <room>/<file>"
        string image_desc "cached caption"
    }
    MESSAGE_SWIPES {
        int messages_id_fk PK,FK
        int swipe_idx PK "variant slot"
        string text
        string sys_fold "JSON folded sys texts"
        string mem_ids "JSON pin {m}"
        string arc_ids "JSON pin {a}"
    }

    USERS ||--o{ SESSIONS : has
    USERS ||--o{ API_PROFILES : owns
    USERS ||--o{ CARDS : owns
    CARDS }o--o| API_PROFILES : "may pin"
    ROOMS ||--o{ ROOM_MEMBERS : seats
    CARDS ||--o{ ROOM_MEMBERS : "sits in"
    ROOMS ||--o{ MESSAGES : holds
    CARDS ||--o{ MESSAGES : speaks
    MESSAGES ||--o{ MESSAGE_SWIPES : variants

    USER_TLDR {
        int users_id_fk PK,FK
        int rooms_id_fk PK,FK
        int api_profiles_id_fk FK "recap connection, null = off"
        string len "brief|short|detailed"
        int max_tokens "0 = no cap"
        int last_tldr_messages_id_fk FK "watermark"
    }
    USERS ||--o{ USER_TLDR : "subscribes"
    ROOMS ||--o{ USER_TLDR : "recaps"
    USER_TLDR }o--o| API_PROFILES : "summarizes via"
    USER_TLDR }o--o| MESSAGES : "watermarks at"
```

### Memory & stories

```mermaid
erDiagram
    MEM_PROFILES {
        int mem_profiles_id_pk PK
        int users_id_fk FK
        string name
        int mem_every
        int mem_budget
        int mem_max
        string mem_extraction_prompt
        int mem_triggers
        int mem_refresh
        int extraction_api_profiles_id_fk FK
        int mem_canon_budget
        int mem_max_arcs
        int mem_arc_budget
        int arc_api_profiles_id_fk FK
        int mem_state "scene snapshot on"
        int mem_readonly "extract off, inject on"
        int mem_prune_messages "dormancy window"
        string mem_sweep_prompt "sweep override"
        string mem_close_prompt "thread-close override"
        string mem_arc_members_prompt "member-selection override"
        string mem_prompt_append "JSON list of prompt fields in append mode"
    }
    MEMORIES {
        int memories_id_pk PK
        string content
        string type
        string origin "user|smart"
        int room_arcs_id_fk FK "folded under"
        string state_key "scene slot"
        int superseded_by_memories_id_fk FK "null = live"
        int last_fired_messages_id_fk "fired watermark"
        int user_sorted "hand-arranged"
        int mem_runs_id_fk FK "extraction pass that wrote it"
        int retracted "regen-withdrawn flag (self-supersede does the hiding)"
        int invalidated_at_msg "msg id where the claim died — set by trigger on any supersede/retract"
        string updated "last semantic write (not firing)"
        int owner_users_id_fk FK "creator; smart = room owner"
    }
    MEM_RUNS {
        int mem_runs_id_pk PK
        int rooms_id_fk FK
        int lo_messages_id_fk "window start (exclusive)"
        int hi_messages_id_fk "window end"
        string texts_hash "sha of the read texts — canon-drift check"
    }
    MEMORY_TRIGGERS {
        int memories_id_fk PK,FK
        string word PK "no rows = canon"
    }
    ROOM_MEMORIES {
        int rooms_id_fk PK,FK
        int memories_id_fk PK,FK
    }
    MEMORY_CARDS {
        int memories_id_fk PK,FK
        int cards_id_fk PK,FK
    }
    ROOM_ARCS {
        int room_arcs_id_pk PK
        int rooms_id_fk FK
        string title
        string status "open|resolved|dropped"
        string origin "user|smart"
        string summary "consolidated span"
        int opened_messages_id_fk FK
        int closed_messages_id_fk FK
    }
    ARC_BEATS {
        int arc_beats_id_pk PK
        int room_arcs_id_fk FK
        string day
        string text "outgoing summary"
    }
    TOOL_CONNS {
        int users_id_fk PK,FK
        string tool_name PK
        int api_profiles_id_fk PK,FK
    }
    SEARCH_BACKENDS {
        int search_backends_id_pk PK
        int users_id_fk FK
        int ord "fallback order"
        string name
        string url
        string key
        string spec "generic JSON-API map"
    }
    TOOL_CFG {
        int users_id_fk PK,FK
        string tool_name PK
        int proc_api_profiles_id_fk FK "distiller conn"
        string proc_prompt
        int proc_append
    }
    TOOL_PARAMS {
        int users_id_fk PK,FK
        string tool_name PK
        string param_name PK
        int ord "saved order"
        string type
        int required
        string description
    }
    CARD_ACP {
        int cards_id_fk PK,FK
        string command "agent spawn cmd"
        string cwd
        string perms "ask|auto"
    }
    ROOMS {
        int mem_profiles_id_fk FK
    }

    USERS ||--o{ MEM_PROFILES : owns
    MEM_PROFILES }o--o| API_PROFILES : extraction
    MEM_PROFILES }o--o| API_PROFILES : "arc pass"
    ROOMS }o--o| MEM_PROFILES : "follows = on"
    MEMORIES ||--o{ MEMORY_TRIGGERS : "keyword gates"
    MEMORIES ||--o{ ROOM_MEMORIES : shared
    MEMORIES ||--o{ MEMORY_CARDS : "scoped to"
    ROOMS ||--o{ ROOM_MEMORIES : has
    ROOMS ||--o{ ROOM_ARCS : threads
    CARDS ||--o{ MEMORY_CARDS : scoped
    ROOM_ARCS }o--o| MESSAGES : anchors
    ROOM_ARCS ||--o{ MEMORIES : "consolidates"
    ROOM_ARCS ||--o{ ARC_BEATS : "beat history"
    USERS ||--o{ TOOL_CONNS : "binds tools"
    API_PROFILES ||--o{ TOOL_CONNS : "may call"
    USERS ||--o{ SEARCH_BACKENDS : "search chain"
    USERS ||--o{ TOOL_CFG : "tool processors"
    API_PROFILES ||--o{ TOOL_CFG : "distills"
    USERS ||--o{ TOOL_PARAMS : "param overrides"
    CARDS ||--o| CARD_ACP : "agent subtype"
    MEMORIES }o--o| MEMORIES : supersedes
    MEM_RUNS ||--o{ MEMORIES : "extracted by"
```

### Lore

```mermaid
erDiagram
    WORLD_BOOKS {
        int world_books_id_pk PK
        int owner_users_id_fk FK
        string name
    }
    WORLD_ENTRIES {
        int world_entries_id_pk PK
        string content
        int constant "always injected"
        int enabled
        int ord
    }
    WORLD_ENTRY_KEYS {
        int world_entries_id_fk PK,FK
        string word PK
        string kind PK "primary|secondary"
    }
    BOOK_ENTRIES {
        int world_books_id_fk PK,FK
        int world_entries_id_fk PK,FK
    }
    ROOM_BOOKS {
        int rooms_id_fk PK,FK
        int world_books_id_fk PK,FK
    }

    USERS ||--o{ WORLD_BOOKS : owns
    WORLD_BOOKS ||--o{ BOOK_ENTRIES : contains
    WORLD_ENTRIES ||--o{ BOOK_ENTRIES : member
    WORLD_ENTRIES ||--o{ WORLD_ENTRY_KEYS : triggers
    ROOMS ||--o{ ROOM_BOOKS : links
    WORLD_BOOKS ||--o{ ROOM_BOOKS : linked
```

### Prompt plumbing

```mermaid
erDiagram
    PROMPT_PROFILES {
        int prompt_profiles_id_pk PK
        int users_id_fk FK
        string name
        string prompt_order
        int active
        int include_time
    }
    PROMPT_LOGS {
        int prompt_logs_id_pk PK
        int rooms_id_fk FK
        int cards_id_fk FK "null = extraction"
        string kind "reply|reply-tool|tool-process|extract|arc-summary|arc-members|state|sweep"
        string request
        string response
        int prompt_tokens
        int completion_tokens
        string warn "null|empty|truncated|parse|http"
    }

    USERS ||--o{ PROMPT_PROFILES : owns
    ROOMS ||--o{ PROMPT_LOGS : logs
    CARDS ||--o{ PROMPT_LOGS : generates
```
## Table guide

- **users** — accounts (`handle`, `password_hash`/`salt`, `email`, `admin` flag). `settings` JSON also carries `conn_groups` (connection-profile group names), `tool_max_hops` (user-wide reply-loop budget), `tool_system_prompt` (per-user `tool_use` block replacement) and `img_prompt`/`img_prompt_append` (describe-prompt overrides) — the profile/tool-keyed bags that used to live here are tables + `api_profiles` columns now
- **sessions** — bearer tokens (`sessions_token_pk`; `shell` marks the `/api/shell/login`-minted ones — it's what `roomViewer` reads, so monitor scope rides the session, not the admin user)
- **api_profiles** — connections (`api_url`, `model`, `key`, `active`, `headers`, `context_size`, `max_response`, `extra_body`, `grp` — optional sidebar grouping label; group names persist per user in `users.settings.conn_groups` so empty groups can exist — managed via `POST /api/profiles/groups` `add`/`rename`/`delete`, where rename/delete cascade onto member profiles. Per-connection config rides the row: `sampling` (JSON sampling knobs — `lib/sampling.js`, applied to chat replies + `profiles/test`), `chat` (JSON `{context,response}` reply budgets — `lib/chatbudget.js`), `tool_direct` (ship real function defs instead of the `use_tool` catalog, minus the function-level description prose; Tools → call style, `POST /api/tools/style`), `img_worker` (this user's caption/vision worker — uploads refuse without one). Which tools a connection may call is the `tool_conns` table)
- **cards** — characters (owner, ST fields, `is_persona`, `api_profiles_id_fk` override, `avatar`)
- **room_members** — junction: which cards sit in which rooms, with per-room `talkativeness` (persona card = human)
- **rooms** — chats (`ai_trigger`, `max_context`, `img_keep` per-room chat-image retention count (0 = keep everything; files past it unlink and `messages.image` clears so the row degrades to plain text — purge runs on each new attach and when the cap drops), `tool_msgs` (legacy — posting gate removed, kept for schema compat), `bg`, `mem_profiles_id_fk` → the memory profile it follows, `chat_profiles_id_fk` → the chat-behavior preset it follows (spontaneous speech on/off), `owner_users_id_fk`, `mem_last_messages_id_fk` extraction watermark, `mem_refresh_count` + `mem_extract_count` cadence counters)
- **messages** — chat log (`rooms_id_fk`, `cards_id_fk` sender, `text` (always the active variant — a cache of the pointed `message_swipes` row's text for display + FTS), `swipe_idx` ST-style alternative-reply pointer into `message_swipes`; `sys` marks system lines — 0 speech, 1 mechanical (tool echoes, notices — extraction windows skip these), 2 adjudication (rolls/rulings — kept); `image` is a `data/msgimg/<roomId>/` relative path (`<roomId>/<file>`; `msgimg/_/` holds orphaned strays — `msgimgPath` resolves it, confined) for a chat attachment and `image_desc` its cached caption — written once by the uploader's vision profile on first need, then shared by every text model and the memory-writer; `for_users_id_fk` targets a sys line at one user — NULL broadcasts, a value restricts room view/paging/SSE/unread to that user and drops the line from generation history). `stype` is the stored sys subtype the chat page's per-type visibility toggles read (#491 — producers declare it at write time; the `Name → x` text shape is just the display convention now): `dice` (sys=2 rolls/rulings), `tldr` (catch-up recaps), `image` (caption lines), `mem_*` (memory-activity notices, sub-classed by leading word — extraction → `mem_extract`, scene state → `mem_state`, state audit → `mem_audit`, sweep → `mem_sweep`, arc → `mem_arc`, anything else `mem`), `tool` (echoes/markers/notices), `thinking` (provider reasoning), else `sys`; NULL on say/ai rows
- **message_swipes** — ST-style reply variants (#531 — was the `swipes` JSON array + `mem_ctx` pin on `messages`). One row per `(messages_id_fk, swipe_idx)`: `text` the variant's reply, `sys_fold` the pass's folded sys-line texts (JSON — folded rows delete out of `messages`, the texts replay before the variant), `mem_ids`/`arc_ids` the injected memory/arc ids the variant generated against (provenance pins — variant 0 is the original generation's pin, created at reply time when the gen carried context or lazily on first swipe). The `swipes` JSON on the API is computed in `MSG_SQL` — wire shape unchanged
- **memories** — facts shared via junctions, not room/card columns: `type` (fact/event/relationship/preference), `origin` (`user` manual vs `smart` extracted); no `memory_triggers` rows = canon (always injected). Lifecycle columns: `state_key` (scene-state slot, replaced values supersede), `superseded_by_memories_id_fk` (replacement chain — NULL = live; self-reference = retired), `last_fired_*` (dormancy watermarks), `user_sorted` (drag-arranged rows exempt from dedupe), `mem_runs_id_fk` → the extraction pass that wrote it + `retracted` (bookkeeping for regen-withdrawn rows — the hiding itself is self-supersede, so a flip-back restore never revives lifecycle tombstones), `invalidated_at_msg` — the story position where a retired claim stopped being true: the newest room message id at supersede time, stamped by the `memories_inv_set` trigger on every supersede path (extraction, dedupe, sweeps, state diffs, retraction, manual link) and cleared by `memories_inv_clr` on reactivation — world-time, vs `updated` which is system-time
- **mem_runs** — extraction-pass provenance: the `(lo, hi]` message window a pass read + `texts_hash` of those texts. Swipe/flip/edit canon changes rehash containing windows — match reactivates, mismatch retracts + re-reads
- **room_memories** — junction: which memories a room can inject
- **memory_cards** — junction: narrows a memory to one character (unlinked = room-shared)
- **memory_triggers** — one row per trigger keyword; keyword-gates injection
- **memories_fts** — FTS5 (porter) shadow of `memories.content` for `memory_search` recall + `bm25()` ranking; kept in sync by `memories_fts_a{i,d,u}` triggers on `memories`, so every write path indexes automatically
- **messages_fts** — the same FTS5 shadow over `messages.text` for `history`'s `search` (term matching + stemming where `LIKE %q%` missed inflected forms); `messages_fts_a{i,d,u}` triggers sync it
- **room_arcs** — story threads (`status` open/resolved/dropped, `origin` user/smart, message anchors); open threads inject on every reply; on close the arc's span is summarized and its smart memories fold under it (`memories.room_arcs_id_fk`), re-emerging via `Earlier events:` when re-evoked
- **arc_beats** — the dated beat history under each arc (#531 — was the `beats` newline-packed column). When a write replaces an arc's `summary`, `arcBeatPush` files the outgoing note as `(day, text)` — newest last, capped at `ARC_BEATS_MAX`; rendered as sub-lines under open-arc headlines and on the Stories page (the `beats` field on `GET /api/arcs` + the prompt block is a `GROUP_CONCAT` rebuild — wire shape unchanged)
- **tool_conns** — the tool↔connection invocation gate (#531 — was `users.settings.tool_conns`). One row per `(user, tool_name, api_profile)` triple; profile/user deletes cascade bindings away. `toolConns(uid)`/`setToolConns` in `lib/toolcfg.js` keep the `{name:[ids]}` map shape for callers
- **search_backends** — a user's ordered web_search backends (#531 — was `users.settings.search_backends`). `(name, url, key, spec)` per row, `ord` the fallback order; `spec` is the generic JSON-API map (url/body templates + auth + results-path/field map — no spec → SearXNG base). Managed via `POST /api/tools/backend` + `backend/delete`; `searchBackends`/`setSearchBackends` in `lib/toolcfg.js`
- **tool_cfg** — built-in tool result processing (#531 — was `users.settings.tool_cfg`). One row per `(user, tool_name)`: `proc_api_profiles_id_fk` the cheap connection that distills the raw result (FK → `api_profiles`), `proc_prompt` the distill instruction, `proc_append` append-after-default flag. `POST /api/tools/config`; `toolCfg`/`setToolCfg` in `lib/toolcfg.js` keep the `{tool:{…}}` shape
- **tool_params** — per-user built-in tool parameter overrides (#531 — was `users.settings.tool_params`). One row per `(user, tool_name, param_name)` — `type`/`required`/`description` retune the built-in's own param; `ord` keeps the saved order. `POST /api/tools/params` (`reset:true` restores); `paramOverrides`/`setParamOverrides` in `lib/toolcfg.js` keep the `{tool:[…]}` shape
- **card_acp** — the ACP-agent subtype of `cards` (#531 — was the `acp_command`/`acp_cwd`/`acp_perms` columns). Row presence *is* "this card is an agent": `command` is the spawn command, `cwd` its working dir, `perms` the `/allow`-gate mode (`ask`/`auto`). `LEFT JOIN`ed onto card loads as `acp_*` aliases — `card.acp_command` truthiness still dispatches, and a joined `NULL` reads the same as the old `''`
- **mem_profiles** — named memory presets a room follows (following = on): extraction cadence/model/prompt, per-type caps, canon + thread budgets, scene-state fields, dormancy-pruning window, read-only switch, extraction/arc connection pickers, per-pass prompt overrides (extraction/state/sweep/thread-close/member-selection), per-pass `mem_act_*` activity levels (`off`/`summary`/`diffs`/`detail` — mutes or details each pass's `memory →` lines). `mem_triggers` is legacy — trigger keywords are now mandatory on smart memories, so the flag no longer gates anything (kept for schema compat; API still accepts `triggers`)
- **chat_profiles** — named chat-behavior presets a room follows (`chat_after`/`chat_jitter` silence+jitter cadence, `chat_max_chain` monologue cap — read by the chatsweep; link is the on/off switch)
- **user_tldr** — per-user, per-room catch-up recap subscriptions (`UNIQUE(users_id_fk,rooms_id_fk)`): `api_profiles_id_fk` picks the cheap connection the recap runs on (NULL or foreign = off), `len` ∈ brief/short/detailed/bullets picks the prose shape, `max_tokens` is the recap's own output cap (0 = no `max_tokens` sent — uncapped), `min_msgs` is the missed-line count needed before a recap fires (default 6 — small gaps stay silent), `last_tldr_messages_id_fk` is the watermark the next span starts from (set at subscribe so joining mid-history never recaps the past). `src/tldr.js` fires it on `GET /api/room` and posts the recap as a subscriber-targeted system line
- **prompt_profiles** — named prompt-assembly presets (`prompt_order` block sequence, `active`, `include_time`)
- **custom_tools** — user-defined HTTP tools (`UNIQUE(users_id_fk,name)`): `description` + `parameters` (JSON schema the model sees) + `config` (`{method,url,headers,body}` — `{{param}}` placeholders, URL-encoded in the url, raw in the body; `proc_profile_id`+`proc_prompt` (+`proc_append`) route the raw result through a cheap model first). Offered to replies when a connection's `tools` list names them; `runTool` executes the request and returns response text (≤4k chars raw, ≤3k distilled). Read/fetch only — no app state changes
- **prompt_logs** — newest 500 LLM calls per room (`kind` reply|reply-tool|tool-process|extract|arc-summary|arc-members|state|sweep|mem-skip|tldr, `warn` empty|truncated|parse|http, request JSON, raw response, token usage) — the prompt inspector's durable half
- **world_books** — lorebooks (owner, name)
- **room_books** — junction: which books feed which rooms
- **world_entries** — lore entries (`content`, `constant`, `enabled`, `ord`, `comment`)
- **world_entry_keys** — trigger keywords (`word`, `kind` primary|secondary)
- **book_entries** — junction: which entries live in which books
- **schema_migrations** — upgrade ledger: one row per `MIGRATIONS` step the DB has applied (`name`, `applied_at`)
- **meta** — server-wide key/value (`key` PK, `value`): seeding flags

## Migrations

Schema evolution lives in `MIGRATIONS` in `db.js` — a named-step chain
applied once each, in order, at boot (`migrateSchema`), with each applied
step logged in `schema_migrations`. A DB from any era therefore walks
every step between its last boot and now — inspect the table to see
exactly which upgrades ran.

Rules for adding changes:

- **Append-only** — new steps go at the end of `MIGRATIONS` as
  `['kebab-slug-name', () => {...}]`. Never reorder, rename, or edit an
  existing step: a DB that logged the old name would drift.
- **Idempotent** — use the `addCol(table, col, decl)` helper or
  existence guards. A crash mid-step re-runs it cleanly next boot.
- **Cap** — `MIGRATION_CAP` (30) bounds the list; `upgrade.test.js`
  enforces it. Squashing is automatic — **don't run it by hand**: the
  Migration Squash workflow runs `scripts/squash-migrations.mjs` on any
  push that touches `src/db.js`, PR branches included, and commits the
  fold back onto that branch (a cap-crossing PR turns green on its own).
  The Stable Release workflow squashes again at version-bump time, where
  the baseline takes the release version as its name. The script folds
  the oldest non-baseline steps into a NEW `v<x.y>-baseline` entry placed
  after the previous baseline and deletes the folded entries; it
  verifies the result by replaying every step against a throwaway DB.
  Never merge into a baseline name a DB may already have logged — its
  folded steps would be skipped there.
