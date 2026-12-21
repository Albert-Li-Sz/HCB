#!/usr/bin/env bash
# Run inside a disposable Linux container. Only test doubles see package metadata and install calls.
set -euo pipefail
lab=$(cd "$(dirname "$0")"/.. && pwd)/install-lab.sh
work=$(mktemp -d)
trap 'rm -r -- "$work"' EXIT
cd "$work"
export PATH="$work:$PATH" ORIGINAL="$work/payload.deb" RESULT="$work/result"
cat >dpkg-deb <<'END'
#!/bin/bash
set -eu
if [[ $3 = Package ]]; then
    [[ "$2" != "$ORIGINAL" && "$(stat -c %u:%a "$(dirname "$2")")" = 0:700 && "$(stat -c %u:%a "$2")" = 0:600 ]] || exit 20
    printf changed > "$ORIGINAL"
    echo "$2" > "$RESULT.path"
    echo hcb-cc
else
    if [[ -n "$CORRUPT" ]]; then printf changed > "$2"; fi
    echo test
fi
END
cat >dpkg <<'END'
#!/bin/bash
set -eu
if [[ $1 = --print-architecture ]]; then echo test; else cat "${!#}" > "$RESULT"; fi
END
cat >rpm <<'END'
#!/bin/bash
set -eu
if [[ $1 = -qp ]]; then
    if [[ $3 = '%{NAME}' ]]; then
        printf changed > "$ORIGINAL"; echo "$4" > "$RESULT.path"; echo hcb-cc
    else
        if [[ -n "$CORRUPT" ]]; then printf changed > "$4"; fi
        uname -m
    fi
else cat "${!#}" > "$RESULT"; fi
END
chmod +x dpkg dpkg-deb rpm
sha=$(printf original | sha256sum | cut -d' ' -f1)
export CORRUPT=''
for ext in deb rpm; do
    export ORIGINAL="$work/payload.$ext"
    for mode in --install --rollback --check; do
        printf original > "$ORIGINAL"
        bash "$lab" "$mode" "$ORIGINAL" "$sha"
        if [[ $mode != --check ]]; then [[ $(cat result) = original ]]; unlink result; else [[ ! -e result ]]; fi
        [[ ! -e "$(cat result.path)" ]]
    done
    printf original > "$ORIGINAL"
    if CORRUPT=1 bash "$lab" --install "$ORIGINAL" "$sha"; then exit 1; fi
    [[ ! -e result && ! -e "$(cat result.path)" ]]
    if bash "$lab" --install "$ORIGINAL" "$sha"; then exit 1; fi
    [[ ! -e result ]]
done
