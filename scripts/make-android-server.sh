#!/usr/bin/env bash
# Populate android-server/app/src/main/assets with a runnable bionic Node
# (from Termux's aarch64 packages) + the app source, so the server APK
# contains everything it needs — no downloads on the phone, no Node
# prerequisite. Run before `gradle assembleDebug`.
#
#   bash scripts/make-android-server.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ASSETS="$ROOT/android-server/app/src/main/assets"
REPO="https://packages-cf.termux.dev/apt/termux-main"
INDEX_URL="$REPO/dists/stable/main/binary-aarch64/Packages"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Debs we need — nodejs itself plus its shared-lib dependencies
# (from the Packages index's Depends line, kept lean).
PKGS="nodejs libc++ openssl c-ares libicu libsqlite zlib libffi"

curl -fsSL "$INDEX_URL" -o "$work/Packages"

fetch_deb() { # fetch_deb <pkgname> — resolve Filename from the index and download+extract
    local name="$1"
    local file
    file=$(awk -v pkg="$name" '
        $0 == "Package: " pkg { found=1 }
        found && /^Filename: / { sub(/^Filename: /, ""); print; exit }
    ' "$work/Packages")
    [ -n "$file" ] || { echo "package $name not found in termux index" >&2; return 1; }
    curl -fsSL "$REPO/$file" -o "$work/$name.deb"
    mkdir -p "$work/ex/$name"
    # .deb = ar archive; the payload is data.tar.*
    # payload compression varies (xz/gz/zst) — tar picks by extension.
    # Only bin/ + lib/ matter; full-tree extract pulls doc symlinks that
    # non-Linux filesystems cannot create.
    (cd "$work/ex/$name" && ar x "$work/$name.deb" &&         tar -xf data.tar.* --wildcards './data/data/com.termux/files/usr/bin/*'             './data/data/com.termux/files/usr/lib/*' './data/data/com.termux/files/usr/libexec/*'             'data/data/com.termux/files/usr/bin/*' 'data/data/com.termux/files/usr/lib/*'             'data/data/com.termux/files/usr/libexec/*' 2>/dev/null || true)
    # SONAME aliases the linker NEEDs are shipped as symlinks — where the
    # fs refuses symlinks (Windows CI hosts, FAT), materialize each as a
    # real copy using the deb's own link map.
    tar -tvf "$work/ex/$name"/data.tar.* --wildcards '*com.termux/files/usr/lib/*' 2>/dev/null |       awk '$7=="->"{print $6" "$8}' | while read -r link tgt; do
        rel="${link#./}"; dir="$(dirname "$rel")"
        srcf="$work/ex/$name/$dir/$tgt"; dstf="$work/ex/$name/$rel"
        [ -f "$srcf" ] && [ ! -e "$dstf" ] && cp "$srcf" "$dstf"
      done || true
}

mkdir -p "$work/root"
for p in $PKGS; do
    fetch_deb "$p"
    # merge each deb's usr/ tree into one staging root
    if [ -d "$work/ex/$p/data/data/com.termux/files/usr" ]; then
        cp -a "$work/ex/$p/data/data/com.termux/files/usr/." "$work/root/"
    fi
done

TRT="$work/root"
[ -f "$TRT/bin/node" ] || { echo "no node binary in termux packages" >&2; exit 1; }

# assets/node/{bin,lib} — flatten every shared lib the binary links against.
mkdir -p "$ASSETS/node/bin" "$ASSETS/node/lib"
cp "$TRT/bin/node" "$ASSETS/node/bin/node"
# Follow symlinks (-L) — the loader needs the real versioned .so files.
cp -aL "$TRT/lib/"*.so* "$ASSETS/node/lib/" 2>/dev/null || true

# RPATH fix: termux binaries point at /data/data/com.termux/files/usr/lib,
# which does not exist inside our app. LD_LIBRARY_PATH covers RUNPATH
# binaries; patchelf covers RPATH ones — belt and suspenders.
if command -v patchelf >/dev/null; then
    patchelf --set-rpath '$ORIGIN/../lib' "$ASSETS/node/bin/node" || true
fi

# assets/app — the server source, same layout files.js expects (src/ +
# public/ siblings, package.json for the version).
rm -rf "$ASSETS/app"
mkdir -p "$ASSETS/app"
cp -r "$ROOT/src" "$ASSETS/app/src"
cp -r "$ROOT/public" "$ASSETS/app/public"
cp "$ROOT/package.json" "$ASSETS/app/package.json"

echo "android-server assets ready:"
du -sh "$ASSETS/node" "$ASSETS/app"
