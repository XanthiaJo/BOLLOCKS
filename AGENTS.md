# AGENTS

Guidance for coding agents working in this repository.

## Project overview

BOLLOCKS (Bots' Own Lore Logic & Open Chat Konversation System) is a multiplayer group-chat server that mixes AI characters and humans. The server owns all state (SQLite + the LLM connection) and exposes a thin HTTP + SSE API consumed by plain HTML/JS pages. There is no build step and no framework anywhere.

## Where to look (task → doc)

This file is the index + the rules that apply to every task. Depth lives
in `docs/` — read the row matching your task, not everything:

| Working on… | Read first |
|---|---|
| Routes, permissions, request flow, schema, generation/extraction | `docs/backend.md` |
| Any frontend page, component, or styling | `docs/style.md` |
| Tables/columns/migrations | `docs/database.md` + the `CREATE TABLE` block in `db.js` |
| Memory system (kinds, scoping, extraction, arcs, supersede) | `docs/memories.md` |
| Test suite shape or coverage gaps | `docs/tests.md` |
| Files over ~400 lines | `docs/refactors.md` |
| What's planned / shipped | `docs/roadmap.md` |
| Android shell | `docs/android.md` |
| Old schema proposals (historical) | `docs/schema.md` |

## Where things live (file map)

### `src/` — Node.js backend (ES modules)

| File | Purpose | Key exports / sections |
|---|---|---|
| `server.js` | Thin HTTP shell: merges route tables, request gates, static file serving | `router` merge of `src/routes/*`; unauthenticated-API 401 gate; static-file gate |
| `routes/` | Route tables by domain, each `export default { 'METHOD /path': handler }`: `auth` (login/logout/register), `users` (me/persona + admin user management), `memories`, `world` (lorebook), `cards`, `rooms` (rooms/members/backgrounds/room view — newest `MSG_PAGE` messages + `hasMore`; older pages via `GET /api/messages?room=&before=` — `rooms/unread` per-device unread counts), `profiles` (api+mem profiles, models), `chat` (stream/say/generate/messages/genstats — `/roll` and `/ruling` slash commands resolve server-side in `say` and post as system messages; dice in `src/lib/dice.js`; `messages/update` edits text, `messages/swipe` flips/regenerates ST-style reply variants stored in `messages.swipes`/`swipe_idx`; `POST /api/msgimg` stores a chat image under `MSGIMG_DIR` and `say` carries its filename in `messages.image`, `GET /api/msgimg?id=` serves it to room members only; `GET`/`POST /api/imgsettings` read/write the server-wide upload policy in `meta.img_settings` (GET open to members — the composer reads caps — POST admin-only)), `stt` (dictation: forwards audio to `BOLLOCKS_STT_URL`'s OpenAI-shaped `/v1/audio/transcriptions`, corrects member names; `GET` reports a reachability probe), `update` (sidebar update check + pull-to-update: stable/beta/nightly channels + a `branch` pseudo-channel that lists origin branches and pulls a caller-named ref — git fast-forward, tarball overlay, or binary swap for standalone exes), `tools` (tool registry listing + custom_tools CRUD — moved out of `profiles`), `tldr` (catch-up recap subscriptions — per-room connection/len + the read for the TLDR page) | |
| `lib/util.js` | Request/response helpers | `send`, `readBody`, `cookieToken`, `auth(req)` |
| `lib/access.js` | Permission helpers for route handlers | `roomOwnerOnly`, `roomMember`, `memoryShared`, `isAdmin`, `worldEntryOk` |
| `lib/sse.js` | Server-Sent Events fan-out | `streams` map; `push(roomId, evt)` |
| `lib/files.js` | Filesystem locations | `PUB`, `CARDS_DIR`, `BG_DIR`, `MSGIMG_DIR` (created on import) |
| `lib/version.js` | Server version identity (package.json version + git/`GIT_SHA` commit) | `VERSION`, `SHA` |
| `db.js` | SQLite (`node:sqlite` `DatabaseSync`) at `data/app.db`: schema, migrations, auth/session helpers, seed data | `db` (shared handle); `hash`/`verify` (scrypt); `createUser`/`login`/`userForToken`; `activeProfile(userId)`; `MSG_SQL` (canonical messages SELECT — derives `kind` + `stype` sys-subtypes for the chat-page sys toggles); `MIGRATIONS` (named-step chain — append-only, idempotent, `MIGRATION_CAP`-bounded; applied steps log to `schema_migrations`); `migrateSchema()`; `seed()` |
| `generate.js` | Reply generation + prompt assembly (server-side only; API keys never reach clients) | `generateReply(roomId, card, beforeId, nudge)` — builds system prompt (card fields + world entries + memories + history), calls `{apiUrl}/chat/completions`; `genStats` (per-room last-request stats for the prompt inspector); every tool result posts as a `sys=1` system message (per-device display via chat-page sys toggles) |
| `chatsweep.js` | Spontaneous AI speech (#231) — periodic idle sweep for rooms linked to a `chat_profiles` preset | `chatSweepTick()` — after `chat_after`s silence (+`chat_jitter`), one AI member wins a talkativeness roll and replies via `generateReply` + the spontaneity nudge; `chat_max_chain` caps AI monologues; `startChatSweep()` runs it from `server.js` (`BOLLOCKS_CHATSWEEP_MS` interval, default 60s) |
| `tldr.js` | Catch-up recaps — a subscribed user opening a room gets a "Catch-up for \<handle\>" system line summarizing what they missed | `maybeTldr(userId, roomId)` — fires from `GET /api/room`; span = messages after the user's persona card last spoke, floored at the `user_tldr` watermark, gated by the sub's `min_msgs` threshold (default 6), minus prior `Catch-up for` lines; `TLDR_LEN` presets (brief/short/detailed prose shape — the token cap is the sub's `max_tokens`, 0 = uncapped); the subscription's `api_profiles_id_fk` (must be the user's own) picks the connection |
| `memwriter.js` | The memory-writer — background extraction passes after messages land | `maybeSummarize(roomId)` — smart-memory extraction (typed bullets, `[arc*]`/`[supersede]` tags, caps, dormancy, scripted sweep, optional LLM sweep); `maybeUpdateState` — scene-state snapshot; `refreshStaleState` — pre-reply re-pass on >30min-stale snapshots, carrying a `MEM_STATE_LAPSE` drift note after ≥45min silence so the scene advances plausibly over quiet hours; `maybeLlmSweep` — periodic LLM dedupe + retrospective thread proposals; `consolidateArc(roomId, arcId)` — thread close-out summary + LLM-selected memory folding (extraction already files the run's memory under the arc line that follows it; the close pass mops up unlinked candidates inside the span — the model names which are beats of the thread, unparseable replies fold nothing, outcome logs to console) |
| `lib/llm.js` | Shared LLM plumbing | `llmFetch` (`/chat/completions` POST boilerplate + `api_profiles.extra_body` merge), `llmCall` (logged call + one "be brief" retry on empty/truncated/parse-fail — a `length` truncation retries at 2× `max_tokens`; each attempt's `warn` lands in `prompt_logs`), `tok` (chars/4 estimate), `logPrompt` (per-room request log, newest 500) |
| `lib/tools.js` | Function tools for the reply path | `TOOLS` registry (name → OpenAI tool def + `run`): `web_search` + `get_time` (UTC / IANA-tz clock — models don't know "now"), `toolsFor(conn)` (profile's `tools` JSON ∩ registry + owner's `custom_tools` → collapsed into a single `use_tool` def; the `tool_use` PROMPT_BLOCK ('Functions' section, only when tools are enabled) is a one-line pointer and `use_tool` itself serves the index — no name returns every enabled tool's full def (name/description/schema), `describe:true` returns one schema), `runTool` dispatcher (`use_tool` resolves the inner name, validates required params, delegates; registry else the user's custom HTTP tool). `web_search` backend chain: the owner's `users.settings.search_backends` entries (api_url sniffs tavily.com vs SearXNG base) → `BOLLOCKS_TAVILY_KEY` → `BOLLOCKS_SEARX_URL`; each falls through on error/empty — and the tool names what went wrong (no backends configured, or which named backend failed) instead of a bare `No results.` Custom tools: `custom_tools` rows `{method,url,headers,body}` with `{{param}}` templating (URL-encoded in url, raw in body; write methods default to a JSON args body), response text ≤4k chars — read/fetch only, no app-state mutation. Optional per-tool extra: `proc_profile_id`+`proc_prompt` (custom config, or `users.settings.tool_cfg` for built-ins via `POST /api/tools/config`; blank prompt → `PROC_DEFAULT`) distill the raw result through a cheap model (`tool-process` prompt-log kind) before it reaches the calling AI |
| `lib/memprompts.js` | Memory prompts + profile plumbing | `MEM_EXTRACT_PROMPT`, `MEM_ARCS_SUFFIX`, `MEM_SWEEP_PROMPT`, `MEM_STATE_PROMPT`, `MEM_PROFILE_FIELDS`, `PROMPT_BLOCKS`, `memProfileFor(room)` |
| `lib/pngcard.js` | SillyTavern character-card import | `extractCardJson(pngBuf)` (tEXt `chara` chunk); `normalizeCard(raw)` (ST v1/v2 → our columns) |
| `lib/vision.js` | Chat-image plumbing — the "vision bridge" | `IMG_MIME`/`IMG_MAX_BYTES` caps (jpeg/png/webp, magic-byte sniffed); `imgSettings()` (server-wide `meta.img_settings` JSON policy — on/off, maxMB, allowed types, autoDescribe, directAttachN, descPrompt; tuned on /imagesettings.html); `imageDataUrl(file)` (stored file → data URL for an `image_url` part); `visionProfile(userId)` (the user's `is_vision`-flagged profile — most recently active wins); `describeImage(msg, roomId)` (one caption call through the **uploader's** vision profile, cached on `messages.image_desc` — callers degrade to a bare `[image]` marker when no vision profile exists or `autoDescribe` is off) |

### `public/` — frontend, static files served by `server.js` (no bundler)

| File | Purpose |
|---|---|
| `login.html` | Login page — the ONLY file served without a session. Self-contained (inline CSS/JS); stores token in `localStorage.mp_token`, redirects to `/` |
| `index.html` + `js/app.js` | Chat page: room-name header, room `select.hd-select` picker at the top of the left sidebar (Rename/Delete for owned rooms + `+ New chat` beneath it), Members/Options/Debug tabs below via `initSidebar` (Options holds chat settings + per-device toggles — composer buttons, and the sys-line-type sliders backed by `mp_sysshow`; section markup is injected by app.js), SSE live updates. `app.js` is the hub (shared state, `loadRoom` + the SSE dispatch, room/member chrome, `start()`); feature code is split into plain script-scope siblings that share app.js's globals — `js/msglist.js` (message list + edit/swipe + paging + mini-markdown), `js/composer.js` (typing indicator, slash-command palette, `say()`, NPC ▸ picker), `js/debug.js` (prompt log + prompt-token inspector), `js/roomopt.js` (world/memory/trigger/context/bg/talkativeness pickers), `js/emoji.js` (emoji popover, desktop only — hidden under `--mob`). Composer buttons are toggleable (`mp_tools`); `js/tts.js` reads AI replies aloud via `speechSynthesis`; `js/stt.js` is the dictation mic (MediaRecorder → `/api/stt`, transcript into the composer; button hides when no STT backend). `js/badge.js` (loaded on every page) drives the installed-PWA app badge + sidebar `.un` counts from the per-device `mp_seen` read cursor via `POST /api/rooms/unread`; installability comes from `manifest.webmanifest` + `sw.js` (deliberately cache-free) + `icons/` |
| `characters.html` + `js/characters.js` | Card dropdown (`select.hd-select`, in the header's dropdown row) + editor + creation wizard, avatar upload with in-browser crop; ★ Persona/Delete sit in the cvbtns for the picked card |
| `world.html` | Lorebooks — single page, header via `initHead`: title, Books/Places pills, then the book `<select>`: **Books** picks a book then its entries (`?id=<book>` deep-links a book); **Places** is the guided set-dressing editor — a place compiles to a world entry flagged `place=1` (comment = place name, `content` = "The X contains …", primary keys = place name + every item name). Link a book to a room in chat settings |
| `memories.html` + `js/memories.js` | Memory browser, header via `initHead`: title, then the room `<select>` + Smart toggle row (manual vs extracted; a memory with no triggers = canon, always injected; a folded memory shows a `story ▸` tag naming + linking to its arc). Card-scoped memories are still assignable in editors/move dialogs but no longer browsable by card (`card=0` = shared only). `stories.html` + `js/stories.js` | Story threads (arcs), header via `initHead`: title, then the chat `<select>` + Smart toggle by `room_arcs.origin` (opened by you vs by extraction). `memsettings.html` + `js/memsettings.js` | Memory profiles page (nav: "Memory profiles"): `select.hd-select` picker in the header dropdown row (Delete beside it) → `class="panel settings"` accordion editor. `js/memprofiles.js` | Profile-editor code shared by both pages — it ends by calling the page's own `load()` |
| `connection.html` + `js/connection.js` | Profiles page, header via `initHead`: title, Connection/Injection pills, then the `select.hd-select` profile dropdown with Make active/Duplicate/Delete beside it: Connection = API profiles — OpenAI-compatible url/model/key/headers/context/extra_body/tools + an Enable-reasoning checkbox (off by default — unchecking writes `reasoning.enabled:false` into extra_body); profiles group into `<optgroup>`s by the optional `grp` label (names persist in `users.settings.conn_groups`, managed via `POST /api/profiles/groups` + the Groups button); Injection = prompt_profiles — prompt-assembly presets incl. prompt order |
| `chatsettings.html` + `js/chatsettings.js` | Chat profiles page (nav: "Chat profiles"): `select.hd-select` picker in the header dropdown row (Delete beside it) → settings accordion editor; presets of chat-behavior settings — spontaneous speech (#231) first; `js/chatprofiles.js` is its editor |
| `settings.html` | Settings landing tab — index of the settings sections, standard `main`+`initHead` page (static page, inline JS) |
| `tools.html` + `js/tools.js` | Settings subtab — one `.panel` listing every tool: name as an `h4.toolh` heading (built-in vs yours badge) + description/params/enable hint. Params are read-only until **Edit** → input rows (`+ parameter`/remove on custom tools only; built-in param names are locked since `run()` destructures them — type/required/description save as per-user `users.settings.tool_params` overrides via `POST /api/tools/params`, Reset restores; custom params go through `tools/update`). Connections are expandable `.acc` panels — web_search gets one per `users.settings.search_backends` entry + env fallbacks with inline add/remove; custom tools get one `endpoint` panel (headers/body template + Processor line + Edit/Delete); the editor adds a Result-processor (profile + instruction) field, and built-ins get a read/Edit **Result processing** block (`tools/config`). Editor panel sits under the header; CRUD via `src/routes/tools.js`; standard `main`+`initHead` page |
| `tldr.html` + `js/tldr.js` | Settings subtab — one `.panel.settings` editor per room the user sits in (`.edhead` room title + Off/Cancel/Save bar, per-room `data-save`/`data-cancel` globals): `.settings .row`s for connection picker (their own `api_profiles`), length preset (brief/short/detailed), Max tokens cap (0 = uncapped), Min missed lines threshold; CRUD via `src/routes/tldr.js` |
| `imagesettings.html` + `js/imagesettings.js` | Image-upload policy (admins only — appears as an Images subtab for `me.admin`, `POST /api/imgsettings` 403s non-admins): server-wide switches for chat image attachments — on/off, max size, allowed types, the caption bridge (autoDescribe + prompt override) and the direct-attach window |
| `admin.html` + `js/admin.js` | User management (admins only — appears as an Admin subtab for `me.admin`, page and routes both 403/bounce non-admins): list users, create, edit handle/email, reset password (kills sessions), promote/demote admin (last admin protected), delete via cascade |
| `js/layout.js` | Shared shell injected into every page: top nav (`NAV` — settings pages collapse under one Settings entry) + sidebar toggles + version badge. `mpSettingsTabs()` exposes the `SETTINGS` section list for `initHead`'s `nav:` row (Admin appended for `me.admin`). Helpers: `mpOpenEditor`/`mpCloseEditor`/`mpFlashSaved`, `activateProf`, `initSidebar` (chat info panel in the left `#sidebar`; there is no right sidebar), and `rprofRow()` — the single builder for browse/action list rows (`.rprof` in layout.css is its style) |
| `css/layout.css` | The one stylesheet, linked by every page: tokens, element defaults, shared components, utility classes, then one `/* ===== <page>.html ===== */` section per styled page — page-unique selectors stay plain; `.pg-*`-prefixed (via `class="pg-*"` on `<body>`) only where a selector would leak (bare elements, shared names). `<style>` blocks and `style=` attributes are banned — `test/style-contract.test.js` enforces it |

### Everything else

| Path | Purpose |
|---|---|
| `data/` | Runtime state, gitignored: `app.db` (SQLite), `cards/*.png` (avatars), `bg/*.png` (room backgrounds). Never commit it |
| `ops/` | Gitignored clone of the *private* `BOLLOCKS-ops` repo — local-only ops notes (live hosts, keys) that must never be committed here. Auto-cloned/pulled by `postinstall` |
| `scripts/` | Node ESM maintenance scripts run manually: `backfill-triggers.mjs` (LLM-fill memory trigger keywords on a live server), `pull-remote-connection.mjs` (import an API connection from a remote app container over ssh — `BOLLOCKS_SSH`/`BOLLOCKS_REMOTE_CONTAINER`/`BOLLOCKS_REMOTE_DATA` envs), `screenshots.mjs` (Playwright — refresh docs/screenshots on a seeded instance; resolves playwright from node_modules or the npx cache, `BASE_URL`/`SHOTS_USER`/`SHOTS_PASS` env), `ensure-ops.mjs` (clone/pull the `ops/` notes repo — runs on `npm install` via postinstall, or `npm run ops`; best-effort, never fails), `make-exe.mjs` (build a standalone exe via `node --build-sea` + `lib/zip.mjs` — app rides a VFS-mounted store-zip, data lands next to the binary) |
| `docs/backend.md` | Backend reference — request lifecycle, route/permission conventions, data model, generation pipeline (moved out of this file) |
| `docs/memories.md` | Design doc for the memory system (kinds, ownership rules, extraction flow) |
| `docs/prompts.md` | Every default LLM prompt verbatim, with when each fires, which connection it uses, and how to override it |
| `docs/database.md` | Runtime schema reference — ER diagrams + table guide (the `CREATE TABLE` block in `db.js` is canonical) |
| `docs/tests.md` | Checklist of exactly what the test suite covers + known gaps it has surfaced |
| `docs/refactors.md` | Checklist of oversized files flagged for refactor review — populated whenever a source file crosses ~400 lines |
| `test/` | `node:test` suites run by `npm test`: `api-contract.test.js` (static frontend↔route checks), `upgrade.test.js` (migration/upgrade), one file per API domain (`auth`, `profile`, `rooms`, `access`, `cards`, `messages`, `world`, `memories`, `profiles`, `generate`, `users`, `update`, `tldr`), `pngcard.test.js` (card parser units), `helpers.js` (shared `boot()`/`mockLLM()`/`pub`/`asUser` harness) |
| `.github/workflows/` | `pr-autofill.yml` (commit-list above PR body), `pr-checks.yml` (lint + `npm test`), `beta.yml`/`release.yml` (manual releases; planner vendored at `scripts/release.mjs`), `android.yml`/`aserver.yml` (client + server-host APKs, dispatch-only; release APKs are built by `make-artifacts.sh` — token-created releases never fire `release: published`) |
| `android/` | WebView shell APK — a client app pointing at a configurable server URL (plain-HTTP LAN friendly). Single `Activity` + `WebView`, zero androidx deps; version read from `package.json`. See `docs/android.md` |
| `android-server/` | Server-host APK — the phone runs the whole server (Termux-bundled Node in assets, foreground service + wake lock, console UI). Sibling of the client APK. See `docs/aserver.md` |
| `desktop/` | Avalonia server-console app — spawns the SEA binary hidden (`bollocks-server` beside it), shows status + log, Open-in-browser/Restart buttons. MVVM (`CommunityToolkit.Mvvm`); `Models/ServerProcess.cs` owns the child. See `docs/desktop.md` |
| `Dockerfile` / `docker-compose.yml` | Container deploy: `node:24-alpine`, non-root user, `/app/data` volume; compose adds an opt-in whisper STT sidecar (`--profile stt`). Release workflows attach `bollocks-server-<ver>-*` assets (docker bundle, source zip, `-<platform>-console` bare binaries, `-<platform>-desktop.zip` app) + `bollocks-client-<ver>-android.apk` via `scripts/make-artifacts.sh` |

## Frontend conventions

**Read `docs/style.md` before doing frontend work** — it's the component/style guide: design tokens, `.card`/`.btns`/`.acc`/`.rprof` anatomy, layout.js helpers, localStorage keys, auth quirks, and the render idioms. Don't guess layout behavior; the grid/flex details are documented there.

## Tech stack and runtime

- **Node.js ESM** throughout (`import`/`export`, `"type": "module"`). Prefer `node:` specifiers for built-ins.
- **No framework / no bundler.** Backend uses Node's built-in `http`; frontend is static assets served by the app.
- **Database:** SQLite via `node:sqlite` (`DatabaseSync`), file `data/app.db`.
- **Realtime:** Server-Sent Events (`/api/stream`).
- **LLM API:** OpenAI-compatible `chat/completions` with per-profile connection settings.

## Local development

```bash
npm install
npm start      # runs: node src/server.js (default PORT 8100, override with env PORT)
               # data dir defaults to ./data; override with env BOLLOCKS_DATA
               # BOLLOCKS_DEV_USER=<handle> auto-logs every request in as that
               # user (login screen skipped) — dev only, never set in prod
               # (e.g. point at an sshfs mount to share another host's live DB)
               # BOLLOCKS_SEARX_URL=<searxng base> / BOLLOCKS_TAVILY_KEY=
               # web_search tool backends (none set → the tool reports "not set up")
npm run lint   # ESLint checks
npm run lint:fix
```

Seeded dev users (fresh DB, `seed()`): `admin`, `alice`, `bob`, `carol` — all password `changeme`. Skip seeding with `BOLLOCKS_SEED=0`; the first `POST /api/register` then bootstraps the initial user. Fresh installs also get one-shot example content (`seedExamples()`): the "Wren" demo card seated in "The House", a linked lorebook, memories in each scope, and welcome messages — flagged in the `meta` table so deleted pieces never resurrect, and skipped on DBs that already have user-created cards or lorebooks.

**Gotcha — non-ASCII through the Windows shell:** inline non-ASCII text in `curl -d` payloads (and similar) gets mangled by the Git Bash/exec layer on Windows before it reaches the wire — an em-dash arrives at the server as U+FFFD (`�`) and gets stored that way. The app's `readBody` decodes UTF-8 correctly; the corruption is upstream in the shell. When seeding or testing with any non-ASCII body, post via `node`/`fetch` or a script file instead of inline curl JSON.

## Code conventions

- Keep changes consistent with surrounding code (module style, naming, routing patterns, SQL style).
- **DRY where possible.** Before adding markup, styles, or helpers, check for a shared version (`layout.js`/`layout.css`, `src/lib/`, existing helpers) and extend it rather than forking a copy. When you spot duplication you aren't fixing, flag it in your reply and suggest where a shared abstraction could live — don't silently leave copies to drift.
- Use Node built-in modules via `node:` imports where practical.
- Backend routes follow the existing pattern in `src/server.js` (`router` map of `"METHOD /path"` handlers returning JSON via `send()`).
- Database changes should fit the existing migration approach in `src/db.js` (additive/evolving schema handled in code) and preserve established column naming patterns where applicable.
- Frontend is frameworkless browser JS; avoid introducing a build step unless explicitly requested.
- **File size watch:** when a source file (`src/`, `public/`, `scripts/`) crosses ~400 lines, add a row to `docs/refactors.md` (file, size, candidate seams) so it gets reviewed for splitting into smaller targeted functions. Rows are review prompts, not mandates — check them off when looked at.
- **Every change updates docs — always.** If a change alters behavior, setup, routes, schema, or workflow, the same commit updates the docs that describe it: `README.md`, `docs/` (including `docs/android.md` for the shell), `AGENTS.md`'s file map and conventions, `docs/tests.md` for coverage. A change with stale docs is an incomplete change.
- **Docs formatting:** `**bold**` marks the lead point of a row/term/definition (`**Term** — description`, `**Term** = …`); emphasis inside prose is `*italics*`. Don't bold mid-sentence.

## Commits, branches, and PRs

- **Every commit must use a Conventional Commits subject** — `type(scope): imperative summary`, no exceptions (this includes follow-up fixes on open PR branches). Types: `feat`, `fix`, `chore`, `docs`, `refactor`, `ci`, `test`, `perf`, `style` (`!`/`BREAKING` for breaking changes). Scope is optional but preferred when the change is clearly one area — recent scopes in use: `chat`, `generate`, `cards`, `profiles`, `ui`, `state`, `db`. Pick `feat` for user-visible capability, `fix` for correcting behavior, `docs` for documentation-only, `test` for test-only. CI/release automation relies on commit conventions.
- **Never push directly to `dev`, `beta`, or `master`.** All changes go on a feature branch and land via PR — even docs or one-line fixes. **Never merge a PR without explicit permission for that specific merge** — opening PRs is fine; merging is the user's call, each time. Release automation is fully local: `beta.yml`/`release.yml` drive `scripts/release.mjs` (`dev` → beta/release processes; see workflow files).
- PRs: `pr-autofill.yml` refreshes an autofilled commit list above any manual PR description (without changing the PR title); `pr-checks.yml` runs lint and `npm test` on PR updates. Ensure both pass before opening/updating a PR.
- **GitHub has native stacked PRs** (public preview) — when a branch must build on an unmerged PR, prefer a stack over one bloated PR: each PR's base is the branch below it. The `gh stack` extension (`github/gh-stack`, installed) manages it: `gh stack link --base dev <PRs bottom→top>` links existing PRs, `gh stack init <branches>` adopts local branches for `view`/`up`/`down`/`switch`, `gh stack sync` cascades a rebase + retargets bases after a layer merges, `gh stack merge` lands layers in order. Base-branch stacking works on github.com without the extension too.
- **Issues: every filed issue needs an issue type and at least one label.** Types: `Bug`/`Feature`/`Task` (the coarse axis). Labels are the area axis — `memory`, `ui`, `db`, `llm`, `api`, `tests`, `docs`, `deploy` — plus the stock `duplicate`/`wontfix`/`invalid`/`question`/`documentation` workflow labels. `gh issue create` can't set a type: file with `gh issue create --label <area>` then set the type via `gh api graphql` `updateIssue` (repo type IDs are stable; look them up once with the `issueTypes` query).
- **Issues: default Priority is `Medium`** unless the issue says otherwise — it's a native issue field on the BOLLOCKS project (High/Medium/Low), set via `updateIssue`'s `issueFieldUpdates:[{fieldName:"Priority",operation:SET,value:"Medium"}]` (needs `gh auth` scope `read:project`/`project`).

## Validation

- **New features come with tests.** A new route, permission rule, or behavior change adds coverage in the matching `test/*.test.js` suite (or a new file for a new domain), reusing the `test/helpers.js` harness (`boot`, `mockLLM`, `asUser`, `pub`). API surface added in `public/` must stay honest with `api-contract.test.js`. A feature with no test coverage is an incomplete change.
- `npm run lint` for static checks; `npm test` (`node --test`, no extra deps) runs `test/`:
  - `api-contract.test.js` — every `api()`/`get()` call in `public/` must hit an existing route, and every field it sends must be read by that handler (`b.<field>`). Add a field to the handler or drop it from the page; don't send dead fields.
  - `upgrade.test.js` — populates a DB through the API using the base branch plus `origin/dev`/`beta`/`master` (override with `UPGRADE_FROM="ref ref"`), boots this checkout on it twice, and checks no rows/links were lost, `integrity_check`/`foreign_key_check` are clean, no FK points at a renamed column, and the second boot changes nothing. Run `git fetch origin dev beta master` first locally. When you add a table or link, extend `populate()` so it gets covered.
  - One functional suite per API domain (`auth`, `profile`, `rooms`, `access`, `cards`, `messages`, `world`, `memories`, `profiles`, `generate`, `users`) — each boots its own real server + a mock OpenAI endpoint where needed: auth/session transports, request gating, rooms/members permissions, cards, memories, world, profiles, SSE fan-out, generation + trigger policies.
  - `pngcard.test.js` — unit tests for `extractCardJson`/`normalizeCard`.
  - New tests should reuse the harness in `test/helpers.js` (`boot` a real server on an isolated `BOLLOCKS_DATA`, `mockLLM`, `pngCardBuffer`, `rawPath`, `until`, `pub`, `asUser`). helpers.js also sets a throwaway parent-process `BOLLOCKS_DATA` so direct `src/` imports can never open the repo's real `data/app.db` — keep helpers.js imported first. docs/tests.md lists what's covered and the known gaps found so far.
- For behavior changes, manually verify the affected API/pages against a local server when feasible (e.g. `PORT=8123 node src/server.js` + `curl`; auth flows can be exercised with `-c`/`-b` cookie jars).
- **Docs follow code.** After every change, review `README.md`, `docs/`, and this file for staleness — route lists, SSE event types, schema columns, hover/display behavior, coverage checklists — and update them in the same commit. README is the public front door (pitch, features, quickstart, screenshot tour, docs index) — domain depth belongs in `docs/` and gets linked, not inlined.
