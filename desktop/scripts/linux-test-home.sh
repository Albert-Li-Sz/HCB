#!/usr/bin/env bash
# Source this before starting the private session. The document portal can
# outlive dbus-run-session briefly and still have a FUSE mount under run/doc.
hcb_test_home_cleanup() {
    local portal="$home/run/doc" attempt
    for ((attempt=0; attempt<60; ++attempt)); do
        if mountpoint -q "$portal"; then
            if ((attempt == 10)) && command -v fusermount3 >/dev/null; then
                # Only the document portal in this test's freshly created home.
                fusermount3 -u "$portal" || true
            fi
        elif rm -rf --one-file-system -- "$home" 2>/dev/null; then
            return 0
        fi
        sleep .2
    done
    echo "Could not clean up the private desktop session in $home" >&2
    return 1
}

home=$(mktemp -d)
trap hcb_test_home_cleanup EXIT
export HOME="$home" XDG_CONFIG_HOME="$home/config" XDG_CACHE_HOME="$home/cache"
export XDG_DATA_HOME="$home/data" XDG_STATE_HOME="$home/state" XDG_RUNTIME_DIR="$home/run"
mkdir -m 700 "$XDG_RUNTIME_DIR"
cd "$home" || exit 1
