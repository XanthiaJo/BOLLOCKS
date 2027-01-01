# Developing BOLLOCKS

**On this page:** [Dev loop](#dev-loop) · [Dev-only environment](#dev-only-environment) · [Repo map](#repo-map) · [House rules](#house-rules)

Setup for hacking on the server itself. To *run* it, see [Installing](Installing.md) — this page is for people changing the code.

## Dev loop

```bash
git clone https://github.com/XanthiaJo/BOLLOCKS.git
cd BOLLOCKS
npm install          # housekeeping only — zero runtime dependencies
npm start            # → http://localhost:8100
```

No build step anywhere: Node ES-module backend (`src/`), plain HTML/JS pages (`public/`), SQLite via `node:sqlite`. Edit a file, restart, done.

| Command | What it does |
|---|---|
| `npm test` | The full suite — route tests + generation/extraction against mock LLMs |
| `npm run lint` | Style + API contract checks |

## Dev-only environment

Everything in the [Installing env table](Installing.md#environment-variables) applies. On top:

| Variable | Effect |
|---|---|
| `BOLLOCKS_DEV_USER` | Auto-authenticates every request as that handle — dev only, **never** on a shared server |
| `LIVE_URL` + `LIVE_TOKEN` | Required by `scripts/backfill-triggers.mjs` and `scripts/retag-memories.mjs` — the target server's URL and a session token |
| `BOLLOCKS_SSH` / `BOLLOCKS_REMOTE_CONTAINER` / `BOLLOCKS_REMOTE_DATA` | Required by `scripts/pull-remote-connection.mjs` — ssh host, container name, and data dir of a remote (Docker) install to pull a connection profile from |

Handy dev tricks:

- Point a dev server at a **copy of a real `data/`** (`BOLLOCKS_DATA=/path/to/copy`) for realistic testing.
- The first run **seeds a demo** (`admin`/`changeme` + friends, a chat with a character) — `BOLLOCKS_SEED=0` for a clean DB.

## Repo map

- **[AGENTS.md](../../AGENTS.md)** — the dev index: task → doc table, file map, conventions, validation. Read it first.
- **[docs/](../)** — internals: `database.md` (schema), `memories.md` (the memory system end to end), `prompts.md` (every default prompt verbatim), `backend.md`, `tests.md`, `style.md`.

## House rules

- **PRs against `dev`**, small and per-issue — plain merge commits, no squashing.
- `test/` mirrors the routes — new behavior wants a test; `test/helpers.js` has the boot/auth/mock-LLM helpers.
- Compact code, match the neighbours, no comments unless they're needed.
