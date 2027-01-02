# Android shell (`android/`)

A WebView wrapper around a self-hosted BOLLOCKS server — the APK is a client
shell, not the app itself. The server stays wherever it already runs (LAN,
tailnet, VPS); the phone just points at it. Plain HTTP is expected and
allowed (`usesCleartextTraffic`); self-signed certs are accepted.

The shell asks for the server address once (e.g. `http://192.168.0.92:8100`),
remembers it, and from then on behaves like the site: login, chat, SSE,
avatars, card import — all the app's own UI. Used addresses collect into
a recents list (`server_urls`, most-recent-first, 5 max) shown on the
setup and Change-server screens — one tap connects (per-origin
`localStorage` keeps each server's login), long-press removes. The WebView exposes a
`window.BOLLOCKS` JS bridge and the site's nav then shows a ⚙ icon left
of the account icon with *Change server* / *Reload*; if the server is
unreachable the app drops back to the address screen automatically.
The bridge also reports `apkVersion()` and exposes `updateApk(url)` —
the site's update-check popover uses them to offer an in-app install
when a release ships a newer `bollocks-client-*-android.apk` asset.

There are zero androidx/third-party dependencies — one `Activity`, one
`WebView`, plus a hand-rolled `ApkFileProvider` ContentProvider that
hands the downloaded APK a `content://` uri (androidx's FileProvider
would drag in the whole androidx tree). Version comes from
`package.json` at build time.

## Building

Needs *JDK 17+* and the *Android SDK* (platform 35) — install Android
Studio, or `cmdline-tools` + `sdkmanager "platforms;android-35"`.

```bash
cd android
gradle assembleDebug        # gradle 8.10+ — or `gradle wrapper` once, then ./gradlew
# → app/build/outputs/apk/debug/app-debug.apk
```

Or just open `android/` in Android Studio and hit Run.

The debug APK is self-signed by the Android SDK's debug key and sideloads
fine (`adb install`, or copy it over and tap it). For a release build, add a
keystore + `signingConfigs.release` — nothing else changes.

## Signing

CI builds (beta, stable, and the manual workflows) all sign with one
persistent keystore — repo secrets `ANDROID_KEYSTORE_B64` (base64 of the
PKCS12 file) + `ANDROID_KEYSTORE_PASSWORD`, decoded into `BOLLOCKS_KEYSTORE`
for the `signingConfigs.debug` override in `app/build.gradle`. Without it
every CI build would mint a random debug key on the ephemeral runner and no
APK could ever update-install over another (Android rejects cross-signed
updates outright) — the pre-0.11 releases all shipped mismatched signatures
for exactly this reason. Local builds leave the env unset and keep the
per-machine debug key. The one true keystore file itself must never enter
the repo — if it's lost, every installed copy needs a one-time
uninstall/reinstall onto whatever key replaces it.

## CI

`.github/workflows/android.yml` builds `app-debug.apk` on every `android/`
push to `dev` and on dispatch (Actions → artifacts).

Releases attach `bollocks-client-<ver>-android.apk` through `scripts/make-artifacts.sh` —
the same vendored step that produces the docker/source bundles — because
releases created by `GITHUB_TOKEN` never fire `release: published`
triggers, so the APK has to build inside the release pipeline itself.
It's a soft step: if the Gradle build fails the release still ships its
other artifacts.

## What the shell does

| Feature | How |
|---|---|
| Server address | Prompted on first run, stored in SharedPreferences, normalized (`host:port` → `http://…`) |
| Login/session | Works unchanged — `localStorage` (`mp_token`) + the `mp_token` cookie both live in the WebView |
| File inputs | `onShowFileChooser` → system picker (avatars, card PNG/JSON import) |
| Mic/camera | `onPermissionRequest` — app holds RECORD_AUDIO/CAMERA, granted when the page asks (dictation, avatar capture) |
| Errors | Main-frame load failure → back to the address screen with the error |
| Back button | `webView.goBack()` first, then system back |
| App update | The site's update popover passes `?apk=<versionName>` to `GET /api/update`; when the release beats it and ships a client APK, an *Update this app* button calls `BOLLOCKS.updateApk(url)` → `ApkUpdate.install` downloads to `filesDir/updates/` → `ApkFileProvider` → install intent (first run detours through the unknown-sources settings toggle) |
| Unread badge | `badge.js` calls `BOLLOCKS.setBadge(n)` — `navigator.setAppBadge` doesn't exist in a WebView, so the count rides on a silent IMPORTANCE_LOW notification with `setNumber`; launchers mirror active notifications onto the icon (asks `POST_NOTIFICATIONS` once, on the first nonzero count) |

## Limitations

- **Badge granularity is ~15 minutes** — the background poll rides a
  JobScheduler job (the platform's minimum period; doze can stretch it).
  The tray is a notification group: a silent "unread" summary mirrors the
  total (that is what launchers badge from — and it names the room when
  only one room is fresh), with one child per unread room under it on the
  `chat` channel — each swipes away on its own and taps through to its
  room via `?room=N`. Children re-ping only when a room's count grows
  past its acknowledged count (`badge_ack` — written on swipe or
  app-open), stay silent at baseline, and don't post while the app is on
  screen (you're watching them land). The job replays the token + seen
  map `badge.js` mirrors into prefs via `BOLLOCKS.syncSession`; read
  state itself is per-user server-side (`users.settings.seen`), so a
  room read on any device stops counting everywhere. A cleared/expired
  token no-ops it. Channels are user-tunable — kill the children's sound
  or the carrier entirely in the app's notification settings.
- **No Web Speech API in Android WebView** — the TTS button
  (`speechSynthesis`) will be silent inside the APK. Dictation
  (`MediaRecorder` → `/api/stt`) *does* work once the mic permission grants.
  A `JavascriptInterface` shim onto Android's `TextToSpeech` is the known
  fix if this matters later.
- Debug-signed only by default; each build machine's debug key differs, so
  switching machines means uninstall/reinstall (data = server-side anyway).
  The same applies to the in-app update: the installer refuses an APK
  signed by a different key, so an update only installs when the new
  asset came from the *same* signing identity as the installed build —
  cross-builder attempts fail at the install prompt and need a manual
  sideload (or a committed/shared keystore, deliberately not done).
