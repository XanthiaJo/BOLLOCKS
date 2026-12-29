# Roadmap

Where BOLLOCKS is headed. Each `##` section is one page (or surface) of the
app — the page itself is a checkmark row — unchecked while
planned, folded into the Shipped block once it exists. Directions, not commitments —
reorder freely. Open items get sub-bullets for what's already landed vs
what's still missing; bold the lead point of every row. Shipped rows sit
collapsed in a `<details>` block so open work stays visible.

## Chat — `index.html`

- [ ] **Room settings panel** — a proper view for the room's configuration
  instead of an ever-growing sidebar section
  - [x] **all settings exist** — in the sidebar's Options tab *(2026-11-07)*
  - [ ] **dedicated settings view**
- [ ] **Member management** — seat/remove humans and AI cards from one
  place, with talkativeness alongside
  - [x] **Members tab** — add picker, remove, per-member talkativeness
    *(2026-12-12)*
  - [ ] **fold into the room settings view** when it lands
- [ ] **Room list polish**
  - [x] **unread markers + member counts** *(2026-12-12, app-badge work)*
  - [ ] **last-activity sort**
- [ ] **Organize the prompt view** — show smart memories grouped by section
  (per type and per character) so it's clear what the AI is carrying into
  each generation
  - [x] **per-section token inspector + click-to-view section text**
    (Log tab) *(2026-12-12)*
  - [ ] **per-type grouping** in the inspector
  - [ ] **per-member memory views** (only the generating card's scope shows
    today)
