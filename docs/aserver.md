# Android server — `android-server/`

The phone *is* the host: a standalone APK (separate app, separate
`applicationId` from the client shell) that bundles a Node runtime and
runs the BOLLOCKS server on the device itself. Friends on the same
network join from their own browsers at `http://<phone-ip>:8100`.

Same philosophy as `desktop/`: a **server console with a face** — status
dot, LAN URL, live log tail, Start/Stop + Open-in-browser buttons — not
an embedded browser.

## How it works

- `scripts/make-android-server.sh` fetches Termux's aarch64 `nodejs`
  deb + its library deps (openssl, icu, c-ares, sqlite, zlib, ffi,
  libc++), extracts `usr/bin/node` + every `usr/lib/*.so*` (SONAME
  symlink aliases materialized as real copies so extraction works even
  on filesystems without symlink support), and drops them into
  `app/src/main/assets/node/` + `assets/app/` (the plain `src/` +
  `public/` source — no SEA needed, it's all private).
- On first run `ServerRuntime.ensureExtracted` copies assets →
  `filesDir/rt/` (version-marker gated), chmods the binary, and spawns
  `node src/server.js` with `HOME`, `TMPDIR`, `LD_LIBRARY_PATH`,
  `PORT`, `BOLLOCKS_DATA`, `BOLLOCKS_NO_OPEN` set. Direct exec of the
  private-dir binary is NOT allowed — Android ≥10 denies `execute_no_trans`
  on `app_data_file` for targetSdk ≥ 29 (error=13) — so `spawn` execs
  `/system/bin/linker64` and lets the dynamic linker map node; mapping
  (`execute`) is still permitted, same rule Termux-style apps rely on.
- `ServerService` is a **foreground service** (persistent notification
  + partial wake lock) — Android kills background processes; the
  notification is the price of a server that survives screen-off.
- `MainActivity` shows the console: LAN IP (enumerated from
  `NetworkInterface`), status, scrolling log, Start/Stop, Open, Update.
- `ServerService` respawns node when the process exits (unless stopped
  via Stop) — crashes recover, and it's what lets the server's own
  self-update finish: the site's update popover → `/api/update/pull`
  overlays the release tarball onto `rt/app/` (no `.git` in there, so
  it takes the managed-deploy path) then `process.exit(0)`; the service
  respawns the updated source. Three sub-10s exits in a row give up.
- The **Update** button covers the other layer — the APK shell itself
  (`ApkUpdate.checkLatest` polls `releases/latest` for a newer
  `bollocks-server-*-android.apk` asset, downloads to
  `filesDir/updates/`, hands it to the package installer via the
  hand-rolled `ApkFileProvider`). An auto-check on launch logs "app update available"
  to the console. The install only succeeds when the asset carries
  the same signing key as the installed build — a foreign-signed APK
  is refused at the install prompt (debug keys are per-machine).
- **Data survival:** everything the server owns lives in `rt/data`
  inside private storage. In-place updates are safe — re-extraction
  merge-copies over `rt/` and never touches `data/` — but uninstalling
  wipes it. The manifest sets `android:hasFragileUserData`, so on
  Android 10+ the uninstall dialog offers a *keep app data* checkbox:
  tick it and the reinstall (e.g. the one-time signing-key migration)
  finds the whole chat history intact. Some OEM uninstallers don't
  honor the flag — `adb uninstall -k` is the reliable equivalent.
- **Backup/restore:** the console's Backup button zips `rt/data` —
  the whole server state — into a user-picked folder via SAF (no
  permissions needed), covering what uninstall-keep can't: migrating
  phones, or a wipe where the keep-data box was missed. Restore picks
  that zip back up — it extracts beside `rt/` and swaps atomically, so
  a truncated archive can't half-apply. Both refuse while the server
  runs: a live SQLite copy can tear, and a restore under a running
  server would be overwritten from memory.

## Caveats

- **Debug-signed APK** (same as the client shell) — sideloaded, not a
  Play Store listing. ~90–120 MB installed: the price of bundling
  Node + ICU inside one APK.
- **Battery:** a running Node server + wake lock drains — Start when
  hosting, Stop when done.
- **LAN only by default:** the server binds all interfaces, so anyone
  on the Wi-Fi can reach `:8100` — run it on networks you trust, the
  app's own login is the gate.
- `minSdk 26`, aarch64 runtime only (Termux aarch64 debs) — effectively
  every modern phone.

## Build

CI (`aserver.yml`, path-filtered) fetches the runtime and assembles;
releases ship `bollocks-server-<ver>-android.apk` from `make-artifacts.sh`.

```bash
bash scripts/make-android-server.sh   # stage assets (needs curl, ar, tar, zstd)
cd android-server && gradle assembleDebug
```
