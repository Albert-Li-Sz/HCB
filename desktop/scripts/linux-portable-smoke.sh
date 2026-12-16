#!/usr/bin/env bash
# Run without a system-wide HCB installation. Use a path containing spaces to
# catch unquoted launcher paths and accidental /usr/bin fallbacks.
set -euo pipefail
scripts=$(cd "$(dirname "$0")" && pwd)
stem=$(realpath -s "${1:?pass the package path without its extension}")
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
test ! -e /usr/bin/hcb-desktop
mkdir "$temp/Portable Desktop"
cd "$temp/Portable Desktop"
tar -xzf "$stem.tar.gz"
dir="$PWD/$(basename "$stem")"
test "$(cat "$dir/usr/lib/org.hcb.desktop/hcb-package")" = tar.gz
bash "$scripts/linux-smoke.sh" "$dir/hcb-desktop"
bash "$scripts/linux-wayland-smoke.sh" "$dir/hcb-desktop"
cp "$stem.AppImage" 'HCB Desktop.AppImage'
chmod +x 'HCB Desktop.AppImage'
"./HCB Desktop.AppImage" --appimage-extract > /dev/null
lib="$PWD/squashfs-root/usr/lib/org.hcb.desktop"
test "$(cat "$lib/hcb-package")" = AppImage
cmp "$dir/usr/lib/org.hcb.desktop/hcb-worker" "$lib/hcb-worker"
bash "$scripts/linux-smoke.sh" "$PWD/HCB Desktop.AppImage" "$lib/hcb-worker"
# Match Wayland's client PID to the extracted application, not the runtime.
bash "$scripts/linux-wayland-smoke.sh" "$PWD/squashfs-root/hcb-desktop"
