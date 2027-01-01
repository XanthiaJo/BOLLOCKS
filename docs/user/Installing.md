# Installing BOLLOCKS

**On this page:** [One host, many browsers](#one-host-many-browsers) · [Windows](#windows) · [macOS](#macos) · [Linux](#linux) · [Docker (any OS)](#docker-any-os) · [Android (experimental)](#android-experimental) · [First run](#first-run) · [Environment variables](#environment-variables) · [Updating](#updating) · [LAN & exposure notes](#lan--exposure-notes)

BOLLOCKS is a single Node.js server with **zero npm dependencies** and a built-in SQLite database (`node:sqlite`) — no build step, no external database, nothing to compile. Pick your OS below; each section goes easiest-first.

## One host, many browsers

Only **one** machine ever runs BOLLOCKS — it owns everything: the chat history, the characters, the memories, the AI connection. Every *player*, including the host, just uses a web browser. Nobody else installs anything.

So the real question is not "what do I install on" but "which one machine keeps it running":

- **Your own PC** — simplest. Double-click the exe when you want to play; your browser opens to `localhost:8100`. Friends on the same Wi-Fi can join via `http://<your-ip>:8100` while it is running. Close the console window and the world sleeps until next time — nothing is lost, it is just off.
- **Your Android phone** — the server APK makes the phone itself the host: install it, tap Start, and everyone on the Wi-Fi joins from their browsers. The only option that fits in a pocket; the catch is battery while it hosts.
- **A machine that stays on** — an old laptop in a closet, a home server/NAS, a cloud VPS. Same program, just left running: the chat is up 24/7, people drop in whenever, and phones/tablets join from anywhere. This is all "server" means here — not special hardware, just a machine you do not switch off.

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

Either way the experience is identical — even the host plays through a browser tab. And on phones/tablets there is no app to install at all: open the address, optionally *Add to Home Screen* for an app icon.

## Windows

**Easiest — the standalone exe.** Releases ship **`bollocks-<ver>-windows-x64.exe`**: the entire app *and* the Node runtime in one file. No install, no prerequisites.

1. Download the exe, put it anywhere
2. Double-click it — a console window opens saying it's running, and your browser opens to http://localhost:8100
3. Keep the console window open while you use it

Your data lives in a `data/` folder created next to the exe. To update, drop the new exe beside the old `data/` — everything carries over.

**Alternatively** — install [Node.js 24+](https://nodejs.org) yourself, unzip the release's `-source.zip`, then in a terminal inside that folder: `npm install` then `npm start`. Or use the `-docker.zip` bundle with Docker Desktop.

## macOS

> ⚠️ These builds are untested on real Mac hardware — feedback welcome.

**Easiest — the portable binary.** Releases ship **`bollocks-<ver>-macos-arm64.zip`** (Apple Silicon — M1 and newer) and **`bollocks-<ver>-macos-x64.zip`** (Intel). Unzip it, then:

- First launch needs a one-time bypass (macOS blocks unsigned downloads): **right-click `bollocks` → Open → Open Anyway**
- Or in Terminal, inside the folder: `xattr -d com.apple.quarantine bollocks` then `./bollocks`

A Terminal window opens and your browser goes to http://localhost:8100 — keep it open while you use the app. Data lands in `data/` beside the binary; updates = swap the binary. The zip's `READ-ME-FIRST.txt` repeats all of this.

> Not sure which Mac you have? Apple menu → *About This Mac*: "Chip" = arm64, "Processor" = Intel x64.

**Alternatively** — same as Linux below: Node 24+ from [nodejs.org](https://nodejs.org) or `brew install node`, then the source install. Docker Desktop also works with the `-docker.zip` bundle.

## Linux

**Easiest — the portable binary.** Releases ship `bollocks-<ver>-linux-x64.zip`: unzip, then double-click **BOLLOCKS.desktop** (or run `./bollocks`) — a terminal opens and your browser goes to http://localhost:8100. Data lands in `data/` beside it.

**Alternatively — plain Node.js**, the app's native habitat:

```bash
# 1. Node 24+ (LTS) — your distro's package or https://nodejs.org
node --version        # check it's ≥ 24

# 2. Get the source — either clone it:
git clone https://github.com/XanthiaJo/BOLLOCKS.git
cd BOLLOCKS
#    …or grab the -source.zip from the latest GitHub release and unzip it

# 3. Install (no real dependencies — housekeeping only)
npm install

# 4. Run
npm start           # → http://localhost:8100
```

That's it. Everything it creates lands in `data/` inside the folder. Ctrl+C to stop; `npm start` brings it back.

**Or build a binary for another arch:** `node scripts/make-exe.mjs --node <downloaded-node-binary>`. Docker paths below.

## Docker (any OS)

Two ways, both need Docker Desktop (Windows/macOS) or engine+compose (Linux):

- **Offline bundle** — releases ship `bollocks-<ver>-docker.zip` with the image *inside* (no registry pull, no build): unzip, run `./install.sh` or `.\install.ps1` → http://localhost:8100. Data persists in a `bollocks-data` volume; a newer bundle's installer upgrades in place.
- **Compose from source** — the repo's `Dockerfile`/`docker-compose.yml` build and run it (`docker compose up -d`), with an optional `--profile stt` Whisper speech-to-text sidecar.

## Android (experimental)

> ⚠️ Brand new and barely tested — the packaged runtime is verified, real-device reports welcome.

The phone *is* the host. Releases ship **`bollocks-<ver>-server.apk`** — a separate app from the client-shell APK — with its own bundled Node runtime, so the whole server runs on the device itself. No PC involved at all.

1. Download the APK onto the phone and sideload it (Android will ask to allow "install unknown apps" for your browser or file manager)
2. Open it and tap **Start** — the screen shows the server status, a live log, and the LAN address `http://<phone-ip>:8100`
3. Everyone on the same Wi-Fi opens that address in a browser — including you, via the app's **Open in browser** button

Things to know:

- **It survives screen-off** because it runs as a foreground service (the persistent notification is the price) — and that plus the wake lock means it **drains battery**; tap Stop when you're done hosting
- **~120 MB installed** — it carries Node inside; debug-signed APK, sideloaded like the client app
- **Uninstalling deletes your world** — chat history, characters and memories live in the app's private storage, and Android wipes that on uninstall. Export/back up before you remove it
- Needs a 64-bit phone on Android 8+ — effectively every modern one

## First run

Unless told otherwise, the server **seeds a demo** so there's something to click immediately: users `admin` (the site admin), `alice`, `bob`, `carol` — all password `changeme` — plus a chat called *The House* with a character in it.

> **Change the seeded passwords** (Profile settings → Change password), or skip the demo entirely with `BOLLOCKS_SEED=0` and register your own account — the first registered user becomes admin.

To get actual replies: sign in → **Connection** → add an OpenAI-compatible API profile → see [Getting Started](Getting-Started.md).

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8100` | Listen port |
| `BOLLOCKS_DATA` | `./data` (or beside the exe) | Where the DB + avatars + backgrounds live |
| `BOLLOCKS_SEED` | `1` | Set `0` to skip the demo seed on first run |
| `BOLLOCKS_STT_URL` | — | Whisper-style `/v1/audio/transcriptions` endpoint; enables the dictation mic |
| `BOLLOCKS_CHATSWEEP_MS` | `60000` | How often the spontaneous-speech sweep considers idle chats |
| `BOLLOCKS_NO_OPEN` | — | Set `1` to stop the server opening a browser window on start |
| `BOLLOCKS_REPO` | `XanthiaJo/BOLLOCKS` | GitHub repo the version badge checks for updates — point at a fork to track that instead |
| `BOLLOCKS_GH_API` | `api.github.com` | API endpoint for the update check — for GitHub Enterprise |
| `GIT_SHA` | — | Commit shown in the version badge (the Docker build sets it; source checkouts use the real git sha) |
| `BOLLOCKS_DEV_USER` | — | Dev only: auto-authenticates every request as that handle — never set it on a shared server |

## Updating

- **Standalone exe/binary** — updates itself: click **Pull & update** in the version-badge menu and it downloads the new binary, swaps itself out, and restarts. (A manual swap still works — drop the new file beside your `data/`.)
- **Source install** — the version badge in the top nav checks for updates and can pull one into a running server, or `git pull` + restart.
- **Docker bundle** — run the next release's installer; the volume carries your data.

## LAN & exposure notes

It's built for the LAN — plain HTTP is fine between friends on a network; share `http://<server-ip>:8100` and they are in. Going **beyond** the Wi-Fi is its own topic with real trade-offs — see [Playing Online](Playing-Online.md) for the options (Tailscale, tunnels, port forwarding) and the risks that come with them.
