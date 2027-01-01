# Style & frontend conventions

How the UI is built: one stylesheet (`public/css/layout.css`), one shared
helper script, and a small vocabulary of components reused on every page.
*DRY is the rule* — before adding a class or a button pattern, check this
doc: it almost certainly already exists. `/styleguide.html` renders the
whole thing live — tokens as swatches, every shared class's selector, and
the scoped vs self-scoped split per page — parsed from `layout.css` at
load so it can't drift.

- `css/layout.css` — the only stylesheet. Order inside it: `:root` tokens,
  global element defaults, shared components, the utility vocabulary
  (below), shared named bits, then one `/* ===== <page>.html ===== */`
  section per page that needs its own rules.
- **Page rules live in `/* ===== <page>.html ===== */` sections** at the
  bottom of the file — the section is just organization; most selectors
  are plain names (`.mes`, `.wzprev`, `#bookView`) that are page-unique
  anyway, so they can't leak.
- **`body.pg-*` scoping is only for selectors that would leak**: styled
  pages carry a `class="pg-*"` on `<body>` (`pg-chat`, `pg-chars`,
  `pg-conn`, `pg-world`, `pg-profile`, `pg-tools`), and a page-section
  selector gets the `.pg-*` prefix exactly when it has no page-unique
  name — bare element leads (`main`, `textarea`), shared names (`.card`,
  `#content`, `.member`, `#sidebar`), or multi-page ids (`#editor`). The
  contract test enforces it. A page may restyle a shared class under its
  scope — e.g. `.pg-chars .card` overrides `.card`'s grid columns for the
  characters layout. world and profile currently need **no** page rules
  at all — a page-section only exists when a page has rules the shared
  vocabulary can't express.
- **`<style>` blocks and `style="..."` attributes are banned** in page
  markup and JS-built HTML — `test/style-contract.test.js` enforces it
  (login.html is the exception: served without a session, it stays
  self-contained). JS may still *set* `el.style.*` for runtime-computed
  values (drag coordinates, textarea autogrow, popover positioning) —
  never for show/hide or static styling.
- All shared JS helpers live in `public/js/layout.js`, injected into every
  page. Pages talk to them via globals — no imports, no modules.
- **Theme color** = CSS custom properties — *never hardcode hex/rgb* in
  markup or CSS; use the tokens below. Tokens are defined only in the
  `:root` block at the top of `layout.css`.

## Design tokens (`:root`, layout.css)

| Group | Vars | Use |
|---|---|---|
| Surfaces | `--bg`, `--bg-deep`, `--surface`, `--surface2`, `--surface3`, `--panel`, `--panel2`, `--input`, `--input2` | `--surface` nav/sidebars, `--surface2` hovers, `--surface3` accordion bodies, `--panel` editors/panels/`.cvhead`, `--input` accordion headers + form fields |
| Lines | `--line`, `--line2`, `--border`, `--edge`, `--track` | `--line`/`--line2` dividers & row borders, `--border` input borders, `--edge` = `var(--accent)` selected/panel borders |
| Text | `--text`, `--white`, `--muted`, `--dim`, `--faint`, `--desc`, `--pre`, `--it` | `--muted` links/secondary, `--dim` labels, `--faint` meta rows, `--desc` descriptions |
| Accent | `--accent`, `--accent-bg`, `--ok`, `--ok-deep` | selection states, primary actions, `.badge`, `.card` background |
| Memory types | `--mtag`, `--mev`, `--mrel(--bg)`, `--mpref(--bg)` | `.mtag` type-tag colors: `.mfact` plain, `.mevent`, `.mrelationship`, `.mpreference` |
| Layout | `--mob` (700) | mobile breakpoint px — canonical; JS reads it via `mob()`, `@media` literals duplicate it. Keep both in sync |

`login.html` is self-contained and keeps its own `:root` copy of the
palette — update both if colors change.

### Themes (`html[data-theme]`)

