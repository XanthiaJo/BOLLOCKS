# Test coverage

What `npm test` (`node --test test/*.test.js`) actually covers, per file.
All tests run against real spawned servers on isolated `BOLLOCKS_DATA` dirs —
no mocking of the app itself, only of the external LLM endpoint.

## `test/api-contract.test.js` — frontend↔backend contract (static)

- [x] Parses every `api()`/`get()` call in `public/` (>40 found) and the router table in `server.js` (>40 routes)
- [x] Every frontend call hits a route that exists, with the right HTTP method
- [x] Every field the frontend sends is read by the matching handler (catches dead parameters and typos)

## `test/style-contract.test.js` — style-drift guard (static)

- [x] No `<style>` blocks in page markup — page rules live in `css/layout.css` `.pg-*` sections (login.html excepted: self-contained, served without a session)
- [x] No `style="..."` attributes in `public/` html or js
- [x] No `.style.display`/`.style.visibility` toggles — show/hide goes through the `hidden` attribute / `.voff`
- [x] No color literals in `css/` outside token definitions (`--x:` lines) and `data:image` URIs; custom properties are defined only in `:root` or `html[data-theme]` blocks
- [x] `THEMES` in `js/layout.js` and `html[data-theme]` blocks in `layout.css` stay in sync — adding a theme needs both
- [x] Every rule inside a `/* ===== <page>.html ===== */` section either contains a page-unique name or carries that page's `.pg-*` scope prefix — page selectors can't leak app-wide

## `test/promptsdoc.test.js` — prompt-doc drift guard (static)

- [x] `docs/prompts.md`'s `<!-- prompt:… -->` regions regenerate byte-identical from the shipped constants (`scripts/gen-prompts-doc.mjs --check`) — a prompt edit without a regen fails

## `test/upgrade.test.js` — schema migrations (functional)

- [x] Fresh DB boots, populates every link table via the real API, reboots cleanly
- [x] `PRAGMA integrity_check` + `foreign_key_check` clean; no FKs pointing at renamed/missing columns
- [x] Upgrading a populated DB from `origin/dev` (and beta/master when bootable) loses zero rows
- [x] Migrations are idempotent — second boot changes neither schema nor row counts
- [x] `MIGRATIONS` registry: step names are unique lowercase slugs, list stays under `MIGRATION_CAP`, and every step is logged in `schema_migrations` after boot
- [x] Post-upgrade data (rooms, memory links) is still reachable through the API

## Functional API suites — behavior end-to-end

One file per domain; each boots its own isolated server (`test/helpers.js`):

**`test/auth.test.js` — authentication & gating**

- [x] Login rejects bad credentials (401) and returns a Bearer token + `mp_token` HttpOnly cookie
- [x] All three token transports authenticate: Bearer header, cookie, `?token=` query param
- [x] Invalid tokens (header, cookie, query) are rejected
- [x] `/api/logout` deletes the session, clears the cookie, and redirects to `/login.html`
- [x] First-run `POST /api/register` is open only while zero users exist; then admin-only (first user)
- [x] Duplicate handles 409 including case variants (NOCASE pre-check matches the NOCASE login lookup)
- [x] `login` with missing fields → 400 rather than a 500 binding error

**Request gating**

- [x] Every page/asset (`.html`, `.js`, `.css`) redirects to `/login.html` when unauthenticated
- [x] `login.html` stays public; missing files 404
- [x] All `/api/*` routes 401 without a session — including `avatar`, `roombg`, `stream` (no exemptions)
- [x] `login`, `logout`, `version` stay public; unknown API routes 404 after auth
- [x] Path traversal (`..`, `%2e%2e`) is refused both unauthenticated and authenticated

**`test/profile.test.js`**

- [x] Email/handle updates persist; taken handles conflict (409, case-insensitive); empty handle 400
- [x] Password change requires the current password; new password logs in; sessions survive
- [x] Persona selection reflected in `GET /api/me`

**`test/rooms.test.js` + `test/access.test.js` — rooms, members, cross-user control**

