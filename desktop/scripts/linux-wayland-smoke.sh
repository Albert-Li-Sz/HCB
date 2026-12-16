#!/usr/bin/env bash
# Isolated compositor regression. This cannot verify a physical connector or a projector.
set -euo pipefail
app=$(realpath -s "${1:-/usr/bin/hcb-desktop}")
worker="$(dirname "$(readlink -f "$app")")/hcb-worker"
test -x "$app" && test -x "$worker"
if [[ $(id -u) == 0 ]]; then echo 'Run as an ordinary user.' >&2; exit 1; fi
home=$(mktemp -d)
trap 'rm -rf -- "$home"' EXIT
unset DISPLAY WAYLAND_DISPLAY SWAYSOCK HCB_DEV_WORKER
export HOME="$home" XDG_CONFIG_HOME="$home/config" XDG_CACHE_HOME="$home/cache"
export XDG_DATA_HOME="$home/data" XDG_STATE_HOME="$home/state" XDG_RUNTIME_DIR="$home/run"
mkdir -m 700 "$XDG_RUNTIME_DIR"
export GDK_BACKEND=wayland GSK_RENDERER=cairo WLR_BACKENDS=headless WLR_RENDERER=pixman
export WLR_HEADLESS_OUTPUTS=1 WLR_LIBINPUT_NO_DEVICES=1
export GTK_A11Y=none
cd "$home"
dbus-run-session -- bash -euo pipefail -s -- "$app" "$worker" <<'SESSION'
app=$1
worker=$2
printf '%s\n' 'xwayland disable' 'default_border none' 'output HEADLESS-1 mode 1280x800 pos 0 0' > sway.conf
sway -c "$PWD/sway.conf" > sway.log 2>&1 &
wm=$!
cleanup() {
    if [[ -n ${pointer:-} ]]; then kill "$pointer" 2>/dev/null || true; fi
    if [[ -n ${pid:-} ]]; then
        kill "$pid" 2>/dev/null || true
        wait "$pid" || true
        "$worker" --stop-service >/dev/null 2>&1 || true
    fi
    kill "$wm" 2>/dev/null || true
    wait "$wm" || true
    tail -n 12 sway.log desktop.log 2>/dev/null || true
}
trap cleanup EXIT
for ((i=0;i<100;i++)); do
    kill -0 "$wm"
    if compgen -G "$XDG_RUNTIME_DIR/sway-ipc.*.sock" >/dev/null; then break; fi
    sleep .1
done
export SWAYSOCK=$(find "$XDG_RUNTIME_DIR" -name 'sway-ipc.*.sock' -print -quit)
export WAYLAND_DISPLAY=$(find "$XDG_RUNTIME_DIR" -type s -name 'wayland-*' -printf '%f' -quit)
test -n "$SWAYSOCK" && test -n "$WAYLAND_DISPLAY"
"$app" > desktop.log 2>&1 &
pid=$!
# Require a native xdg-shell surface from our PID, never an XWayland window.
window() {
    swaymsg -t get_tree -r | jq -e --argjson pid "$pid" \
        '..|objects|select(.pid==$pid and .shell=="xdg_shell" and .name=="HCB Desktop")|.id'
}
for ((i=0;i<90;i++)); do
    kill -0 "$pid"
    if id=$(window) && "$worker" --status >/dev/null 2>&1; then break; fi
    sleep 1
