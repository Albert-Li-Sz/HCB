#!/bin/sh
# Invoked only inside the disposable, network-disabled container.
set -eu
mode=$1
[ "$HCB_PXE_ISOLATED_TEST" = 1 ] && [ "$PWD" = /tmp/pxe-guest ] && [ -f /.dockerenv ] || exit 2
python3 -c 'import sys; sys.path.insert(0, "/test"); from qemu import isolated; isolated()'
if [ "$mode" = full ]; then
    python3 - <<'PY'
from pathlib import Path
import shutil
free = next(int(r.split()[1]) for r in Path("/proc/meminfo").read_text().splitlines()
            if r.startswith("MemAvailable:"))
if free < 16 * 1024 * 1024 or shutil.disk_usage(".").free < 48 * (1 << 30):
    raise SystemExit("Need at least 16 GiB available RAM and 48 GiB free storage")
PY
fi
(cd /test/release && sha256sum -c SHA256SUMS)
source=/source.iso
if [ "$mode" = micro ] || [ "$mode" = clone ]; then
    python3 /test/micro.py
    source="$PWD/probe.iso"
fi
/test/prepare prepare --iso "$source" --dir "$PWD/boot" \
    --boot /test/release/bin/hcb-boot --provision /test/release/bin/hcb-provision \
    --agent /test/release/bin/hcb-agent --installer /test/release/scripts/install-contest-agent.py
if [ "$mode" = low-memory ]; then
    export HCB_QEMU_BOOTDIR="$PWD/boot"
    exec /test/pxe.test -test.run TestQEMUNetworkBoot -test.v -test.timeout 5m
fi
image=$source
if [ "$mode" = clone ]; then image=/fixture.hcbimg; fi
/test/controller "$PWD/controller" "$PWD/boot" "$image" >controller.log 2>&1 &
controller=$!
trap 'kill "$controller" 2>/dev/null || :' EXIT
if ! python3 -u /test/qemu.py "$mode"; then
    # The test controller never logs the admin or boot bearer.
    tail -n 10 controller.log
    grep -E '^HCB (Deploy|PROBE)|^HCB_PROBE_' installer.log 2>/dev/null | tail -n 15 || :
    exit 1
fi
