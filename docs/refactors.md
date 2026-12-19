# Refactor checklist

Convention (from AGENTS.md): when a source file (`src/`, `public/`,
`scripts/`) crosses ~400 lines it earns a row here — a prompt to review
whether it can split into smaller, targeted functions or modules. Rows
are review notes, not mandates: check one off when it's been looked at
(split, or deliberately left whole — say why in the row).

Test files are exempt — long suites are normal. Sizes are approximations;
update them when you touch a listed file.

## Over threshold

- [ ] `public/js/app.js` (~690) — chat page controller: room list, message
  render + pagination, sidebar tabs, composer tools, SSE handling. Seams:
  composer tools / sidebar sections could each be their own `js/` file
  like `tts.js`/`stt.js` already are.
- [ ] `src/memwriter.js` (~630) — extraction pass, scene-state pass, LLM
  sweep, arc consolidation, cap machinery. Done: arc-title matching →
  `lib/arcmatch.js`. Remaining seams: the scene-state pass
  (`maybeUpdateState`/`refreshStaleState`) and `maybeLlmSweep` are each
  self-contained enough for their own module.
- [ ] `src/db.js` (~470) — schema baseline + `migrateSchema()` + auth/
  session helpers + seed. The migration body is the bulk; issue #93
  already flags its readability — revisit only when a rebuild is next
  touched, per that issue's advice.
- [ ] `public/js/layout.js` (~460) — shared shell: nav, sidebar
  framework, editor helpers, accordions, `.rprof` builder. Seams:
  `initSidebar` machinery vs. edhead/dirty-guard helpers vs. `rprofRow`.

## Watch (300–400)

- [ ] `scripts/release.mjs` (~380)
- [ ] `src/generate.js` (~360)
- [ ] `public/js/cardguided.js` (~320)
- [ ] `public/js/characters.js` (~310)
