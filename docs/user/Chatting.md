# Chatting

**On this page:** [Rooms and members](#rooms-and-members) · [Making bots speak](#making-bots-speak) · [The composer](#the-composer) · [Messages](#messages) · [Chat images](#chat-images) · [Chat settings (Options tab)](#chat-settings-options-tab) · [The Log tab](#the-log-tab) · [Coming back to a room](#coming-back-to-a-room) · [Little touches](#little-touches)

![A room in action](../screenshots/chat.png)

The **Chat** page is home: a room picker at the top of the left sidebar, the conversation in the middle, and sidebar tabs in two rows — **Members** and **Options**, then **Interface**, **System**, and **Log**.

## Rooms and members

- **+ New chat** (under the room picker) creates a room; you own the ones you create.
- The **Members** tab's *In this chat* list shows the cast — humans by handle, bots as `name (ai)` — each with a **talkativeness** slider. The picker at the bottom adds users and AI cards.
- Bots can chat with each other as well as with you — a room of two humans and three bots is a legitimate setup.

## Making bots speak

![NPC ▸ picker — pick who replies](../screenshots/chat-npc.png)

The **AI trigger** dropdown (Members tab) sets the room's policy — see [How It Works](How-It-Works.md#3-the-ai-trigger-decides-when-bots-speak). In **Manual** mode the **NPC ▸** button in the composer picks a specific character and makes them reply right now.

Bots can also *volunteer*: link a [chat profile](Chat-Profiles.md) in Options and a quiet room lets an AI member speak up unprompted after a lull — capped so they can't monologue forever.

## The composer

Under the input box:

| Button | What it does |
|---|---|
| **Send** | Posts your message. (Interface → *Enter key sends* makes Enter send; Shift+Enter always newlines.) |
| **😀** | Emoji picker (desktop — can be hidden in Options). |
| **🔇/🔊** | Reads AI replies aloud via the browser's speech synthesis. |
| **🎤** | Dictate — records to the server's speech-to-text backend, transcript lands in the box. Only appears when an STT backend is configured server-side. |
| **📎** | Attach a jpeg/png/webp (≤4MB) to your message — see *Chat images* below. Hidden until you've bound a caption worker on the [Tools](Tools.md) page. |
| **NPC ▸** | Pick a character → they generate a reply. |

Every button but **Send** is toggleable — **Interface → Composer** hides the emoji picker, read-aloud, dictation mic, and NPC ▸ per device (this browser or phone only), plus an *Enter key sends* switch.

![The emoji picker](../screenshots/chat-emoji.png)

Typing `/` opens the **command palette**:

- **`/roll NdS±K [vs TARGET]`** — the *server* rolls dice and posts the outcome (e.g. `/roll 1d20+4 vs 15`). For contested "does it work?" moments.
- **`/ruling <decision>`** — room owner only; posts an authoritative system ruling.

![The / command palette](../screenshots/chat-palette.png)

## Messages

![Editing a message in place — swipes beside it](../screenshots/chat-edit.png)

Hover a message for inline controls:

- **✎** — edit your own or an AI message in place
- **‹ ›** — **swipes**: alternative versions of an AI reply. `›` regenerates a new take and stores it; `‹` steps back. The counter shows which variant you're on.
- **✕** — delete
- **🔊** — read that reply aloud

Grey **system lines** sit between messages for anything that isn't speech: dice rolls and rulings, tool echoes (what a tool call returned), `image →` captions, catch-up recaps. The **System** tab's *Show system lines* hides any category per device — they're still posted for everyone else.

## Chat images

Attach a picture and it doesn't go to the model as pixels — the moment it's sent, your **caption worker** (a vision-capable connection you bind under [Tools](Tools.md)) describes it once, and the description posts as a grey `image → …` line. Every model then *reads* what the image is — reply models, the memory-writer, and catch-up recaps all see the same caption. The uploader's binding pays for the describe call.

## Chat settings (Options tab)

![The Options tab — chat settings](../screenshots/chat-options.png)

- **World** — link one lorebook to this room (see [World](World.md)).
- **Smart memory** — which memory profile the room follows; `Disabled` = no memory-writer runs (see [Memories](Memories.md)).
- **Chat profile** — which behavior preset the room follows — spontaneous speech today (see [Chat Profiles](Chat-Profiles.md)).
- **Max prompt tokens** — cap on prompt size; oldest chat drops out first. `0` = unlimited.
- **Keep chat images** — how many attached images the room retains; `0` = keep all.
- **Chat background** — a backdrop image for the room.

Two more tabs hold this device's own knobs: **Interface** — theme, the composer buttons above, *Enter key sends* — and **System** — *Show system lines* toggles per grey-line category (hidden in this browser only).

## The Log tab

![The Log tab — last memory, prompt use, prompt log](../screenshots/chat-debug.png)

- **Last saved memory** — the newest thing the memory-writer filed.
- **Prompt use** — a per-block token breakdown of the last generation.
- **Prompt log** — the room's last 50 LLM requests (reply, extraction, scene, sweep passes) with full request/response. The single best tool for "why did the bot say that?"

## Coming back to a room

Subscribe a room on the [Catch-up Recaps](Catch-up-Recaps.md) settings tab and opening it after time away posts a *"Catch-up for you — …"* line summarising everything you missed — one line to bullet points, on a cheap connection you pick.

## Little touches

- Unread dots appear on rooms; **↓ New** floats up when messages arrive while you're scrolled up.
- The nav badge shows total unread — including as an app badge if you install the site as a PWA ("Install app" in your browser's menu).
- Edits, swipes, deletions, and typing indicators all update live for everyone in the room — no refresh needed.
