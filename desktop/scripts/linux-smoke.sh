#!/usr/bin/env bash
# Always drive a private X server and bus. The installed worker must never see
# an operator's desktop session, credentials or pending jobs.
set -euo pipefail
app=$(realpath -s "${1:-/usr/bin/hcb-desktop}")
worker="${2:-$(dirname "$(readlink -f "$app")")/hcb-worker}"
unset HCB_DEV_WORKER
test -x "$app"
test -x "$worker"
# shellcheck source=linux-test-home.sh
source "$(dirname -- "$0")/linux-test-home.sh"
export GDK_BACKEND=x11 GSK_RENDERER=cairo
dbus-run-session -- xvfb-run -a -s "-screen 0 1440x900x24" bash -euo pipefail -s -- "$app" "$worker" <<'SESSION'
launch=("$1")
# The private test container does not need /dev/fuse or a privileged mount.
if [[ "$1" = *.AppImage ]]; then launch+=(--appimage-extract-and-run); fi
worker=$2
openbox > window-manager.log 2>&1 &
wm=$!
# GTK can leave its first window unmapped if Openbox takes over X11 mid-launch.
trap 'kill "$wm" 2>/dev/null || true; cat window-manager.log >&2' EXIT
timeout 15 bash -ec 'until xdotool get_desktop >/dev/null 2>&1; do kill -0 "$1"; sleep .1; done' openbox "$wm"
"${launch[@]}" > desktop.log 2>&1 &
pid=$!
cleanup() {
    "$worker" --stop-service >/dev/null 2>&1 || true
    kill "$pid" "$wm" 2>/dev/null || true
    wait "$pid" || true
    cat desktop.log
}
trap cleanup EXIT
window() { xdotool search --onlyvisible --name '^HCB Desktop$'; }
for ((i=0; i<90; ++i)); do
    kill -0 "$pid" && kill -0 "$wm" || exit 1
    if id=$(window) && "$worker" --status >/dev/null 2>&1; then break; fi
    sleep 1
done
[[ "$id" =~ ^[0-9]+$ ]] || { xwininfo -root -tree; exit 1; }
timeout 10 xdotool windowactivate --sync "$id"
sleep 2
xdotool key ctrl+k
sleep 1
xdotool key Escape
sleep 1
xdotool key alt+F4
sleep 2
# The close dialog is centered at this fixed scale. Confirm "隐藏窗口".
width=$(xdotool getwindowgeometry --shell "$id" | sed -n 's/^WIDTH=//p')
height=$(xdotool getwindowgeometry --shell "$id" | sed -n 's/^HEIGHT=//p')
xdotool mousemove --window "$id" "$((width / 2 + 190))" "$((height / 2 + 56))" click 1
sleep 2
if window; then echo 'Could not hide main window'; exit 1; fi
kill -0 "$pid"
"$worker" --status >/dev/null
timeout 60 "${launch[@]}"
for ((i=0; i<15; ++i)); do
    if [[ "$(window || true)" == "$id" ]]; then
        kill -0 "$pid"
        "$worker" --status >/dev/null
        if grep -Eq 'uncaught exception|Gtk-CRITICAL' desktop.log; then exit 1; fi
        echo "The same X11 window ($id) reopened and the installed worker stayed online."
        exit 0
    fi
    sleep 1
done
exit 1
SESSION
