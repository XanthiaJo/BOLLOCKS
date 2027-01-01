# Prior art — external agent-memory systems

Notes from reading the open-source competition for ideas worth
borrowing. Not a feature comparison — a harvest list: what they do
that we don't, what we already do under another name, and the
specific wording worth stealing for `memprompts.js` and the dedupe
passes. Reviewed 2026-12-29: `getzep/graphiti` (Apache-2.0),
`mem0ai/mem0`, `letta-ai/letta` (MemGPT's successor).

## The scorecard

| Their concept | Our nearest equivalent | Verdict |
|---|---|---|
| Graphiti bi-temporal edges (`valid_at`/`invalid_at` vs `created`/`expired`) | `created`/`updated` + **`invalidated_at_msg`** (world-time, message-id axis) | **Shipped** — adapted (below) |
| Graphiti dedupe: `duplicate_facts` vs `contradicted_facts` as separate axes | `dedupeNew` + sweep `[supersede N]` merge lines | **Shipped** — sweep merges updates under the current truth, with the hard guards |
| Graphiti "HARD RULES" for attribute values | `MEM_STATE_PROMPT` free-prose values | **Shipped** — values-are-facts clause |
| Graphiti "never generalize" extraction rule | "write the happening itself" | **Shipped** — specificity clause |
| Graphiti episodes → provenance | `mem_runs` (PR #449) | Converged independently — good sign |
| Mem0 `ADD/UPDATE/DELETE/NONE` decision | ADD-only extraction + sweep merges + tombstones | **Shipped** — UPDATE-folds shipped in the sweep (§5) |
| Mem0 v3 ADD-only extraction + `linked_memory_ids` | Extractor emitted `[supersede N]` inline | **Shipped** — pure-ADD extractor; compare stage retires (§6) |
| Letta core blocks (always rendered) vs archival (tool-gated) | `mem_recent` injection + trigger-gated rows + `memory_search` | Same architecture, different names |
| Letta sleeptime agents | `memwriter` / `chatsweep` | We already built the pattern |
| Letta MemFS (git-backed memory files) | — | Orthogonal; solves distribution, not consistency |
| Swipe-variant canon rewrites | — | **Ours alone.** Nothing out there handles retroactive canon. |

## Steal-able ideas, in detail

### 1. Duplicate ≠ contradiction (Graphiti `prompts/dedupe_edges.py`)

Their dedupe pass outputs *two independent lists* — duplicates (same
info, no-op) and contradictions (can't both be true). The rules are
the valuable part:

> *"NEVER mark facts as contradicted unless the new fact explicitly
> makes the old fact false… Do NOT infer contradiction from recency
> alone… A person doing work on a project is compatible with that
> person remaining responsible for it."*

And the example that pins the distinction: *"Alice works at Acme as a
software engineer"* vs *"as a senior engineer"* → **contradiction,
not duplicate** (same relationship, updated detail).

Why it matters to us: our tombstoning runs hot — `dedupeNew` has been
observed killing a memory before retraction reached it, and the
sweep's judgment call is unconstrained. Adapting: *a new bullet
mentioning the same subject is not evidence the old one died — only
explicit incompatibility retires.* In RP terms: "Karima ate
breakfast" does not contradict "Karima likes cooking." **Shipped** in
`MEM_SWEEP_PROMPT`: updates merge under the current truth, compatible
detail stays separate, recency alone never retires, and "when in
doubt, leave both." The scripted `dedupeNew` stayed event-only — its
overlap signal can't judge compatibility, so judgment lives in the
LLM pass.

### 2. Bi-temporal facts — message-id edition (Graphiti)

Their edges carry `valid_at`/`invalid_at` (world-time) alongside
`created`/`expired` (system-time). RP has no reliable in-world clock
— but our canon is strictly ordered anyway: **the world-time axis is
message ids.** A memory could carry `invalid_at_msg` — "true until
msg #N" — making "on the bed all day" a fact with a documented
lifespan instead of a stale claim. **Shipped** as
`memories.invalidated_at_msg`: the `memories_inv_set` trigger stamps
the newest room message id on every supersede/retract path and
`memories_inv_clr` clears it on reactivation; `memory_search` renders
it as "superseded at chat #N". Still open: prompt-side use ("was true
until" framing for state rows), per-message-precise bounds for
retraction (the trigger stamps room-max, not the triggering msg), and
the state-provenance lever this pairs with.

### 3. Anti-slop HARD RULES for structured values (Graphiti `extract_attributes`)

> *"NEVER write reasoning, justification, or commentary into any
> field… never 'X, or Y, or maybe Z' alternatives… the literal
> strings 'null', 'N/A', 'not specified' are NOT valid values."*

`MEM_STATE_PROMPT` values are free prose — *"in Karima's arms, being
carried downstairs"* was inference smuggled into a value, and
`"probably still on the bed"` is the same slop in hedge form.
**Shipped** — `MEM_STATE_PROMPT` values are facts: no hedging, no
alternatives, no reasoning, no absence-notes; an unsupported subject
is simply omitted. Same fix family as PR #450.

### 4. Never generalize (Graphiti `extract_edges` rule 5)

> *"NEVER generalize 'Gamecube' to 'gaming console', 'Ford Mustang'
> to 'car', 'three screenplays' to 'several screenplays'. Every
> concrete noun, number, and descriptor must survive into the fact."*

Our prompt says "write the happening itself" but has no
specificity-preservation rule. If extraction ever flattens "Earl
Grey" → "tea," canon drift compounds through the memory layer.
**Shipped** — `MEM_EXTRACT_PROMPT` keeps every concrete detail;
"Earl Grey" stays "Earl Grey."

### 5. UPDATE merges; it doesn't just replace (Mem0)

Their update op produces `"Loves cheese and chicken pizza"` from
`"likes cheese pizza"` + `"loves chicken pizza"` — old detail
survives inside the same row. Our `[supersede N]` always drops the
old text. Replace is right for contradictions but lossy for
*enrichment* ("likes tea" + "likes Earl Grey"). **Shipped** — not as
a new verb: after the pure-ADD split the sweep owns all merges, and
`MEM_SWEEP_PROMPT` now treats same-claim enrichments as a merge class
that folds the old specifics into the merged sentence ("likes tea" +
"likes Earl Grey" → "likes Earl Grey tea"), while a *different*
compatible fact still stays separate.

### 6. Split extraction from retirement (Mem0 v3)

Their newer pipeline is pure ADD: extraction emits new facts plus
`linked_memory_ids` — "this relates to existing X, Y" — and a
*separate* stage decides what dies. We conflated: the extractor emitted
`[supersede N]` while also trying to notice new facts. **Shipped:**
extraction is now pure-ADD — `MEM_EXTRACT_PROMPT` carries no retirement
channel, the numbered `supersedable` list and tag parsing are gone, and
the room's live memories ride the prompt as unnumbered context ("what's
new, what's it near"). Every retirement decision lives in the compare
stage: the scripted retelling sweep on insert, the LLM sweep's merge
lines on cadence, caps, and the retraction path. The trade it accepts:
a contradicted fact stays live until the next sweep (or scripted
dedupe catches it), where `[supersede]` once retired it the same pass —
cadence-bounded, and the sweep's merge semantics keep the replacement
faithful.

## Skipped on inspection

- **Embedding/vector retrieval** — we deliberately run FTS +
  trigger-words; different tradeoff, not a gap.
- **Letta's agent-self-editing model** — our memory is
  observer-written canon for a *shared* room, not a single agent's
  scratchpad; the plumbing doesn't transfer even where the problem
  rhymes.
- **Frameworks entirely** — Python/Pydantic/graph-DB stacks; nothing
  portable to dependency-free `node:sqlite`.