Alternate palettes are `html[data-theme="name"]` blocks after `:root`,
overriding the color tokens (never `--mob` — a breakpoint, not a color).
The active theme is per-device — `localStorage.mp_theme`, applied by
layout.js before first paint; the picker is Interface → Theme (chat page).
Shipped themes: `''`/dark (default), `light`.
All themes share one structure — floating rounded `#sidebar`/`#content`/`nav`
panels, underlined active nav links and `.tab`s, a divider (not boxed) `.cvhead`,
and outlined buttons (`--btn` fill + `--edge` border; `.del` uses `--delbg` +
`--delm`). Themes are palettes only: retune tokens, don't re-add element rules.

To add a theme: copy a `data-theme` block, retune the hexes, add a
`'name': 'Label'` entry to `THEMES` in `js/layout.js`, and mirror the
subset in `login.html`'s inline style. `style-contract.test.js` verifies
THEMES and the css blocks stay in sync; token definitions are allowed
inside `data-theme` blocks as well as `:root`.

## Utility vocabulary (layout.css)

The sanctioned escape hatches — the *only* per-element adjustments markup
may use. Needing more than a couple on one element = a named class.

| Class(es) | Purpose |
|---|---|
| `hidden` attribute | show/hide — toggle via `el.hidden = bool` in JS, never `style.display`. `[hidden]` carries `display:none!important` |
| `.voff` | `visibility:hidden` — hides without un-layouting (wizard back button, pending avatars) |
| `.frow` (+`.fwrap .ftop .fend .between .right .g12`, `.grow`, `.shrink0`) | inline flex rows: `display:flex;gap:6px;align-items:center`; `.grow` = the flexing child |
| `.fcol` | `display:flex;flex-direction:column;gap:6px` |
| `.w<px>` (56/80/90/110/120/130/140/160/180/200/220/240/280/320), `.wfull`, `.wauto`, `.iw<px>` | widths — pick the nearest existing step instead of a new px |
| `.txd .txm .txf .txp .txa .txn` | text tone → `--dim --muted --faint --pre --accent --neutral` |
| `.dimmed`, `.phoff` | `opacity:.65`; `opacity:.45;pointer-events:none` (disabled-look) |
| `.pre`, `.mono`, `.ellip`, `.nowrap` | pre-wrap blocks / mono / ellipsis / no-wrap |
| `.mt<px> .mb<px>` (3–14), `.mt0`, `.nomargin`, `.ib`, `.db`, `.rel`, `.ptr`, `.strong`, `.fs80/.fs85/.fs90`, `.mw92` | spacing/display helpers |
| `.ta-xs/.ta-s/.ta-m/.ta-l/.ta-xl/.ta-2xl/.ta-3xl` | textarea depths (44/60/90/120/180/220/280px) |
| `.btn-xs` | compact button (`padding:2px 8px` — the ✕ in row lists) |
| `.fsel` | `width:auto;flex:0 1 180px` — a form field that flexes but holds ~180px |
| `.nolist` | `list-style:none;margin:0;padding:0` — stripped lists (add `.mt*`/`.mb*` for rhythm) |
| `.narrow` | `max-width:520px` — a content column narrower than `main`'s 860px |
| `.memsec` + `.cardtools` | relative anchor + absolute top-right action overlay on cards (delete-confirm swaps) |
| `.defpre` | view-mode "Built-in default" fact block — an empty prompt field shows the default it falls back to |
| `.subh` | muted section divider heading inside a list |

Number inputs inside `.settings` are 80px by convention — no class
needed.

### Shared component vocabulary

These live in `layout.css` between the utilities and the page sections —
any page may use them, no `.pg-*` needed:

