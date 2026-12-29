#!/usr/bin/env bash
set -euo pipefail
umask 077
export PATH="$PATH:$HOME/.nix-profile/bin"
command -v node >/dev/null || { echo '请使用 Hydro 的运行账号，加载 Node.js 22+ 环境。' >&2; exit 1; }
# A local release runs its own manager. A single downloaded script also works via curl | bash.
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]:-}" ]]; then
    root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
    if [[ -f "$root/scripts/manage-addon.mjs" && -f "$root/package.json" ]]; then
        exec node "$root/scripts/manage-addon.mjs" "$@"
    fi
fi

# Select the helper files before fetching any executable code. Never fall back to
# a different ref when a pinned release is missing a file.
ref=main
action=""
version=""
target=""
allow=false
args=()
while (($#)); do
    case "$1" in
        --dir|--service)
            [[ -n "${2:-}" && "$2" != -* ]] || { echo "$1 缺少参数" >&2; exit 1; }
            if [[ "$1" == --dir ]]; then target=$2; fi
            args+=("$1" "$2")
            shift 2
            continue ;;
        --version|--latest)
            [[ -z "$version" ]] || { echo '只能指定一个发行版本' >&2; exit 1; }
            version=$1
            if [[ "$1" == --version ]]; then
                [[ "${2:-}" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$ ]] || { echo '请指定有效的 HCB 发行版本' >&2; exit 1; }
                ref="v${2#v}"
                args+=("$1")
                shift
            fi ;;
        install|upgrade|preflight|status|rollback|uninstall|--help|-h) action=$1 ;;
        --allow-contest-risk) allow=true; shift; continue ;;
    esac
    args+=("$1")
    shift
done
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/scripts"
for script in manage-addon.mjs backup-addon.mjs; do
    curl -fsSL --retry 3 --proto '=https' --proto-redir '=https' -o "$tmp/scripts/$script" \
        "https://raw.githubusercontent.com/Albert-Li-Sz/HCB/$ref/scripts/$script"
done
manager="$tmp/scripts/manage-addon.mjs"

# A historical manager can install into a clean profile, but cannot distinguish
# an explicit install over an existing package from an upgrade.
first_install() {
    node --input-type=module - "$target" <<'NODE'
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const pkg = 'hydro-scoreboard-xcpcio-plus';
const profile = process.env.HYDRO_PROFILE;
const root = profile ? path.resolve(os.homedir(), '.hydro/profiles', profile) : path.join(os.homedir(), '.hydro');
const target = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'addons', pkg);
const registry = path.join(root, 'addon.json');
try {
    if (fs.existsSync(target) && fs.readdirSync(target).length) process.exit(1);
    const entries = fs.existsSync(registry) ? JSON.parse(fs.readFileSync(registry, 'utf8')) : [];
    for (const entry of entries) {
        if (entry === pkg || entry === target) process.exit(1);
        if (!path.isAbsolute(entry)) continue;
        const manifest = path.join(entry, 'package.json');
        if (fs.existsSync(manifest) && JSON.parse(fs.readFileSync(manifest, 'utf8')).name === pkg) process.exit(1);
    }
} catch { process.exit(1); }
NODE
}

# Old releases have no schedule check and cannot parse the acknowledgement.
if [[ "$ref" =~ ^v0\.[0-9]\. ]] && ! grep -q -- '--allow-contest-risk' "$manager"; then
    case "$action" in
        preflight) echo "$ref 的旧版管理程序不支持赛程检查，请使用新版完整包中的 install.sh。" >&2; exit 1 ;;
        install|upgrade|"")
            echo "$ref 的旧版管理程序无法确认比赛状态。" >&2
            if [[ "$allow" != true ]] && { [[ "$action" == upgrade ]] || ! first_install; }; then
                echo '请使用新版完整包中的 install.sh，或在确认维护窗口并获授权后显式加 --allow-contest-risk。' >&2
                exit 1
            fi ;;
    esac
elif [[ "$allow" == true ]]; then
    args+=(--allow-contest-risk)
fi
if [[ -n "$action" ]]; then
    node "$manager" "${args[@]}"
else
    node "$manager" ${args[@]+"${args[@]}"} </dev/tty
fi
