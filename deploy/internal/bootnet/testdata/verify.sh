#!/bin/sh
# Run with a local, trusted Ubuntu 24.04 image providing qemu-system-x86,
# ovmf, python3, iproute2, dnsmasq-base and ipxe. The last three packages
# and dependencies may instead be supplied as a directory of trusted .debs.
set -eu
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "Usage: $0 LOCAL_DOCKER_IMAGE [OFFLINE_DEB_DIRECTORY]" >&2
  exit 2
fi
image=$1
arch=$(docker image inspect --format '{{.Architecture}}' "$image")
case "$arch" in
  arm64|amd64) ;;
  *) echo "Unsupported test host architecture $arch" >&2; exit 2 ;;
esac
if [ "$#" -eq 2 ]; then
  packages=$(cd "$2" && pwd)
  set -- --mount "type=bind,src=$packages,dst=/packages,readonly"
else
  set --
fi
lab=$(cd "$(dirname "$0")" && pwd)
bin=$(cd "$(mktemp -d)" && pwd)
trap 'rm -f "$bin/bootnet.test" "$bin/hcb-bootnet" && rmdir "$bin"' EXIT
cd "$lab/../../.."
export CGO_ENABLED=0 GOOS=linux GOARCH="$arch"
go test -c -o "$bin/bootnet.test" ./internal/bootnet
go build -o "$bin/hcb-bootnet" ./cmd/hcb-bootnet

# Neither a host interface nor a host block device is attached. All leases
# and boot files live in the container's temporary filesystem.
docker run --rm --pull=never --network none --cap-add NET_ADMIN \
  --read-only --cpus 1 --memory 512m --pids-limit 64 \
  --tmpfs /tmp:rw,exec,nosuid,nodev,size=96m --tmpfs /var/lib/misc:rw,nosuid,nodev \
  --mount "type=bind,src=$lab,dst=/checks,readonly" \
  --mount "type=bind,src=$bin,dst=/hcb,readonly" "$@" \
  --entrypoint /bin/sh "$image" /checks/inside.sh
