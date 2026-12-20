# Android shell (`android/`)

A WebView wrapper around a self-hosted BOLLOCKS server — the APK is a client
shell, not the app itself. The server stays wherever it already runs (LAN,
tailnet, VPS); the phone just points at it. Plain HTTP is expected and
allowed (`usesCleartextTraffic`); self-signed certs are accepted.

The shell asks for the server address once (e.g. `http://192.168.0.92:8100`),
remembers it, and from then on behaves like the site: login, chat, SSE,
avatars, card import — all the app's own UI. The WebView exposes a
`window.BOLLOCKS` JS bridge and the site's nav then shows a ⚙ icon left
of the account icon with *Change server* / *Reload*; if the server is
unreachable the app drops back to the address screen automatically.

There are zero androidx/third-party dependencies — one `Activity`, one
`WebView`. Version comes from `package.json` at build time.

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

## Testing on Waydroid (Linux desktop)

Waydroid runs the APK in a container on the host kernel — no VM, much
lighter than an emulator. It needs a Wayland compositor, so on an X11
session it rides inside a nested **weston** window. `scripts/waydroid.sh`
handles bring-up: weston → `waydroid session start` → install → launch.
One-time setup (`sudo`): install waydroid + weston from `repo.waydro.id`,
`waydroid init`, `systemctl enable --now waydroid-container` — the script
header has the exact commands. Grab an APK from CI (`gh workflow run
android.yml --ref <branch>` → `gh run download … -n bollocks-apk`), then
`scripts/waydroid.sh /path/app-debug.apk`. Skip `show-full-ui` — `waydroid
app launch` windows just the app.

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

## Limitations

- **No Web Speech API in Android WebView** — the TTS button
  (`speechSynthesis`) will be silent inside the APK. Dictation
  (`MediaRecorder` → `/api/stt`) *does* work once the mic permission grants.
  A `JavascriptInterface` shim onto Android's `TextToSpeech` is the known
  fix if this matters later.
- Debug-signed only by default; each build machine's debug key differs, so
  switching machines means uninstall/reinstall (data = server-side anyway).
