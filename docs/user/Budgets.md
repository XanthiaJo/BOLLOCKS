# Budgets — the token spend page

**On this page:** [Chat](#chat) · [Memory profiles](#memory-profiles) · [Prompt layout](#prompt-layout)

![The Budgets page — per-connection reply caps](../screenshots/budgets.png)

**Settings → Budgets** gathers every token dial in one place: what a reply through a connection may spend, what memory may inject per turn, and what order the prompt assembles in. (A *token* ≈ 4 characters — the unit prompts are measured in.)

Each tab is a picker → profile → editor: pick something and its caps show; pick **+ New profile** (or land with nothing picked) to draft a fresh one.

## Chat

Per-connection caps on a chat reply:

- **Max prompt tokens (input)** — how much the reply may spend on its prompt.
- **Max response length (output)** — how much it may write back.
- **Max thinking tokens** — a cap on hidden reasoning, sent as `reasoning.max_tokens`. Providers that don't know it ignore it; blank = uncapped.

Blank fields ride the connection's **Token ceilings** on the [Connections](Connections.md) page — these are the tighter, per-use caps. The reply-only **Sampling** dials live on [Chat settings](Chat-Profiles.md).

## Memory profiles

A [memory profile's](Memory-Profiles.md) token spend — the per-block **injection budgets** (smart memories, canon, open threads, scene state) plus the **peak** and **average** totals a turn can add, and what extraction passes may burn. The rest of the profile's knobs (extraction connection, cadence, pruning) live on the [Memory profiles](Memory-Profiles.md) page.

## Prompt layout

![The Prompt layout tab — prompt-order chart](../screenshots/budgets-prompt-layout.png)

The **injection profiles** — presets for *how* each reply's prompt is assembled (they used to share the Connections page):

- **Current time** — injects the date/time and how long ago the last message was, right before the reply.
- **Prompt order** — the chart of named prompt sections; the default is cache-friendly (stable card text first, fast-changing bits last). Moving a section below *Chat history* injects it right before the reply — click a section's name to see what it carries.

One prompt-layout profile is `active` at a time per user; it applies to all your generations.
