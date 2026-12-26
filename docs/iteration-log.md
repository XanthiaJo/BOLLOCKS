# Behavior & prompt iteration log

Reverse-chronological log of observed chat-behavior bugs and the
prompt/code changes tried against them — what was observed, what the
suspected mechanism was, what shipped, and which hypotheses are still
open. The point is to not go in circles: check here before re-trying a
lever that already landed (or was deliberately rejected).

Scope: chat *behavior* problems — fixation, tone, steering, recall,
tool-use oddities. Pure plumbing bugs (routes, storage, auth) don't
belong here.

How to observe: the room's **Debug tab** (prompt log + prompt-token
inspector) shows the exact request per reply; `prompt_logs` keeps the
newest 500 per room (`GET /api/promptlog?room=&n=`); `genstats` has the
section breakdown. Reproduce in tests with `mockLLM` + inspect
`llm.requests`.

---

## 2026-02 — AI fixation on a dead topic ("the jigsaw")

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

## 2026-02 — regen after edit didn't re-fire tool calls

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

## 2026-02 — tool echoes crowd the prompt forever

**Shipped (PR #350):** when the `history` tool is bound, `A → tool → B`
sys lines leave prompt history after one reply cycle — re-fetchable on
demand. Dice/rulings (`sys=2`), captions, memory lines, catch-ups stay.
