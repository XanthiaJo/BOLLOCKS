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
- [ ] **`src/memwriter.js`** (~630) — extraction pass, scene-state pass, LLM
  sweep, arc consolidation, cap machinery. Done: arc-title matching →
  `lib/arcmatch.js`. Remaining seams: the scene-state pass
  (`maybeUpdateState`/`refreshStaleState`) and `maybeLlmSweep` are each
  self-contained enough for their own module.
- [ ] **`src/db.js`** (~470) — schema baseline + `migrateSchema()` + auth/
  session helpers + seed. The migration body is the bulk; issue #93
  already flags its readability — revisit only when a rebuild is next
  touched, per that issue's advice.
- [ ] **`src/routes/chat.js`** (~400) — crossed the line with the msgimg
  room-tree work. Seams: the msgimg upload/serve trio and the `/roll` +
  `/ruling` + `/tool` command resolvers are each self-contained enough
  for their own module.
- [ ] **`public/js/layout.js`** (~460) — shared shell: nav, sidebar
  framework, editor helpers, accordions, `.rprof` builder. Seams:
  `initSidebar` machinery vs. edhead/dirty-guard helpers vs. `rprofRow`.

## Watch (300–400)

- [ ] **`scripts/release.mjs`** (~380)
- [ ] **`src/generate.js`** (~360)
- [ ] **`public/js/cardguided.js`** (~320)
- [ ] **`public/js/characters.js`** (~310)
