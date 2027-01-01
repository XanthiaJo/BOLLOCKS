# Memory Profiles

**On this page:** [The one required field](#the-one-required-field) · [The knobs, grouped](#the-knobs-grouped) · [A sensible starter setup](#a-sensible-starter-setup)

![Editing a memory profile](../screenshots/memsettings.png)

A **memory profile** is a named preset of smart-memory settings that rooms follow. Edit them on the **Memory profiles** page; assign one to a room under Options → *Smart memory*. Several rooms can share a profile — tweak once, applies everywhere.

## The one required field

**Extraction profile** — which API connection the memory-writer uses. Smart memory does *nothing* until this is set, and it must belong to the room's owner. A small, cheap model is usually plenty — it runs in the background every few messages.

## The knobs, grouped

![Extraction settings — the default prompt revealed](../screenshots/memsettings-prompt.png)

![The Budgets accordion — per-block token caps](../screenshots/memsettings-budgets.png)

**The writer** (how it runs)
- *Generation budget* — max tokens the writer may produce per run (default 2000; `0` = unlimited, can be slow/pricey).
- *Show activity indicator* — a snackbar in chat when the writer runs. Great for checking it's alive.
- *Generate contextual triggers* — the writer keyword-tags each memory so it only injects when relevant. Off = more injections, more tokens.
- *Read-only mode* — memories still inject; the writer stops filing. A freeze switch.

**Cadence** (when it runs)
- *Extract after every N messages* — the run interval (default 10). Lower = fresher memory, more API calls.
- *Context threshold (%)* — also run early when the chat fills this % of the model's context, so nothing is lost before old messages trim out (default 80).

**Story threads** — *max tracked arcs* caps open threads per room (default 10; `0` disables smart threads). See [Story Threads](Story-Threads.md).

**Scene state** — the live "who is where, holding what" snapshot:
- *Track scene state* on/off, *refresh every N extractions* (1 = every run), *max scene entries* (default 30).

**Injection budgets** — token caps on what memory adds to each reply's prompt:
- *Memory* (trigger-matched, default 800), *Canon* (always-injected, 800), *Threads* (open-arc context, 700), *Scene* (the snapshot, 400).
- The page totals these for you: **Peak per turn** (worst case) and **Average per turn** (memory text only injects every Nth reply).
- *Injection refresh every N AI messages* — skip the memory block on some replies to save tokens (1 = every reply).
- *Unified injection* — on: one `Memories:` block; off: split into "what happened here" (shared) vs "what this character remembers" (personal).

**Custom prompts** — every LLM pass takes an optional override template: extraction, scene-state, sweep, thread-close (the chronicler summary), and member selection. Leave blank for the built-in defaults (each has a *show it* link to read it). See the repo's `docs/prompts.md` for every default prompt verbatim.

**Sweep** — a periodic tidying pass that dedupes memories and proposes threads retroactively, on its own interval and (optionally) its own API profile.

## A sensible starter setup

Extraction profile → a cheap/fast model · extract every 10 messages · triggers on · scene state on · leave all budgets at defaults. Watch the Log tab's *Last saved memory* and *Prompt log* for a day, then tune.
