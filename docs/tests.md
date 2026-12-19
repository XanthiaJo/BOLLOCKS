# Test coverage

What `npm test` (`node --test test/*.test.js`) actually covers, per file.
All tests run against real spawned servers on isolated `BOLLOCKS_DATA` dirs —
no mocking of the app itself, only of the external LLM endpoint.

## `test/api-contract.test.js` — frontend↔backend contract (static)

- [x] Parses every `api()`/`get()` call in `public/` (>40 found) and the router table in `server.js` (>40 routes)
- [x] Every frontend call hits a route that exists, with the right HTTP method
- [x] Every field the frontend sends is read by the matching handler (catches dead parameters and typos)

## `test/upgrade.test.js` — schema migrations (functional)

- [x] Fresh DB boots, populates every link table via the real API, reboots cleanly
- [x] `PRAGMA integrity_check` + `foreign_key_check` clean; no FKs pointing at renamed/missing columns
- [x] Upgrading a populated DB from `origin/dev` (and beta/master when bootable) loses zero rows
- [x] Migrations are idempotent — second boot changes neither schema nor row counts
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
- [x] Avatar fallback SVG; upload restricted to owner; uploaded PNG served
- [x] `cards/import` handles ST JSON and PNG (tEXt chunk); malformed PNG 400

**`test/messages.test.js` — messages & SSE**

- [x] `say` posts as the caller's persona (`kind:'say'`); messages appear in `/api/room`
- [x] Message delete removes and broadcasts; re-delete 404s
- [x] `messages/update` rewrites text (empty 400); sys lines 400, non-members 403
- [x] `messages/swipe` regenerates an AI reply past the last variant (bounded history — the replaced message stays out of the prompt), flips back without a new LLM call, refuses say/sys messages and the first-variant boundary
- [x] Editing a swiped message updates the active variant's stored text
- [x] `/api/stream` requires auth, returns `text/event-stream`, and flushes headers on connect
- [x] `message` and `delete` events fan out to connected streams
- [x] `/api/room` returns only the newest `MSG_PAGE` (100) messages + `hasMore`; `GET /api/messages?room=&before=` returns the contiguous older page

**`test/world.test.js` — lorebook**

