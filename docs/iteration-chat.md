# Chat prompt/code iteration log

Reverse-chronological log of observed chat-behavior bugs and the
prompt/code changes tried against them — what was observed, what the
suspected mechanism was, what shipped, and which hypotheses are still
open. The point is to not go in circles: check here before re-trying a
lever that already landed (or was deliberately rejected).

Scope: chat *behavior* problems — fixation, tone, steering, recall,
tool-use oddities — i.e. what `generate.js`'s prompt assembly and the
reply loop produce. Memory-system behavior (extraction, triggers,
dormancy, arcs, state snapshots) lives in `docs/iteration-memory.md`;
pure plumbing bugs (routes, storage, auth) belong in neither.

**When you ship a prompt/behavior lever, append an entry** — observed
symptom, suspected mechanism, what shipped (PR #), what's still open.
Deliberately rejected levers go in too: they're the anti-circling
record. Date entries `YYYY-MM-DD`, newest first; keep one entry per bug —
append follow-ups to the existing entry rather than starting a second
one for the same symptom.

How to observe: the room's **Log tab** (prompt log + prompt-token
inspector) shows the exact request per reply; `prompt_logs` keeps the
newest 500 per room (`GET /api/promptlog?room=&n=`); `genstats` has the
section breakdown. Reproduce in tests with `mockLLM` + inspect
`llm.requests`.

---

## 2027-01-01 — replies retread injected context instead of drifting (the "penguin" report)

