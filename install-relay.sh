#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]:-}" ]]; then
    root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
    if [[ ! -f "$root/scripts/install-relay.py" ]]; then root=""; fi
else
    root=""
fi
if ! command -v python3 >/dev/null || ! python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))'; then
    echo '请先安装 Python 3.9 或更高版本。' >&2
    exit 1
fi

# --version selects the installer for mirrors and digest-only images too.
# Translate it to --image so the same command works with historical installers.
ref=main
image=""
token=false
dir=/opt/hcb-relay
args=()
while (($#)); do
    case "$1" in
        --image|--version|--dir|--image=*|--version=*|--dir=*)
            opt=${1%%=*}
            if [[ "$1" == *=* ]]; then value=${1#*=}; else shift; value=${1:-}; fi
            [[ -n "$value" && "$value" != -* ]] || { echo "$opt 缺少参数" >&2; exit 1; }
            case "$opt" in
                --version)
                    [[ "$ref" == main && "$value" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$ ]] || { echo '请指定一个有效的 HCB 发行版本' >&2; exit 1; }
                    ref="v${value#v}" ;;
                --image)
                    [[ -z "$image" ]] || { echo '只能指定一个 Relay 镜像' >&2; exit 1; }
                    image=$value
                    args+=("$opt" "$value") ;;
                --dir) dir=$value; args+=("$opt" "$value") ;;
            esac ;;
        --token) token=true; args+=("$1") ;;
        *) args+=("$1") ;;
    esac
    shift
done
if [[ -z "$image" && "$ref" != main ]]; then
    image="ghcr.io/albert-li-sz/hcb-relay:$ref"
    args+=(--image "$image")
fi

# Reconfiguration without --image keeps the previously installed image.
# Read only that field. Never source the deployment's .env.
if [[ -z "$image" && -z "$root" && -f "$dir/.hcb-relay" && -f "$dir/.env" ]]; then
    while IFS= read -r line || [[ -n "$line" ]]; do
        if [[ "$line" == HCB_RELAY_IMAGE=* ]]; then image=${line#*=}; fi
    done < "$dir/.env"
fi
if [[ "$image" =~ :v?([0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?)(-(amd64|arm64))?(@sha256:[0-9a-f]{64})?$ ]]; then
    tag="v${BASH_REMATCH[1]}"
    [[ "$ref" == main || "$ref" == "$tag" ]] || { echo 'Relay 镜像与指定版本不一致' >&2; exit 1; }
    ref=$tag
fi
if [[ -n "$root" ]]; then
    exec python3 "$root/scripts/install-relay.py" ${args[@]+"${args[@]}"}
fi
if [[ "$ref" == main && "$image" == *@sha256:* && "$token" != true ]]; then
    echo '仅含摘要的镜像请同时指定 --version 以固定 Relay 安装程序。' >&2
    exit 1
fi
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/scripts" "$tmp/docs"
for file in scripts/install-relay.py docs/video-relay.compose.yaml; do
    curl -fsSL --retry 3 --proto '=https' --proto-redir '=https' -o "$tmp/$file" \
        "https://raw.githubusercontent.com/Albert-Li-Sz/HCB/$ref/$file"
done
python3 "$tmp/scripts/install-relay.py" ${args[@]+"${args[@]}"}