- [x] Room creation seats the owner's persona; `is_owner` flag correct in listings
- [x] Room lists only show rooms the user sits in
- [x] Owner-only routes 403 for non-owners: rename, delete, trigger, settings, memsettings, background, world link, seating users
- [x] Membership: non-members cannot seat cards (no self-inviting); members seat their own cards; seating users is owner-only
- [x] Removal: non-owners may only remove their own cards; owners remove anyone
- [x] Non-members cannot read (`room`, `lastmem`, `genstats`), listen (`stream`), or act (`say`, `generate`, `memories`, `messages/delete`) in a room
- [x] Memory mutations (`update`, `triggers`, `move`, `delete`) require membership in the memory's room; missing memory 404s
- [x] Talkativeness: members set their own, owners set any, values clamped to 0–100
- [x] `rooms/unread`: counts only messages past the client's `seen` cursor per room, skips the caller's own cards, `total` is the sum
- [x] Room background upload/serve/remove round-trips

**`test/cards.test.js`**

- [x] Card CRUD; updates/deletes by non-owners are silent no-ops (card untouched)
- [x] `cards/update profileId` is tri-state: absent keeps the pin, `null` unpins
- [x] Avatar fallback SVG; upload restricted to owner; uploaded PNG served
- [x] `cards/import` handles ST JSON and PNG (tEXt chunk); malformed PNG 400
- [x] `refs` lists every place a character is mentioned (rooms, memories, world keys)
- [x] Deleting a card with messages and scoped memories works

**`test/messages.test.js` — messages & SSE**

