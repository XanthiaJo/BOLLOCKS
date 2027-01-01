# World — lorebooks & places

**On this page:** [Books, entries, keywords](#books-entries-keywords) · [Places](#places) · [Practical notes](#practical-notes)

![The World page](../screenshots/world.png)

A **lorebook** is a filing cabinet of lore the AI only opens when it's relevant. Instead of stuffing every fact into every prompt, you write entries tied to **keywords** — an entry is injected only when one of its keywords shows up in recent chat. Say "drowned forest" and the forest's entry appears; never mention it and it costs zero tokens.

(If you've used SillyTavern: it's the same idea as a World Info book.)

## Books, entries, keywords

![A lorebook and its keyworded entries](../screenshots/world-book.png)

- **Books** are the containers. A chat room links to **at most one book** — pick it in the room's Options → *World*.
- Each **entry** in a book has:
  - **Title / comment** — for your reference only
  - **Keywords** — comma-separated; *any* match injects the entry
  - **Secondary keywords** — optional; if set, **all** of them must also match before the entry fires (good for "castle" + "cellar" needing both)
  - **Content** — the lore text the AI actually sees
  - **Always active** — injects every turn, no keyword needed (for genre rules, world facts that are always true)
  - **Enabled** — per-entry off switch
  - **Order** — sorting knob when several entries fire at once

![Editing an entry — keywords, secondary keys, always-on](../screenshots/world-entry.png)

## Places

![The Places tab — guided set dressing](../screenshots/world-places.png)

The **Places** tab is a guided editor for set-dressing that doesn't move: rooms, buildings, pockets of furniture. You give the place a name and list its items; the server compiles it into an entry like *"The kitchen contains a kettle, a Rancilio espresso machine, a suspicious pizza."* — the place name **and every item name** become keywords automatically.

So when anyone says "beanbag", the entry telling the AI the living room contains a beanbag just appears in the prompt. Places live in whichever book you pick — link that book to the room for them to reach the AI.

## Practical notes

- Keywords match whole words — "cat" won't fire on "catalogue".
- Keep entries short and factual; the AI reads them as reference, not as instructions.
- One book per room, but a book can serve many rooms — make a shared "House Lore" book and link it everywhere.
- Canon-style "always true" world facts also fit in [Memories](Memories.md) — use whichever is tidier; lorebooks are better for big reference material, memories for things that happened.