**Observed (live, reported):** ~90% of replies replay memories and open
story threads already in context rather than moving the conversation.
The target dynamic is small spontaneous bits — little shared silly
threads a plain chat model does unprompted ("the penguin is trying his
best").

**Suspected mechanism:** the unconditional injectors hand every reply a
standing script — open arcs ("keep advancing this thread"), canon
memories (always in), scene state, trigger re-fires — and the loop
self-feeds: retreads land in history as the card's own assistant turns
*and* get extracted as fresh memories that re-inject. Same family as
the jigsaw fixation (#358) and the Buddy subject-arc loop (2026-12-29
below) — those were single-topic fixations; this is the diffuse
everyday version: not one dead topic, just "the injected context is the
material."

**Levers (reported for later exploration — config first, code maybe;
issue #541):** close stale arcs · `presence_penalty` ~0.4–0.8 on the
connection sampling (the literal anti-retread knob;
`frequency_penalty`/`repetition_penalty` at the phrasing level) ·
post-history instructions naming the retread ("recalled notes are
background, not your script") · canon-memory trigger audit ·
temperature ~1.0 · example-dialogue banter · chat-profile spontaneity
for unprompted new material.

**Open:** which side dominates for this user — injection pressure or
assistant-turn momentum (Log tab → Prompt use shows which blocks carry
the tokens); whether a code lever from the Buddy entry earns its keep
(subject-arc exclusion from the subject's own prompt, arc aging), or a
new one (e.g. a per-room "drift" dial that trims canon/triggered
injection when the human isn't steering). Nothing shipped — tuning
exploration, not a bugfix pass.

---

## 2026-12-29 — the tool-use fight: catalog dance, one fatal blank hop, abandon-on-retry

Live in room2 (msgs 7558-7567): Karima had to push Rackington twice
("You coulda looked at the actual code", "Tool. Go") before he reached
for a tool at all. When he finally did — `use_tool` for the `github`
def, then a `memory_search` — the very next hop returned an empty
completion → `couldn't reply — it returned nothing`, and the operation
died orphaned. `/continue` then made him *apologize and re-narrate* —
the pending `github` call never happened.

Three compounding mechanisms, not one:

- **The catalog dance is itself the fumble surface.** `tools` carried
  only `use_tool`, so every real call cost a `describe:true` schema hop
  plus an envelope-wrap hop — and the API `tools` field is exactly what
  tool-calling fine-tunes key on. Small models (z-ai/glm-5.3-flash)
  pay double: more hops to drift on, weaker call format.
- **One blank hop was fatal.** The reply loop had no empty-retry —
  llmCall's memory passes retry once but replies didn't. A flaky
  endpoint empties mid-loop and the gathered results orphan.
- **The retry nudge didn't name the dropped call.** "continue where
  you left off" + a couldn't-reply line reads as "rewrite your last
  message" to the model — the echoes were in history but unmarked.

Shipped (#470): per-connection **direct call style**
(`users.settings.tool_direct`, Tools → call style settings)
ships the real defs (name + schema, prose stripped) so calls fire in
one hop; the loop re-asks once on a no-calls/no-content response
(warn `empty — retrying`); a mid-loop empty posts `…mid tool-call`,
and `/continue` spots the in-flight `<card> → <tool> →` echoes newer
than the card's last real message and steers: "your last attempt was
cut off mid function-call — resume it…".

Open: whether direct mode alone stops the "Tool. Go" pushing or the
Functions policy also needs a nudge for reluctant models; whether
one retry is enough for genuinely flaky endpoints (watch for
`empty — retrying` + `empty` pairs in prompt_logs).

---

## 2026-12-29 — regen sys lines stranded at the tail (live: thinking after the reply)

On a swipe-regen the thinking line posted AFTER the reply it belonged
to. Mechanism: swipe variants store their text in place, but
`generateReply` posts its sys lines (tool echoes, thinking) as fresh
rows — which only ever land at the room's tail. First generation looks
right (sys rows precede the reply naturally); every regen stranded its
sys output after the reply's fixed slot.

Shipped (#447): variants own their sys context — a regen pass's
sys rows fold into the variant payload as `{t, s:[texts]}` and the rows
delete; variant 0 folds the original pass's rows the same way on the
first regen. The frontend replays the active variant's `s` lines as sys
rows before the reply (same stype classes → same per-device toggles),
and orphaned payloads die with their reply on delete. Bonus: folded
tool echoes also leave `history` search + prompt-history instead of
lingering as stale transcript.

Open: a regen's `couldn't reply` lines still land as live tail rows —
they're terminal events, not variant context; watch whether that reads
as noise.

---

## 2026-12-29 — a card invented anatomy in its own reply (the "paw" incident)

Sir Rackington — a caster-wheeled server rack — replied "lifts his paw
off the laptop lid", reading as him thinking he's Buddy. He wasn't
confused about identity: **the model invented the paw two replies
earlier** (12:19:40, "shifts a paw… formal as a customs seal"),
borrowing the rabbit's prop because "plant a paw" was the funnier
staging for the laptop-embargo gag. Extraction then stored it as
`[event]` fact and scene state — every later reply read the paw back
as canon and kept it. The new `thinking` sys lines were the diagnostic
gift: his reasoning shows him working *from* the stored state, not
around it — this is what a stored-state-confabulation loop looks like
from inside the generation.

**Mechanism**: reply-side confabulation — a card asserting physical
facts about itself that its sheet doesn't support. Nothing in the
prompt grounds anatomy/props; the instructions block polices *voice*
("ONLY <name>", don't speak for others) but not *bodies*. The memory
side is logged in `docs/iteration-memory.md` (attribution clause
shipped, #444); that entry covers the storage half of the loop.

**Open:**
- Whether the instructions block should carry a grounding line —
  "describe only what <name> can actually do/have; another character's
  props and anatomy are theirs" — or whether that's better enforced
  downstream (state audit cross-checking claims against card sheets).
- Correlation to watch: prop-borrowing may cluster in scenes with
  heavy physical business (everyone acting on the same object — the
  laptop here).
- The incident validates `thinking` lines as a debugging surface: the
  corrupted-state reasoning was visible without touching `prompt_logs`.

---

## 2026-12-28 — history `search` is FTS5 now (follow-up to recall-sell)

The recall-sell clause (#417) only pays off if the search itself finds
things — and `history`'s `search` was a `LIKE %q%` substring: "faint"
never reached "fainted", and a multi-word query had to appear verbatim.

**Shipped:**
- `messages_fts` — porter-stemmed FTS5 shadow of `messages.text`
  (base schema + `messages-fts` migration backfill; `AFTER INSERT` /
  `DELETE` / `UPDATE OF text` triggers sync every write path, same
  pattern as `memories_fts`).
- `search` builds terms from the query (AND'd — all must hit — with an
  OR pass only when strict matching finds nothing), id-INs into the
  existing scoped query, and keeps `LIKE %q%` as the fallback for what
  term-matching can't tokenize (partial words, punctuation runs).
- Results stay chronological — `history` is a transcript reader, not a
  ranker; relevance ordering belongs to `memory_search`.
- Irregular forms (`fell`↔`fall`↔`fallen`, `went`↔`go`, UK `-t`
  endings like `dreamt`) expand query-side via `lib/enforms.js` — a
  static lemma-group table emitting `("fell" OR "fall" OR "fallen")`
  per term, shared with `memory_search`. Porter covers regulars; a
  real lemmatizer dep (compromise/wink) was rejected — ~150 groups of
  data beats the project's first runtime dependency.

**Open:**
- The `memory_search` counterpart shipped as #423; between them the
  recall surface is term-matched end to end. `memories` trigger-word
  matching (prompt injection) still uses plain whole-word regex —
  same irregular gap lives there if it ever bites.

---

## 2026-12-28 — confabulating instead of searching memory

**Observed (live):** the human referenced a past event ("falling
over") that extraction had stored, but its triggers didn't fire — so
the memory never entered the prompt. The AI treated absence from the
prompt as absence from existence and improvised rather than checking.

**Mechanism:** the Functions pointer sells *answering asks* and
*stale info* but never says the prompt is a subset of what the card
can know — nothing distinguishes "I don't have that memory" from "I
haven't looked yet". Trigger-gated injection means most stored
memories are invisible most of the time by design.

**Shipped (this PR):** when `memory_search` and/or `history` is bound
to the replying connection, the pointer gains one sentence — "You
hold more than this prompt shows — if you half-remember something or
someone acts like you should know it, call \<tools\> before denying
it or guessing." Conditional on the catalog: naming an unbound tool
would sell a dead call, and a connection with neither bound truly has
no recall beyond the prompt.

**Deliberately not done / open:**
- *Depends on the binding existing* — if live confabulation
  continues, first check the card's connection actually has
  `memory_search`/`history` in `tool_conns` (Tools tab "Usable by" /
  the connection's Functions checklist); the clause can't appear
  otherwise.
- *Small models may still not self-initiate* — the corrective re-ask
  (detect a "don't remember" reply with no search call made, re-ask
  once) is the heavier lever, unbuilt pending evidence this clause
  isn't enough.

**Live evidence (same day):** confirmed on room 2 — Ellie answered
with a confident confabulation ("the beanbag ambush during the repo
diagnosis" — the fall was actually in the garden), and her
connection binds only web_search/get_time/github, so the clause
can't appear for her until `memory_search`/`history` are bound —
the binding is the prerequisite, not the prompt. Rackington's
connection carries the full stack and he *did* call memory_search —
but only after the human typed "You should be able to use a tool
function", which is exactly the self-initiation gap the clause
targets. Separately, the fall event itself was never extracted —
his search could only surface the meta-mention (matching
iteration-memory entry).

## 2026-12-28 — regenerating one reply left the AI run stale

**Observed:** the edit bar's save&regen refreshed the contiguous AI
run after an edit, but stepping **›** past the last swipe variant
regenerated only that one message — the replies after it still
answered the replaced variant.

**Shipped (PR #394):**
- `messages/swipe` accepts `chain:true` — after the single regen
  lands it hands `genBusy` to a detached `regenChain`, refreshing the
  following run in original speaking order over SSE.
- The swipe stepper asks "Regenerate the AI replies that follow too?"
  when a contiguous AI run follows; `aiRunAfter` shares the run-walk
  (sys lines don't break it, a human message does) with the edit bar.
- Rows mark while they regenerate so the in-flight run is visible.

**Open:** none recorded — same regen semantics as save&regen.

## 2026-12-27 — tool-loop budget + per-connection sampling become user levers

**Shipped:** two knobs surfacing existing behavior rather than fixing a
bug — `users.settings.tool_max_hops` (Tools page → "reply loop", 1–20,
default 5) controls how many tool-result rounds a reply may run before
the PR #391 forced wrap-up fires; and `users.settings.conn_sampling`
(Connection page — temperature, top_p/top_k/min_p, freq/presence/
repetition penalties, seed, logit_bias) spreads into reply request
bodies per connection profile (default temperature stays 0.8; seed -1
is the ST random sentinel, never sent). Extraction, sweep, TLDR and
vision calls deliberately keep their fixed temperatures — only chat
replies + `profiles/test` take the knobs.

**Open:** whether a higher hop budget helps or just burns tokens on
small models that loop — 5 was chosen for ~3-hop real investigations;
watch `prompt_logs` `reply-tool` counts if it gets raised.

## 2026-12-27 — unprompted lines answered absent humans

**Observed:** a chatsweep-fired Ellie reply recognized that it was
unprompted but still said goodnight as though the humans were awake and
reading.

**Mechanism:** the sweep supplied a one-line spontaneity nudge, but
`generateReply` still appended the normal human-lead steer (`Answer
<name>'s latest line`). The final instruction therefore mixed "speak on
your own initiative" with "answer the last human", so the model treated
the stale line as a live cue.

**Shipped (this PR):**
- The sweep now builds a randomized idle-room nudge: it names the quiet
  duration, says the humans may be away, picks a broad initiative angle
  (observation, small action, fresh topic, stray thought, or natural
  continuation), and bars greetings to absent people plus meta talk
  about being unprompted.
- `generateReply` gained a `followLastSay` switch; the chatsweep sets it
  false so an unprompted reply does not inherit `Answer <name>'s latest
  line`. Explicit user-triggered replies keep the steer.

**Still open:**
- Whether randomized initiative produces enough variety without
  sacrificing scene continuity; watch the next overnight sweep lines.

## 2026-12-27 — tool-loop exhaustion looked like a hang

**Observed:** Rackington chained 5 github calls investigating the repo
(live log 18:37 — tree → src → file memwriter → file db); the 6th
fetch hit `MAX_TOOL_HOPS` with calls still coming and empty content →
`empty` warn → throw → console-only. The room saw typing-on then
nothing.

**Shipped (PR #391):** at the cap with calls outstanding, defs are
stripped and one forced wrap-up pass asks the model to reply with what
it gathered (outstanding calls get stub "budget spent" tool messages).
Any failure shape — net, HTTP, api-error, empty — now also posts a
`<card> → couldn't reply — <reason>` sys line (stype `tool`, same
toggle bucket as the echoes it follows) before the error propagates.
`/continue [<card>]` ships alongside as the human's recovery gesture:
a `<who> → continue <card>` marker posts (the model reads it in
history like a tool echo), then the target regenerates with a
carry-on nudge — default target is the card that last *tried* to
speak, so a couldn't-reply line counts.

## 2026-12-26 — tool calls emitted but the envelope fumbled

**Observed:** follow-up to the entry below — after #361's prompt sell
landed, Sir Rackington (qwen/qwen3.8-flash) *does* emit `tool_calls`,
but fumbles the protocol: `use_tool({"name":"list_functions"})` (named
the intent instead of calling bare), `use_tool({"name":"github",
"arguments":{"action":"search_repositories","query":"bollocks"}})`
(hallucinated the real GitHub API's args, never `describe`d), then
three replies narrating calls that were never emitted ("the call went
nowhere") — the user eventually ran `/tool github Sir Rackington …`
for him. Ellie (glm-5-3-flash) lists, describes, drills — flawless on
identical plumbing. Also spotted: a `</mm:think>` reasoning-tag
remnant in a reply (provider folding CoT into content).

**Shipped (this PR):**
- `use_tool` tolerates the fumbles: name aliases
  (`tool`/`tool_name`/`function_name`), arg-bag aliases
  (`args`/`params`/`parameters`/`input`), flattened top-level keys
  collected as the arguments.
- An unknown inner name returns the *index* instead of a dead-end
  error — an invented `list_functions` self-corrects in one hop.
- A missing-required-param error now carries the tool's schema inline —
  no separate `describe` hop needed to recover.
- Reply cleanup strips `<think>`/`<mm:think>` blocks and stray
  `</…think>` remnants before the `Name:` strip.

**Still open:**
- *Narrated calls that never happened* — after a failed call the model
  wrote "the call went nowhere" with no `tool_calls` at all; the #361
  sell isn't holding under failure. If it recurs, the corrective re-ask
  (one nudged retry when a tool-asked reply returns prose) is the next
  lever — still unbuilt.
- *Hallucinated arg names for a described schema* — he passed
  `search_repositories`/`query` before ever describing. Schema-in-error
  (above) means the next hop has the truth; watch whether small models
  still guess instead of reading it.
- *Inline clock narration* — he prefixes lines with the time ("20:12.
  You've been under for seven hours"), presumably reading the
  `include_time` block aloud. Cosmetic; unfixed.

## 2026-12-26 — tool calls narrated or declined outright

**Observed:** on live, Sir Rackington (qwen/qwen3.8-flash via
OpenRouter) never emits `tool_calls` — he narrates the call in prose
(*a caster taps the table leg like a key on Enter*) or declines a
direct ask because the information already appeared in chat ("I saw
it, so the call is unnecessary"). Ellie (glm-5-3-flash) calls fine
through identical plumbing.

**Mechanism:** not plumbing — `use_tool` is offered on every request,
and a direct probe of the model under a minimal prompt returns a real
`tool_calls` response immediately. In the ~19.5k-char RP prompt the
one-line Functions pointer competes with persona narration and loses;
the model also treats "the answer is already in history" as discharging
the request.

**Shipped (PR #361):** the pointer now carries the sell —
"Emit the actual function call — narrating or describing a call in
your reply text does not run it. When someone asks you to use a
function that request is not optional — call it even if you believe
you already know the answer; information seen earlier in chat may be
stale, the call is what makes it current."

**Deliberately not done / open:**
- *Inline tool catalog in the prompt* — rejected by the user; the lazy
  index (call `use_tool` with no name) stays the design.
- *Block order* — `tool_use` sits early in the prompt; the owner's
  injection profile `prompt_order` can move it late (near
  `instructions`) for recency. Untried, zero code.
- *Per-card slot* — `post_history_instructions` lands in the priming
  position; a card-specific "calls, not narration" line is available.
- *Server-side enforcement* — nudge when a human line addresses the
  card and names a bound tool, or one corrective re-ask when a direct
  ask returns prose instead of a call. Deterministic but heavier;
  unbuilt pending evidence the prompt text isn't enough.
- *Verdict pending* — watch `prompt_logs` for `reply-tool` rows on
  fetch-worthy moments post-deploy.

**Follow-up — tools only fire when explicitly steered (2026-12-29):**
14 days of live `prompt_logs` show 148 replies sent with tools on and
only 24 `reply-tool` rounds after them (at most 16%; GLM-5 and
GLM-5.3-flash) — the models answer from their own knowledge unless a
human spells the request out. The shipped pointer opened with "When
asked to do something outside your scope…", which frames a tool as
something to reach for on request, and with the index lazy nothing in
the prompt says what the model *can* do. **Shipped (PR #434):** the
default (`TOOL_USE_DEFAULT`) is a policy now — tools are capabilities
used on the model's own judgement, with the triggers for calling one
(current, external, private or stored information; a request to find,
check, search, verify, fetch, change or do something; an action talk
cannot take), the guard against calling just because a tool exists,
and the note that the function list is not in the prompt. The lines
that already worked against narration and "I already know" stay.
**Open:** the inline catalog stays rejected; moving `tool_use` late
through the owner's `prompt_order` is still untried and needs no code.

**Follow-up — policy shipped, still imperatives-only (2026-12-29, pm):**
live `eea60d1` carries the #434 policy prompt yet the room still only
fetches on imperatives ("take a look", "read it yourself") — soft hints
("easier if you read the latest prs", "I've got open issues") got prose,
and one card claimed "can't verify the log myself" while a github tool
sat bound. Root cause isn't judgement but the hidden index: nothing in
the prompt maps "PRs/issues" to a function name, and no model spends a
`use_tool` discovery hop on a conversational aside. **Shipped (PR):**
the full catalog stayed rejected, but the block now appends the bound
tool *names* (`Functions: web_search, github, …`, ~15 tokens) — enough
for the map without the description payload; `describe:true` still
serves schemas on demand. `TOOL_USE_DEFAULT`'s tail reworded
accordingly ("Your available functions are listed after this
instruction"). **Open:** `prompt_order`-late remains untried;
server-side enforcement (trigger nudge / corrective re-ask) stays the
fallback if names still don't fire.

## 2026-12-26 — AI fixation on a dead topic ("the jigsaw")

**Observed:** on live, human pivoted to a new topic (shoulder pain);
replies kept folding back to the previous thread (a jigsaw) instead of
following the human.

**Mechanism:** nothing in the prompt marks topic authority. Meanwhile
several blocks restate the old topic as *current fact*: scene-state rows
(always injected, only refreshed on a >30-min staleness timer), open
arcs (unconditional while open), triggered memories (scanning all 30
history lines, so mentions ~20 lines back kept re-firing them), plus
ordinary model momentum from the AI's own recent `assistant` turns.

**Shipped (PR #358):**
- `instructions` clause — "The human player leads the conversation —
  follow their latest line; when they change the subject go with them
  instead of pulling the chat back to an earlier thread."
- Pivot-aware nudge — the `Name:` prime carries `Answer <lastSpeaker>'s
  latest line.`; if the last human line shares no >3-char content word
  (member names excluded) with the ~6 real lines before it, it escalates
  to "<name> just changed the subject — the earlier thread is done
  unless they reopen it."
- Memory-trigger scan narrowed to the last ~10 history lines — dead
  topics decay out (applies to folded/closed-arc hits too).
- Scene label softened: "sampled state, may be stale; the live chat
  wins".

**Deliberately not done / open:**
- *Open arcs still inject unconditionally* — that's their contract
  ("keep advancing this thread"). If fixation persists *and* the stale
  topic is an open arc, gate them by recent topicality — but that's a
  semantics change, decide deliberately.
- *World-entry scan (`scanText`) still spans full history + card
  fields* — same lever is available there if lorebook-keyed fixation
  shows up.
- *Canon memories are unconditional by design* — a canon line naming the
  stale topic will keep injecting; fix the memory, not the injector.
- *Pivot detector is crude*: misses real pivots that reuse a word;
  fires on terse non-sequiturs. False fires are low-cost (a sentence of
  nudge); false negatives leave the old behavior.
- *Assistant-turn momentum* is untouched — the model still sees its own
  jigsaw-heavy turns. If needed: drop or downweight its own lines past
  a detected pivot (bigger surgery).

## 2026-12-26 — regen after edit didn't re-fire tool calls

**Observed:** regenerating an AI reply after an edit answered in text
instead of re-calling the tool.

**Mechanism:** the replying card's own `Card → tool → …` echo sys lines
sat between the edited message and the reply, inside the `beforeId`-
bounded history — the model read the stale tool *result* as context and
didn't re-call.

**Shipped (PR #354):** bounded-history query excludes the replying
card's own tool echoes in the window after the previous real message.
Load-bearing only when `history` isn't bound — PR #350's `canRecall`
clause already covers the bound case (tool echoes drop once a real
message follows them; re-fetchable via the `history` tool).

## 2026-12-26 — tool echoes crowd the prompt forever

**Shipped (PR #350):** when the `history` tool is bound, `A → tool → B`
sys lines leave prompt history after one reply cycle — re-fetchable on
demand. Dice/rulings (`sys=2`), captions, memory lines, catch-ups stay.

## 2026-12-29 — subject-arc feedback loop: open arcs perform the card

**Observed:** Buddy (a mute-teddy menace card) escalated from playful
mischief to relentless gremlin — ~30 consecutive replies of theft,
defiance, and property destruction, zero softness. Reported as "gone
full be an ass".

**Mechanism:** not the memory system (room 2 has no live memories or
state). Open story arcs inject unconditionally into *every* reply
prompt — including the replying card's own — under the "tracked
threads the AI should keep advancing" contract. The room had ~6 open
arcs *about* Buddy ("The gremlin investigation — a tiny extortionist",
"Buddy's enter-key commits", "The morning cold mug", "Buddy's bed
expansion", "The dog cage fund", "The useless box stepper"), so each
Buddy generation was instructed to keep advancing his own crime spree.
Each antic logged more arc beats/fresh arcs → more injection → more
gremlin, with the mischief-saturated recent history mirroring it back.
The household's in-fiction jokes about his menace literally became his
directions.

**Done (live, not code):** the six Buddy arcs set `status='resolved'`
directly on the live DB — they immediately leave the unconditional
injection set (closed-arc headlines only re-enter on trigger hits).

**Deliberately not done / open:**
- *Subject-arc injection is the feedback channel* — an open arc whose
  subject is the replying card turns narration about the card into an
  instruction to perform it. Levers, pick deliberately: exclude
  subject-arcs from the subject's own prompt; down-weight rather than
  drop (a thread naming the card can be legitimately relevant); or cap
  how many open arcs may carry one card's name.
- *Arcs have no aging* — a thread the room has moved past keeps
  injecting until closed; the drift detector doesn't apply to them.
- *History mirroring is untouched* — once a card's recent turns are
  all one bit, the mirror alone sustains it even with arcs closed.
- *In-fiction beats are the intended close mechanism* — the
  intervention here (DB `resolved`) skipped the narrative; the
  prescribed "cardboard box" pay-off would have closed them naturally.