| Class(es) | Purpose |
|---|---|
| `.ico` + `.i-<name>` | mono UI icon — vendored Lucide strokes in `public/icons/ui/` (ISC license), applied as a `currentColor` mask so they always match surrounding text. **Never use emoji for button/nav chrome** — they render colored and inconsistent across platforms. Text-safe dingbats (`×`, `↑`, `↓`, `✓`, `▸`) are fine as-is. Add an icon: drop the Lucide SVG in `icons/ui/` + one `.i-<name>` mask-image rule |
| `.menu` + `.opt` (`.sel`, `.note`, `.del`, `.frow`, `.ellip` inside) | popover menu shell — `#cmdmenu`/`#npcmenu`/`#emojimenu`/`#modelmenu` and the message-delete popover are all this + per-instance position/size (absolute by default, `style.position='fixed'` when anchored to viewport coords). `.opt code`/`.opt small` = usage + hint slots, `.opt.del` = the destructive row |
| `.veil` + `.vcard` (`.cent`, `.top`) | modal shell — `mpDialog` (dialogs) and `mpAvatarPick` (crop) use centered `.veil`/`.vcard` (z-100); `.veil.top` is the wide top-anchored tier for content cards (composer toolpick, debug partview — z-50 so dialogs still stack above) |
| `.av` (+`.av20`, `.av60`) | the round avatar — 36/20/60px |
| `.aimg` + `.w*` | square avatar image (rounded corner) — width sets both axes |
| `.gmode` + `button.on` | segmented control (Guided/Raw) — two equal options |
| `.gshead` + `.gdesc`, `.gexbox` + `.gexcap`, `.gaxcustom` | guided-mode widgets — centred slider header, dashed example box, custom-axis input pair |
| `.gchipx` | borderless × button — used inside `.gchip` and standalone |
| `.glist`, `.gchip` + `.gchipx`, `.glist-add` | chip lists — one answer per chip, × removes |
| `.grow-line` (`.sp` 120px label, `.tx` field) + `.grow-bar` | labelled input rows + button bar (guided mode) |
| `button.gen` | primary action button — green (`--ok`), the Save/Generate confirm |

## Page skeleton

Every page = `js/layout.js` shell + page markup:

- Top nav injected by layout.js (links, version badge `.ver` right of the brand name — opens the update-check popover — user menu). Settings pages are grouped under one **Settings** nav entry — each also passes `nav:mpSettingsTabs()` to `initHead`, which renders the section tabs (`SETTINGS` in layout.js; Admin is appended for `me.admin`) as a `.tab` pill row above any in-page mode pills. Add a settings page by appending a `SETTINGS` row, adding it to the page's `initHead` call, and creating the page — no nav edits needed.
- Chat page: the room `select.hd-select` picker sits at the top of the left `#sidebar` (`— pick a chat —`, owner Rename/Delete + `+ New chat` beneath it), with the sidebar panel below via `initSidebar({tabs, head, sections, buttons, footer})` — `tabs` takes a flat list for one `.tabs` row or a nested list to stack a row per group: Members / Options share the first row, Interface / System / Log the second. Options, Interface and System are `.settings`-scoped sections whose fields render through `epField` — the same labeled-control anatomy as the settings pages (selects stack under `.lbl`, numbers/checks are `.row` controls, `hint`s are visible text not tooltips). The Log tab is the prompt-log + prompt-token inspector; System's dual-purpose rows keep their bespoke `.cbline`+`.emit` anatomy (per-device toggle left, room emit control right); Interface holds per-device prefs (theme, composer buttons). The header stays a plain room-name `h2` — chat is the one page whose picker scopes the whole view rather than filtering a list. There is no right sidebar and no ⚙ toggle anywhere — the chat keeps its full width for messages. Unread counts can't be chips inside `<option>`s, so `mpPaintUnread` appends a `(n)` suffix to each room option's label (`sel._names` holds the undecorated names).
- **Breadcrumbs ride the header too** — `initHead` renders the `#pgcrumb` backdrop bar (`Home › Group › Page`) above the header card, derived from `NAV` via `mpCrumbs()` so top nav and crumbs share one hierarchy. Each segment is a dropdown: Home lists every nav group, the group segment its children, the current page a sibling switcher. Pages outside `NAV` get no crumb — their `initHead` title still carries them.
- **Every page opens with one header card** built by `initHead(root,{title,tabs?,select?,actions?,barHtml?})`, top to bottom, the same on every page (Stories is the reference): the `.tab` pill row (if any); then row 3 `.hd-bar` — the dropdown (`select.hd-select`, normal weight, if any), the picked item's + child-create `actions` (Delete, Make active, `+ New X`…), then `barHtml` controls (scope selects, toggles). Empty rows collapse. A page with **no dropdown at all** skips the bar — its create action trails the list as a full-width `.act` button inside the section (the `initSidebar` `buttons` shape; Admin is the reference). Pages declare an empty `<div id="pagehead">` and never hand-write header markup. Every dropdown defaults to its `— pick … —` placeholder (value `0`) — nothing auto-selects the first item. The picked id persists in localStorage (`mp_room`, `mp_worldbook`, `mp_memprof`, `mp_char`, `mp_prof_api`, `mp_prof_inj`) so a refresh restores it; choosing the placeholder clears it.
- **Scope pickers** (which chat/book/character/profile a page is viewing — Memories/Stories room select, World's book select, Characters' card select, Connection/Memsettings profile selects) are a `<select>` filled by `fillSel()`, not an `.rprof` list; pickers filter the page's content, lists are for browsing. A picker that selects the thing being edited can stand in for the `cvhead` title itself — `select.hd-select` (World's book, Characters' card, Connection/Memsettings profile) — so the name isn't written twice; the picked item's actions live in that cvhead's `.cvbtns` (book Delete, character ★ Persona/Delete, profile Make active/Duplicate/Delete — shown only for a selected item, and owned/per-kind as applicable). `★` in an option name = "the live one" (persona, active profile). A single on/off mode switch (Manual/Smart) is a `label.cb` in the header's controls row (`barHtml`); named modes (Books/Places) are `.tab` pills on the header's top row. Items may carry `grp` — `fillSel` wraps consecutive same-`grp` runs in `<optgroup>`s (connection profiles).
- Content: `initHead` header card → **one `.panel` per content area** (the "blue panel" — Memories is the reference) → inside it, `<h4>` sections accordionized by `setupAcc` → optional `+ New X` `.panel.settings` with `.edhead` for the editor form. Don't split a page's sections across multiple `.panel`s — sections within the panel are the accordions. Read-only list sections pass `{ph:false}` so they aren't dimmed as placeholders. A **single-pick CRUD page** (a head select choosing one item edited in one panel — Agents, Characters, all profile pages) uses `initEditorPage` instead: it emits the header card, the `.panel.settings` editor and the pick/save/delete lifecycle from a field spec, so those pages cannot drift into bespoke markup. Bespoke companions stay in the page script (Characters' wizard + guided-mode toggles hook the spec's `draft`/`custom`/`afterLock` extension points).
- Sidebar toggle: a page with `#sidebar` gets its `💬` toggle injected before the `.cvhead` title — the control sits on the header of the thing it lists (`h2{flex:1}` hugs it to the title). Pages without a `.cvhead` fall back to the nav cluster.

