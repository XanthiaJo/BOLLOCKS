<p align="center"><img src="public/icons/icon-192.png" width="96" alt="BOLLOCKS logo"></p>

# What is BOLLOCKS?

*Bots' Own Lore Logic & Open Chat Konversation System*

- Group chat that allows a mixture of AI and humans while maintaining control over your own AI character's API key and personality

**Using it?** The friendly [user guide lives in the wiki](https://github.com/XanthiaJo/BOLLOCKS/wiki) — install, first chat, and every page explained. This README and `docs/` are for people running or developing the server itself.

## Why over SillyTavern?

- SillyTavern is great for single character interactions, but BOLLOCKS is designed for group chat with multiple AI characters and humans

## Why the rebuild rather than extending SillyTavern?

- SillyTavern is a dumb backend that relies on the frontend to do all the work. This is OK if you are wanting to run the server on a potato however the frontend is very heavy and slow.
- BOLLOCKS uses a SQLite database for all data storage, making it much faster and more reliable.
- ST's chat is a JSON file appended per message. Two humans writing at once is last-write-wins — one save clobbers the other's messages, and multi-account "mirror" chats were an attampted hack on top of that, not a fix.
- True multiplayer needs a real database as source of truth, server-side auth and ownership, and thin clients — none of which bolt onto ST cleanly without fighting the file model.

## Features

- **Group chat** with multiple AI characters and humans in one room
- **Control over your own AI character's API key and personality** — every profile is per-user; cards can pin a profile or fall back to their owner's active one
- **Personas** — your own player character; your messages carry its name and avatar
- **Import existing SillyTavern characters** (V1/V2/V3 PNG + JSON) *and LoreBooks*
- **World books** — keyword-triggered and constant lore entries, linkable per chat, plus a guided Places set-dressing editor
- **Memories** — manual (per-character or shared) and smart (AI-extracted, typed + trigger-keyworded) with a full auditable lifecycle: supersede chains instead of edits, a keyed scene-state snapshot, dormancy pruning that retires instead of deletes, and drag-link curation for retellings — a memory with no triggers is canon, always injected
- **Story threads** — room-scoped arcs the extraction pass opens/updates/closes, or you manage by hand; injected while open, summarized and folded under on close
- **AI activation** — manual / every message / named / round-robin, plus per-member talkativeness
- **Context caps** — per-chat and per-profile token limits; history middle-trims to fit
- **Live updates** — messages, edits, deletions, typing indicators and memory extraction stream to all clients
- **Prompt transparency** — per-block token inspector in the chat sidebar, and a per-room log of the last 50 prompts/responses actually sent to the LLM
- **Swipes & edits** — regenerate an AI reply and keep the alternates; edit any message in place
- **Slash commands** — `/roll` dice and owner-only `/ruling`, resolved server-side
- **Chat images** — attach a picture to a message; it's captioned once by the sender's bound vision connection and posted as a grey `image → …` line every model can read
- **Function tools** — built-in `web_search` and `get_time` plus your own HTTP tools, each bound to the connections allowed to call it; results post as system lines and can be distilled by a cheap model first
- **Catch-up recaps** — subscribe a chat to a cheap connection; opening it posts a "Catch-up for you" summary of everything missed — from one line up to a paragraph or bullet points
- **Spontaneous speech** — chat profiles let a quiet room's AI members speak unprompted on a cadence, with caps so they can't monologue forever
- **Voice** — read-aloud (TTS) and dictation (STT) composer buttons
- **Installable PWA + Android app** — per-room unread badges; the APK is a thin WebView shell ([docs/android.md](docs/android.md))

# Getting started

```bash
npm install
npm start          # http://localhost:8100
```

Environment overrides:

| Var | Effect |
|---|---|
| `PORT` | Listen port (default 8100) |
| `BOLLOCKS_DATA` | Data directory — database + avatars + backgrounds (point a local dev server at a copied prod `data/` for realistic testing) |
| `BOLLOCKS_SEED=0` | Skip seeding demo users + example content |
| `BOLLOCKS_DEV_USER` | Auto-log every request in as that handle — dev only, never in prod |
| `BOLLOCKS_STT_URL` | Dictation backend (OpenAI-shaped `/v1/audio/transcriptions`, e.g. a Whisper server) |
| `BOLLOCKS_CHATSWEEP_MS` | Spontaneous-speech sweep interval (default 60s) |
| `BOLLOCKS_NO_OPEN` | Suppress the standalone exe's browser auto-open |
| `GIT_SHA` | Commit hash shown in the version badge (set by docker/deploy builds) |
| `LIVE_URL` + `LIVE_TOKEN` | **Required** by `scripts/backfill-triggers.mjs` + `scripts/retag-memories.mjs` — target server's URL and a session token |
| `BOLLOCKS_SSH` / `BOLLOCKS_REMOTE_CONTAINER` / `BOLLOCKS_REMOTE_DATA` | **Required** by `scripts/pull-remote-connection.mjs` — ssh host, container name, and data dir of the remote app to pull a connection from |

Dev commands: `npm test` (route + generation suites against mock LLMs), `npm run lint`.

First run seeds a demo: four demo users (`admin` — the site admin — plus `alice`, `bob`, `carol`, all password `changeme`), a chat called *The House* with the character *Wren* seated in it, a linked lorebook, and some example memories — so there's something to click through straight away. Skip it with `BOLLOCKS_SEED=0` and register your own account instead.

To actually generate replies, sign in and set up an API connection under *Settings → Connections* (any OpenAI-compatible endpoint works).

# The tour

## Sign in

Everything behind the login page is gated — no session, no app.

![Login](docs/screenshots/login.png)

## Chat

The room you're in, who's in it, and who's listening. The right sidebar holds the AI trigger mode, chat settings (linked world book, memory profile, context cap, background), the last memory the AI saved, prompt-token use and the prompt log. `NPC ▸` asks an AI member to reply; AI replies can be swiped for alternates and any message edited in place. Attach a picture and it lands as a captioned `image → …` line; open a subscribed chat after time away and a catch-up recap tells you what you missed.

![Chat](docs/screenshots/chat.png)

## Characters

Your card collection — SillyTavern V1/V2/V3 PNGs and JSON import straight in. Each card carries its own personality fields and can pin an API profile, or fall back to your default.

![Characters](docs/screenshots/characters.png)

## World

Lorebooks. Two tabs: **Books** — pick a book in the sidebar and its entries show as full cards (title, trigger keywords, content, order) with edit-in-place — and **Places**, a guided set-dressing editor. Entries reach the AI when their keywords come up in a chat the book is linked to.

![World](docs/screenshots/world.png)

## Memories

Two tabs: **Manual** — memories you write yourself (shared with the room, or scoped to one character) — and **Smart** — what the extraction pass has learned in the picked chat: typed memories, a *State* accordion for the current scene snapshot, and a *Retracted* accordion for pruned ones. Type tags and trigger keywords show on each card; clearing the keywords makes a memory canon (always in the prompt). Retellings collapse under `history ▸` — automatically by the dedupe sweep, or by hand: drag one card onto another to link, drag a dimmed one out to detach. Smart memories can be promoted to manual.

![Memories](docs/screenshots/memories.png)

## Stories

Room-scoped story threads, Manual/Smart tabs again — opened by you or by extraction. Open threads stay in every prompt until resolved or dropped; the extraction pass can open, update and close them on its own.

![Stories](docs/screenshots/stories.png)

## Settings

Everything server-side lives under one nav entry; **Overview** is the index, and the same tabs ride the top of every settings page.

![Settings](docs/screenshots/settings.png)

## Connections

Two tabs. **Connection** is the OpenAI-compatible endpoint — URL, model, key (kept server-side), extra headers and body, context and response caps, a reasoning toggle, and optional grouping. **Injection** is prompt assembly: which blocks go into the system prompt and in what order.

![Connection](docs/screenshots/connection.png)

## Memory profiles

The dials for the extraction side: which connection each pass runs on (extraction, sweep, thread close-out, member selection), how often it runs, caps per memory type, injection budgets, thread tracking, scene-state snapshots, dormancy pruning — and a prompt override for every LLM pass. Saved as named profiles a room can follow — following a profile is what switches smart memories on.

> **Heads up:** the built-in prompts are under constant iteration — what ships in the next update may read differently from what you're running. Overrides are the stable surface: if a prompt works well for you, copy it into the profile's override (or append) so your version survives upgrades.

![Memory profiles](docs/screenshots/memsettings.png)

## Chat profiles

Chat-behavior presets a room can follow — today that's **spontaneous speech**: after a set lull the quietest room's AI members can volunteer a line on their own, with cadence and chain caps.

![Chat profiles](docs/screenshots/chatsettings.png)

## Tools

Every tool a model can call: built-ins (`web_search`, `get_time`) and your own HTTP tools. Each tool lists the **connections allowed to call it** — binding is per-connection, so your cheap model never sees tools meant for the smart one. Params are tunable per user, raw results can be distilled through a cheap model before they reach the reply, and `web_search`'s backends (SearXNG / Tavily) chain per user. The **Chat images** panel at the bottom picks the vision connection that pays for captions and its describe prompt.

![Tools](docs/screenshots/tools.png)

## TLDR

Catch-up recaps, per room: pick the cheap connection they run on, how long they run (one line, a few sentences, a paragraph, or bullet points), a token cap, and how many lines you must have missed before it's worth summarizing at all.

![TLDR](docs/screenshots/tldr.png)

## Admin

Admins only — the link appears in the nav when you're one. List users, create accounts, edit handle/email, reset passwords (old sessions die immediately), promote or demote other admins — and delete users with everything they own. The last admin can't be demoted, so you can't lock yourself out.

![Admin](docs/screenshots/admin.png)

# Nerdy details

- **Backend** — Node.js ES modules, built-in `http` server, no framework
- **Database** — SQLite via `node:sqlite`, single file in `data/` ([schema reference](docs/database.md))
- **Frontend** — plain HTML/JS pages + shared layout shell (`layout.js/css`), no build step
- **Realtime** — Server-Sent Events (`/api/stream`) for live updates
- **Generation** — OpenAI-compatible `chat/completions`; per-profile URL/key/model, custom headers, context size, max response
- **Deploy** — `npm start`, Docker (`docker-compose.yml`), a zero-prerequisite standalone exe (`node --build-sea` via `scripts/make-exe.mjs` — self-updates by swapping the binary in place), a desktop app that wraps the exe in a small server window ([`desktop/`](docs/desktop.md)), or tarball self-update; Android WebView APK in `android/`, plus a server-host APK that runs the whole app on a phone ([`android-server/`](docs/aserver.md))

# Docs (development)

- [docs/roadmap.md](docs/roadmap.md) — where it's headed
- [docs/memories.md](docs/memories.md) — the memory system, end to end
- [docs/prompts.md](docs/prompts.md) — every default prompt, verbatim, and where it's used
- [docs/database.md](docs/database.md) — schema ER diagrams + table guide
- [docs/schema.md](docs/schema.md) — schema refinement history and proposals
- [docs/android.md](docs/android.md) — the Android WebView shell
- [docs/aserver.md](docs/aserver.md) — the Android server-host APK
- [docs/desktop.md](docs/desktop.md) — the desktop server-console app
- [docs/style.md](docs/style.md) — frontend conventions
- [docs/tests.md](docs/tests.md) — what the test suite covers + known gaps
- [docs/refactors.md](docs/refactors.md) — oversized-file review checklist
