# Connections

**On this page:** [The Connections page](#the-connections-page) · [API profile fields](#api-profile-fields) · [Prompt layout — injection profiles](#prompt-layout--injection-profiles) · [Which pass uses which connection](#which-pass-uses-which-connection)

![Editing a connection profile](../screenshots/connection.png)

Everything AI in BOLLOCKS goes through an **API profile**: a saved OpenAI-compatible endpoint + model + key. Replies, the memory-writer, and story summaries each run on whichever profile they're pointed at — they don't have to share.

## The Connections page

**Settings → Connections** — the API profiles page. (Prompt-layout presets used to share this page as the **Injection** tab — they now live on **Settings → Budgets → [Prompt layout](Budgets.md)**.)

### API profile fields

| Field | What it is |
|---|---|
| **Profile name** | A label — "OpenRouter free", "Local llama", whatever helps you pick. |
| **API URL** | The provider's OpenAI-compatible `/v1` base. e.g. `https://openrouter.ai/api/v1`, or `http://localhost:1234/v1` for a local server. |
| **Model** | The model id to request. **Models ▾** lists what the endpoint offers and lets you filter. |
| **API key** | Stored server-side; never sent to other clients. Blank on edit = keep the existing key. |
| **Extra headers** | JSON or `Name: value` lines merged into every request — e.g. OpenRouter's `HTTP-Referer`. |
| **Extra body** | JSON merged into every request body. Handy for provider quirks, e.g. `{"reasoning":{"enabled":false}}` to stop reasoning models burning budget on hidden thinking. |
| **Context size** | The model's prompt-token cap — used for the "context full" threshold. `0` = unlimited. |
| **Max response** | Token cap per reply. |
| **Group** | Optional label that groups connections in the dropdown (e.g. *OpenRouter*, *Local*) — handy once you have several. |

The profile flagged **active** is your default generation connection. A character card can pin a different profile — the snarky goblin on a cheap model, the narrator on a fancy one.

What a connection may *do* is configured on the [Tools](Tools.md) page instead — which tools it's allowed to call, and whether it's your image-caption worker. Per-connection reply caps (prompt/reply/thinking tokens that ride these ceilings) live on the [Budgets](Budgets.md) page's **Chat** tab.

> Worth doing before you paste a key: **set a spend limit on it at the provider.** Most services let you cap a key per month or hard-stop it at a balance (OpenRouter → *Keys*, OpenAI → *Limits*, etc.). BOLLOCKS can't enforce a budget itself — a lively room has no idea what it's spending, and the provider's cap is the one that actually stops the meter.

> Beginner note: "OpenAI-compatible" just means the service speaks the standard `/v1/chat/completions` API — OpenRouter, OpenAI, LM Studio, llama.cpp, text-generation-webui, Ollama, vLLM, and most hosted providers all do.

## Prompt layout — injection profiles

![The Prompt layout tab — prompt-order chart](../screenshots/budgets-prompt-layout.png)

An **injection profile** controls *how* the prompt is assembled — they live on **Settings → [Budgets](Budgets.md) → Prompt layout**:

- **Current time** — injects the date/time and how long ago the last message was, right before the reply. Bots get a sense of "it's 2am, we said goodnight an hour ago".
- **Prompt order** — reorders the prompt's named sections. The default is cache-friendly (stable card text first, fast-changing bits last); moving a section below *Chat history* injects it right before the reply.

One prompt-layout profile is `active` at a time per user; it applies to all your generations.

## Which pass uses which connection

| Pass | Connection |
|---|---|
| **Replies** | The character's pinned profile, else your active profile |
| **Memory extraction** | The room's memory profile's *extraction profile* — **required**, no fallback |
| **Scene state** | Same extraction profile |
| **Sweep** | The memory profile's own pick, falling back to extraction |
| **Story close (summary + memory fold)** | The profile's arc pick, falling back to extraction |
| **Tool calls** | Any connection the tool's *Usable by* list binds — see [Tools](Tools.md) |
| **Image captions** | The uploader's bound *Caption worker* (Tools → Chat images) |
| **Catch-up recaps** | The room's TLDR pick — see [Catch-up Recaps](Catch-up-Recaps.md) |
| **Speech-to-text** | Not an API profile — the `BOLLOCKS_STT_URL` server env var |

The memory profiles must belong to the **room's owner** — you can't spend someone else's key.