- [ ] **Delete scope choice** — "this message" vs "this and everything
  after" when deleting a message
  ([#226](https://github.com/XanthiaJo/BOLLOCKS/issues/226))
- [ ] **Spontaneous AI chat** — AI members speak without a human prompt
  ([#231](https://github.com/XanthiaJo/BOLLOCKS/issues/231))
  - [ ] **idle-time sweep** — server interval rolls per AI member weighted
    by `talkativeness` after a room cooldown, posts via `generateReply`
  - [ ] **chat presets** — `chat_profiles` table (à la `mem_profiles`)
    splitting chat settings out of `rooms`; starts with `chat_after` /
    `chat_jitter` / `chat_max_chain`, the room link is the switch
  - [ ] **guards** — consecutive-AI cap, jittered cooldown, AI members
    only (never personas)

<details>
<summary>Shipped (15)</summary>

- [x] **Chat page** — rooms sidebar with unread markers, message stream,
  Members / Options / Log tabs in the right sidebar. The room *owner*
  controls the configuration; members seat their own cards and set their
  own characters' talkativeness.
- [x] **Per-room AI trigger modes + per-member talkativeness** *(2026-11-07)*
- [x] **Chat settings in the sidebar** — world link, memory profile,
  context cap, background *(2026-11-07)*
- [x] **Room ownership** — owner controls room config; members manage
  their own characters' seats and talkativeness *(2026-11-16)*
- [x] **Prompt inspector** — per-section token use scaled to the actual
  API total, cut-from-history visibility, per-section and full-request
  JSON *(2026-11-17)*
- [x] **Typing indicator** — humans + AIs, live over SSE *(2026-11-21)*
- [x] **Slash commands** — `/roll` dice + owner-only `/ruling`, resolved
  server-side in `say`; `/` palette over the composer *(2026-11-21)*
- [x] **Read-aloud (TTS)** button via `speechSynthesis` *(2026-11-23)*
- [x] **Dictation (STT)** mic — whisper sidecar, transcript into composer
  *(2026-11-23)*
- [x] **Swipes** — regenerate a reply and keep alternates *(2026-12-12)*
- [x] **Message edit** — for humans and AI replies *(2026-12-12)*
- [x] **Notification affordances** — unread markers per room +
  installed-PWA app badge *(2026-12-12)*
- [x] **Chat sidebar tabs + composer tools + emoji picker** *(2026-12-12)*
- [x] **Prompt-log inspector** in the Log tab *(2026-12-12)*
- [x] **Message history paging** — newest-page room view, scroll-back
  fetches older pages *(2026-12-19)*
- [x] **Tool picker** — schema-driven composer dialog for bound tools;
  builds the `/tool` line and sends through `say` *(2026-12-26)*
- [x] **Multi-select copy** — `☑ Select` mode, tap rows, `Copy` writes
  `Name: text` lines in chat order *(2026-12-26)*
- [x] **Multi-memory extraction** — a pass stores up to one memory per two
  excerpt messages, each filed under its own adjacent arc line *(2026-12-29)*

</details>

## Characters — `characters.html`


<details>
<summary>Shipped (2)</summary>

- [x] **Characters page** — card list + editor, avatar upload with
  in-browser crop
- [x] **Guided card authoring** — creation wizard + guided/raw editor
  modes: trait sliders, labeled question boxes and dialogue rows that
  compile to the same personality/mes_example fields *(2026-12-12)*

</details>

## World — `world.html`


<details>
<summary>Shipped (2)</summary>

- [x] **World page** — lorebooks with book + entry pickers; the guided
  Places tab compiles set-dressing to flagged world entries
- [x] **Places editor** — guided set-dressing tab on the world page
  *(2026-12-17)*

</details>

## Memories — `memories.html`

- [ ] **Review flow** — glance at what extraction produced, discard noise
  - [x] **edit/promote** on any memory *(2026-11-16)*
  - [ ] **a review-focused view**
- [ ] **Per-character smart scope** — extraction currently writes
  room-scoped; character-scoped smart memories are the natural next step
  ([#144](https://github.com/XanthiaJo/BOLLOCKS/issues/144) — ST-style
  global character memory)
- [ ] **Memory audit columns** — `updated` timestamp + `owner_users_id_fk`
  on `memories` so provenance is visible
  ([#150](https://github.com/XanthiaJo/BOLLOCKS/issues/150))

<details>
<summary>Shipped (10)</summary>

- [x] **Memories page** — Manual/Smart browser: permanent vs extracted
  memories with scope picker, supersede chains, drag-drop merge/separate.
  (The smart-memory engine behind it lives in `memwriter.js` — typed
  bullets, trigger keywords, caps, dormancy, arc folding.)
- [x] **Typed smart memories** with trigger keywords *(2026-11-07)*
- [x] **Shared + per-character permanent memories** *(2026-11-07)*
- [x] **Edit + promote** — edit content/type/triggers/scope on any memory,
  promote smart ↔ permanent *(2026-11-16)*
- [x] **Extraction discipline** — one memory per interval, typed by rules
  not defaults, grounded in member card sheets *(2026-11-16)*
- [x] **Dedup/merge** — retellings chain under the newest telling via an
  IDF-weighted trigger-overlap scorer (insert-time + sweep + cap-pressure),
  the sweep's `[supersede N]` merge lines for true paraphrases (extraction
  is pure-ADD — retirement lives in the compare stage), and manual
  drag-link/unlink on the memories page (`user_sorted` exempts hand-arranged
  rows) *(2026-11-22)*
- [x] **Scene-state memories** — temporary states ("under sanction",
  "wheel pending") that decay instead of lingering as facts — keyed JSON
  set + scripted diff supersede *(2026-11-22)*
- [x] **Scene drift** — a >30min-stale snapshot is re-passed before the
  next reply, carrying a `MEM_STATE_LAPSE` drift note after ≥45min so the
  scene advances plausibly over quiet hours *(2026-12-19)*
- [x] **Retraction/supersede** — supersede chains mark a smart memory
  replaced by a newer one (kept for audit, never injected); emitted by
  the compare stage — scripted dedupe, sweep merges, caps, retraction —
  never by extraction *(2026-11-22)*
- [x] **Dormancy pruning** — triggered smart memories that haven't fired
  into a prompt within `mem_prune_messages` retire themselves
  (tombstone, never deleted); caps consolidate before retiring, and
  `last_fired_*` tracking makes the LRU signal visible on each card
  *(2026-11-22)*

</details>

## Stories — `stories.html`

- [ ] **Arc beats timeline** — arcs close to a single summary today;
  keeping intermediate beats would preserve the story's turning points
  ([#145](https://github.com/XanthiaJo/BOLLOCKS/issues/145))
  - [x] **close-out summary + folded memories** on arc close *(2026-11-22)*
  - [ ] **intermediate beats**, not just open→close

<details>
<summary>Shipped (2)</summary>

- [x] **Stories page** — arc browser, Manual/Smart tabs by
  `room_arcs.origin`, `extractions ▸` toggle
- [x] **Arc extractions** — smart arcs folded under their extraction thread,
  `consolidateArc` summarizes the span and folds its smart memories on
  close, reopen re-anchors to the latest message *(2026-11-22)*

</details>

## Memory profiles — `memsettings.html`

- [ ] **Complete smart-memory settings** — the remaining profile dials
  ([#96](https://github.com/XanthiaJo/BOLLOCKS/issues/96))
  - [x] **most dials shipped** as `mem_profiles` fields (cadence, budgets,
    caps, sweep, state, pruning) *(2026-11-22)*
  - [ ] **the remainder** per #96

<details>
<summary>Shipped (1)</summary>

- [x] **Memory profiles page** — named `mem_profiles` presets a room
  follows; accordion editor shared with the chat Options tab

</details>

## Connection — `connection.html`

<details>
<summary>Shipped (1)</summary>

- [x] **Connection page** — API profiles (OpenAI-compatible connections)
  + Injection presets (prompt-assembly profiles incl. prompt order)

</details>

## Admin — `admin.html`

- [ ] **Roles** — beyond the admin flag if a second tier ever proves
  useful; keep it minimal until then
- [ ] **Invite/reset links** — optional; manual account creation covers the
  private-server case for now

<details>
<summary>Shipped (4)</summary>

- [x] **Admin page** — a `users.admin` flag marks site admins (the first
  registered account is backfilled); everyone else manages their own
  handle/email/password on the profile page
- [x] **Admin-gated account registration** — the admin can create and
  delete users via the API *(2026-11-07)*
- [x] **Admin users page** — list accounts, create users, edit
  handle/email, reset passwords (old sessions revoked), delete via cascade
  *(2026-11-17)*
- [x] **Multi-admin flag** — promote/demote admins by checkbox; the last
  admin can't be demoted *(2026-11-17)*

</details>

## Misc

<details>
<summary>Shipped (7)</summary>

- [x] **Seeded first-run demo** — users, room, character, lorebook,
  memories *(2026-11-13)*
- [x] **Identicon avatars** for seeded cards *(2026-11-13)*
- [x] **Update check + pull-and-update** in the version badge
  *(2026-11-17)*
- [x] **Tarball self-update** for non-checkout deploys *(2026-11-22)*
- [x] **Android WebView app** — LAN-friendly APK client *(2026-12-19)*
- [x] **Desktop app** — Avalonia server-console window wrapping the
  standalone exe *(2026-12-19)*
- [x] **Android server app** — the phone hosts the chat over LAN;
  Node bundled in the APK *(2026-12-19)*
- [x] **Themes** — `html[data-theme]` token-override blocks (dark/light)
  with a per-device picker (Interface → Theme) *(2026-12-26)*
- [x] **ACP agent members** — a card's Agent command spawns a live
  agent subprocess (Devin CLI, any ACP agent) as a room member;
  tool calls/plans stream in as sys lines, `/allow` `/deny` `/stop`
  steer it — `docs/acp.md` *(2026-12-29)*

</details>

## Internals

- [ ] **Schema tidy-ups** — room-state table, index audit, `migrateSchema`
  readability; optional, revisit next time a rebuild is needed
  ([#93](https://github.com/XanthiaJo/BOLLOCKS/issues/93))
- [ ] **Test coverage gaps** — the deliberate holes in `docs/tests.md`
  ([#147](https://github.com/XanthiaJo/BOLLOCKS/issues/147))
  - [x] **threshold/watermark/cap + `typing`/`mem` SSE fan-out** *(2026-12-19,
    #216)*
  - [ ] **`maybeSummarize` cadence edges, `scripts/` utils, DOM-side,
    Android shell**
