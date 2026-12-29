#!/usr/bin/env bash
# Opt-in test from the repository root. Nothing runs without the opt-in.
# The local Linux tools image needs xorriso, mksquashfs, Python 3.10+ and
# qemu-system-x86_64 with the iPXE ROMs and, for UEFI, OVMF. No image pull.
#
#   export HCB_PXE_ISOLATED_TEST=1
#   export HCB_TEST_ISO=/path/to/ubuntu-24.04.5-icpc2026-amd64.iso
#   export HCB_TEST_TOOLS=hcb-rc8-local-tools:1
#   bash deploy/boot/testdata/qemu-smoke.sh low-memory
#   bash deploy/boot/testdata/qemu-smoke.sh micro
#
# low-memory uses the real kernel and initrd with a controller that cannot
# grant a disk claim. Expect a PASS and a low-RAM refusal. micro keeps the
# kernel and Casper from the source ISO but substitutes tiny layers without a
# desktop. A test PID 1 copies the seed and calls the early hook. The 32 GiB
# sparse disk must stay untouched. Expect HCB_QEMU_PASS micro.
#
# For a synthetic sealed root, first run the fixture builder described in
# deploy/internal/clone/testdata/make-fixture.sh in its isolated environment.
# Set HCB_TEST_CLONE to its fixture.hcbimg and HCB_TEST_IPXE to unmodified
# Ubuntu ipxe.efi. Run "bash deploy/boot/testdata/qemu-smoke.sh clone".
# It restores a 1 GiB disposable virtual disk through OVMF and verifies the
# staging and reboot handoff. The synthetic root has no bootable desktop.
#
# full boots the actual ISO with a 13 GiB RAM guest, installs to a
# 32 GiB temporary disk, and checks first-boot status against the real local
# controller. The contest is synthetic. The driver types A1 and Enter using
# only the virtual keyboard, releases the waiting team, then checks the
# one-time test ticket in Firefox. No real contest credentials are used.
# Use a dedicated test machine with at least 20 GiB available to the Docker
# engine, 48 GiB free in Docker storage and time for x86 emulation. Never
# substitute a memory-backend-file to fit a smaller host. Memory pressure
# on those pages can cause extreme write amplification.
# On a Linux x86-64 test host with KVM, set HCB_TEST_KVM=1 to use the
# virtualization device in full mode. No host disks enter the container.
# Use HCB_TEST_UEFI=1 and HCB_TEST_IPXE=/path/to/ipxe.efi to exercise
# OVMF with a persistent, guest-local variable store. Default: BIOS.
#   HCB_TEST_SCREENSHOT=/new/path.png bash deploy/boot/testdata/qemu-smoke.sh full
#   HCB_TEST_SCREENSHOTS=/new/directory bash deploy/boot/testdata/qemu-smoke.sh full
# Expect HCB_QEMU_PASS full and review the captured desktop before rollout.
set -euo pipefail
if [[ ${HCB_PXE_ISOLATED_TEST:-0} != 1 ]]; then
    echo "Skipped isolated PXE tests"
    exit 0
fi
mode=${1:-micro}
case $mode in
    low-memory|micro|clone|full) ;;
    *) echo "Expected low-memory, micro, clone or full" >&2; exit 2 ;;
esac
root=$(cd "$(dirname "$0")/../../.." && pwd -P)
cd "$root"
image=${HCB_TEST_TOOLS:-hcb-rc8-local-tools:1}
arch=$(docker image inspect --format '{{.Architecture}}' "$image")
case "$arch" in amd64|arm64) ;; *) echo "Expected an amd64 or arm64 tools image"; exit 2 ;; esac
memory=3840m
acceleration=()
uefi=0
if [[ $mode == clone || ( $mode == full && ${HCB_TEST_UEFI:-0} == 1 ) ]]; then
    uefi=1
    acceleration+=(--env HCB_TEST_UEFI=1)
fi
if [[ $mode == full ]]; then
    available=$(docker info --format '{{.MemTotal}}')
    if [[ ! $available =~ ^[0-9]+$ ]] || (( available < 20 * 1024 * 1024 * 1024 )); then
        echo "Full installation needs a dedicated Docker engine with at least 20 GiB RAM" >&2
        exit 2
    fi
    memory=16g
    if [[ ${HCB_TEST_KVM:-0} == 1 ]]; then
        [[ $arch == amd64 && $(uname -s) == Linux && -c /dev/kvm ]] || {
            echo "KVM requires a Linux x86-64 host with /dev/kvm" >&2
            exit 2
        }
        acceleration+=(--device /dev/kvm:/dev/kvm:rw --env HCB_TEST_KVM=1)
    fi
