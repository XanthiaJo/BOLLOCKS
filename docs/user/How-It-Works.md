# How It Works — the mental model

**On this page:** [1. The server is the storyteller, not your browser](#1-the-server-is-the-storyteller-not-your-browser) · [2. A room is a cast, not a channel](#2-a-room-is-a-cast-not-a-channel) · [3. The AI trigger decides when bots speak](#3-the-ai-trigger-decides-when-bots-speak) · [4. Every reply is a freshly-built prompt](#4-every-reply-is-a-freshly-built-prompt) · [5. Memory is a separate AI doing paperwork](#5-memory-is-a-separate-ai-doing-paperwork) · [One-liner glossary](#one-liner-glossary)

Five ideas explain almost everything in BOLLOCKS.

## 1. The server is the storyteller, not your browser

Your browser is just a window — the clever part is the **one computer running BOLLOCKS**. It keeps the chat history, all the characters, and the link to the AI, and it is what actually writes every reply. Everyone in a room sees the same conversation, and nobody else ever sees your AI key.

A note on who pays: each AI reply is made by the key of *whoever owns that character* — so your characters spend your quota wherever they chat, a friend's character in your room spends theirs, and human messages cost nothing. The memory-writer is the exception: in rooms you own it uses *your* connection (see [Memory Profiles](Memory-Profiles.md)).

```mermaid
flowchart LR
    subgraph everyone["Everyone joins in a browser — nothing to install"]
        U1["You"]
        U2["A friend"]
        U3["Someone on a phone"]
    end
    H["ONE computer runs BOLLOCKS<br/>and keeps everything:<br/>the chat, the characters, the memories"]
    AI["The AI<br/>writes the characters replies"]

    U1 <--> H
    U2 <--> H
    U3 <--> H
    H <--> AI
```

## 2. A room is a cast, not a channel

A chat room has **members**: humans (via their *persona* card) and AI characters (cards added from the picker). Who's in the room decides who can speak — and each AI sees "the other characters present" in its prompt, so they can talk *about and to* each other.

## 3. The AI trigger decides when bots speak

Nobody replies automatically unless told to. Per room, the **AI trigger** picks who talks:

- **Manual only** — bots only speak via the **NPC ▸** button (you direct every reply).
- **Reply to every message** — all bots answer everything. Chaotic, fun, token-hungry.
- **Only when named** — a bot replies when its name (or a nickname) appears in the text.
- **Round-robin** — the least-recently-spoken bot answers each message, so the cast takes turns.

A per-member **talkativeness** slider (0–100%) biases how eager a character is to chime in.

## 4. Every reply is a freshly-built prompt

There's no hidden conversation state — each AI reply is the server assembling a prompt from labelled blocks, roughly:

> system instructions → the character's card → who else is present → canon & world info → memories & open story threads → scene snapshot → recent chat → "now reply as X"

Which pieces appear is the *connection's* business (see [Connections](Connections.md) for prompt ordering); *how much* room they get is the room's settings and the memory profile. You can see the actual prompt under the chat's **Log** tab → *Prompt log* / *Prompt use*.

## 5. Memory is a separate AI doing paperwork

After every N new messages, a *second* model call — the **memory-writer** — reads what's new and files lasting facts, events, relationships, and preferences; refreshes a "what's true right now" scene snapshot; and opens/closes story threads. Those notes get injected into later replies when relevant.

The writer is completely independent of the reply model — different connection, different budget, all configured in [Memory Profiles](Memory-Profiles.md). If it isn't configured, bots can still chat; they just don't form long-term memories.

## One-liner glossary

| Term | Meaning |
|---|---|
| **Card** | An AI character's sheet — name, personality, greeting, example dialogue |
| **Persona** | *Your* card — how you appear to the bots (and in their memories) |
| **Room** | A chat with its own cast, settings, and memory profile |
| **Lorebook / World** | Keyword-gated lore — injected only when a keyword is said |
| **Memory** | A stored fact/event/etc., manual (you wrote it) or smart (the writer extracted it) |
| **Canon** | A memory with no trigger keywords — *always* in the prompt |
| **Story thread (arc)** | A named plotline; open ones stay in the prompt until resolved |
| **Swipe** | An alternative version of an AI reply (the ‹ › arrows on messages) |
| **Tool** | Something a model can call mid-reply (search, clock, custom HTTP) — result posts as a system line |
| **Caption line** | `image → …` system line — how attached pictures reach text-only models |
| **Catch-up recap** | A "what you missed" summary posted when you reopen a subscribed room |
| **Token** | ~4 characters of text — the unit prompts and budgets are measured in |