- [x] Book and entry CRUD; CSV key strings split into primary/secondary keys
- [x] Partial entry updates work (missing fields don't clobber); key lists replaced wholesale
- [x] ST lorebook JSON import creates book + entries + keys; empty import 400
- [x] Room linking is owner-only; book deletion cascades entries/keys/links

**`test/memories.test.js`**

- [x] Create room-scoped and card-scoped memories; `card=-1`/`card=N` scoping
- [x] Update content/type/triggers/origin; `/api/lastmem` returns latest `origin='smart'`; clearing triggers promotes a memory to canon
- [x] `memories/move` toggles card↔room scope; delete unlinks and removes

**`test/profiles.test.js` — connections & memory profiles**

- [x] Profile CRUD; first profile auto-activates; activate switches exclusively
- [x] API key is never exposed by `GET /api/profiles` (`has_key` boolean only)
- [x] `/api/models` proxies the connection; bad URL → 502; missing URL → 400
- [x] Memory profile CRUD; room assignment; deletion re-points rooms at another profile

**`test/generate.test.js` — generation (mock OpenAI-compatible endpoint)**

- [x] `/api/generate` assembles and posts the prompt: system message, `{{char}}` macro substitution, trailing `Name:` nudge
- [x] Leading `Name:` tag stripped from the reply; message stored as `kind:'ai'`; `genstats` recorded
- [x] Lines the model wrote for other members (`Name:` at line-start, name or nickname) are stripped; mid-line mentions stay
- [x] No AI member → 404; owner with no connection → 500 with a clear error
- [x] `ai_trigger: 'all'` fires replies after a say (talkativeness 100); `'named'` fires only when the character is mentioned — by card name or a `nicknames` alias
- [x] Smart-memory extraction (mock endpoint): typed tags land (`[event]` ≠ flattened to `fact`), one memory per run, trigger keywords parse
- [x] `llmCall` resilience: empty/truncated extraction output retries once with a brief-answer nudge; every attempt logs a `prompt_logs.warn` row (`empty`), and persistent failure still no-ops with the warn rows as evidence; `api_profiles.extra_body` JSON merges into request bodies (caller fields win)
- [x] Untriggered memories are canon: inject under their own `Canon:` block every turn, never double-inject; triggered memories stay out when keywords don't match
- [x] Trigger matching is whole-word (`king` ≠ `looking`, `kings` fires) and scans the full fetched history, not just recent lines
- [x] Arcs: API create/resolve/delete lifecycle (`origin='user'`); open threads inject under `Open threads:`; `[arc-open]`/`[arc]`/`[arc-close]` extraction tags drive `room_arcs` (`origin='smart'`)
- [x] Arc consolidation: resolving writes a chronicler summary, folds the span's triggered smart memories (`room_arcs_id_fk`), and the folded detail's trigger pulls `Earlier events:` headline + indented detail into the prompt

**`test/users.test.js`**

- [x] `GET /api/users` lists seeded users; self-delete and unknown-handle delete refused (400)
- [x] `users/delete` and authenticated `register` are admin-only (first registered user); non-admin → 403
- [x] `world` entry create/update/delete requires owning the entry's book — users can't write into each other's lorebooks

**`test/update.test.js` — update check (mock GitHub API via `BOLLOCKS_GH_API`)**

- [x] `cmpVersion` ordering: stable beats prereleases of the same numbers; `beta.3 > beta.2`; numeric (not lexical) prerelease bumps
- [x] stable = `releases/latest`; no release yet (404) → `latest: null`, not an update
- [x] beta = newest `vX.Y.Z-beta.N` prerelease only (stable/alpha releases skipped)
- [x] nightly = dev tip commit (short sha + message + link); `update` is true/false, null when the running build has no git sha to compare
- [x] unknown channel falls back to stable; the route requires a session (401 otherwise)

## `test/pngcard.test.js` — card parser units

- [x] `extractCardJson`: tEXt `chara`, zTXt (deflate) `chara`/`ccv3`; junk/missing/garbage chunks → `null`
- [x] `normalizeCard`: v2 (`data`-wrapped) and v1 (flat) shapes; string→array tags; field defaults

## Remaining soft spots (deliberate, documented)

- `GET /api/avatar` serves any card's avatar to any logged-in user (no room scoping — images aren't sensitive and `<img>` can't send headers). Responses carry `Cache-Control: private, max-age=3600`; uploads bust it via the client's `&t=` param.
- `GET /api/users` lists all handles to any logged-in user — needed by the member-invite picker; handles aren't secret.
- World books are readable by everyone (the list is a shared resource); only *writing* into a book is owner-scoped.
- `users.admin` is a real column now (multi-admin shipped) — the first registered user is still backfilled as admin.

## Deliberately not covered

Tracked as [#147](https://github.com/XanthiaJo/BOLLOCKS/issues/147): real
LLM output, `maybeSummarize` cadence edge cases, browser-side behavior,
`scripts/` utilities, theme/CSS correctness.

## Running

```bash
npm test                      # everything (each file gets its own server)
node --test test/auth.test.js # one suite
UPGRADE_FROM=origin/beta npm test     # pin upgrade sources
```

`test/helpers.js` provides the shared harness: `boot(dataDir, env)` (spawn
server + session-keeping client), `mockLLM()`, `pngCardBuffer()`, `rawPath()`
(unnormalized paths for traversal tests), `until()` (poll for async fan-out),
`pub(s)` (unauthenticated client), `asUser(s, handle)` (run as another user).
It also sets a throwaway `BOLLOCKS_DATA` for the test parent process itself —
suites that import `src/` modules directly (e.g. `update.test.js`) would
otherwise open and migrate the repo's real `data/app.db` at import time.
An explicit `BOLLOCKS_DATA` in the environment still wins.