## Component anatomy

### `.card` — the row unit

```css
.card{display:grid;grid-template-columns:1fr 92px;gap:10px;padding:12px;
border:2px solid var(--accent);border-radius:8px;background:var(--accent-bg);
box-shadow:0 2px 6px var(--shadow)}
```

- Col 1: content cell — `.comment`/`.name` (title), `.keys` (tag line),
  `.meta` (`#id · date · scope`, `--faint`), `.desc`
- Col 2: `.btns` — `flex-direction:column` stack of narrow action buttons
  (Edit / →manual / Delete). Buttons shrink-to-fit, stacked top→bottom
- **Full-width content below both columns** (confirm rows, pickers,
  expanded detail): add a third grid child with `grid-column:1/-1`. Do NOT
  try to fit multi-button rows inside `.btns` — the 92px column overflows
- `.card.editing` = in-place edit form (`display:block`, accent border)
- `.card.off` = disabled look (`opacity:.5`)

### Buttons & the global margin trap

`input,textarea,select,button` get `margin:3px 0` globally. Inside `.btns`
that's the vertical rhythm; in ad-hoc flex rows it misaligns siblings —
strip it with `margin:0` on those buttons. `.cvhead button` already does.

`.del` (red) = destructive action. Confirm destructive actions *inline*,
not `confirm()`: the established pattern is a toggle-render — click sets a
`*PickId` global, `renderList()` re-renders, the row swaps to confirm
options (see `delPickId`/`permPickId`/`editId`/`histId` in
`public/js/memories.js`).

### Badges & tags

- `.mtag` — small tag chip, `text-transform:capitalize` (stored values
  stay lowercase; capitalize display-only). Type color variants:
  `.mtag.m<type>`. Used for memory type, `canon`, `superseded`, status
- `.badge` — green pill = "in use / active" marker on `.rprof` rows
- `.hint` — small italic dim line (counts, captions). In accordion
  headers, counts live in a `.hint` span so the `<h4>` text (the
  persistence key) stays stable