done
[[ "$id" =~ ^[0-9]+$ ]]
check() {
    local outputs matched=0
    for ((i=0;i<100;i++)); do
        outputs=$(swaymsg -t get_outputs -r | jq -c '[.[]|select(.active)|{name,scale,rect}]')
        if jq -e --argjson count "$1" 'length==$count' <<< "$outputs" >/dev/null &&
            swaymsg -t get_tree -r | jq -e --arg name "$2" --argjson id "$id" \
            'any(.nodes[] | select(.name==$name) | .. | objects; .id==$id and .visible and .rect.width>0 and .rect.height>0)' >/dev/null
        then matched=1; break; fi
        sleep .1
    done
    echo "Wayland window $id, active outputs $outputs"
    (( matched ))
    [[ $(window) == "$id" ]]
    "$worker" --status >/dev/null
    sleep 1
    # A live process and a window in Sway's tree can still mean a blank
    # framebuffer after an output switch. Sample the isolated output itself.
    grim -t ppm -o "$2" - | python3 -c '
import sys
magic, size, maximum, pixels = sys.stdin.buffer.read().split(b"\n", 3)
width, height = map(int, size.split())
if (width, height) != ((1280, 800) if sys.argv[1] == "HEADLESS-1" else (1920, 1080)):
    raise SystemExit("Unexpected Wayland output resolution")
if magic != b"P6" or maximum != b"255" or len(pixels) != width*height*3:
    raise SystemExit("Incomplete Wayland frame")
samples = pixels[::93]
if len(set(samples)) < 16 or max(samples) - min(samples) < 64:
    raise SystemExit("Blank Wayland frame")
print("Nonblank frame", width, height)
' "$2"
    if [[ -n ${HCB_WAYLAND_EVIDENCE:-} ]]; then
        grim -o "$2" "$HCB_WAYLAND_EVIDENCE/$3.png"
    fi
}
check 1 HEADLESS-1 initial
swaymsg create_output
swaymsg output HEADLESS-2 mode 1920x1080 scale 1.5 pos 1280 0
swaymsg "[con_id=$id] move container to output HEADLESS-2, focus"
check 2 HEADLESS-2 moved
# Re-enabling a disabled headless output reuses its identity and can produce
# a spurious page-flip error in Sway 1.10. Exercise real removal from the
# compositor's output list and require a newly discovered display instead.
swaymsg output HEADLESS-2 unplug
check 1 HEADLESS-1 removed
swaymsg -t get_outputs -r | jq -e 'all(.[]; .name != "HEADLESS-2")' >/dev/null
swaymsg create_output
replacement=$(swaymsg -t get_outputs -r | jq -er '.[] | select(.name!="HEADLESS-1") | .name')
[[ $replacement =~ ^HEADLESS-[0-9]+$ && $replacement != HEADLESS-2 ]]
swaymsg output "$replacement" mode 1920x1080 scale 1.5 pos 1280 0
check 2 HEADLESS-1 restored
swaymsg "[con_id=$id] move container to output $replacement, focus"
check 2 "$replacement" reused
if grep -Fq 'Page-flip failed' sway.log; then exit 1; fi

# Headless Sway has no pointer by default. Register an empty virtual pointer
# on this private compositor. Sway's seat command performs the actual clicks.
swaymsg "[con_id=$id] move container to output HEADLESS-1, focus"
python3 - <<'POINTER' &
import os
import signal
import socket
import struct

def words(*values):
    return struct.pack("=" + "I" * len(values), *values)

def request(obj, method, data):
    sock.sendall(words(obj, (len(data) + 8) << 16 | method) + data)

sock = socket.socket(socket.AF_UNIX)
sock.connect(os.path.join(os.environ["XDG_RUNTIME_DIR"], os.environ["WAYLAND_DISPLAY"]))
stream = sock.makefile("rb")
request(1, 1, words(2))  # wl_display.get_registry
request(1, 0, words(3))  # wl_display.sync
while True:
    obj, header = struct.unpack("=II", stream.read(8))
    data = stream.read((header >> 16) - 8)
    if obj == 3:
        raise SystemExit("No virtual pointer manager in the test compositor")
    if obj == 2 and (header & 65535) == 0:
        _, size = struct.unpack("=II", data[:8])
        if data[8:8 + size - 1] == b"zwlr_virtual_pointer_manager_v1":
            # Bind the announced global at v1 and request a seat-local pointer.
            request(2, 0, data[:-4] + words(1, 4))
            request(4, 0, words(0, 5))
            signal.pause()
POINTER
pointer=$!
for ((i=0;i<50;i++)); do
    kill -0 "$pointer"
    if swaymsg -t get_seats -r | jq -e 'any(.[].devices[]; .type=="pointer")' >/dev/null; then break; fi
    sleep .1
done
# Send the normal close event, stop from the HCB dialog and confirm. The
# fixed 1280x800 surface keeps the buttons at these logical coordinates.
swaymsg "[con_id=$id] kill"
sleep 1
click() {
    swaymsg "seat seat0 cursor set $1 $2"
    sleep .2
    swaymsg seat seat0 cursor press button1
    sleep .2
    swaymsg seat seat0 cursor release button1
    sleep 1
}
click 664 456
click 790 456
for ((i=0;i<100;i++)); do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep .1
done
if kill -0 "$pid" 2>/dev/null; then echo 'Application did not exit'; exit 1; fi
wait "$pid"
unset pid
if "$worker" --status >/dev/null 2>&1; then echo 'Service did not exit'; exit 1; fi
if grep -Eq 'uncaught exception|Gtk-CRITICAL|Gdk-CRITICAL' desktop.log; then exit 1; fi
echo 'Native Wayland window and worker survived virtual output changes and exited from the application menu.'
SESSION
