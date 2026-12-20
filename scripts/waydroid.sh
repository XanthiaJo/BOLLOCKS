#!/usr/bin/env bash
# Waydroid bring-up for testing the BOLLOCKS Android shell on a desktop.
# Waydroid needs a Wayland compositor — on an X11 session, weston runs as a
# nested window and provides one.
#
# Prereqs (once, needs sudo):
#   curl -s https://repo.waydro.id | sudo bash        # adds their apt repo
#   sudo apt install -y waydroid weston
#   sudo waydroid init                                 # downloads the Android image
#   sudo systemctl enable --now waydroid-container
#
# Usage:
#   scripts/waydroid.sh [apk-path]     # install + launch (default: the last CI artifact path)
#   scripts/waydroid.sh --ui           # also show the full Android UI
#
# Build the APK without a local SDK by dispatching the android.yml workflow:
#   gh workflow run android.yml --ref <branch>
#   gh run download <run-id> -n bollocks-apk -D /tmp/bollocks-apk

set -e
APK=${1:-/tmp/bollocks-apk/app-debug.apk}
PKG=io.github.xanthiajo.bollocks

# Weston window — the nested compositor Waydroid renders into. Skip if one
# is already up.
if ! pgrep -x weston >/dev/null; then
    nohup weston --width=430 --height=860 >/tmp/weston.log 2>&1 &
    sleep 2
fi
# Weston's socket is the newest wayland-N in the runtime dir.
WL=$(basename "$(ls -t "$XDG_RUNTIME_DIR"/wayland-* 2>/dev/null | grep -v '\.lock$' | head -1)")
export WAYLAND_DISPLAY=${WAYLAND_DISPLAY:-$WL}
echo "wayland socket: $WAYLAND_DISPLAY"

if ! waydroid status | grep -q 'Session:.*RUNNING'; then
    nohup waydroid session start >/tmp/waydroid-session.log 2>&1 &
    sleep 3
fi

[ "$1" = "--ui" ] && nohup waydroid show-full-ui >/tmp/waydroid-ui.log 2>&1 &

if [ -f "$APK" ] && [ "$1" != "--ui" ]; then
    waydroid app install "$APK"
fi
waydroid app launch "$PKG"
