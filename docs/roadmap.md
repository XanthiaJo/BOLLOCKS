# Roadmap

Where BOLLOCKS is headed. Each `##` section is one page (or surface) of the
app — the page itself is a checkmark row — unchecked while
planned, folded into the Shipped block once it exists. Directions, not commitments —
reorder freely. Open items get sub-bullets for what's already landed vs
what's still missing; bold the lead point of every row. Shipped rows sit
collapsed in a `<details>` block so open work stays visible.

**Open items are generated from GitHub issues** — an issue joins the
roadmap by carrying a `roadmap:<section>` label; its title is the row,
a `Roadmap:` line in the body is the blurb, and `- [ ]`/`- [x]` body
tasks render as sub-bullets. Closing the issue moves the row to Shipped.
`scripts/gen-roadmap.mjs` rewrites the marked regions; the Roadmap regen
workflow runs it on every issue event and push to dev and commits the
result — nobody runs it by hand (`npm run roadmap` only previews a
change locally). Don't hand-edit inside `<!-- roadmap -->` markers.

## Chat — `index.html`

<!-- roadmap:chat -->
- [ ] **Prompt inspector: group injected memories by section** ([#508](https://github.com/XanthiaJo/BOLLOCKS/issues/508)) — show smart memories grouped by section (per type and per character) so it's clear what the AI is carrying into each generation.
  - [x] per-section token inspector + click-to-view section text (Log tab) *(2026-12-12)*
  - [ ] per-type grouping in the inspector
  - [ ] per-member memory views (only the generating card's scope shows today)
- [ ] **Room settings view — move room config off the sidebar** ([#506](https://github.com/XanthiaJo/BOLLOCKS/issues/506)) — a proper view for the room's configuration instead of an ever-growing sidebar section.
  - [x] all settings exist — in the sidebar's Options tab *(2026-11-07)*
  - [ ] dedicated settings view
  - [ ] fold member management into it when it lands
- [ ] **Direct image attach for vision-capable connections (image_url parts in history)** ([#295](https://github.com/XanthiaJo/BOLLOCKS/issues/295))
<!-- /roadmap:chat -->

<details>
<summary>Shipped (24)</summary>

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
- [x] **Swipes** — regenerate a reply and keep alternates *(2026-12-12)*
- [x] **Message edit** — for humans and AI replies *(2026-12-12)*
- [x] **Notification affordances** — unread markers per room +
  installed-PWA app badge *(2026-12-12)*
- [x] **Chat sidebar tabs + composer tools + emoji picker** *(2026-12-12)*
- [x] **Message history paging** — newest-page room view, scroll-back
  fetches older pages *(2026-12-19)*
- [x] **Multi-memory extraction** — a pass stores up to one memory per two
  excerpt messages, each filed under its own adjacent arc line *(2026-12-29)*
<!-- roadmap-done:chat -->
- [x] **Add time stamps to chat rows** ([#84](https://github.com/XanthiaJo/BOLLOCKS/issues/84)) *(2026-11-14)*
- [x] **Speech-to-text input: mic button → Whisper transcript in the composer** ([#169](https://github.com/XanthiaJo/BOLLOCKS/issues/169)) *(2026-11-23)*
- [x] **Prompt-log inspector UI (GET /api/promptlog has no caller)** ([#163](https://github.com/XanthiaJo/BOLLOCKS/issues/163)) *(2026-12-12)*
- [x] **Spontaneous AI chat: let members speak without a human prompt** ([#231](https://github.com/XanthiaJo/BOLLOCKS/issues/231)) *(2026-12-20)*
- [x] **Delete message: offer 'this message' vs 'this and everything after'** ([#226](https://github.com/XanthiaJo/BOLLOCKS/issues/226)) *(2026-12-24)*
- [x] **Auto-reduce oversized image uploads instead of rejecting** ([#348](https://github.com/XanthiaJo/BOLLOCKS/issues/348)) *(2026-12-26)*
- [x] **UI tool picker — run bound tools from the composer without typing /tool** ([#344](https://github.com/XanthiaJo/BOLLOCKS/issues/344)) *(2026-12-26)*
- [x] **Add multi-select for chat rows with a copy action** ([#359](https://github.com/XanthiaJo/BOLLOCKS/issues/359)) *(2026-12-26)*
- [x] **Folder tree convention for stored images + per-room retention purge** ([#349](https://github.com/XanthiaJo/BOLLOCKS/issues/349)) *(2026-12-26)*
- [x] **Room list polish** ([#507](https://github.com/XanthiaJo/BOLLOCKS/issues/507)) *(2027-01-01)*
<!-- /roadmap-done:chat -->

</details>

## Characters — `characters.html`

<!-- roadmap:characters -->
<!-- /roadmap:characters -->

<details>
<summary>Shipped (2)</summary>

- [x] **Characters page** — card list + editor, avatar upload with
  in-browser crop
<!-- roadmap-done:characters -->
- [x] **Character editor: guided personality (sliders, question boxes, dialogue rows)** ([#152](https://github.com/XanthiaJo/BOLLOCKS/issues/152)) *(2026-12-19)*
<!-- /roadmap-done:characters -->

</details>

## World — `world.html`

<!-- roadmap:world -->
<!-- /roadmap:world -->

<details>
<summary>Shipped (2)</summary>

- [x] **World page** — lorebooks with book + entry pickers; the guided
  Places tab compiles set-dressing to flagged world entries
<!-- roadmap-done:world -->
- [x] **Places should be linked to a book** ([#255](https://github.com/XanthiaJo/BOLLOCKS/issues/255)) *(2026-12-25)*
<!-- /roadmap-done:world -->

</details>

## Memories — `memories.html`

<!-- roadmap:memories -->
- [ ] **Memory review flow** ([#509](https://github.com/XanthiaJo/BOLLOCKS/issues/509)) — glance at what extraction produced, discard noise.
  - [x] edit/promote on any memory *(2026-11-16)*
  - [ ] a review-focused view
- [ ] **Perspective-aware memories — 'does not know' entries + secondhand framing** ([#302](https://github.com/XanthiaJo/BOLLOCKS/issues/302))
<!-- /roadmap:memories -->

<details>
<summary>Shipped (12)</summary>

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
- [x] **Audit scene-state rows — check + repair contradictions** ([#303](https://github.com/XanthiaJo/BOLLOCKS/issues/303)) *(2026-12-26)*
<!-- /roadmap-done:memories -->

</details>

## Stories — `stories.html`

<!-- roadmap:stories -->
- [ ] **Open arcs inject into the subject card's own prompt — feedback loop** ([#475](https://github.com/XanthiaJo/BOLLOCKS/issues/475))
<!-- /roadmap:stories -->

<details>
<summary>Shipped (5)</summary>

- [x] **Stories page** — arc browser, Manual/Smart tabs by
  `room_arcs.origin`, `extractions ▸` toggle
- [x] **Arc extractions** — smart arcs folded under their extraction thread,
  `consolidateArc` summarizes the span and folds its smart memories on
  close, reopen re-anchors to the latest message *(2026-11-22)*
<!-- roadmap-done:stories -->
- [x] **Arc candidate detection: propose threads from repeated-subject event clusters** ([#157](https://github.com/XanthiaJo/BOLLOCKS/issues/157)) *(2026-11-23)*
- [x] **Dedicated LLM pass for arc extraction (if tag-folding proves unreliable)** ([#146](https://github.com/XanthiaJo/BOLLOCKS/issues/146)) *(2026-11-23)*
- [x] **Arcs: beats timeline instead of single-line summary** ([#145](https://github.com/XanthiaJo/BOLLOCKS/issues/145)) *(2026-12-26)*
<!-- /roadmap-done:stories -->

</details>

## Memory profiles — `memsettings.html`

<!-- roadmap:memory-profiles -->
<!-- /roadmap:memory-profiles -->

<details>
<summary>Shipped (4)</summary>

- [x] **Memory profiles page** — named `mem_profiles` presets a room
  follows; accordion editor shared with the chat Options tab
<!-- roadmap-done:memory-profiles -->
- [x] **Complete smart memory settings** ([#96](https://github.com/XanthiaJo/BOLLOCKS/issues/96)) *(2026-12-24)*
- [x] **Split memory activity lines into per-pass toggles + per-pass verbosity** ([#439](https://github.com/XanthiaJo/BOLLOCKS/issues/439)) *(2026-12-29)*
- [x] **Expose state-audit token budget in memory settings** ([#430](https://github.com/XanthiaJo/BOLLOCKS/issues/430)) *(2026-12-29)*
<!-- /roadmap-done:memory-profiles -->

</details>

## Connection — `connection.html`

<!-- roadmap:connection -->
<!-- /roadmap:connection -->

<details>
<summary>Shipped (3)</summary>

- [x] **Connection page** — API profiles (OpenAI-compatible connections)
  + Injection presets (prompt-assembly profiles incl. prompt order)
<!-- roadmap-done:connection -->
- [x] **Reasoning toggle: expose extra_body's reasoning.enabled=false as a checkbox** ([#238](https://github.com/XanthiaJo/BOLLOCKS/issues/238)) *(2026-12-20)*
- [x] **Clearer token budgets + prompt-order page should edit/link to block sources** ([#442](https://github.com/XanthiaJo/BOLLOCKS/issues/442)) *(2026-12-30)*
<!-- /roadmap-done:connection -->

</details>

## Tools — `tools.html`

<!-- roadmap:tools -->
- [ ] **history tool: bounded windows should select oldest-first — count=N grabs the tail, not the start** ([#513](https://github.com/XanthiaJo/BOLLOCKS/issues/513)) — windowed reads page forward from the start of the span.
- [ ] **Room AIs can't see the physical room — zigbee sensor state via a JSON bridge** ([#486](https://github.com/XanthiaJo/BOLLOCKS/issues/486))
- [ ] **Catalog call style still burns reply-loop hops on index/describe round-trips** ([#478](https://github.com/XanthiaJo/BOLLOCKS/issues/478))
<!-- /roadmap:tools -->

<details>
<summary>Shipped (3)</summary>

<!-- roadmap-done:tools -->
- [x] **Tool autonomy — multi-hop investigation + deeper built-in tools** ([#357](https://github.com/XanthiaJo/BOLLOCKS/issues/357)) *(2026-12-26)*
- [x] **AI pull-history — page older room context on demand** ([#345](https://github.com/XanthiaJo/BOLLOCKS/issues/345)) *(2026-12-26)*
- [x] **AI memory search — let AIs recall old/dormant memories on demand** ([#271](https://github.com/XanthiaJo/BOLLOCKS/issues/271)) *(2026-12-27)*
<!-- /roadmap-done:tools -->

</details>

## Agents — `agents.html`

<!-- roadmap:agents -->
- [ ] **feat(acp): flush agent text between tool calls — reply/thought lands as one end-of-turn chunk** ([#497](https://github.com/XanthiaJo/BOLLOCKS/issues/497))
<!-- /roadmap:agents -->

<details>
<summary>Shipped (2)</summary>

<!-- roadmap-done:agents -->
- [x] **ACP session wedge: hung session/prompt permanently mutes the card** ([#481](https://github.com/XanthiaJo/BOLLOCKS/issues/481)) *(2026-12-31)*
- [x] **Default agent-irrelevant features off for ACP members; dedicated ACP page** ([#500](https://github.com/XanthiaJo/BOLLOCKS/issues/500)) *(2026-12-31)*
<!-- /roadmap-done:agents -->

</details>

## Admin — `admin.html`

<!-- roadmap:admin -->
- [ ] **Info page — server status + project links** ([#528](https://github.com/XanthiaJo/BOLLOCKS/issues/528)) — admin-facing Info settings page — server status (version, uptime, disk + data sizes, table counts) and project links; lives in the editor-template stack.
  - [x] `GET /api/sysinfo` — admin-gated: disk free/total (`statfsSync`), `data/` + db + msgimg byte sizes, table counts, version/SHA, runtime
  - [x] `info.html` + `js/info.js` — Settings subtab, `.row` readouts in accordion sections, links panel (GitHub / wiki / releases — follows `BOLLOCKS_REPO`)
  - [x] Storage reframed to app footprint (#524) — 'Data folder' leads, drive space labeled 'Free space — not used by BOLLOCKS'
  - [ ] merge to dev via #518
- [ ] **Invite/reset links** ([#511](https://github.com/XanthiaJo/BOLLOCKS/issues/511)) — optional — manual account creation covers the private-server case for now.
<!-- /roadmap:admin -->

<details>
<summary>Shipped (5)</summary>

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
- [x] **Admin monitor access leaks to every admin session — should be shell-scoped** ([#498](https://github.com/XanthiaJo/BOLLOCKS/issues/498)) *(2026-12-31)*
<!-- /roadmap-done:admin -->

</details>

## Android — the APK shell

<!-- roadmap:android -->
<!-- /roadmap:android -->

<details>
<summary>Shipped (1)</summary>

<!-- roadmap-done:android -->
- [x] **APK shell: remember previous server connections (recent-servers picker)** ([#409](https://github.com/XanthiaJo/BOLLOCKS/issues/409)) *(2026-12-28)*
<!-- /roadmap-done:android -->

</details>

## Misc

<!-- roadmap:misc -->
<!-- /roadmap:misc -->

<details>
<summary>Shipped (11)</summary>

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
- [x] **Warn on unsaved changes when leaving an editor page** ([#168](https://github.com/XanthiaJo/BOLLOCKS/issues/168)) *(2026-12-12)*
- [x] **Portable no-Docker install bundle for non-technical users** ([#237](https://github.com/XanthiaJo/BOLLOCKS/issues/237)) *(2026-12-20)*
<!-- /roadmap-done:misc -->

</details>

## Ideas — maybe, maybe not

Options we're holding, not commitments — each row names the trigger that
would promote it (retag `roadmap:ideas` → its real section label).

<!-- roadmap:ideas -->
- [ ] **Roles beyond the admin flag** ([#510](https://github.com/XanthiaJo/BOLLOCKS/issues/510)) — held until more than one real user exists and the admin flag stops being enough.
- [ ] **FCM push for real-time Android 'message landed' alerts** ([#490](https://github.com/XanthiaJo/BOLLOCKS/issues/490)) — instant push alerts — the held option if ~15-min polling starts to annoy.
- [ ] **AI self-edit: a card tool to update its own card fields** ([#436](https://github.com/XanthiaJo/BOLLOCKS/issues/436)) — a card edits its own fields — held until the trust question (what's safe for a character to rewrite) is answered.
- [ ] **Evolving character profiles — auto-regenerated card summaries** ([#301](https://github.com/XanthiaJo/BOLLOCKS/issues/301)) — auto-regenerated card summaries — held until self-evolution proves it needs more than memories + card fields already do.
- [ ] **Global character memory (ST-style)** ([#144](https://github.com/XanthiaJo/BOLLOCKS/issues/144)) — character-scoped smart memories — held until a character actually needs memory that outlives its rooms.
<!-- /roadmap:ideas -->

## Internals

<!-- roadmap:internals -->
- [ ] **DB table review — indexes, cascades, dead columns** ([#531](https://github.com/XanthiaJo/BOLLOCKS/issues/531))
  - [ ] **FK index coverage** — EXPLAIN QUERY PLAN the hot routes (room view, memory triggers, history/messages pages, prompt_log reads); add indexes where scans show
  - [ ] **Cascade correctness** — every REFERENCES has the right `ON DELETE` and app-level cascades actually cover orphans (e.g. card delete → scoped memories, room delete → arcs/beats/img rows)
  - [ ] **Dead tables/columns** — `block`, `prompt_profiles`, `meta`: still read anywhere? Unused trigger/state leftovers from refactors
  - [ ] **Column type/JSON drift** — TEXT-vs-INTEGER checks, `users.settings` keys that graduated into real columns elsewhere, duplicated data across tables
  - [ ] **FTS table parity** — `messages_fts`/`memories_fts` trigger coverage vs. every write path (including swipe flip + message edit)
  - [ ] **Naming consistency** — `_id_pk`/`_id_fk` conventions, any strays
- [ ] **UI design system — one shared component vocabulary across every page** ([#529](https://github.com/XanthiaJo/BOLLOCKS/issues/529))
  - [x] **`initEditorPage` + `epField`/`pgroupHtml`** — pages declare field specs, never hand-write editor markup; every settings/editor page renders through one labeled-control anatomy (#518)
  - [x] **Token centralization** — colors only via `var(--*)`; enforced by the style-contract CI check (fails on color literals outside `:root`, `style=` attrs, unscoped page rules)
  - [x] **One view/edit mechanism** — `edview`/`aced` + `.edhead` + banner `.accedit` chips across all editors (#518)
  - [x] **Nav** — `NAV` single source: dropdown groups + auto-derived `Group › Page▾` breadcrumbs replace per-page tab rows (#517)
  - [x] **Modal shell** — `.veil`/`.vcard` for `mpDialog`/`mpPrompt`/`mpConfirm`/`mpAlert` (~50 native `alert`/`prompt`/`confirm` gone) + `.veil.top` tier for content cards (toolpick, partview) (#520, #523)
  - [x] **Popovers** — `.menu`+`.opt` everywhere incl. the message-delete popover; `.opt.del` marks destructive rows (#523)
  - [x] **Sidebar** — chat Options/Interface/System tabs render `epField` specs via `initSidebar`'s `settings:true` scope (#520)
  - [x] **Caption split** — `.lbl` labels controls, `.cap` captions data (member groups, log sections, review steps); all field-label `.cap`s migrated incl. wizard + guided builder (#520, #523)
  - [x] **`.q` help chips wired** — the `.qtips` click-to-expand tip strip was designed but never connected (#523)
  - [x] **Dead-code hygiene** — `mpOpenEditor`, `.trow`, `.fend`, unused width rungs removed; styleguide demos now cover only real classes (#523)
  - [ ] **Wizard stepper** — `.wzsteps` is a one-off; extract a shared `.steps` component if a second multi-step flow appears
  - [ ] **Message anatomy depth** — `.mes` is single-sourced already; open question is whether `.macts`/`.sw` deserve extraction for reuse
  - [ ] **`label.cb` inline toggles** — two checkbox anatomies remain (`label.cb` compact vs `.cbrow` settings row) by design; revisit if a third shape ever appears
  - [ ] **Any new page** inherits for free — rule of thumb: fields via `epField`, questions via `mpDialog`, popovers via `.menu`, rows via `.card`/`.rprof`/`.member` — nothing bespoke without a named anatomy + a styleguide demo.
- [ ] **Split generate.js — prompt assembly vs reply/tool-loop flow** ([#492](https://github.com/XanthiaJo/BOLLOCKS/issues/492))
- [ ] **Test coverage gaps (deliberate, from docs/tests.md)** ([#147](https://github.com/XanthiaJo/BOLLOCKS/issues/147))
  - [x] threshold/watermark/cap + `typing`/`mem` SSE fan-out *(2026-12-19, #216)*
  - [ ] `maybeSummarize` cadence edges, `scripts/` utils, DOM-side, Android shell
- [ ] **Schema tidy-ups (optional): room state, index audit, migrateSchema readability** ([#93](https://github.com/XanthiaJo/BOLLOCKS/issues/93)) — optional — revisit next time a rebuild is needed.
<!-- /roadmap:internals -->

<details>
<summary>Shipped (3)</summary>

<!-- roadmap-done:internals -->
- [x] **Add a high-level context and recall architecture map** ([#385](https://github.com/XanthiaJo/BOLLOCKS/issues/385)) *(2026-12-27)*
- [x] **Harvest prior-art ideas into memory prompts/passes** ([#453](https://github.com/XanthiaJo/BOLLOCKS/issues/453)) *(2026-12-29)*
- [x] **DRY sweep: extract shared SQL, route boilerplate, and frontend helpers** ([#485](https://github.com/XanthiaJo/BOLLOCKS/issues/485)) *(2026-12-31)*
<!-- /roadmap-done:internals -->

</details>
