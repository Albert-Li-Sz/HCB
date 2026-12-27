#!/usr/bin/env bash
# Test a packaged CC with an empty profile, a private display and no contest.
set -euo pipefail
app=$(realpath -s "${1:-/usr/bin/hcb-cc}")
test -x "$app"
unset HCB_CC_CONTEST
# shellcheck source=../../desktop/scripts/linux-test-home.sh
source "$(dirname "$0")/../../desktop/scripts/linux-test-home.sh"
export GDK_BACKEND=x11 GSK_RENDERER=cairo LIBGL_ALWAYS_SOFTWARE=1
export HTTPS_PROXY=http://127.0.0.1:1 https_proxy=http://127.0.0.1:1
# Portal services started by the session bus also need the private DISPLAY.
xvfb-run -a -s "-screen 0 1440x900x24" dbus-run-session -- bash -euo pipefail -s -- "$app" <<'SESSION'
launch=("$1")
if [[ "$1" = *.AppImage ]]; then launch+=(--appimage-extract-and-run); fi
if [[ ${HCB_CC_TRACE_GTK:-0} == 1 ]]; then
    # Only diagnose the empty home page. No contest, remote debug port or core files.
    ulimit -c 0
    printf '%s\n' run 'if $_isvoid($_exitcode)' 'bt 40' end > trace.gdb
    launch=(gdb --batch --return-child-result -q -nx
        -ex 'set debuginfod enabled off' -ex 'set print thread-events off'
        -ex 'set environment G_DEBUG fatal-criticals'
        -ex 'handle SIGPIPE SIGUSR1 SIGUSR2 nostop noprint pass'
        -x trace.gdb --args "${launch[@]}")
fi
openbox > window-manager.log 2>&1 &
wm=$!
# GTK can leave its first window unmapped if Openbox takes over X11 mid-launch.
trap 'kill "$wm" 2>/dev/null || true; cat window-manager.log >&2' EXIT
timeout 15 bash -ec 'until xdotool get_desktop >/dev/null 2>&1; do kill -0 "$1"; sleep .1; done' openbox "$wm"
"${launch[@]}" > client.log 2>&1 &
pid=$!
cleanup() {
    local result=$?
    kill "$pid" "$wm" 2>/dev/null || true
    wait "$pid" || true
    cat client.log
    if ((result != 0)); then cat window-manager.log >&2; fi
}
trap cleanup EXIT
require_running() {
    local result=0
    if kill -0 "$2" 2>/dev/null; then return 0; fi
    wait "$2" || result=$?
    printf '%s exited during startup (pid %s, status %s)\n' "$1" "$2" "$result" >&2
    exit 1
}
for ((i=0; i<60; ++i)); do
    require_running 'HCB CC' "$pid"
    require_running 'Openbox' "$wm"
    if id=$(xdotool search --onlyvisible --name '^HCB CC$'); then break; fi
    sleep 1
done
[[ "$id" =~ ^[0-9]+$ ]] || { xwininfo -root -tree; exit 1; }
sleep 4
require_running 'HCB CC' "$pid"
xdotool getwindowname "$id" | grep -Fx 'HCB CC'
xdotool getwindowgeometry --shell "$id" | grep -E '^(WIDTH|HEIGHT)='
timeout 10 xdotool windowactivate --sync "$id"
xdotool key --clearmodifiers --delay 80 alt+F4
for ((i=0; i<30; ++i)); do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 1
done
if kill -0 "$pid" 2>/dev/null; then
    echo "The home window did not close (window $id, process $pid)"
    xdotool getactivewindow getwindowname || true
    xwininfo -root -tree || true
    ps -p "$pid" -o pid,stat,wchan,etime,comm || true
    exit 1
fi
wait "$pid"
if grep -Eqi 'uncaught exception|Gtk-CRITICAL|failed to initialize|panicked at' client.log; then exit 1; fi
echo "OK visible CC window via $1"
SESSION
