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
anti-circling record. Date entries `YYYY-MM-DD`; one entry per bug —
append follow-ups to the existing entry rather than starting a second
one for the same symptom.

How to observe: **Log tab** prompt log shows the injected memory
block per reply; `memory →` sys lines log extraction/sweep outcomes;
the `prompt_logs` kinds `memory`, `state`, `sweep`, `arc-close` hold
each pass's request+warn, and `mem` rows record arc-close fold
outcomes.

---

## 2026-12-29 — the state pass invented a bridging event to reconcile a contradiction

**Observed (live, room 2):** state had Sir Rackington on the bed all day
(warm-spot rows since 12:01). His replies then confessed the paw reports
were staged — "from floor level he never had a sightline." At 13:52 the
state pass wrote `SirRackington — in Karima's arms, being carried
downstairs` (row 3021) — a carry event **nobody said**: the pass
bridged "was on bed" + "confesses floor level" into a plausible
transition rather than leaving the contradiction. Still live at 14:23 —
no audit fired on it. When Karima asked "how did you end up on the
floor," the *card* was the one with the working epistemics: his thinking
grounded "floor" in anatomy (casters can't climb), the still-open
transport-request arc (nobody lifted him), and his own confession —
then corrected the premise in character: "the bed was apparently a
rumour you all agreed to believe."

**Mechanism:** `MEM_STATE_PROMPT` asks for current truth but has no
rule against *synthesizing the transition*: a contradictory chat +
carried set invites the model to invent the event that explains the
change. Third confabulation class logged (after reply-invention and
extraction-copying): reconciliation interpolation.

**Levers:**
- Cheap: a clause in `MEM_STATE_PROMPT` — rows state what's true now;
  never invent the event that explains a change; when the chat and the
  previous set conflict, take the chat's claim for that subject and
  drop what the chat doesn't support.
- Middle: a correction should be an audit trigger — a state pass that
  tombstones/supersedes a row is precisely the moment to re-verify the
  rest of the set against chat (audit currently rides sweep cadence,
  so 3021 sat live).
- Deep: state-row provenance like `mem_runs` — tag each row with the
  pass + evidence span that produced it; contradiction kills the row
  with its evidence instead of letting it linger.
- Note the good half: open arcs gave him real positional evidence —
  the card self-corrected from thread state. Open threads are already
  stronger grounding than rows get credit for.

**Open:** whether the prompt clause reaches the interpolation habit;
whether corrections cluster at scene transitions (location changes are
where contradictions surface).

**Shipped:** the prompt clause (#450); a state pass that rewrites or
retracts rows now fires the audit off-cadence — the middle lever, so a
row like 3021 dies in the pass that wrote it instead of waiting for
sweep cadence. Adds alone don't trigger (a new subject extends the set
without contradicting it). State-row provenance and arcs-as-evidence
stay open.

---

## 2026-12-29 — swiped variants kept their extracted memories as canon

**Observed:** a swipe replaces the reply's displayed text, but memories
extracted from the replaced variant stayed stored — the paw incident's
second half. Canon said "paw on the laptop" even after the reply that
invented it was swiped away, because extraction is watermark-batched and
nothing linked a stored memory back to the text that produced it.

**Shipped (PR pending):** extraction-run provenance — each pass records
its `(lo, hi]` message window + a hash of the texts it read (`mem_runs`;
`memories.mem_runs_id_fk`). A swipe/flip/edit on a message inside a run
window rehashes it: hash mismatch retracts that run's live memories
(self-supersede + a `retracted` bookkeeping flag, so cap/dormancy
tombstones can't be accidentally revived) and re-reads the window
against current texts; a match — e.g. flipping back to the variant the
pass actually read — reactivates the original rows verbatim with no LLM
call. A forced `maybeUpdateState` follows a rewrite so scene state
re-derives too. A pass that detects canon moving mid-read (swipe during
extraction) hands straight to the rewrite path — the race self-heals.

**Open:**
- Arcs deliberately don't re-do: `[arc]` advances, opened threads and
  baked beats/summaries from a retracted run stay. A thread opened off a
  swiped-away variant keeps existing until normal lifecycle — full arc
  versioning needs per-run arc provenance if it ever bites.
- `memory →` activity lines stay live room rows (chronological room
  truth, not variant context) — including the retract/re-read lines a
  rewrite posts.
- Dedupe interacts honestly: a retelling superseded under a retracted
  memory doesn't revive — the re-read is what restores coverage.

---

## 2026-12-26 — arc folding correctness audit ("not convinced memories fold right")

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
  or why nothing folded) — visible in the Log tab. Each extraction pass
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

## 2026-12-26 — ambient memory misfires ("buddy/kira fire every reply")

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

## Dropped-arc revival + self-expiring state (2026-12-28)

**Symptom (live):** two gaps from a live-data review —
- A project that fell off the open-arc cap and got mentioned again
  spawned a *duplicate* arc instead of continuing the old thread.
- Self-expiring state rows lived for hours past their moment —
  `laundry load 2 — 15 mins left` needed no contradiction to be
  false, just time.

**Shipped (PR #396):**
- `[arc]` advances fuzzy-match `dropped` arcs (exact title, then
  `arcVariant`) — a quiet stretch revives the thread with its
  history; `upArc` re-anchors `opened`/`closed` on revival.
  `resolved` stays closed by design.
- Extraction + sweep prompts teach that recurring work is one long
  thread — quiet ≠ complete.
- The state audit retracts rows that expire by nature — countdowns,
  held items, mid-motion states — when chat has moved on, no
  contradiction needed.

**Deliberately not done / open:**
- *Revival trusts the fuzzy match* — a genuinely-new thread sharing a
  title variant could hijack an old arc's history; watch `mem` rows
  for surprise advances on long-dead arcs.

## Recency grace: mem_recent (2026-12-28)

**Symptom (live):** bots forgot the washing-machine incident by
evening — a memory whose triggers stopped being said went silent
within a handful of messages, and `mem_max_event` tombstoned it soon
after. Extraction → trigger-gated injection → cap retirement had no
layer between "happened ten messages ago" and "ancient history".

**Shipped (PR #399):**
- `mem_profiles.mem_recent` (default 3): the newest N triggered
  memories inject unconditionally — a sliding recent-happenings
  window; rows age out as fresher ones land and resume normal
  trigger-gating. `0` disables; `state` and canon rows excluded.
- Mem-profile defaults aligned across schema, API and UI in the same
  PR — the three had drifted.

**Deliberately not done / open:**
- *Recency counts extraction order, not salience* — three mundane
  bullets push a consequential one out of the window. If that bites,
  rank the window by trigger-hit recency rather than `created`.
## Reported-event extraction gap + mention-memories (2026-12-28)

**Symptom (live):** "remember me falling over the other day?" — two
days after Karima reported falling in the garden, hurting her thumb
and nearly passing out. Pulling the live DB showed the *event was
never stored*: the pass over her message wrote only scene-state
rows, and the next pass filed "her hand injury has healed and she
can move it without major swelling" — turning "it hurt a lot" into
"healed". When the recall ask landed, extraction filed the *mention*
— "Karima mentioned falling over recently, prompting Ellie to
immediately suspect a new injury or incident" — which also baked
Ellie's confabulated guess (a "beanbag ambush") into stored fact.
A memory_search for the fall can therefore only surface the
meta-mention; the real event isn't in the store at all.

**Mechanism:**
- Retrospective human reports look under-weighted — a one-message
  "I fell over earlier / it hurt / it's fine now" reads
  resolved-in-the-same-breath, and the pass produced states but no
  event line.
- Mention-memories: a recall question + the AI's guess parses like
  an event to the extractor — it stores hearsay rather than
  resolving the referent, and the event+fact dual-write doubles it.
- Whatever the AI *says* during the span is extraction material, so
  a confabulated guess gets preserved as fact.

**Shipped (this PR):**
- Extraction prompt gains the weighting line — a human recounting a
  real-world happening (injury, scare, appointment, visitor) keeps
  its full weight even told after the fact or self-resolved: write
  the happening, never the mention; an excerpt that only references
  an older happening yields the happening in past tense, the
  reference alone is not a memory.
- Insert-time content dedupe in `memwriter.js` — a bullet identical
  (normalized) to a live same-room row is skipped outright and logged
  in the `mem` ops row. The trigger-overlap `dedupeNew` only covers
  `type='event'`, which is why the [event]/[fact] twins and the
  [fact] triple (#2420/#2426/#2427) survived. (A bullet once carried
  [supersede] tags that always stored — the exception left with the
  pure-ADD split: extraction no longer retires.)

**Deliberately not done / open:**
- *Near-duplicate content* — the new check is exact-normalized only;
  paraphrased retellings still rely on `dedupeNew` (events) and the
  LLM sweep (the rest). If twins keep appearing reworded, the next
  lever is widening `eventRows` beyond `type='event'`.
- *Confabulation capture* — the AI's wrong guesses remain legal
  extraction material; suppressing them needs source attribution the
  store doesn't carry.
- *memory_search breadth* — a three-word query returned 653 hits;
  whole-word scoring lets common names dominate. If recall keeps
  surfacing meta-mentions over substance, weight rows about the
  subject over rows about mentions of the subject.

## 2026-12-28 — memory_search recall is FTS5 now (#421)

The "653 hits on a three-word query" open item from the falling-over
entry: whole-word scoring was OR'd — any single word hit passed the
`score > 0` filter, so a name used constantly ("karima" appears in
hundreds of rows) flooded the tail and `count` was the only trim.

**Shipped:**
- `memories_fts` — a porter-stemmed FTS5 shadow of `memories.content`,
  created in the base schema + a `memories-fts` migration backfilling
  existing rows. SQL triggers (`AFTER INSERT` / `DELETE` / `UPDATE OF
  content`) keep it synced for every write path — extraction, sweeps,
  state rows, manual edits, cascade deletes, seeds — no code path can
  forget it.
- Query terms are AND'd (all must hit); an OR pass runs only when the
  strict query found nothing. `bm25()` ranks: rare words weigh heavy,
  frequent ones barely register — BM25 is the IDF lever done properly.
- Trigger words + arc titles aren't in the index (they live in other
  tables); rows matching only there join as extras after ranked hits,
  preserving the "a memory filed under the word is about it" reach.
- Results cap at 50 by default (`count` widens); the head already
  reported `k of N`.
- Fix detail: FTS5's `'delete'` command syntax errors on plain tables —
  `DELETE FROM memories_fts WHERE rowid=…` inside the triggers instead.

**Open:**
- `history` `search` still uses `LIKE %q%` — the opposite failure
  ("fell over" won't match "falling over"). A `messages_fts` swap is
  the natural follow-up.
- bm25 ranks content only; trigger/arc extras sort below ranked hits
  rather than being scored in. If a filed-under-the-word memory keeps
  landing below weak content hits, fold the extras into the FTS row
  (index a denormalized triggers/arc column) instead of unioning.

## 2026-12-29 — actor attribution frays in extraction (live evidence + prompt lever)

The "Rackington thinks he's Buddy" blip wasn't identity confusion — the
model followed corrupted state faithfully. Chain: the reply model
invented the paw at 12:19:40 (a caster-wheeled server rack borrowing
Buddy's rabbit anatomy for the laptop-embargo gag) → extraction stored
it as `[event]` fact (#2999) → the scene pass wrote "Sir Rackington's
paws planted on the lid" into live state → every later reply read the
paw back as canon. One invented gesture became durable memory. The
thinking lines (newly visible) show the model reasoning *from* the bad
state, not around it.

User reports a broader pattern: stored memories and arc beats drifting
on *who did what* — subject swaps across multi-actor beats (holder vs
held, offerer vs requester, paw-owner vs paw-borrower).

**Root cause candidate**: neither `MEM_EXTRACT_PROMPT` nor
`MEM_STATE_PROMPT` carries attribution guidance — "name the subject" is
not "name the actor". Nothing anywhere tells the extractor that a
subject's actions/props/anatomy can't transfer between characters.

**Shipped:**
- `MEM_EXTRACT_PROMPT` + `MEM_STATE_PROMPT` gained an explicit
  attribution clause — subject = the character who acted, no
  transferring actions/objects/anatomy between characters.

**Open:**
- Reply-side confabulation is the upstream source: a card inventing
  anatomy/props in its own reply gets extracted as `[event]` with no
  "the AI asserted this" qualifier — the state audit compares rows to
  recent chat, but the chat itself contained the claim, so it can't
  catch it. Cross-checking physical claims against card anatomy
  (casters have no paws) would need the audit to read card
  descriptions, which it doesn't.
- Custom `mem_extraction_prompt`/`mem_state_prompt` overrides don't
  inherit the clause — same caveat as the reported-event weighting.
- If attribution keeps fraying at arc level: thread titles/beats get
  written by the same pass — watch whether arc summaries pick up the
  clause or need their own.
