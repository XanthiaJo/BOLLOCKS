#!/usr/bin/env bash
# Build the downloadable release artifacts for <tag> into <outdir>:
#
#   bollocks-<ver>-docker.zip — self-contained bundle: image tarball +
#     image-only compose + install.sh/.ps1. Works offline; no pull, no build.
#   bollocks-<ver>-source.zip — source snapshot whose compose has build:
#     already, so `docker compose up` just builds. .deploy-sha is stamped so
#     /api/version reports the released commit without a .git dir.
#
# Called by release.yml (stable tag) and beta.yml (prerelease tag) after the
# release exists; the workflow uploads dist/*.zip to the GitHub release.
set -euo pipefail

TAG="${1:?usage: make-artifacts.sh <tag> <outdir>}"
OUT="${2:-dist}"
VER="${TAG#v}"
SHA="$(git rev-parse --short HEAD)"
IMG="bollocks:${VER}"
ROOT="$(pwd)"

mkdir -p "$OUT" && OUT="$(cd "$OUT" && pwd)"   # absolute — mkzip writes from subshells
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bundle" "$work/source"

# zip(1) on GH runners; python fallback for local runs without it (python3
# may be a Windows Store shim — try it, then plain python).
mkzip() { # mkzip <srcdir> <outfile.zip>
    if command -v zip >/dev/null; then (cd "$1" && zip -q -r "$2" .); return; fi
    for p in python3 python; do
        command -v "$p" >/dev/null || continue
        "$p" -c "import shutil,sys; shutil.make_archive(sys.argv[1],'zip',sys.argv[2])" "${2%.zip}" "$1" && return
    done
    echo "mkzip: need zip or python" >&2; return 1
}

# --- A: docker bundle (offline) ------------------------------------------
docker build -t "$IMG" --build-arg "GIT_SHA=$SHA" "$ROOT"
docker save "$IMG" | gzip > "$work/bundle/bollocks-${VER}-image.tar.gz"

cat > "$work/bundle/docker-compose.yml" <<EOF
# BOLLOCKS ${TAG} — offline bundle compose.
# install.sh loads the image from the tarball — no build, no pull.
services:
  bollocks:
    image: ${IMG}
    container_name: bollocks
    restart: unless-stopped
    ports:
      - "8100:8100"
    environment:
      - PORT=8100
      - BOLLOCKS_SEED=0
      - BOLLOCKS_STT_URL=http://whisper:8000
    volumes:
      - bollocks-data:/app/data

  # Optional speech-to-text sidecar — `docker compose --profile stt up -d`.
  # Its image pulls on first use (not bundled); the ~150MB model caches
  # in the volume.
  whisper:
    image: fedirz/faster-whisper-server:latest-cpu
    restart: unless-stopped
    profiles: [stt]
    environment:
      - WHISPER__MODEL=Systran/faster-whisper-base.en
    volumes:
      - whisper-cache:/root/.cache/huggingface

volumes:
  bollocks-data:
  whisper-cache:
EOF

cat > "$work/bundle/install.sh" <<EOF
#!/bin/sh
# BOLLOCKS ${TAG} — load the bundled image and start it.
set -e
cd "\$(dirname "\$0")"
echo "Loading BOLLOCKS image…"
docker load -i "bollocks-${VER}-image.tar.gz"
echo "Starting…"
docker compose up -d
echo "Done — http://localhost:8100"
EOF
chmod +x "$work/bundle/install.sh"

cat > "$work/bundle/install.ps1" <<EOF
# BOLLOCKS ${TAG} — load the bundled image and start it.
\$ErrorActionPreference = 'Stop'
Set-Location \$PSScriptRoot
docker load -i "bollocks-${VER}-image.tar.gz"
docker compose up -d
"Done — http://localhost:8100"
EOF

cat > "$work/bundle/README.txt" <<EOF
BOLLOCKS ${TAG} — self-contained docker bundle

No registry, no build — the image is inside this zip.

  1. Unzip somewhere
  2. ./install.sh        (Linux/macOS)
     .\\install.ps1      (Windows PowerShell)
  3. http://localhost:8100

Data persists in the 'bollocks-data' docker volume.
Upgrade: unzip the next release's bundle into a new folder and run its
installer — the volume carries your data forward.
EOF

mkzip "$work/bundle" "$OUT/bollocks-${VER}-docker.zip"

