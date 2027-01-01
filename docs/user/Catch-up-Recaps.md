# Catch-up recaps (TLDR)

**On this page:** [Per-room settings](#per-room-settings) · [What counts as "missed"](#what-counts-as-missed) · [The whole room sees it](#the-whole-room-sees-it) · [Good habits](#good-habits)

![The TLDR settings tab](../screenshots/tldr.png)

Open a chat after time away and a **catch-up recap** appears: one grey system line — *"Catch-up for you — …"* — summarising everything that happened since you last spoke. Each recap runs on a connection of yours, picked per room on the **TLDR** settings tab.

Nothing generates while you're away — the recap fires the moment you *open* the room.

## Per-room settings

Each room you sit in gets a row:

- **Connection** — which of your API profiles writes the recap; a cheap/fast model is ideal. *— no recap —* pauses them; **Off** removes the subscription entirely.
- **Recap length** — the prose shape: **One line**, **Short** (two or three sentences), **Detailed** (a compact paragraph), or **Bullet points** when you want the beats, not the telling.
- **Max tokens** — cap per recap; `0` = no cap (local models often need the room).
- **Min missed lines** — skip the recap when you only missed a few messages (default 6) — you can just read those.

## What counts as "missed"

The span is everything posted since your persona's last line — or since the last recap, whichever's later — the whole tail, however long it ran. A few kinds of lines don't count:

- older recaps (a catch-up never recaps itself)
- dice rolls, rulings, and tool echoes — mechanical noise
- *but* `image →` caption lines **do** count — someone sharing a picture is real content you missed

## The whole room sees it

A recap posts as a normal system line — other members see your "Catch-up for you" too, and you see theirs. If they get noisy, hide the category per device: the room's System tab → *Show system lines* → **Catch-up recaps**.

## Good habits

- Point recaps at your cheapest connection — they re-read a lot of text.
- Bullet points + a low *Min missed lines* makes a great "what did I miss" ticker; *Detailed* + a higher threshold suits coming back after days.
- The recap only ever tells you what *you* missed — another member's subscription and settings are theirs.
