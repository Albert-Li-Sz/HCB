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
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/scripts"
for script in manage-addon.mjs backup-addon.mjs; do
    curl -fsSL --retry 3 --proto '=https' --proto-redir '=https' "https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/scripts/$script" -o "$tmp/scripts/$script"
done
case " $* " in
    *" install "*|*" upgrade "*|*" status "*|*" rollback "*|*" uninstall "*|*" --help "*|*" -h "*)
        node "$tmp/scripts/manage-addon.mjs" "$@" ;;
    *) node "$tmp/scripts/manage-addon.mjs" "$@" </dev/tty ;;
esac
