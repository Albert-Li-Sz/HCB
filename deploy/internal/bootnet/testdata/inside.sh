#!/bin/sh
# Invoked only by verify.sh in a throwaway Docker network namespace.
set -eu
test -f /.dockerenv && test ! -d /sys/class/net/eth0 || exit 1
cd /tmp
if [ -d /packages ]; then
  # Extract only into the disposable tmpfs, never install package scripts.
  for file in /packages/*.deb; do dpkg-deb -x "$file" /tmp/tools; done
  export PATH="/tmp/tools/sbin:/tmp/tools/usr/sbin:/tmp/tools/bin:/tmp/tools/usr/bin:$PATH"
  for dir in /tmp/tools/lib/*-linux-gnu /tmp/tools/usr/lib/*-linux-gnu; do
    if [ -d "$dir" ]; then export LD_LIBRARY_PATH="$dir${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"; fi
  done
fi
test -z "$(ip route show)" || exit 1
bios=/usr/lib/ipxe/undionly.kpxe
efi=/usr/lib/ipxe/ipxe.efi
if [ -f "/tmp/tools$bios" ]; then bios=/tmp/tools$bios; fi
if [ -f /tmp/tools/boot/ipxe.efi ]; then efi=/tmp/tools/boot/ipxe.efi; fi
/hcb/bootnet.test -test.count 1
ip link add boot0 type veth peer name pxe0
ip address add 10.20.0.2/21 dev boot0
ip link set boot0 up
ip link set pxe0 up
for mode in isolated proxy; do
  set --
  if [ "$mode" = isolated ]; then
    set -- --pool 10.20.0.100-10.20.3.240 --reserved 10.20.4.1-10.20.7.240
  else
    # Simulate the site's existing DHCP server in the same private lab.
    ip link add dhcp0 type veth peer name lease0
    ip address add 10.20.0.1/21 dev dhcp0
    ip link set dhcp0 up
    ip link set lease0 up
  fi
  /hcb/hcb-bootnet --mode "$mode" --interface boot0 --server 10.20.0.2/21 \
    --deploy http://10.20.0.2:8090 --bios "$bios" --uefi "$efi" --out "/tmp/$mode" "$@"
  (cd "$mode" && sha256sum -c SHA256SUMS && dnsmasq --test --conf-file="$PWD/dnsmasq.conf")
  python3 -B /checks/firmware.py "$mode"
done