### `.rprof` — browse/action list rows

`rprofRow({name, meta, img, sel, onclick, btns})` builds the row — used in
the chat sidebar and in `.panel` lists on settings pages (profiles,
characters, world books).
`sel:true` = the accent *selected* state (the one being viewed); "in
use/active" is a `.badge`. Don't invent per-page highlight classes.

Picker `<optgroup>`s — `fillSel` wraps consecutive items sharing a
`grp` property in `<optgroup label="…">`; the caller pre-sorts items so
each group's members are contiguous (connection page groups its API
profiles this way — ungrouped first, then groups in the user's stored
order).

### `.acc` — accordions

`setupAcc(panelEl, storageKey, openDefaultTitles)` wraps every `<h4>` +
following siblings into `.acc` sections (`.acc-h` header, `.arrow`,
`.acc-b` body). Open state persists in `localStorage[storageKey]` keyed
by *h4 text* — keep dynamic content out of the h4. `openDefaultTitles`
= open on first visit; omitted = all collapsed. Pass
`{ph:false}` for read-only sections (lists, not forms) — by default a
section with no enabled input/select/textarea is tagged `.acc-ph` and
dimmed as a placeholder.

### `.edhead` — editor headers

`<div class="edhead" data-save="fn" data-cancel="fn"><h3>` — layout.js
injects `[Cancel][Save]` wired to the named globals; call
`initEdHeads(root)` after injecting markup dynamically. Saves are
explicit — never `onchange` autosave. `initEdHeads` also marks the
edhead's parent `[data-dirty]` — any `input`/`change` inside a
`[data-dirty]` subtree arms a `beforeunload` "leave site?" guard
(dirty forms warn on nav links, drawer picks, tab close, refresh);
the injected buttons clear it, and removing the form from the DOM
clears it too. Non-edhead forms opt in with `data-dirty` on their
root + `clearDirty()` on their cancel/save path (e.g. the character
wizard).

`data-edlock` (the settings pages): the editor opens as a locked
view — fields disabled, the bar is `[Edit]`; Edit swaps in
`[Cancel][Save]` and unlocks, so "did I change anything" can't be
ambiguous. Pages call `edSetEditing(el, on)` when a flow opens the
form already editing (new-item drafts → `on:true`) or returns it to
view (existing item loaded → `on:false`). Locked fields carry a
`data-edlock` flag (repeated locks + re-rendered fields stay correct);
fields the page itself disabled are never flagged, never unlocked.
View mode is visible, not just functional — `.edview` flattens inputs
into plain text on the panel and dims in-form buttons.

### `.panel` / `.settings`

`.panel` = bordered panel for forms/editor blocks. `.panel.settings`
holds settings rows: `.row` (grid `1fr auto` — `.lbl` + `.hint` left,
control right), `.lbl`, `h4` section captions, `.cbrow` checkbox rows.
**Caption split:** `.lbl` labels a form control (block, `.9em`, `--text`,
`margin-top:12px` inside `.settings`); `.cap` captions *data* — group
headers over lists (member AI/People, log sections) and read-only
display pairs. Field labels never use `.cap`.
**Checkbox convention:** settings toggles use
`<label class="row cbrow"><span class="lbl">Name</span><span class="hint">What it does</span><input type="checkbox"></label>`
— heading+hint left, toggle right, whole row clickable. `label.cb`
(checkbox-then-text inline) is only for compact toggles inside non-
settings layouts (composer tool buttons, editor forms) where a hint
row would crowd the layout.

## Page plumbing

- `localStorage` keys: `mp_token` (session), `mp_room` (last room),
  `mp_entersend` (`'1'`/`'0'`, per-device "Enter key sends" — defaults
  off on touch devices), `mp_tts` (read-aloud), `mp_chatTab` (chat
  sidebar tab index), `mp_tools` (JSON `{emoji,mic,tts,npc,img,tool:false}` —
  composer button visibility), `mp_emojix` (JSON recent-emoji array),
  `mp_worldbook` (last world book), `mp_worldtab`
  (`'books'`/`'places'` — world page tab), `mp_conntab`
  (`'api'`/`'inj'` — connection page tab), `mp_sysshow` (JSON `{dice,tool,thinking,
  tldr,image,sys,mem,mem_extract,mem_state,mem_audit,mem_sweep,mem_arc}` — per-device
  sys-line visibility toggles, chat sidebar System tab; absent key = shown.
  `mem` masters the `mem_*` pass toggles — off hides their lines and
  disables the checkboxes (positions kept); a `mem_*` turned on sets `mem`
  on), `mp_theme` (per-device theme name — `''`/dark or `light`),
  `mp_seen` (per-device read
  cursor for unread counts/badges).
