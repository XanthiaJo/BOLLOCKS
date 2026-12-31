# Roadmap

Where BOLLOCKS is headed. Each `##` section is one page (or surface) of the
app — the page itself is a checkmark row — unchecked while
planned, folded into the Shipped block once it exists. Directions, not commitments —
reorder freely. Open items get sub-bullets for what's already landed vs
what's still missing; bold the lead point of every row. Shipped rows sit
collapsed in a `<details>` block so open work stays visible.

**Open items are generated from GitHub issues** — an issue joins the
roadmap with the `roadmap` label + one `roadmap:<section>` placement
label; its title is the row, a `Roadmap:` line in the body is the blurb,
and `- [ ]`/`- [x]` body tasks render as sub-bullets. Closing the issue
moves the row to Shipped. `scripts/gen-roadmap.mjs` rewrites the marked
regions (`npm run roadmap`); a PR check fails on drift — don't hand-edit
inside `<!-- roadmap -->` markers.

## Chat — `index.html`

<!-- roadmap:chat -->
- [ ] **Prompt inspector: group injected memories by section** ([#508](https://github.com/XanthiaJo/BOLLOCKS/issues/508)) — show smart memories grouped by section (per type and per character) so it's clear what the AI is carrying into each generation.
  - [x] per-section token inspector + click-to-view section text (Log tab) *(2026-12-12)*
  - [ ] per-type grouping in the inspector
  - [ ] per-member memory views (only the generating card's scope shows today)
- [ ] **Room list polish** ([#507](https://github.com/XanthiaJo/BOLLOCKS/issues/507)) — sidebar room-list presentation.
  - [x] unread markers + member counts *(2026-12-12, app-badge work)*
  - [ ] last-activity sort
- [ ] **Room settings view — move room config off the sidebar** ([#506](https://github.com/XanthiaJo/BOLLOCKS/issues/506)) — a proper view for the room's configuration instead of an ever-growing sidebar section.
  - [x] all settings exist — in the sidebar's Options tab *(2026-11-07)*
  - [ ] dedicated settings view
  - [ ] fold member management into it when it lands
- [ ] **Direct image attach for vision-capable connections (image_url parts in history)** ([#295](https://github.com/XanthiaJo/BOLLOCKS/issues/295))
<!-- /roadmap:chat -->

<details>
<summary>Shipped (20)</summary>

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
<!-- roadmap-done:chat -->
- [x] **Spontaneous AI chat: let members speak without a human prompt** ([#231](https://github.com/XanthiaJo/BOLLOCKS/issues/231)) *(2026-12-20)*
- [x] **Delete message: offer 'this message' vs 'this and everything after'** ([#226](https://github.com/XanthiaJo/BOLLOCKS/issues/226)) *(2026-12-24)*
<!-- /roadmap-done:chat -->

</details>

## Characters — `characters.html`

<!-- roadmap:characters -->
- [ ] **Evolving character profiles — auto-regenerated card summaries** ([#301](https://github.com/XanthiaJo/BOLLOCKS/issues/301))
<!-- /roadmap:characters -->

<details>
<summary>Shipped (2)</summary>

- [x] **Characters page** — card list + editor, avatar upload with
  in-browser crop
- [x] **Guided card authoring** — creation wizard + guided/raw editor
  modes: trait sliders, labeled question boxes and dialogue rows that
  compile to the same personality/mes_example fields *(2026-12-12)*
<!-- roadmap-done:characters -->
<!-- /roadmap-done:characters -->

</details>

## World — `world.html`

<!-- roadmap:world -->
<!-- /roadmap:world -->

<details>
<summary>Shipped (2)</summary>

- [x] **World page** — lorebooks with book + entry pickers; the guided
  Places tab compiles set-dressing to flagged world entries
- [x] **Places editor** — guided set-dressing tab on the world page
  *(2026-12-17)*
<!-- roadmap-done:world -->
<!-- /roadmap-done:world -->

</details>

## Memories — `memories.html`

<!-- roadmap:memories -->
- [ ] **Memory review flow** ([#509](https://github.com/XanthiaJo/BOLLOCKS/issues/509)) — glance at what extraction produced, discard noise.
  - [x] edit/promote on any memory *(2026-11-16)*
  - [ ] a review-focused view
- [ ] **Perspective-aware memories — 'does not know' entries + secondhand framing** ([#302](https://github.com/XanthiaJo/BOLLOCKS/issues/302))
- [ ] **Global character memory (ST-style)** ([#144](https://github.com/XanthiaJo/BOLLOCKS/issues/144)) — extraction currently writes room-scoped; character-scoped smart memories are the natural next step.
<!-- /roadmap:memories -->

<details>
<summary>Shipped (11)</summary>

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
<!-- roadmap-done:memories -->
- [x] **Audit columns on memories: updated timestamp + owner_users_id_fk** ([#150](https://github.com/XanthiaJo/BOLLOCKS/issues/150)) *(2026-12-24)*
<!-- /roadmap-done:memories -->

</details>

## Stories — `stories.html`

<!-- roadmap:stories -->
- [ ] **Open arcs inject into the subject card's own prompt — feedback loop** ([#475](https://github.com/XanthiaJo/BOLLOCKS/issues/475))
<!-- /roadmap:stories -->

<details>
<summary>Shipped (3)</summary>

- [x] **Stories page** — arc browser, Manual/Smart tabs by
  `room_arcs.origin`, `extractions ▸` toggle
- [x] **Arc extractions** — smart arcs folded under their extraction thread,
  `consolidateArc` summarizes the span and folds its smart memories on
  close, reopen re-anchors to the latest message *(2026-11-22)*
<!-- roadmap-done:stories -->
- [x] **Arcs: beats timeline instead of single-line summary** ([#145](https://github.com/XanthiaJo/BOLLOCKS/issues/145)) *(2026-12-26)*
<!-- /roadmap-done:stories -->

</details>

## Memory profiles — `memsettings.html`

<!-- roadmap:memory-profiles -->
<!-- /roadmap:memory-profiles -->

<details>
<summary>Shipped (2)</summary>

- [x] **Memory profiles page** — named `mem_profiles` presets a room
  follows; accordion editor shared with the chat Options tab
<!-- roadmap-done:memory-profiles -->
- [x] **Complete smart memory settings** ([#96](https://github.com/XanthiaJo/BOLLOCKS/issues/96)) *(2026-12-24)*
<!-- /roadmap-done:memory-profiles -->

</details>

## Connection — `connection.html`

<!-- roadmap:connection -->
<!-- /roadmap:connection -->

<details>
<summary>Shipped (1)</summary>

- [x] **Connection page** — API profiles (OpenAI-compatible connections)
  + Injection presets (prompt-assembly profiles incl. prompt order)
<!-- roadmap-done:connection -->
<!-- /roadmap-done:connection -->

</details>

## Tools — `tools.html`

<!-- roadmap:tools -->
- [ ] **Room AIs can't see the physical room — zigbee sensor state via a JSON bridge** ([#486](https://github.com/XanthiaJo/BOLLOCKS/issues/486))
- [ ] **Catalog call style still burns reply-loop hops on index/describe round-trips** ([#478](https://github.com/XanthiaJo/BOLLOCKS/issues/478))
- [ ] **AI self-edit: a card tool to update its own card fields** ([#436](https://github.com/XanthiaJo/BOLLOCKS/issues/436))
<!-- /roadmap:tools -->

## Agents — `agents.html`

<!-- roadmap:agents -->
- [ ] **feat(acp): flush agent text between tool calls — reply/thought lands as one end-of-turn chunk** ([#497](https://github.com/XanthiaJo/BOLLOCKS/issues/497))
<!-- /roadmap:agents -->

<details>
<summary>Shipped (1)</summary>

<!-- roadmap-done:agents -->
- [x] **Default agent-irrelevant features off for ACP members; dedicated ACP page** ([#500](https://github.com/XanthiaJo/BOLLOCKS/issues/500)) *(2026-12-31)*
<!-- /roadmap-done:agents -->

</details>

## Admin — `admin.html`

<!-- roadmap:admin -->
- [ ] **Invite/reset links** ([#511](https://github.com/XanthiaJo/BOLLOCKS/issues/511)) — optional — manual account creation covers the private-server case for now.
- [ ] **Roles beyond the admin flag** ([#510](https://github.com/XanthiaJo/BOLLOCKS/issues/510)) — a second tier only if it ever proves useful; keep it minimal until then.
<!-- /roadmap:admin -->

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
<!-- roadmap-done:admin -->
<!-- /roadmap-done:admin -->

</details>

## Android — the APK shell

<!-- roadmap:android -->
- [ ] **FCM push for real-time Android 'message landed' alerts** ([#490](https://github.com/XanthiaJo/BOLLOCKS/issues/490))
<!-- /roadmap:android -->

## Misc

<!-- roadmap:misc -->
<!-- /roadmap:misc -->

<details>
<summary>Shipped (9)</summary>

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
<!-- roadmap-done:misc -->
<!-- /roadmap-done:misc -->

</details>

## Internals

<!-- roadmap:internals -->
- [ ] **Split generate.js — prompt assembly vs reply/tool-loop flow** ([#492](https://github.com/XanthiaJo/BOLLOCKS/issues/492))
- [ ] **Test coverage gaps (deliberate, from docs/tests.md)** ([#147](https://github.com/XanthiaJo/BOLLOCKS/issues/147))
  - [x] threshold/watermark/cap + `typing`/`mem` SSE fan-out *(2026-12-19, #216)*
  - [ ] `maybeSummarize` cadence edges, `scripts/` utils, DOM-side, Android shell
- [ ] **Schema tidy-ups (optional): room state, index audit, migrateSchema readability** ([#93](https://github.com/XanthiaJo/BOLLOCKS/issues/93)) — optional — revisit next time a rebuild is needed.
<!-- /roadmap:internals -->
