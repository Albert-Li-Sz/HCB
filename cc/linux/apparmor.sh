#!/bin/sh
set -eu
profile=/etc/apparmor.d/hcb-cc
# No live kernel policy to load in a chroot or on non-AppArmor hosts.
if [ ! -r /proc/sys/kernel/apparmor_restrict_unprivileged_userns ] ||
   [ ! -d /sys/kernel/security/apparmor ] || [ ! -f "$profile" ]; then
    exit 0
fi
case "$1" in
    configure|abort-remove|abort-deconfigure|abort-upgrade)
        apparmor_parser -r "$profile" ;;
    remove|deconfigure)
        if grep -q '^hcb-cc ' /sys/kernel/security/apparmor/profiles; then
            apparmor_parser -R "$profile"
        fi ;;
esac