- Images/SSE can't send headers — `/api/avatar`, `/api/roombg`
  authenticate via the `mp_token` cookie; `EventSource` uses `?token=`.
  Don't re-add public exemptions for them.
- Element IDs like `$('msgs')`, `$('members')` come from each page's
  markup; the `$` helper is defined per-page.
- Logout: nav link → `GET /api/logout` (deletes session server-side +
  clears cookie + redirects); the click handler clears
  `localStorage.mp_token`.

## JS helpers (layout.js globals)

| Helper | Use |
|---|---|
| `initSidebar({tabs,head,sections,buttons,footer})` | builds the sidebar skeleton (chat page); `sections` accept `settings:true` to add the `.settings` scope so `epField` specs render with the shared label/row anatomy |
| `initHead(root,{title,tabs,select,actions,barHtml})` | builds the header `.cvhead` card in its fixed order — tabs, dropdown + picked-item/create actions + controls |
| `initEditorPage(cfg)` | **single-pick CRUD page skeleton** — generates the whole surface from a spec (Agents/Characters are the references): head select (`newLabel` is its first option — the default pick; no placeholder, no separate + New button — pages without it keep `placeholder`) + Delete, a bare `.settings` editor — edhead + intro + `name`/`fields` unboxed, then one top-level `.panel.settings` per group (accordions inside) — so panels never nest panel-in-panel; stacked label-over-control fields (`.row` right-alignment only for numbers/durations/checks), `?id=`/`localStorage` pick state, edlock view/edit lifecycle, Save/Cancel. Pages declare fields+load+save only — never hand-write this markup. Spec extras: `name` (the item's name — template-owned edhead input: the h3 title swaps to it on edit via the edhead's `editing` event; specs declare `{label,hint,ph}`, never place it), `fields` (ungrouped rows after it), groups (EVERY group becomes a blue-banner accordion — `collapsePanel` maps `.pgt`→`.acc-h` + `.acc` persistence; all groups start expanded, `open:false` overrides; h4 sections stay static; each banner carries a mini `.accedit` Edit/Save/✕ driving the edhead's global edlock — editing a deep section needs no scrolling), group `sections` still nest content under the banner, field types `select`/`number`/`check`/`textarea`/`duration`/`prompt`/`info`/`custom`/`avatar`, `draft` fn/false, `viewOnly`, `itemGroup`, `afterFill`/`afterLock`, `kinds` (multi-profile pages like Connection), `pk`, `intro`/`tailHtml`, extra head `actions` |
| `epField(f, pfx?, ns?)` | **the labeled-control anatomy** — every label+control pair on every page renders through here (spec groups via `pgroupHtml`, bespoke blocks call it directly), so a layout-convention flip is a one-function edit: content controls (text/select/textarea/prompt) stack under `.lbl.mt10`; short controls (number/duration/check/info) sit right in `.row`. Extras: `val`, `attrs` (raw control attributes — `min="0" step="0.05"`, maxlength), `q` (a ? chip that opens a `.qtips` tip strip on click) + `note` (`<small>`) on the label, `title`, `ph`, `cls`, `disabled`, `onchange`, `enable` (`data-enable` gate — row dims + drops out of totals while its named control is off), `rowCls` |
| `rprofRow({name,meta,img,sel,onclick,btns})` | picker row markup |
| `fillSel(elId,items,selId,ph?)` | fill a scope-picker `<select>` — optional `value=0` placeholder, `{id,name}` options, `selId` marked |
| `pgroupHtml(g)` / `epField(f,pfx,ns)` | **the panel anatomy** — the one place group panels (`{title, hint, inner|fields|sections}` → `.panel.settings` with `.pgt` title) and spec-field markup are built; `initEditorPage` delegates to these. Hand-rendered panels (tools, chat Options) call `pgroupHtml` — never write `.panel` markup by hand |
| `setupAcc(panel,key,openDefault,{ph})` | accordionize `<h4>` sections; `{ph:false}` skips placeholder-dimming for read-only sections |
| `initEdHeads(root)` | wire `[Cancel][Save]` on `.edhead` blocks; marks the parent `[data-dirty]`; `data-edlock` heads open locked behind `[Edit]` |
| `edSetEditing(el, on)` | flip a `data-edlock` editor between view and edit — pass its panel, the `.edhead`, or a container |
| `clearDirty()` | clear the unsaved-changes guard (non-edhead forms) |
| `mpFlashSaved(msg)` | save toast — every explicit save flashes it |
| `mpDialog({title,html,input,buttons})` / `mpPrompt(title,input)` / `mpConfirm(text,{ok,danger})` / `mpAlert(text)` | **the modal anatomy** — every prompt/confirm/alert renders through the shared `.veil`/`.vcard` shell (generated once, `Esc`/backdrop/Cancel → `null`, Enter → first button, the card is `.settings`-scoped so `input:` renders through `epField`). `buttons:[{label,cls?,val?,input?}]` — `input:true` resolves the input's value, `val` wins otherwise (absent → `null`). `mpConfirm` resolves `true`/`false` with a `danger` OK button; `mpPrompt` resolves the input string or `null`; `mpAlert` resolves after OK. Native `prompt()`/`confirm()`/`alert()` never appear (CI-enforced: `no-alert` in eslint + a contract check for inline html scripts) — async/await the mp* wrappers instead |
| `draftFields(ids)` / `fillFields(d)` | preserve unsaved inputs across re-renders (call before/after `renderList()`) |
| `trigList(s)` | render a trigger string (`'a,b'` → `'a, b'`); always display triggers through it |
| `renderMprofPicker(rm, memProfiles)` | shared `#smart_mprof` follow-picker + hint (Memories/Stories) |
| `activateProf(id)` | activate a profile row |
| `mob()` | mobile breakpoint check |

Per-page boilerplate (copy this, don't reinvent):

```js
const H=()=>({'Content-Type':'application/json','Authorization':'Bearer '+(localStorage.mp_token||'')});
const api=(p,b)=>fetch(`/api/${p}`,{method:'POST',headers:H(),body:JSON.stringify(b||{})}).then(r=>r.status===401?location='/login.html':r.json());
const get=p=>fetch(`/api/${p}`,{headers:H()}).then(r=>r.status===401?location='/login.html':r.json());
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
```

## Render idiom

Pages re-render wholesale on state change (`renderList()` rebuilds
`#list.innerHTML`, then `setupAcc`/`initEdHeads` rewire). Interactive
sub-state = module-level id vars toggled by clicks (`editId`, `histId`,
`delPickId`, `permPickId`) — each toggle sets its var and re-renders.
Text inputs that must survive re-render go through `draftFields`/
`fillFields`; for click-only widgets (search-as-you-type filters) prefer
direct DOM show/hide so focus isn't lost.

## Mobile

`--mob` = 700px. Below it the left `#sidebar` is an overlay drawer
(`.open` + `.mp-scrim`, toggle or left-edge swipe in — 20px edge zone,
60px drag, horizontal-dominant — swipe back to the edge, scrim tap, or
Esc to close; edge opens ignore touches starting in form fields). The
the chat info panel is part of that same drawer — there is no separate right panel. Hover-only affordances need `display` fallbacks in the
media query. Every page needs the viewport meta tag or media queries
never fire.

Below `--mob` the settings pages re-lay out: `.tabs` pill rows
(settings subtabs, in-page mode pills) `flex-wrap` instead of bleeding
right; `.settings .row` collapses to one column (label + hint, control
below — checkboxes and number inputs keep their right-edge cell);
direct-child text inputs/selects/textareas go `width:100%` (nested
controls inside composite wrappers keep their own widths so inline
combos like `number + unit select` stay intact), and all controls get a
16px minimum font so iOS/Android don't zoom on focus. New settings rows
therefore must live inside `.panel.settings > .row` and must not put
fixed `width` on non-control last children — `max-width:100%` caps them
but anything wider than the viewport still needs a wrap/scroll plan.
