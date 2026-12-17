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
"${launch[@]}" > client.log 2>&1 &
pid=$!
cleanup() {
    kill "$pid" "$wm" 2>/dev/null || true
    wait "$pid" || true
    cat client.log
}
trap cleanup EXIT
for ((i=0; i<60; ++i)); do
    kill -0 "$pid" && kill -0 "$wm" || exit 1
    if id=$(xdotool search --onlyvisible --name '^HCB CC$'); then break; fi
    sleep 1
done
[[ "$id" =~ ^[0-9]+$ ]] || { xwininfo -root -tree; exit 1; }
sleep 4
kill -0 "$pid"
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
