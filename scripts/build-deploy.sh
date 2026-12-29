#!/usr/bin/env bash
# Build the offline controller and matching Linux x86-64 boot tools together.
# No installer, PXE, DHCP or system commands are run by this script.
set -euo pipefail

if [[ $# != 1 || $1 == "-h" || $1 == "--help" ]]; then
  printf 'Usage: %s NEW_OR_EMPTY_DIRECTORY\n' "$0"
  exit 0
fi
root="$(cd "$(dirname "$0")/.." && pwd)"
umask 022
mkdir -p -- "$1"
output="$(cd "$1" && pwd -P)"
if [[ -n "$(find "$output" -mindepth 1 -maxdepth 1 -print -quit)" ]]; then
  echo "Please specify an empty output directory. Existing files will not be overwritten." >&2
  exit 1
fi
mkdir "$output/bin" "$output/scripts"
export GOOS=linux GOARCH=amd64 CGO_ENABLED=0 GOWORK=off
cd "$root/deploy"
for name in hcb-deploy hcb-boot hcb-bootnet hcb-provision hcb-image; do
  go build -trimpath -buildvcs=false -mod=readonly -ldflags="-s -w" -o "$output/bin/$name" "./cmd/$name"
done
cd "$root/submit-client"
version=$(python3 -c 'import json; print(json.load(open("../package.json", encoding="utf-8"))["version"])')
go build -trimpath -buildvcs=false -mod=readonly -ldflags="-s -w -X main.version=$version" -o "$output/bin/hcb-agent" .
cp "$root/scripts/install-contest-agent.py" "$output/scripts/"
cp "$root/LICENSE" "$output/"
cd "$output"
python3 - <<'PY'
from hashlib import sha256
from pathlib import Path
import os
paths = [Path('LICENSE'), Path('scripts/install-contest-agent.py'), *sorted(Path('bin').iterdir())]
with open('SHA256SUMS', 'x', encoding='ascii') as manifest:
    for p in paths:
        data = p.read_bytes()
        if p.parent.name == 'bin' and not (data[:6] == b'\x7fELF\x02\x01' and data[18:20] == b'\x3e\x00' and os.access(p, os.X_OK)):
            raise SystemExit(f'Expected a Linux x86-64 executable: {p}')
        print(sha256(data).hexdigest(), str(p), sep='  ', file=manifest)
PY
echo "Linux amd64 tools ready in $output/bin. Verify with sha256sum -c SHA256SUMS."
