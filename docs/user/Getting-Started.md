# Getting Started

**On this page:** [What you'll need](#what-youll-need) · [1. Sign in](#1-sign-in) · [2. Add a connection](#2-add-a-connection) · [3. Make a character](#3-make-a-character) · [4. Make a chat](#4-make-a-chat) · [5. Get a reply](#5-get-a-reply)

![The sign-in page](../screenshots/login.png)

This page takes you from "just installed / just got a login" to your first AI reply. It assumes you've never used a roleplay or character-chat system — every jargon term gets explained.

## What you'll need

- **The server address** — wherever your BOLLOCKS install lives (e.g. `http://192.168.0.92:8100`).
- **A login** — The default login is `user: admin | password: changeme`.
- **An LLM to talk to** — BOLLOCKS doesn't include an AI brain. You point it at any *OpenAI-compatible* API: a paid/free service like [OpenRouter](https://openrouter.ai), OpenAI, or a local model server (LM Studio, llama.cpp, Ollama's OpenAI endpoint…). You'll need that service's **API URL** and an **API key**.

## 1. Sign in

Open the server address in a browser and log in. You land on the **Chat** page. Nothing replies yet — the server doesn't know which AI to use.
> New install with zero users? The registration form is the bootstrap — the first account created is the admin.

## 2. Add a connection

![The Connection page](../screenshots/connection.png)

1. Go to **Settings → Connections** in the top nav.
2. New profile → fill in:
   - **API URL** — the provider's `/v1` base, e.g. `https://openrouter.ai/api/v1`
   - **Model** — click **Models ▾** to list what the endpoint offers, then pick or type one
   - **API key** — your key. Stored on the server; it's never sent to other users' browsers.
3. Save. The profile marked **active** is the default for generation.

> **Tip:** memory features can (and should) use a second, cheaper model — you can set that up later in [Memory Profiles](Memory-Profiles.md). For now one connection is enough.

## 3. Make a character

![The character wizard](../screenshots/character-wizard.png)

1. Go to **Characters** → **New character**.
2. The creation wizard steps you through the friendly version — name, personality sliders, a few setup questions, and a first message. You can always switch to the raw text fields later; both edit the same card.
3. Give it a short description like *"Sir Rackington is a pedantic animated suit of armour who keeps the house ledger."* — that's enough to start.
4. Save. Click the portrait to set a picture.

Have a SillyTavern character card (`.png`)? **Import card…** reads it straight in.

## 4. Make a chat

1. Back on **Chat**, type a name in *New chat name* and hit **+ Chat**.
2. In the left sidebar's **Members** tab, use the picker at the bottom of *In this chat* to add your new character (they show as `name (ai)`). Your account's persona — your in-chat identity — is already there.
3. In the **AI trigger** dropdown, leave it on **Manual only** for now — that means AI characters only speak when you ask them to.

## 5. Get a reply

![Your first reply, in the room](../screenshots/chat.png)

Type a message and hit **Send**. Then press **NPC ▸** next to the input and pick your character — the server builds their prompt (card + world + memories + recent chat) and they reply in the room.

That's the whole loop. From here you probably want:

- **Reply to every message** or **Round-robin** in the AI trigger dropdown so characters talk without being poked → [Chatting](Chatting.md)
- A **World** book so lore appears when its keywords come up → [World](World.md)
- **Smart memory** so the characters actually remember things → [Memories](Memories.md)
- **Catch-up recaps** so a busy room tells you what you missed → [Catch-up Recaps](Catch-up-Recaps.md)
- **Tools** so characters can search the web or check the time → [Tools](Tools.md)
