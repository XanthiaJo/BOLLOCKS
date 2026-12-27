# Refactor checklist

Convention (from AGENTS.md): when a source file (`src/`, `public/`,
`scripts/`) crosses ~400 lines it earns a row here — a prompt to review
whether it can split into smaller, targeted functions or modules. Rows
are review notes, not mandates: check one off when it's been looked at
(split, or deliberately left whole — say why in the row).

Test files are exempt — long suites are normal. Sizes are approximations;
update them when you touch a listed file.

## Over threshold

- [x] **`public/js/app.js`** (~280) — done: split into `msglist.js` (message
  rows + paging + multi-select), `composer.js` (typing/commands/say/NPC/tool picker), `debug.js`
  (Debug tab), `roomopt.js` (Options pickers), `emoji.js` (popover);
  app.js keeps shared state + `loadRoom`/SSE dispatch + start().
- [x] **`src/memwriter.js`** (~476) — done: scene-state pass →
  `lib/memstate.js`, LLM sweep + state audit → `lib/memsweep.js`, the
  shared activity-note/conn plumbing → `lib/mempass.js`, arc-title
  matching → `lib/arcmatch.js` (earlier). What's left is the extraction
  pass (`maybeSummarize`) + `consolidateArc` + skip plumbing — one
  coherent unit.
- [ ] **`src/db.js`** (~721) — schema baseline + `migrateSchema()` + auth/
  session helpers + seed. The `MIGRATIONS` array (~190 lines, pure data)
  could lift to `lib/migrations.js` cheaply, but issue #93 flags the
  migration body's readability generally — revisit only when a rebuild
  is next touched, per that issue's advice.
- [ ] **`src/routes/chat.js`** (~411) — crossed the line with the msgimg
  room-tree work. Seams: the msgimg upload/serve trio and the `/roll` +
  `/ruling` + `/tool` command resolvers are each self-contained enough
  for their own module.
- [x] **`public/js/layout.js`** (~451) — done: the version badge +
  update-check popover (~180 lines, a feature lump like the app.js
  splits) → `js/update.js`. What remains is the shared shell — nav,
  `initSidebar`, edhead/dirty-guard helpers, `.rprof` builder — left
  whole: it's one utility layer, splitting would scatter imports.
- [x] **`src/lib/tools.js`** (~232) — done: split three ways.
  `lib/toolcfg.js` (users.settings plumbing — search backends, tool
  conns, param overrides, processor config) → `lib/tooldefs.js` (the
  `TOOLS` registry + its private runners) → `tools.js` (dispatcher:
  catalog, `use_tool` arg-massage, proc pipeline, `runTool`). Clean
  layering, no cycles.
- [ ] **`src/generate.js`** (~546) — crossed the threshold with the
  image/history/tools work. Looked at: it's one sequential pipeline —
  splitting means threading a dozen locals (history, card, room, mem
  rows, conn) through helpers. Fragile for little gain; revisit only if
  it keeps growing.

## Watch (300–400)

- [ ] **`scripts/release.mjs`** (~378)
- [ ] **`public/js/cardguided.js`** (~317)
- [ ] **`public/js/characters.js`** (~329)
- [ ] **`public/js/composer.js`** (~393)
