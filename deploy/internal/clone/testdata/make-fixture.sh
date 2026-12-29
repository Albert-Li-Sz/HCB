#!/bin/sh
# Run from the repository in an isolated Linux Docker container, with
# Go 1.23+, e2fsprogs, dosfstools and mtools. Mount a disposable output
# directory at /out. The result is a QEMU input, not a bootable OS image.
# HCB_PXE_ISOLATED_TEST=1 sh deploy/internal/clone/testdata/make-fixture.sh /out/fixture.hcbimg
set -eu

fail() {
    printf '%s\n' "$1" >&2
    exit 1
}

[ "$#" -eq 1 ] || fail "Usage: $0 /out/fixture.hcbimg"
case "$1" in
    /*.hcbimg) ;;
    *) fail "Supply a new absolute .hcbimg path" ;;
esac
[ ! -e "$1" ] && [ ! -L "$1" ] || fail "Output already exists"
[ "${HCB_PXE_ISOLATED_TEST:-}" = 1 ] && [ -f /.dockerenv ] && [ "$(id -u)" = 0 ] ||
    fail "Run as root in disposable Docker with HCB_PXE_ISOLATED_TEST=1"
[ "$(ls /sys/class/net)" = lo ] || fail "Use docker run --network=none"
cd "$(dirname "$0")/../../.."
export HCB_TEST_CLONE="$1" TMPDIR=/tmp GOTOOLCHAIN=local GOPROXY=off
go test -overlay=internal/clone/testdata/overlay.json -count=1 -v \
    -run '^TestSyntheticCloneFixture$' ./internal/clone
[ -s "$HCB_TEST_CLONE" ] || fail "No fixture was produced"
