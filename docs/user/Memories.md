# Memories

**On this page:** [Triggers and canon](#triggers-and-canon) · [Scope](#scope) · [The memory-writer pipeline](#the-memory-writer-pipeline) · [Manual tools](#manual-tools) · [Read-only mode](#read-only-mode)

![The Memories page](../screenshots/memories.png)

BOLLOCKS characters can genuinely remember — past conversations, events, preferences, grudges — via two kinds of memory:

- **Manual** — facts you write yourself (*"Fig hates the colour green"*). Permanent and exactly as written.
- **Smart** — extracted automatically by the **memory-writer**, a background AI pass that reads new chat and files what's worth keeping.

Both kinds live on the **Memories** page under the **Manual** / **Smart** tabs.

## Triggers and canon

Every memory can carry **trigger keywords**:

- **With triggers** — the memory only enters the prompt when a keyword appears in recent chat. *"Blake once broke the PSP screen"* surfaces when someone mentions the PSP.
- **No triggers = canon** — the memory is always injected, every turn, immune to budget/refresh. Reserve canon for things that must always be true.

Extraction tags its smart memories with contextual triggers automatically (a profile setting); manual memories let you type them, or leave empty for canon.

## Scope

A manual memory can be **shared with the room** or attached to a **specific character** — pick in the memory's **Scope** field. Shared = anyone in the room can recall it; per-card = it's that character's private memory, injected only into their own prompts.

## The memory-writer pipeline

![The Smart tab — extracted memories](../screenshots/memories-smart.png)

When a room has a memory profile set (Options → *Smart memory*):

1. Every **N new messages** (default 10), the writer reads the new span.
2. It files lasting items as typed smart memories: **fact**, **event**, **relationship**, **preference** — each tagged with triggers.
3. It opens and closes **[Story Threads](Story-Threads.md)** and refreshes a live **scene-state snapshot** (who is where, holding what, doing what) — the snapshot always injects while enabled.
4. A periodic **sweep** pass dedupes and tidies older memories.

Stored memories then surface inside replies when their triggers match — that's how a bot "remembers" next week.

All the knobs — which model runs the writer, how often, token budgets — live in the room's [Memory Profile](Memory-Profiles.md). **The writer is off until the profile's extraction connection is set** — it's the single required field.

## Manual tools

![Writing a manual memory](../screenshots/memory-new.png)

- **New memory** on the Memories page writes one by hand, with optional triggers.
- **Dedupe** retires event memories a newer telling replaces — old versions collapse under the new one's history instead of stacking duplicates.
- Deleting a memory is permanent; folded memories belong to their closed thread — see [Story Threads](Story-Threads.md).

## Read-only mode

A memory profile can be switched to **read-only** — memories still inject, but the writer stops filing new ones. Freeze a room's recollection without losing it.
