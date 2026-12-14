#!/usr/bin/env bash
# Isolated scenario. Do not use the site's relay, cloud credentials, or real student recordings.
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
unset HCB_RELAY_INTERNAL_URL HCB_RELAY_URL HCB_RELAY_KEY HCB_RELAY_REMOTE HCB_RELAY_PUBLIC_IP HCB_RELAY_REQUIRED
export HCB_LOAD=1 HCB_RELAY_TEAMS="${HCB_RELAY_TEAMS:-500}" HCB_RELAY_PUBLISHERS="${HCB_RELAY_PUBLISHERS:-20}"
export HCB_RELAY_SECONDS="${HCB_RELAY_SECONDS:-60}" HCB_RELAY_FANOUT=1
(cd video-relay && go build -mod=readonly -trimpath -o "$work/relay" . && go test -c -o "$work/load" .)
XCPCIO_PREVIEW_STUN=0 HCB_RELAY_TEST_BIN="$work/relay" UI_SMOKE=relay-load pnpm test:ui
if [[ -z "${HCB_LOAD_FILE:-}" ]]; then
    export HCB_LOAD_FILE="$work/segment.mp4"
    ffmpeg -hide_banner -loglevel error -f lavfi -i testsrc2=size=1280x720:rate=24 -t 60 \
        -an -c:v libx264 -preset fast -b:v 1200k -pix_fmt yuv420p -movflags +faststart "$HCB_LOAD_FILE"
fi
"$work/load" -test.v -test.run '^TestSFU$' &
pid=$!
ret=0
"$work/load" -test.v -test.run '^TestLoadRecordings$' || ret=1
wait "$pid" || ret=1
exit "$ret"
