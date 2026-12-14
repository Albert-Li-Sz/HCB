#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]:-}" ]]; then
    root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
else
    root=""
fi
if ! command -v python3 >/dev/null || ! python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))'; then
    echo '请先安装 Python 3.9 或更高版本。' >&2
    exit 1
fi
if [[ -n "$root" && -f "$root/scripts/install-relay.py" ]]; then
    exec python3 "$root/scripts/install-relay.py" "$@"
fi
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/scripts" "$tmp/docs"
for file in scripts/install-relay.py docs/video-relay.compose.yaml; do
    curl -fsSL --retry 3 --proto '=https' --proto-redir '=https' "https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/$file" -o "$tmp/$file"
done
python3 "$tmp/scripts/install-relay.py" "$@"