- [x] `say` posts as the caller's persona (`kind:'say'`); messages appear in `/api/room`
- [x] Message delete removes and broadcasts; re-delete 404s
- [x] `messages/delete` with `after:true` drops the message + every later room message (member-gated, image files unlinked per row) and broadcasts one `{type:'delete',after:id}` range event
- [x] `messages/update` rewrites text (empty 400); sys lines 400, non-members 403
- [x] `messages/swipe` regenerates an AI reply past the last variant (bounded history — the replaced message stays out of the prompt), flips back without a new LLM call, refuses say/sys messages and the first-variant boundary
- [x] Editing a swiped message updates the active variant's stored text
- [x] `/api/stream` requires auth, returns `text/event-stream`, and flushes headers on connect
- [x] `message` and `delete` events fan out to connected streams
- [x] `POST /api/typing` fans a `typing` event to room members only (non-members 403); AI replies bracket `typing` on → `message` → `typing` off
- [x] `/api/room` returns only the newest `MSG_PAGE` (100) messages + `hasMore`; `GET /api/messages?room=&before=` returns the contiguous older page
- [x] `POST /api/msgimg` accepts jpeg/png/webp ≤4MB with magic-byte sniffing (declared ext is a hint, tiny buffers don't crash the sniff), 403s when the uploader has no `img_worker` bound (`GET /api/imgsettings` exposes `hasWorker` so the composer hides the attach button) or isn't a member of the target room, and writes under `msgimg/<roomId>/` returning `<roomId>/<file>`; `GET /api/msgimg` is room-member-gated (anon 401, non-member 403); `say` stores the relative path but ignores a forged path (traversal, bare basename, or another room's file); `messages/delete` unlinks it
- [x] `rooms.img_keep` retention: attaching an image past the cap — or lowering the cap — unlinks the oldest files and clears `messages.image` so those rows degrade to plain text (the `image →` caption sys line already preserved the content); over-cap client picks are canvas-shrunk to fit before upload
- [x] `GET /api/imgsettings` returns the fixed caps + `hasWorker` to any member; `POST` 404s (the Images page is gone — policy is constants, the caption prompt is per-user `img_prompt` on the Tools page)
- [x] `/roll` resolves server-side as a system line (the command is never stored; `vs N` reports success/fail); `/ruling` is owner-only
- [x] `messages.stype` is the stored sys subtype (#491): rolls → `dice`, tool echoes → `tool`, memory notes → `mem` + the `mem_*` per-pass subtypes (memStype maps the leading word — extraction/state/audit/sweep/arc), recaps → `tldr` — the per-device chat-page toggles key off it

**`test/world.test.js` — lorebook**

- [x] Book and entry CRUD; CSV key strings split into primary/secondary keys
- [x] Partial entry updates work (missing fields don't clobber); key lists replaced wholesale
- [x] ST lorebook JSON import creates book + entries + keys; empty import 400
- [x] Room linking is owner-only; book deletion cascades entries/keys/links
- [x] Places: `place=1` entries are flagged, listed across books, and movable between books

**`test/memories.test.js`**

- [x] Create room-scoped and card-scoped memories; `card=-1`/`card=N` scoping
- [x] Update content/type/triggers/origin; `/api/lastmem` returns latest `origin='smart'`; clearing triggers promotes a memory to canon
- [x] `memories/move` toggles card↔room scope; delete unlinks and removes
- [x] `memories/dedupe` retires retold smart events under the newer telling; `user_sorted` rows are invisible to the sweep
- [x] `memories/link` merges chains by `created` regardless of drop direction

**`test/profiles.test.js` — connections & memory profiles**

- [x] Profile CRUD; first profile auto-activates; activate switches exclusively
- [x] `grp` grouping label round-trips (create/update trimmed/dup copies)
- [x] `POST /api/profiles/groups` — add/rename/delete; rename moves members (merges into an existing name), delete ungroups; freehand `grp` auto-registers; `GET /api/profiles` returns the group list
- [x] API key is never exposed by `GET /api/profiles` (`has_key` boolean only)
- [x] `/api/models` proxies the connection; bad URL → 502; missing URL → 400
- [x] `POST /api/profiles/test` fires a minimal chat call — typed fields work unsaved, a blank key falls back to the stored one, failures return `ok:false`
- [x] Memory profile CRUD; room assignment; deletion re-points rooms at another profile

**`test/tldr.test.js` — catch-up recaps**

- [x] Subscribing then opening the room posts a `Catch-up for <handle>` system line (cards_id_fk NULL) summarizing missed messages; the request goes out on the subscription's connection
- [x] Repeat opens with nothing new do not re-fire (watermark); a later missed line re-fires once and prior recap lines are excluded from the span
- [x] The span starts at the user's persona card's last line — lines they said themselves are not recapped; `brief` sets the one-sentence ask while `maxTokens` carries the output cap (default 0 = no `max_tokens` sent)
- [x] Subscribing mid-history recaps nothing (watermark seeds at subscribe); `tldr/delete` unsubscribes; unknown/foreign profile → 403; a cleared (NULL) profile disables the sub without error

**`test/generate.test.js` — generation (mock OpenAI-compatible endpoint)**

- [x] `/api/generate` assembles and posts the prompt: system message, `{{char}}` macro substitution, trailing `Name:` nudge
- [x] Human-lead steering: the nudge always carries `Answer <lastSpeaker>'s latest line.`; a last human line sharing no >3-char content word (member names excluded) with the ~6 real lines before it is a detected pivot and escalates the anchor to "just changed the subject — the earlier thread is done"; the standing "human player leads the conversation" clause sits in the instructions block
- [x] Leading `Name:` tag stripped from the reply; message stored as `kind:'ai'`; `genstats` recorded
- [x] Lines the model wrote for other members (`Name:` at line-start, name or nickname) are stripped; mid-line mentions stay
- [x] No AI member → 404; owner with no connection → 500 with a clear error
- [x] `ai_trigger: 'all'` fires replies after a say (talkativeness 100); `'named'` fires only when the character is mentioned — by card name or a `nicknames` alias; picked AIs reply one at a time, each seeing the previous reply
- [x] Prompt profiles: `prompt_order` reorders system blocks (missing keys slot into canonical position); `include_time` injects a current-time block below history
- [x] Untriggered memories are canon: inject under their own `Canon:` block every turn, never double-inject; triggered memories stay out when keywords don't match. Canon is manual-only — extraction hard-drops any smart bullet without trigger keywords
- [x] Trigger matching is whole-word (`king` ≠ `looking`, `kings` fires), phrase-matches comma-separated keywords, and scans a ~10-line recent window — a trigger that falls out of the window stops firing so dead topics decay out
- [x] Smart-memory extraction (mock endpoint): typed tags land (`[event]` ≠ flattened to `fact`), up to one memory per two excerpt messages per run (the ceiling rides the prompt; bullets past it are cut), trigger keywords parse, `(triggers: …)` labels are stripped not kept as keywords
- [x] Multi-memory arc filing: in one pass each memory files under the arc line immediately following it — never an earlier bullet's thread — and a trailing memory with no adjacent arc line stays top-level
- [x] Extraction windows skip mechanical system lines (`sys=1` — tool echoes, notices) but keep adjudication (`sys=2` — rolls/rulings); `sys=1` echoes don't advance the extraction interval either
- [x] `mem_activity` posts `memory →` sys=1 notes on extraction/state/sweep outcomes (sub-classed `mem_*` stypes); per-pass `mem_act_*` levels gate each pass (`off` mutes, `detail` posts ops text, state's `diffs` posts only added/changed/dropped keys; legacy `activityDetail` request flag still forces all passes to their top level)
- [x] `promptAppend` (`mem_prompt_append`) rides a custom prompt after the built-in default; unflagged text still replaces it outright
- [x] Extraction cadence: the context-threshold gate fires without the interval met; a failed pass doesn't advance `mem_last_messages_id_fk` — the next pass re-reads the whole span
- [x] Canon rewrite (`mem_runs` provenance): swiping an extracted reply retracts the old variant's run (self-supersede + `retracted` flag) and re-reads the window; flipping back restores the original rows verbatim with no LLM call; editing a message inside an extracted window re-reads it too
- [x] `llmCall` resilience: empty/truncated extraction output retries once with a brief-answer nudge; every attempt logs a `prompt_logs.warn` row (`empty`), and persistent failure still no-ops with the warn rows as evidence; `api_profiles.extra_body` JSON merges into request bodies (caller fields win)
- [x] Extraction skips are diagnosable: a room whose memory profile can't reach the LLM (no extraction profile picked) writes a `mem-skip` `prompt_logs` row with the reason in `warn`, once per reason-change
- [x] `prompt_logs` retention trims to the newest 500 per room; `GET /api/promptlog` fetches up to `n=500` while the Log tab's default page stays 25
- [x] Thinking-model usage: `completion_tokens_details.reasoning_tokens` (and the flat `reasoning_tokens` alias) land on the log row + genstats, shown as `(N thinking)` in the Log tab
- [x] Scene-state: rows inject as a `Scene (as of … — sampled state, may be stale; the live chat wins)` block, never canon; the pass diffs a keyed JSON set (changed → supersede, absent → tombstone), inverts container-keyed occupant claims into per-member rows (dropping the container row; the model's own member row wins — a member leaving supersedes their own key), and fuzzy-chains a renamed subject key
- [x] Extraction is pure-ADD — a stray `[supersede]` tag stores without retiring (live memories ride the prompt as context only); untagged retellings of a live event auto-dedupe by trigger overlap — but not on shared possessive fragments alone
- [x] Reply-context pin: a generated reply stores `mem_ctx` `{m,a}` (injected memory + arc ids); a swipe variant carries `m`/`a`, and the folded variant 0 inherits the original's pin
- [x] Per-type caps tombstone the oldest live memory of that type when consolidation can't merge; cap pressure runs the scripted dedupe sweep first
- [x] Dormancy pruning tombstones triggered memories that stop firing into prompts; firing stamps `last_fired` and resets the clock; canon and user memories are exempt
- [x] LLM sweep (`mem_sweep`) merges duplicates on its own profile and `sweepEvery` cadence, and proposes threads: `[arc-done]` lands a resolved chapter folding the cited beats — or resolves a matching *open* thread in place — `[arc-open]` opens one
- [x] Arcs: API create/resolve/delete lifecycle (`origin='user'`); open threads inject under `Open threads:`; `[arc-open]`/`[arc]`/`[arc-close]` extraction tags drive `room_arcs` (`origin='smart'`); variant titles advance the open thread instead of duplicating
- [x] Spontaneous chat sweep (#231): a chat-profile-linked room goes quiet past `chat_after` → an AI member posts through the normal path with the spontaneity nudge in the last prompt message; `chat_max_chain` caps the monologue; unlinked rooms stay silent
- [x] Arc consolidation: resolving writes a chronicler summary, folds only the smart memories the member-selection pass names as beats of the thread (`room_arcs_id_fk`; an unrelated memory in the same span stays top-level — the selection is content-picked, not positional), the folded detail's trigger pulls `Earlier events:` headline + indented detail into the prompt, and a memory dated after the close anchor can never fold (both the `arcs/resolve` and cap-drop paths anchor the close — a cap-drop's fold window ends at the arc's last activity, not the drop moment); `GET /api/memories` returns `arc_title` so the Memories tab renders the fold as a `story ▸` link
- [x] Extraction files the run's memory under the first `[arc*]` line that follows it — the write-time link so beats land under their thread without waiting for close
- [x] `mem` SSE events mark an extraction pass (`phase:'start'` and `phase:'done'` for every pass that reaches the model)
- [x] Scene state: keyed-set passes diff against live rows (supersede/tombstone/keep), occupant-keyed container rows are re-keyed or dropped, renamed subjects fuzzy-chain, clock-time keys are dropped
- [x] State audit budget: the audit request spends the profile generation budget (`genBudget`) — an unlimited profile lands the connection ceiling instead, never a negative `max_tokens` on the wire (`applyCeilings` omits non-positive values)
- [x] Stale snapshot (>30min) re-runs the pass before a reply and on `GET /api/room` — a ≥45min-quiet room opened carries the `MEM_STATE_LAPSE` drift note measured to the view
- [x] Arc close retitles the record from the chronicler's `Title:` line (beats drift while titles stay fixed); the line is stripped from the summary, and a same-name title is a no-op
- [x] `mem_recent` recency grace: the newest N triggered memories inject without a keyword hit (0 disables; state/canon excluded)
- [x] Stale-scene refresh (`refreshStaleState`): a >30min-old snapshot + new messages re-runs the pass inside generation; a ≥45min silence prepends the `MEM_STATE_LAPSE` drift instruction (elapsed gap + plausible repositioning) so characters can have "moved" during quiet hours
- [x] Chat images: the caption posts into the room as a `sys: image → <caption>` line (grey, extraction-skip) and rides history as its own message — one describe call through the **uploader's** bound `img_worker` connection, cached in `image_desc`— no `image_url` parts ever reach a reply request (direct attach for VL connections is a deferred feature)

**`test/users.test.js`**

- [x] `GET /api/users` lists seeded users; self-delete and unknown-handle delete refused (400)
- [x] `users/delete` and authenticated `register` are admin-only (first registered user); non-admin → 403
- [x] `world` entry create/update/delete requires owning the entry's book — users can't write into each other's lorebooks

**`test/update.test.js` — update check (mock GitHub API via `BOLLOCKS_GH_API`)**

- [x] `cmpVersion` ordering: stable beats prereleases of the same numbers; `beta.3 > beta.2`; numeric (not lexical) prerelease bumps
- [x] stable = `releases/latest`; no release yet (404) → `latest: null`, not an update
- [x] beta = newest `vX.Y.Z-beta.N` prerelease only (stable/alpha releases skipped)
- [x] nightly = dev tip commit (short sha + message + link); `update` is true/false, null when the running build has no git sha to compare
- [x] branch = origin branch list for the picker, then a named ref's tip like nightly (`?branch=`); junk ref names 400 before they reach git or the GitHub path; `?fresh=1` bypasses the 5-min GitHub response cache (a moved branch tip shows without waiting it out)
- [x] unknown channel falls back to stable; the route requires a session (401 otherwise)
- [x] `overlayDir` (the tarball self-update's file sync): adds, replaces, and deletes to mirror the staged tree; `data/`, `node_modules`, `.deploy-sha` are preserved
- [x] `update/pull`: bogus channel 400, `branch` without/with malformed `branch` 400, non-admin 403, unauthenticated 401 (the happy path stays manual — it runs git/tar against the real install)

**`test/stt.test.js` — dictation sidecar (mock Whisper endpoint via `BOLLOCKS_STT_URL`)**

- [x] `GET /api/stt` reports enabled when the sidecar answers its probe
- [x] `POST` forwards audio as multipart to `/v1/audio/transcriptions` and corrects member names in the transcript
- [x] Non-members and empty bodies are refused
- [x] Unconfigured (`BOLLOCKS_STT_URL` unset): probe reports disabled, transcription 400s

**`test/tools.test.js` — reply-path function tools (mock searx backend)**

- [x] `toolsFor` collapses `tool_conns`-bound tools into the single `use_tool` catalog def (no owner/bindings → none; binding is per-connection; an unbound direct `tool_call` is rejected); `use_tool` no-name index returns full defs (name/description/schema), describe/required-param validation covered
- [x] `runTool` returns text for unknown tools and malformed args instead of throwing
- [x] `get_time` returns UTC ISO and honours an IANA `timezone` arg (bad zone → error text)
- [x] `github` (mock api via `BOLLOCKS_GITHUB_API`) — info/tree/file (base64-decode, dir path lists it)/issues (PRs filtered out)/pulls/commits; errors name bad repo shape, missing path, unknown action and 404 (public-only note)
- [x] `generate` runs the loop end-to-end: model emits `tool_calls` → tool result rides back as a `role:'tool'` message on the next request → final content lands; hops logged as `reply-tool`; each tool result posts as a sys message unconditionally (per-device display is the chat-page sys toggles)
- [x] `search_backends` settings entries round-trip via `POST /api/tools/backend` + `backend/delete`
- [x] spec-backed search backends: `{{query}}`/`{{count}}` URL template + auth header + dotted results path resolve any JSON search API (validation + end-to-end reply loop)
- [x] `web_search` resolves the owner's stored search backend with no env vars set
- [x] `web_search` names its failure: no backends → "not set up" (points at Tools page / env vars); every backend dead → error listing each by name; mixed → honest `No results.` plus which backend failed
- [x] `GET /api/tools` — registry names+descriptions+parameter schemas, per-user search connections, env flags
- [x] `tools/params` saves/resets built-in param overrides (unknown tool/param rejected); `toolsFor` merges overrides into defs per user without touching the registry
- [x] `tools/prompt` stores the per-user tool-use instruction override (non-text and >12,000 chars rejected; blank restores the built-in, which `GET /api/tools` ships as `toolPromptDefault`); a custom prompt replaces the built-in instruction in the generated system prompt while the bound-tool recall pointer still rides after it
- [x] `proc_profile_id`+`proc_prompt` distills the raw result through the cheap profile end-to-end (tool message carries the distilled text; params-only updates preserve config); `tools/config` sets/clears built-in processing with validation
- [x] custom tools join the `use_tool` index per-user via the same `tool_conns` binding (no-name list + describe expose their schema; other users' tools invisible)
- [x] `tools/connTools` — the invocation gate transposed for the Connection page: one call rewrites a connection's tool set (removed elsewhere, added to the named ones), unknown tools 400, foreign profile 404, empty set unbinds everywhere
- [x] Direct call style — `api_profiles.tool_direct` flags a connection for real function defs in the request (name + schema only, function descriptions stripped; `use_tool` kept as index with its description); end-to-end a direct `get_time` call runs in one hop; catalog connections unchanged; `tools/style` flags round-trip via `GET /api/tools` (guards: 404 foreign profile, 400 bad style)
- [x] Empty reply resilience — a no-calls/no-content response re-asks once before failing (extra `empty — retrying` warn row); an empty after tools ran posts `couldn't reply — it returned nothing mid tool-call`, and `/continue` then steers the retry to resume the call (plain failures keep the generic nudge)
- [x] `runTool` executes custom HTTP calls: `{{param}}` URL-encoding, static headers, args-as-JSON body on POST, unknown/bad-config errors as text
- [x] `POST /api/tools` validation (built-in name clash, bad name/url/description, duplicates) + update/delete round-trip + per-user isolation (bob can't see or edit admin's)
- [x] End-to-end: model calls a custom tool → server hits the configured URL → result feeds back as `role:'tool'`

**`test/acp.test.js` — ACP agent members (fake agent: `test/fake-acp-agent.js`)**

- [x] A `named`-trigger mention spawns the card's `acp_command` and lands its reply as an AI message
- [x] `session/update` tool calls post/update `Name → verb → title` sys lines (stype `tool`)
- [x] Agent `fs/read_text_file` runs server-side confined to `acp_cwd`
- [x] `session/request_permission` holds for `/allow` (grants) and `/deny` (refuses); `/allow` with nothing pending 400s; `/stop` sends `session/cancel`

## `test/pngcard.test.js` — card parser units

- [x] `extractCardJson`: tEXt `chara`, zTXt (deflate) `chara`/`ccv3`; junk/missing/garbage chunks → `null`
- [x] `normalizeCard`: v2 (`data`-wrapped) and v1 (flat) shapes; string→array tags; field defaults

## `test/exe.test.js` — standalone-exe packaging (`--build-sea`)

- [x] `scripts/lib/zip.mjs` `zipStore` emits a parseable store-only archive (external `tar -tf` when present, else central-directory structure)
- [x] `files.js` `PUB` resolves in repo layout (the flattened-VFS fallback path a SEA needs stays valid)
- [x] `node:sea` imports and `isSea()` is false outside a SEA — the runtime guards in `db.js`/`server.js`/`update.js` are safe on plain installs
- The full `node --build-sea` build + binary smoke run is exercised manually / in release tooling, not CI

## Remaining soft spots (deliberate, documented)

- `GET /api/avatar` serves any card's avatar to any logged-in user (no room scoping — images aren't sensitive and `<img>` can't send headers). Responses carry `Cache-Control: private, max-age=3600`; uploads bust it via the client's `&t=` param.
- `GET /api/users` lists all handles to any logged-in user — needed by the member-invite picker; handles aren't secret.
- World books are readable by everyone (the list is a shared resource); only *writing* into a book is owner-scoped.
- `users.admin` is a real column now (multi-admin shipped) — the first registered user is still backfilled as admin.

## Deliberately not covered

Tracked as [#147](https://github.com/XanthiaJo/BOLLOCKS/issues/147): real
LLM output (the mock endpoint covers the request/response contract; a
real-model check belongs in a manual smoke script), browser-side behavior
(401→login redirects, localStorage — needs a DOM; asserted indirectly via
the contract tests), `scripts/` maintenance utilities (interactive, need
SSH/live server), theme/CSS correctness, the Android WebView shell (CI
builds the APK; no runtime tests).

## Running

```bash
npm test                      # everything (each file gets its own server)
node --test test/auth.test.js # one suite
UPGRADE_FROM=origin/beta npm test     # pin upgrade sources
```

`test/helpers.js` provides the shared harness: `boot(dataDir, env)` (spawn
server + session-keeping client), `mockLLM()`, `pngCardBuffer()`, `rawPath()`
(unnormalized paths for traversal tests), `openStream()` (SSE reader),
`until()` (poll for async fan-out),
`pub(s)` (unauthenticated client), `asUser(s, handle)` (run as another user).
It also sets a throwaway `BOLLOCKS_DATA` for the test parent process itself —
suites that import `src/` modules directly (e.g. `update.test.js`) would
otherwise open and migrate the repo's real `data/app.db` at import time.
An explicit `BOLLOCKS_DATA` in the environment still wins.
