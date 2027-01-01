# Tools — things your models can call

**On this page:** [Who may call what — "Usable by"](#who-may-call-what--usable-by) · [Custom tools](#custom-tools) · [Per-tool tweaks](#per-tool-tweaks) · [web_search backends](#web_search-backends) · [What the room sees](#what-the-room-sees) · [Chat images](#chat-images)

![The Tools page](../screenshots/tools.png)

A **tool** is something a model can *do* mid-reply instead of just writing text — it asks, the server runs it, and the result feeds back into the reply. Built in:

- **web_search** — real search results for current information (needs a search backend, below).
- **get_time** — the current date and time; models don't know "now", so this is what "what time is it?" calls.

You can also write your own — see **Custom tools** below.

The page splits in two: the **Tools** tab is the catalog and per-tool editor below; the **Settings** tab holds the cross-tool knobs — *Call style per connection* (catalog envelope vs. direct tool defs), *Tool-call rounds* (the chained-call budget), the *Tool system prompt* override, and the image-caption wiring.

## Who may call what — "Usable by"

![Binding web_search to one connection](../screenshots/tools-conns.png)

Every tool lists **Usable by** — the connections allowed to call it. A model only sees the tools bound to the connection it's replying through, so bind `web_search` to your smart model but not the cheap one and the cheap model never sees the def (and can't run up calls). A tool bound to nothing is off for everyone.

This replaces per-connection tool checkboxes: the gate lives on the tool, not the connection.

## Custom tools

**+ New tool** describes an HTTP call the model can trigger:

- **Name / description / parameters** — what the model sees. It decides when to call and fills in the arguments.
- **Method + URL + headers + body** — the request the server makes. Put `{{param}}` where an argument goes: URL-encoded in the URL, raw in the body. A write method (POST/PUT/PATCH/DELETE) with no body template sends the arguments as a JSON body automatically.
- Custom tools bind to connections exactly like built-ins — they appear in the same picker (built-ins are tagged `(built-in)`), and are only visible to you.

Keep tools read-only — fetch, look up, compute. The server caps the response at ~4k chars.

## Per-tool tweaks

- **Parameters** — edit what the model fills in (name, type, required, description). On built-ins this saves as your personal override — **Reset** restores the defaults; param names are locked since the code destructures them.
- **Result processing** — run the raw result through a cheap connection plus your instruction first ("pull out the weather line, drop the rest"), so the calling model sees a distilled ≤3k version instead of the whole payload. Lovely for noisy APIs.

## web_search backends

Search needs somewhere to ask. The **Backends** accordion on `web_search` is your chain — first hit wins. Add a backend for any JSON search API: a SearXNG instance's base URL (no key), or pick a provider preset — Brave, Tavily, Serper, Google CSE — which autofills the URL + spec for you to tweak. Every backend carries an **Edit** — fix a typo'd URL or rotate a key in place (blank the key to clear it, blank the spec to return to auto-detect). Nothing configured → the tool tells the model plainly it isn't set up.

## What the room sees

Every executed tool posts its (processed) result as a grey **system line** ahead of the AI's reply, so everyone can see what the model was told. Too noisy? Hide the category per device in the room's Options → *Show system lines* → **Tool echoes**.

## Chat images

![The Chat images panel](../screenshots/tools-image.png)

The page's **Settings** tab wires image captions:

- **Caption worker** — the vision-capable connection (a VL model) that describes uploaded images. Each upload costs it one describe call — and the *uploader's* binding pays. It's required: nobody can attach images until they've picked a worker.
- **Caption prompt** — the instruction sent with the describe call; steer what captions notice (characters, setting, mood). Blank uses the built-in default.

How captions read in chat is on [Chatting](Chatting.md#chat-images).