# --- B: source snapshot (compose builds it) -------------------------------
git -C "$ROOT" archive HEAD | tar -x -C "$work/source"
echo "$SHA" > "$work/source/.deploy-sha"
# Bake the sha into the staged compose too — .deploy-sha only helps bare
# `npm start`; the Dockerfile doesn't copy it into the image.
sed -i "s|\${GIT_SHA:-}|$SHA|g" "$work/source/docker-compose.yml"
mkzip "$work/source" "$OUT/bollocks-${VER}-source.zip"

# --- C: standalone Windows exe (issue #237) ---------------------------------
# node --build-sea: src/ + public/ ride inside the exe as a VFS-mounted ZIP —
# the whole app is one file with zero prerequisites. The building node and
# the injected binary must be the same Node version, so pin one release and
# fetch it for both the host (linux) and the target (windows x64).
NODE_VER="${BOLLOCKS_EXE_NODE_VER:-v26.13.0}"
if curl -fsSL "https://nodejs.org/dist/${NODE_VER}/node-${NODE_VER}-linux-x64.tar.xz" | tar -xJ -C "$work" \
    && curl -fsSL "https://nodejs.org/dist/${NODE_VER}/node-${NODE_VER}-win-x64.zip" -o "$work/node-win.zip" \
    && unzip -q "$work/node-win.zip" -d "$work" \
    && "$work/node-${NODE_VER}-linux-x64/bin/node" "$ROOT/scripts/make-exe.mjs" \
        --node "$work/node-${NODE_VER}-win-x64/node.exe" \
        --out "$OUT/bollocks-${VER}-windows-x64"; then
    echo "Standalone exe built."
else
    echo "exe build failed — skipping (docker + source artifacts still ship)" >&2
fi

# --- D: macOS portable binaries (issue #237) --------------------------------
# Same --build-sea mechanism, injected into stock darwin node binaries.
# Modified binaries lose Node's code signature — Apple Silicon kills
# unsigned Mach-O outright, so rcodesign re-signs ad-hoc on the runner
# (no Mac needed). Gatekeeper still warns on downloaded files; each zip
# carries a README explaining the one-time right-click→Open bypass.
RC_VER=0.29.0
curl -fsSL "https://github.com/indygreg/apple-codesign/releases/download/apple-codesign%2F${RC_VER}/apple-codesign-${RC_VER}-x86_64-unknown-linux-musl.tar.gz" \
    | tar -xz -C "$work" --wildcards '*/rcodesign' --strip-components=1 2>/dev/null || true
[ -f "$work/rcodesign" ] && chmod +x "$work/rcodesign"

for MACARCH in arm64 x64; do
    BIN="$work/bollocks-macos-${MACARCH}"
    if curl -fsSL "https://nodejs.org/dist/${NODE_VER}/node-${NODE_VER}-darwin-${MACARCH}.tar.gz" | tar -xz -C "$work" \
        && "$work/node-${NODE_VER}-linux-x64/bin/node" "$ROOT/scripts/make-exe.mjs" \
            --node "$work/node-${NODE_VER}-darwin-${MACARCH}/bin/node" --out "$BIN"; then
        if [ -x "$work/rcodesign" ] && "$work/rcodesign" sign "$BIN"; then
            : # ad-hoc signature applied
        elif [ "$MACARCH" = "arm64" ]; then
            # arm64 macOS refuses to run a binary whose signature is absent or
            # invalid — don't ship one that can't launch.
            echo "rcodesign unavailable — skipping macos-arm64 (would be killed on launch)" >&2
            continue
        else
            echo "rcodesign unavailable — macos-x64 ships unsigned (Gatekeeper warning only)" >&2
        fi
        chmod +x "$BIN"
        mkdir -p "$work/macos-${MACARCH}"
        mv "$BIN" "$work/macos-${MACARCH}/bollocks"
        cat > "$work/macos-${MACARCH}/READ-ME-FIRST.txt" <<EOF
BOLLOCKS ${TAG} — macOS (${MACARCH})
NOTE: this build is untested on real Mac hardware — feedback welcome.

macOS blocks programs downloaded without an Apple developer signature.

macOS blocks programs downloaded without an Apple developer signature.
To run it the first time:

  Right-click (or Control-click) 'bollocks' -> Open -> Open Anyway

or in Terminal, inside this folder:

  xattr -d com.apple.quarantine bollocks
  ./bollocks

