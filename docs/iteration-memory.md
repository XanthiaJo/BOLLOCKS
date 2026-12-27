# Memory prompt/chat iteration log

Reverse-chronological log of memory-system behavior bugs and the
prompt/code changes tried against them — the sibling of
`docs/iteration-chat.md` for everything `memwriter.js`, `memprompts.js`,
and the memory-injection side of `generate.js` produce.

Scope: memory *behavior* — extraction quality, trigger matching,
dormancy, arc folding, state snapshots, `mem_*` prompt dials. Chat-side
behavior (steering, tone, tool use) lives in `iteration-chat.md`; pure
plumbing bugs belong in neither.

**When you ship a memory prompt/behavior lever, append an entry** —
observed symptom, suspected mechanism, what shipped (PR #), what's
still open. Deliberately rejected levers go in too: they're the
anti-circling record. Date entries `YYYY-MM`; one entry per bug —
append follow-ups to the existing entry rather than starting a second
one for the same symptom.

How to observe: **Debug tab** prompt log shows the injected memory
block per reply; `memory →` sys lines log extraction/sweep outcomes;
the `prompt_logs` kinds `memory`, `state`, `sweep`, `arc-close` hold
each pass's request+warn, and `mem` rows record arc-close fold
outcomes.

---

## 2026-12 — arc folding correctness audit ("not convinced memories fold right")

**Observed:** live inspection found paragraph-length arc titles (a whole
prose line stored as `room_arcs.title`), arc summaries that had drifted
off their titles ("Memory System Diagnosis" → "pending snacks"), a
history-mash chapter summary on an unanchored arc, and folded members
that read as off-thread.

**Mechanism:** several small parser/span bugs rather than one wrong fold
decision —

- A model that skips the `Title —` delimiter gets its whole line stored
  as the title; giant titles then share ≥2 content words with every
  proposal (fuzzy match → ambiguous → duplicates) and over-fire the
  closed-arc "title word reappears" retrieval.
- `[arc-close]` discarded the written "how it settles" summary — a failed
  or empty-span close pass left a stale advance note (or a template echo
  like "how it settled") as the chapter.
- `opened_messages_id_fk IS NULL` arcs (manual or sweep-created) ran the
  chronicler over message-id `0..close` — the whole room history — and
  the model summarized the head+tail mash.
- The prompt's "put that thread's arc line FIRST" read as "before the
  bullet" while the parser only linked a following arc line — a
  literal-reading model's beats never filed.
- Historical: a folded memory merged by the sweep could lose its arc
  link (mem 815→821 on live) — unreachable on current code since all
  supersede paths exclude folded rows.

**Shipped:**
- `arcTitleSplit` (shared extraction/sweep parser): titles capped ~80
  chars at a word boundary, overflow moved into the summary.
- `[arc-close]` stores its summary (`COALESCE(NULLIF(?,''),summary)`).
- `consolidateArc` derives missing span anchors from `arc.created` /
  `arc.updated` — no more whole-history excerpts.
- Bullet→arc filing falls back to the last *preceding* arc line when
  none follows; prompt clarified to "FIRST among the arc lines".
- Fold outcome now lands in `prompt_logs` as a `mem` row (folded N of M,
  or why nothing folded) — visible in the Debug tab. Each extraction pass
  likewise ends with a `mem` row naming what it stored/filed/refused/
  retired — an `extract` row's raw model text alone couldn't say.

**Deliberately not done / open:**
- *`upArc` wholesale summary replacement stays* — advances still
  overwrite the summary; the title/summary drift seen live is the
  extraction model naming a mismatched development, not a matcher bug.
- *Existing prose titles aren't repaired* — the parse cap is forward-only;
  rename via Stories if a live title offends.
- *Open*: if folds still look wrong, watch `mem` rows for "nothing
  parseable"/empty-pool patterns before blaming the member picker.

## 2026-12 — ambient memory misfires ("buddy/kira fire every reply")

**Observed:** on live, every reply carried the same ~13-memory block —
memories fired on speaker names in message prefixes and on lone ambient
words, and nothing ever went dormant.

**Mechanism:** the trigger haystack included speaker-name prefixes plus
the replying card's own name/description/nicknames, and a single
keyword hit sufficed regardless of how many triggers a memory listed.
Every ambient fire stamped `last_fired`, so the dormancy sweep could
never retire them.

**Shipped (PR #334):**
- Content-only haystack for memory triggers — speaker prefixes and the
  replying card's own names no longer count (world-entry keys keep the
  wider haystack; they're meant to be eager).
- `min(2, triggerCount)` distinct content hits required — a lone
  ambient word can't resurrect a multi-keyword memory.
- Under `mem_budget` pressure, cap ranks by hits-then-newest; the block
  still displays chronologically.
- Preamble hardened — memories are "background facts, not conversation
  topics — never mention or answer from one unless it bears directly
  on what was just said."

**Deliberately not done / open:**
- *Canon memories still inject unconditionally* — a canon line that is
  itself noise stays; fix the memory, not the injector.
- *Over-broad trigger lists* are a content fix, not a matcher fix — if
  a memory with 2+ keywords keeps misfiring, its triggers are too
  common, tighten them.

## Member-fold word gate (2026-12-27)

**Symptom (live):** memory 2533 ("Ellie threatened Karima with a lecture
on magnesium") filed under arc 164 "Memory System Diagnosis" — reads as
a random filing. Fold came from the cap-drop close pass: arc dropped
over `mem_max_arcs` → `consolidateArc` ran the member pick over a
days-wide candidate pool → the model answered "Members: 2, 7, 8" and
three unrelated scene memories folded under a dead meta/fiction-mash
thread. Numbering was correct — the model genuinely judged them beats
(its notes mashed POTS diagnosis with the repo-debugging meta talk).

**Shipped:**
- Picked members must share ≥1 non-stopword, non-member-name content
  word (`arcWords`) with the thread's title+notes or they stay
  top-level — a missed fold is cheap, a wrong one misfiles. The fold
  log row reports gated picks ("N picks shared no thread words").
- `MEM_ARCS_SUFFIX` gained a meta-exclusion line — chatter about the
  chat/memory system itself is never a storyline, so threads like
  "Memory System Diagnosis" stop spawning at the source.

## Frozen scenes + drifting arc titles (2026-12-27)

**Symptom (live):** Room 4's scene snapshot froze mid-action for 20
days — `refreshStaleState` only fired before a reply, so dormant rooms
showed stale state in the memories UI until somebody spoke. Arc titles
drifted the other way: summaries advance per beat but titles stay
fixed ("The Morning Tea Protocol" ended up about a subpoena), so
closed threads record the wrong name.

**Shipped:**
- `GET /api/room` triggers `refreshStaleState(viewed)` — no new chat
  needed, but silence must be ≥45min (nobody plausibly moved sooner);
  same 30min stale threshold + per-room rate limit, lapse measured to
  the view.
- `MEM_CLOSE_PROMPT` asks the chronicler for a final `Title:` line —
  `consolidateArc` retitles the record (`ARC_TITLE_MAX`-capped); a
  missing or same-name line is a no-op.

**Deliberately not done / open:**
- *Fold-on-drop kept* — the close-window anchoring makes drops fold
  their true span; the word gate handles the grab-bag quality problem
  that remained. If misfilings continue, next lever is dropping the
  member pick on cap-drops entirely.
