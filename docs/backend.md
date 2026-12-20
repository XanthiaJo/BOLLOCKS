# Backend reference

How the server works: request lifecycle, route/permission conventions, the
data model, and the generation pipeline. Moved out of `AGENTS.md` (which now
points here) — read this when touching `src/`, routes, schema, or prompts.

## Request lifecycle (server.js)

1. `auth(req)` resolves the session from, in order: `Authorization: Bearer` header → `mp_token` HttpOnly cookie (set by `/api/login`) → `?token=` query param (for `EventSource`). Returns the user row or undefined.
2. **API gate:** unauthenticated `/api/*` → 401, except `POST /api/login`, `GET /api/logout`, `GET /api/version`, and `POST /api/register` when zero users exist (first-run bootstrap).
3. `router[key]` dispatch; handlers get `(req, res, user)`. JSON via `send(res, code, obj)`. Body via `readBody(req)`.
4. **Static gate:** no session → every file except `login.html` redirects (302) to `/login.html`. Files are confined to `PUB` via `file.startsWith(PUB + path.sep)`.
5. SSE: `GET /api/stream?room=N` registers `res` in `streams`; `push()` fans `data:` events to a room. Event types: `{type:'message'}`, `{type:'delete'}`, `{type:'update'}` (edit/swipe re-render), `{type:'typing'}`, `{type:'mem'}`.

