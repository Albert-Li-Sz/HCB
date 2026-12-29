#!/bin/bash
# Place beside bin/hcb-deploy in an unpacked local demonstration.
# No real machines, image files, DHCP service, or persistent controller.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
work=$(mktemp -d)
pid=''
# Invoked by the EXIT trap, including after a signal or a startup failure.
# shellcheck disable=SC2329
cleanup_demo() {
    if [[ -n $pid ]]; then
        kill -TERM "$pid" 2>/dev/null || true
        wait "$pid" 2>/dev/null || true
    fi
    rm -f "$work/key"
    rmdir "$work"
}
trap 'cleanup_demo' EXIT
trap 'exit 130' INT TERM HUP
echo 'HCB Deploy · 800 台模拟设备'
echo '关闭终端或按 Ctrl+C 即可结束本次演练。'
./bin/hcb-deploy demo --listen 127.0.0.1:8090 --count 800 --key-file "$work/key" &
pid=$!
for ((n = 0; n < 150; n++)); do
    if ! kill -0 "$pid" 2>/dev/null; then
        echo '演练服务没有启动。请确认 8090 端口可用。' >&2
        exit 1
    fi
    if [[ -s $work/key ]]; then
        key=$(<"$work/key")
        if [[ ${#key} == 64 ]]; then
            rm -f "$work/key"
            printf '\n将下面这行临时口令粘贴到 http://127.0.0.1:8090 登录。\n%s\n\n' "$key"
            unset key
            if [[ ${HCB_NO_BROWSER:-0} != 1 && -x /usr/bin/open ]]; then
                /usr/bin/open -g http://127.0.0.1:8090/ || true
            fi
            wait "$pid"
            pid=''
            exit 0
        fi
    fi
    sleep 0.1
done
echo '启动超时，请关闭此窗口后重试。' >&2
exit 1
