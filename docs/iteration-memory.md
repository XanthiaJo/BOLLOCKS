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
each pass's request+warn.

---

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
