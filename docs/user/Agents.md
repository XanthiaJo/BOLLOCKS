# Agents — ACP members

**On this page:** [Setup](#setup) · [In the room](#in-the-room) · [Permissions](#permissions)

![The Agents page](../screenshots/agents.png)

An **agent** is a room member backed by a live program, not an LLM call — the server spawns a command and speaks [Agent Client Protocol](https://agentclientprotocol.com/) (JSON-RPC over stdio) to it. `devin acp`, `gemini --acp`, `codex acp`, `ssh user@host devin acp` — anything that implements ACP works, on the same machine or over SSH/tailnet.

## Setup

**Cast → Agents → + New agent:**

| Field | What it is |
|---|---|
| **Command** | The spawn line, run through `sh -c` on the BOLLOCKS host — `devin acp`, or `ssh user@tablet devin acp` to drive an agent on another machine. |
| **Working directory** | The agent's workspace on *its* host — its file access is confined there and its terminals spawn there. For a remote command it only has to exist where the agent runs. Empty = the server's cwd. |
| **Permissions** | `auto` approves everything; `ask` posts each permission request for you to answer. |
| **System prompt** | Steering sent ahead of every room turn's lines — how the agent should carry itself. |
| **Post-history note** | A reminder tacked on after the new lines — e.g. stay casual, keep it short. |

## In the room

Seat the card like any member — but an agent room is **strictly 1:1**: one human, one agent. A room *is* an agent room because an agent sits in it; the server refuses a second non-persona member either way. `ai_trigger: named` + mentioning its name is the usual way to speak to it; the NPC ▸ button works too.

An agent only speaks when spoken to — the spontaneous-speech sweep never fires it, and the room's prompt-only controls (world book, memory profile, token caps) dim while it's seated: it builds no prompt, so none of them reach it.

## Permissions

With `ask`, each tool request posts as a `Name → permission → <title>` sys line — answer with `/allow` or `/deny` in chat (oldest waiting first; unanswered for 5 minutes = denied). `/stop` cancels the running turn.

What you see while it works: its reply as a normal message, `Name → <verb> → <command or paths>` lines for each tool call (updated with the outcome), `Name → plan → …` checklists, and `Name → thought → …` lines — all in turn order, all toggleable per device in the room's Options → *Show system lines*.