fi
ensure_test_file() {
    if [[ $1 != /* || ! -f $1 || -L $1 || $1 == *,* ]]; then
        echo "Test inputs must be absolute paths to ordinary files" >&2
        exit 2
    fi
}
ensure_test_file "${HCB_TEST_ISO:?Set HCB_TEST_ISO to the local ICPC Ubuntu ISO}"
mounts=(--mount "type=bind,src=$HCB_TEST_ISO,dst=/source.iso,readonly")
if [[ $mode == clone ]]; then
    ensure_test_file "${HCB_TEST_CLONE:?Use the 1 GiB synthetic clone fixture}"
    mounts+=(--mount "type=bind,src=$HCB_TEST_CLONE,dst=/fixture.hcbimg,readonly")
fi
if (( uefi )); then
    ensure_test_file "${HCB_TEST_IPXE:?Set HCB_TEST_IPXE to the actual Ubuntu ipxe.efi file}"
fi
if [[ $mode == full && -n ${HCB_TEST_SCREENSHOT:-} ]]; then
    [[ ! -e $HCB_TEST_SCREENSHOT && ! -L $HCB_TEST_SCREENSHOT ]] || exit 2
fi
if [[ $mode == full && -n ${HCB_TEST_SCREENSHOTS:-} ]]; then
    mkdir -m 700 -- "$HCB_TEST_SCREENSHOTS"
fi
scratch=$(mktemp -d)
container=""
cleanup() {
    if [[ -n $container ]]; then docker rm -f "$container" >/dev/null || :; fi
    rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
export GOMAXPROCS=2
bash scripts/build-deploy.sh "$scratch/release"
cp deploy/boot/testdata/{inside.sh,qemu.py,micro.py} "$scratch/"
if (( uefi )); then cp "$HCB_TEST_IPXE" "$scratch/ipxe.efi"; fi
(
    cd deploy
    export GOOS=linux GOARCH="$arch" CGO_ENABLED=0
    go build -trimpath -buildvcs=false -o "$scratch/prepare" ./cmd/hcb-boot
    go build -trimpath -buildvcs=false -o "$scratch/controller" ./boot/testdata/controller
    if [[ $mode == low-memory ]]; then
        go test -c -o "$scratch/pxe.test" ./internal/pxe
    else
        GOARCH=amd64 go build -trimpath -buildvcs=false -o "$scratch/liveinit" ./boot/testdata/liveinit
    fi
)
# All input mounts are read-only. The guest uses anonymous memory. Firmware
# variables, the private ledger and the virtual disk live on Docker's overlay.
container=$(docker create --pull=never --network none --cpus 2 --pids-limit 128 \
    --memory "$memory" --memory-swap "$memory" --security-opt no-new-privileges \
    ${acceleration[@]+"${acceleration[@]}"} \
    --env HCB_PXE_ISOLATED_TEST=1 --workdir /tmp/pxe-guest \
    --mount "type=bind,src=$scratch,dst=/test,readonly" "${mounts[@]}" \
    --entrypoint /bin/sh "$image" /test/inside.sh "$mode")
if ! docker start --attach "$container"; then
    if [[ $mode == full && -n ${HCB_TEST_SCREENSHOTS:-} ]]; then
        for screen in desktop waiting entry failure; do
            docker cp "$container:/tmp/pxe-guest/$screen.png" "$HCB_TEST_SCREENSHOTS/" 2>/dev/null || :
        done
    fi
    if [[ $mode == full && -n ${HCB_TEST_SCREENSHOT:-} ]]; then
        if docker cp "$container:/tmp/pxe-guest/failure.png" "$scratch/failure.png" 2>/dev/null; then
            cp -n "$scratch/failure.png" "$HCB_TEST_SCREENSHOT"
            echo "Saved the failing guest display for local inspection." >&2
        fi
    fi
    exit 1
fi
if [[ $mode == full && -n ${HCB_TEST_SCREENSHOTS:-} ]]; then
    for screen in desktop waiting entry; do
        docker cp "$container:/tmp/pxe-guest/$screen.png" "$HCB_TEST_SCREENSHOTS/"
    done
fi
if [[ $mode == full && -n ${HCB_TEST_SCREENSHOT:-} ]]; then
    docker cp "$container:/tmp/pxe-guest/desktop.png" "$scratch/desktop.png"
    cp -n "$scratch/desktop.png" "$HCB_TEST_SCREENSHOT"
fi