Route-handler conventions: routes are `export default { 'METHOD /path': handler }` maps in `src/routes/<domain>.js`; updates go through `/api/<thing>/update|delete` POST endpoints (no PUT/DELETE methods). Permission helpers live in `src/access.js`: `roomOwnerOnly(rid, u)` for room-admin routes, `roomMember(rid, u)` for anything reading/posting room content, `memoryShared(id, u)` for memory mutations, `worldEntryOk(id, u)` for lorebook entries, `isAdmin(u)` for user admin (`users.admin` flag; the first registered user is backfilled as admin and the last admin can't be demoted). Object ownership uses `…_users_id_fk === u.users_id_pk`. The `u` arg may be undefined for public routes — don't dereference it unguarded.

## Data model

Canonical column naming: `<table>_<col>_pk` for primary keys, `<referenced_table>_<col>_fk` for foreign keys (e.g. `rooms_id_pk`, `owner_users_id_fk`). The `CREATE TABLE` block at the top of `db.js` IS the canonical baseline — historical migrations were retired at `user_version` 8, so DBs from before that aren't upgraded. *FKs are enforced* (`PRAGMA foreign_keys=ON` at connect) — declared `ON DELETE` actions are the safety net behind the route-ordered delete chains in `lib/cascade.js`, so keep delete order correct rather than relying on cascades.

Core tables:

- `users` / `sessions` — accounts; `sessions.sessions_token_pk` is the bearer/cookie token.
- `rooms` — chats; carries `ai_trigger` (manual/all/named/roundrobin), `bg`, `max_context`, `mem_profiles_id_fk`, `owner_users_id_fk`, `mem_last_messages_id_fk`, `mem_refresh_count`.
- `cards` — character sheets (ST v2 field parity); `is_persona=1` marks a user's human persona; `owner_users_id_fk` owns it; `api_profiles_id_fk` may pin a generation profile. `nicknames` (JSON array) are real aliases — they match the `named` ai_trigger, the `Name:`-line reply strips, and the trigger-scan haystack; `tags` are inert ST import/export metadata only.
- `room_members` — junction joining cards into rooms; holds per-room `talkativeness`. Humans sit in rooms via their persona card.
- `messages` — chat log per room (`cards_id_fk` NULL = system line); use `MSG_SQL` for the standard SELECT (adds `id`, `name`, `kind` ∈ say/ai/sys). `swipes` JSON array + `swipe_idx` hold ST-style alternative replies; `text` is always the active variant.
- `world_books` → `book_entries` → `world_entries` → `world_entry_keys` (primary/secondary keyword rows); `room_books` links at most one book to a room.
- `memories` (+`room_memories`, +`memory_cards`, +`memory_triggers`) — `origin='user'` permanent vs `origin='smart'` auto-extracted; `memory_triggers` rows keyword-gate injection (no rows = canon: always injected in its own early block, immune to refresh); `type` ∈ fact/event/relationship/preference; `room_arcs_id_fk` folds a memory under the arc it was extracted in (folded rows never inject standalone).
- `room_arcs` — room-scoped story threads (`status` ∈ open/resolved/dropped, `origin` ∈ user/smart); written by `[arc*]` extraction tags, LLM-sweep thread proposals, or `POST /api/arcs*`, injected while open; on close `consolidateArc` summarizes the span into `summary` and folds the span's triggered smart memories under the arc — closed arcs inject an `Earlier events:` line when a title word or a folded memory's trigger hits.
- `prompt_logs` — per-room LLM request/response log (`kind` ∈ reply/reply-tool/extract/state/sweep; `warn` ∈ NULL/empty/truncated/parse/`http N` marks suspect passes; newest 50 per room) surfaced via `GET /api/promptlog` and browsable in the chat sidebar's Debug tab (`#plog` rows toggle inline request/response detail).
- `api_profiles` — per-user OpenAI-compatible connections (`active` flag, `headers` JSON, `context_size`, `max_response`, `strip_prefix`, `key`, `extra_body` JSON merged into every request body — e.g. `{"reasoning":{"enabled":false}}` to stop reasoning models burning the token budget on hidden thinking; `reasoning.exclude` only hides the reasoning *field* and does not stop the spend).
- `mem_profiles` — named memory-setting presets a room follows (`mem_*` columns; see `MEM_PROFILE_FIELDS` in `lib/memprompts.js`).
- `prompt_profiles` — per-user injection/prompt-assembly presets (`active` flag applies to all of the user's generations; `prompt_order` JSON array of `PROMPT_BLOCKS` keys, NULL = built-in cache-optimal order; `include_time` injects a current-time/last-message-age block below `history`).

**Schema changes** go in `migrateSchema()` in `db.js` AND in the top `CREATE TABLE` block: the CREATE block is the baseline for fresh installs, while guarded `ALTER TABLE ... ADD COLUMN` (checked via `PRAGMA table_info`) or table rebuilds bring existing DBs forward; one-time data fixes are gated by `PRAGMA user_version` bumps. Never add a column in only one of the two places.

## Generation pipeline (generate.js + memwriter.js)

- `generateReply(roomId, card, beforeId)`: picks the connection (card's `api_profiles_id_fk`, else card-owner's active profile), applies `{{char}}`/`{{user}}` macros, injects keyword-triggered world entries + trigger-gated memories (budget-capped, chars/4 estimate), trims history to the smaller of room `max_context` / profile `context_size` (keeps greeting + tail), posts to `/chat/completions`, strips a leading `Name:` tag, records `genStats[roomId]`. **Tool calling:** when the picked connection's `api_profiles.tools` names registered tools (see `lib/tools.js`), their defs go on the request; `tool_calls` responses are executed server-side, fed back as `role:'tool'` messages, and re-asked — capped at 3 hops, each hop logged as a `reply-tool` prompt-log row and surfaced in genStats as a "Tool calls" section. Extraction/state/sweep calls never carry tools. `web_search`'s backend resolves per request: the profile owner's `kind='search'` api_profiles (api_url decides shape — `tavily.com` → keyed API, else SearXNG base url), then `BOLLOCKS_TAVILY_KEY`/`BOLLOCKS_SEARX_URL` envs, then a lite.duckduckgo.com scrape; each falls through on error or empty. Search-kind connections can't be activated as generation profiles and are filtered from model pickers.
- `maybeSummarize(roomId)`: if the room follows a memory profile (the link is the switch — the old `auto_mem` flag was dropped), every `mem_every` messages (or context-threshold hit) it asks the LLM to distill recent lines into typed bullet memories, enforces per-type and total caps, and can autotune the injection budget.
- `consolidateArc(roomId, arcId)`: when an arc closes (resolve/drop/`[arc-close]`/`arcs/update`), a chronicler pass — `arc_api_profiles_id_fk`, falling back to `extraction_api_profiles_id_fk`, owner-owned — summarizes the open→close message span into `room_arcs.summary` and folds the span's smart triggered memories via `memories.room_arcs_id_fk`. Trigger matching (`wordHit`) is whole-word over the full fetched history + card fields — same haystack for memory triggers and world-entry keys.
- Who replies: `POST /api/say` in `routes/chat.js` applies the room's `ai_trigger` policy (talkativeness roll per AI member; 'named' requires a mention; 'roundrobin' rolls one random AI). Picked AIs reply *one at a time in a shuffled order* — each reply is inserted before the next AI prompts, so later speakers see it in history. One reply chain per room at a time (`genBusy`); generation itself is always server-side.
