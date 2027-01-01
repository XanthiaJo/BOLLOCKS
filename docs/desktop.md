# Desktop app — `desktop/`

An Avalonia (C#/.NET 10) shell that replaces the console window when
running the standalone server binary. Double-click `BOLLOCKS` → a window
opens asking **Start a server on this machine** or **Connect to a running
one** (url + an admin's handle+password — `/api/shell/login`). Nothing is probed
or attached until a choice is made. Start spawns the bundled
`bollocks-server` hidden — status line, live log tail, **Open in
browser**, **Restart**; closing the window kills that child. Connect
attaches read-only — the **Chat** tab is the view (the console pane is
empty for a server we didn't spawn). **Switch server** in the header
returns to the chooser.

It deliberately is **not** an embedded browser — the chat UI stays in the
real browser; this window is the server's console with a face. The **Chat**
tab is a thin API client though — pick a room, watch messages live
over SSE, and post `/sys` narration lines. There's no login: a spawned
child is trusted via a per-launch `BOLLOCKS_SHELL_KEY` (loopback header →
admin), and remote/attached servers unlock with an admin handle+password
(`POST /api/shell/login`). That shell auth — the key or a
`shell/login`-minted token — carries `sessions.shell`, which is what
`roomViewer` checks: every room readable, `/sys` postable unseated. A
plain web login as the same admin is not a monitor and sees only its
own rooms.

## Layout

| Piece | Purpose |
|---|---|
| `Models/ServerProcess.cs` | Process supervisor — probes for an already-running server (attaches read-only), otherwise spawns the binary hidden and waits for `/api/version` |
| `Models/ApiClient.cs` | Chat tab's session — `x-bollocks-shell` key or `/api/shell/login` admin handle+password (Bearer after), `rooms` + `room?id=` reads, `stream?room=` SSE yield (dedicated no-timeout client), `say` posts `/sys <text>` |
| `Models/LogLine.cs`, `Models/ServerState.cs`, `Models/ChatLine.cs` | Console line + lifecycle states (`Starting`/`Running`/`Attached`/`Exited`/`Failed`); `ChatLine`/`RoomRef` for the chat view |
| `ViewModels/MainWindowViewModel.cs` | State → UI (status text + dot color, URL, version, button visibility), `OpenBrowser`/`Restart` commands, capped 5000-line log; chat tab: shell-key/password connect, room load + SSE loop, `/sys` composer, 500-line cap |
| `MainWindow.axaml` | Header strip + Console/Chat tabs over the scrolling lists |
| `Converters/ErrorBrushConverter.cs`, `Converters/KindBrushConverter.cs` | stderr lines render red; chat lines tinted by `kind` (sys/ai/say) |

MVVM via `CommunityToolkit.Mvvm` (`[ObservableProperty]`, `[RelayCommand]`).
View concerns only stay in the code-behind (auto-scroll, window lifecycle).

## How it finds the server

- Looks for `bollocks-server` (then `bollocks`) next to the app binary;
  `BOLLOCKS_SERVER` env overrides the path for dev runs.
- Probes `:8100` (`BOLLOCKS_DESKTOP_PORT` overrides); if a server already
  answers, the window *attaches* — shows info but never kills it.
- Otherwise picks a free port and spawns hidden with `PORT` +
  `BOLLOCKS_NO_OPEN=1` (suppresses the exe's own browser auto-open —
  `src/server.js`).
- Kill-on-close via `entireProcessTree`; `Restart` re-spawns.

## Packaging

`scripts/make-artifacts.sh` publishes self-contained single-file apps per
RID (`dotnet publish -r win-x64|osx-*|linux-x64`) and zips each beside the
matching SEA server binary: `bollocks-server-<ver>-windows-desktop.zip`,
`bollocks-server-<ver>-macos-<arch>-desktop.zip`, `bollocks-server-<ver>-linux-desktop.zip`
(+ a `.desktop` launcher on Linux). macOS binaries get the same ad-hoc
`rcodesign` pass as the bare exe; the READ-ME covers the Gatekeeper
right-click→Open dance. `.github/workflows/desktop.yml` publishes all
four RIDs on `desktop/**` changes as a build check.

## Dev run

```bash
node scripts/make-exe.mjs            # → dist/bollocks.exe
cd desktop && dotnet build
BOLLOCKS_SERVER=../dist/bollocks.exe ./bin/Debug/net10.0/BOLLOCKS.exe
```

WebView is intentionally absent — no WebView2/WebKitGTK prerequisite.