A Terminal window opens and your browser goes to http://localhost:8100.
Keep the window open while you use it. Your data lives in a data/
folder created beside the program.
EOF
        mkzip "$work/macos-${MACARCH}" "$OUT/bollocks-${VER}-macos-${MACARCH}.zip"
    else
        echo "macos-${MACARCH} build failed — skipping (other artifacts still ship)" >&2
    fi
done

# --- E: linux portable binary (issue #237) ----------------------------------
# The linux-x64 node downloaded above is itself a valid injection target —
# same build, plus a .desktop launcher so file managers get double-click UX.
BIN="$work/bollocks-linux-x64"
if "$work/node-${NODE_VER}-linux-x64/bin/node" "$ROOT/scripts/make-exe.mjs" \
    --node "$work/node-${NODE_VER}-linux-x64/bin/node" --out "$BIN"; then
    chmod +x "$BIN"
    mkdir -p "$work/linux-x64"
    mv "$BIN" "$work/linux-x64/bollocks"
    cat > "$work/linux-x64/BOLLOCKS.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=B.O.L.L.O.C.K.S.
Comment=Group chat with AI characters
Exec=sh -c 'cd "\$(dirname "%k")" && ./bollocks'
Terminal=true
Categories=Network;
EOF
    chmod +x "$work/linux-x64/BOLLOCKS.desktop"
    cat > "$work/linux-x64/READ-ME.txt" <<EOF
BOLLOCKS ${TAG} — Linux (x64)

Double-click BOLLOCKS.desktop to run it in a terminal (if your desktop
marks it untrusted, right-click it and choose 'Allow Launching'). Or just
run ./bollocks directly — a terminal opens and your browser goes to
http://localhost:8100. Keep it open while you use the app.

Your data lives in a data/ folder created beside the program.
EOF
    mkzip "$work/linux-x64" "$OUT/bollocks-${VER}-linux-x64.zip"
else
    echo "linux-x64 build failed — skipping (other artifacts still ship)" >&2
fi

# --- F: android APK (WebView client shell) ---------------------------------
# Built here — inside the release pipeline — rather than a
# `release: published` workflow: releases created by GITHUB_TOKEN never fire
# downstream triggers, so a separate release-listening workflow never runs.
if [ -d "$ROOT/android" ]; then
    echo "Building APK…"
    export JAVA_HOME="${JAVA_HOME_17_X64:-${JAVA_HOME:-}}"
    GRADLE_VER=8.10.2
    GRADLE_HOME="$work/gradle-${GRADLE_VER}"
    curl -fsSL "https://services.gradle.org/distributions/gradle-${GRADLE_VER}-bin.zip" -o "$work/gradle.zip"
    unzip -q "$work/gradle.zip" -d "$work"
    SDKM="${ANDROID_HOME:-}/cmdline-tools/latest/bin/sdkmanager"
    [ -x "$SDKM" ] || SDKM=sdkmanager
    yes | "$SDKM" --install "platforms;android-35" "build-tools;35.0.0" >/dev/null 2>&1 || true
    if (cd "$ROOT/android" && "$GRADLE_HOME/bin/gradle" --no-daemon -q assembleDebug); then
        cp "$ROOT/android/app/build/outputs/apk/debug/app-debug.apk" "$OUT/bollocks-${VER}.apk"
    else
        echo "APK build failed — skipping (docker + source artifacts still ship)" >&2
    fi
fi

# --- G: android server APK — the phone hosts the chat ----------------------
# Sibling of the client shell: bundles a bionic Node (Termux aarch64
# packages) + the app source, extracts to private storage, and runs the
# server in a foreground service — friends join from their own browsers
# over LAN.
GRADLE_BIN="$work/gradle-${GRADLE_VER:-8.10.2}/bin/gradle"
if [ -d "$ROOT/android-server" ] && [ -x "$GRADLE_BIN" ]     && bash "$ROOT/scripts/make-android-server.sh"; then
    if (cd "$ROOT/android-server" && GIT_SHA="$SHA" "$GRADLE_BIN" --no-daemon -q assembleDebug); then
        cp "$ROOT/android-server/app/build/outputs/apk/debug/app-debug.apk" "$OUT/bollocks-${VER}-server.apk"
    else
        echo "server APK build failed — skipping" >&2
    fi
else
    echo "server APK skipped (no android-server/, gradle from section F missing, or runtime fetch failed)" >&2
fi

echo "Built:"
ls -lh "$OUT"
