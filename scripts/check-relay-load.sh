#!/usr/bin/env bash
# Only loopback fixtures. Each disk round gets a fresh temporary recording store.
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
signal_pid=
media_pid=
cleanup() {
    if [[ -n "$media_pid" ]]; then
        kill "$media_pid" 2>/dev/null || true
        wait "$media_pid" 2>/dev/null || true
    fi
    if [[ -n "$signal_pid" ]]; then
        # A failed archive round also has to release the signaling loop.
        # Playwright can consume SIGTERM while that loop still waits for done.
        touch "$work/done" || true
        if [[ ! -f "$work/ready" ]]; then kill "$signal_pid" 2>/dev/null || true; fi
        wait "$signal_pid" 2>/dev/null || true
    fi
    rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
unset HCB_RELAY_INTERNAL_URL HCB_RELAY_URL HCB_RELAY_KEY HCB_RELAY_REMOTE HCB_RELAY_PUBLIC_IP HCB_RELAY_REQUIRED HCB_RELAY_TRUSTED_PROXIES
case "${HCB_RELAY_PROFILE:-ci}" in
    short) teams=500; viewers=20; seconds=20; sample=2; concurrency=6 ;;
    scale) teams=1000; viewers=36; seconds=40; sample=2; concurrency=6 ;;
    event) teams=500; viewers=20; seconds=18000; sample=60; concurrency=24 ;;
    soak) teams=1000; viewers=36; seconds=86400; sample=60; concurrency=24 ;;
    ci) teams=500; viewers=20; seconds=60; sample=60; concurrency=24 ;;
    *) echo 'Expected short, scale, event, soak or ci' >&2; exit 2 ;;
esac
export HCB_LOAD=1 HCB_LOAD_BARRIER="$work"
export HCB_RELAY_TEAMS="${HCB_RELAY_TEAMS:-$teams}" HCB_RELAY_PUBLISHERS="${HCB_RELAY_PUBLISHERS:-$viewers}"
export HCB_RELAY_SECONDS="${HCB_RELAY_SECONDS:-$seconds}" HCB_RELAY_FANOUT=1 HCB_RELAY_CONCURRENCY="${HCB_RELAY_CONCURRENCY:-$concurrency}"
for value in "$HCB_RELAY_TEAMS" "$HCB_RELAY_PUBLISHERS" "$HCB_RELAY_SECONDS" "$HCB_RELAY_CONCURRENCY"; do
    [[ "$value" =~ ^[1-9][0-9]*$ ]] || exit 2
done
(cd video-relay && go build -mod=readonly -trimpath -o "$work/relay" . && go test -c -o "$work/load" .)
if [[ -z "${HCB_LOAD_FILE:-}" ]]; then
    export HCB_LOAD_FILE="$work/segment.mp4"
    ffmpeg -hide_banner -loglevel error -f lavfi -i testsrc2=size=1280x720:rate=24 -t "$sample" \
        -an -c:v libx264 -threads 3 -preset fast -b:v 1200k -pix_fmt yuv420p -movflags +faststart "$HCB_LOAD_FILE"
fi
size=$(wc -c < "$HCB_LOAD_FILE")
free=$(df -Pk "$work" | awk 'END{print $4}')
if (( size*2*HCB_RELAY_TEAMS/1024 + 2097152 > free )); then
    echo 'Insufficient temporary space for a complete round and 2 GiB reserve' >&2
    exit 1
fi
echo "teams=$HCB_RELAY_TEAMS viewers=$HCB_RELAY_PUBLISHERS seconds=$HCB_RELAY_SECONDS sampleBytes=$size"
XCPCIO_PREVIEW_STUN=0 HCB_RELAY_TEST_BIN="$work/relay" UI_SMOKE=relay-load node scripts/ui-smoke.mjs &
signal_pid=$!
for ((i=0; i<180; i++)); do
    [[ ! -f "$work/ready" ]] || break
    kill -0 "$signal_pid" 2>/dev/null || { wait "$signal_pid"; exit 1; }
    sleep 1
done
[[ -f "$work/ready" ]] || { echo 'Signaling startup timeout' >&2; exit 1; }
"$work/load" -test.v -test.timeout "$((HCB_RELAY_SECONDS+300))s" -test.run '^TestSFU$' &
media_pid=$!
start=$SECONDS
for ((at=0; at<HCB_RELAY_SECONDS; at+=60)); do
    while (( SECONDS-start < at )); do
        kill -0 "$signal_pid" && kill -0 "$media_pid" || exit 1
        sleep 1
    done
    echo "Archive round $((at/60+1))"
    "$work/load" -test.v -test.run '^TestLoadRecordings$'
done
wait "$media_pid"
media_pid=
touch "$work/done"
wait "$signal_pid"
signal_pid=
