#!/usr/bin/env bash
# Install from an operator-provided package and digest. Never fetch a latest
# version on a competition workstation. Run per user for macOS and presets.
set -euo pipefail
mode='' file='' sha='' address=''
usage() {
    echo 'Usage: install-lab.sh --check|--install|--rollback PACKAGE TRUSTED_SHA256 [CONTEST_URL]' >&2
    exit 2
}
[[ $# == 3 || $# == 4 ]] || usage
mode=$1 file=$2 sha=$3 address=''
if [[ $# == 4 ]]; then address=$4; fi
case "$mode" in --check|--install|--rollback) ;; *) usage ;; esac
[[ -f "$file" && "$sha" =~ ^[a-f0-9]{64}$ ]] || usage
[[ "$file" = /* ]] || file="$PWD/$file"
if [[ -n "$address" ]]; then
    [[ "$address" =~ ^[Hh][Tt][Tt][Pp][Ss]?://([a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(:[0-9]+)?(/d/[^/?#[:space:]]+)?/contest/[0-9a-fA-F]{24}/?$ ]] || usage
    if [[ "$address" =~ ^[Hh][Tt][Tt][Pp]:// ]]; then
        echo 'Warning: HTTP sends credentials and code in plaintext. Only use it on trusted networks.' >&2
    fi
fi
# Pin the bytes in a private directory on a trusted, sticky parent before
# inspecting package metadata. Ignore TMPDIR inherited from the workstation.
case "$(uname -s):$file" in
    Linux:*.deb|Linux:*.rpm)
        if [[ "$mode" != --check && $EUID != 0 ]]; then
            echo 'Linux system packages require administrator privileges.' >&2
            exit 1
        fi
        previous_mask=$(umask)
        umask 077
        stage=$(mktemp -d /var/tmp/hcb-cc.XXXXXXXXXX)
        candidate="$stage/update.${file##*.}"
        cleanup_package() {
            unlink "$candidate" 2>/dev/null || true
            rmdir "$stage" 2>/dev/null || true
        }
        trap cleanup_package EXIT
        trap 'exit 1' HUP INT TERM
        cat < "$file" > "$candidate"
        umask "$previous_mask"
        file=$candidate ;;
esac
verify_package(){
    if command -v sha256sum >/dev/null; then sha256sum < "$file"
    else shasum -a 256 < "$file"; fi
}
require_digest() {
    [[ "$(verify_package | awk '{print $1}')" == "$sha" ]] || { echo 'SHA-256 mismatch' >&2; exit 1; }
}
require_digest
case "$(uname -s):$file" in
    Linux:*.deb)
        [[ "$(dpkg-deb -f "$file" Package)" == hcb-cc ]]
        [[ "$(dpkg-deb -f "$file" Architecture)" == "$(dpkg --print-architecture)" ]]
        if [[ "$mode" != --check ]]; then
            opts=()
            if [[ "$mode" == --install ]]; then opts+=(--refuse-downgrade); fi
            require_digest
            dpkg -i "${opts[@]}" "$file"
        fi ;;
    Linux:*.rpm)
        [[ "$(rpm -qp --qf '%{NAME}' "$file")" == hcb-cc ]]
        [[ "$(rpm -qp --qf '%{ARCH}' "$file")" == "$(uname -m)" ]]
        require_digest
        if [[ "$mode" == --install ]]; then rpm -U --replacepkgs "$file"
        elif [[ "$mode" == --rollback ]]; then rpm -U --replacepkgs --oldpackage "$file"; fi ;;
    Darwin:*.dmg)
        volume="$(mktemp -d)"
        stage=''
        cleanup_lab() {
            hdiutil detach "$volume" -quiet || true
            rmdir "$volume" 2>/dev/null || true
            if [[ -n "$stage" ]]; then rmdir "$stage" 2>/dev/null || true; fi
        }
        trap cleanup_lab EXIT
        hdiutil attach -nobrowse -readonly -mountpoint "$volume" -quiet "$file"
        source_app="$volume/HCB CC.app"
        codesign --verify --strict --deep "$source_app"
        [[ "$(plutil -extract CFBundleIdentifier raw "$source_app/Contents/Info.plist")" == org.hcb.contest-center ]]
        if [[ "$mode" != --check ]]; then
            target="$HOME/Applications/HCB CC.app"
            mkdir -p "$HOME/Applications"
            stage="$(mktemp -d "$HOME/Applications/.hcb-cc.XXXXXX")"
            ditto "$source_app" "$stage/new.app"
            codesign --verify --strict --deep "$stage/new.app"
            if [[ -e "$target" ]]; then
                [[ ! -L "$target" && "$(plutil -extract CFBundleIdentifier raw "$target/Contents/Info.plist")" == org.hcb.contest-center ]]
                mv "$target" "$stage/previous.app"
            fi
            if ! mv "$stage/new.app" "$target"; then
                if [[ -d "$stage/previous.app" ]]; then mv "$stage/previous.app" "$target"; fi
                exit 1
            fi
            if [[ -d "$stage/previous.app" ]]; then echo "Previous application saved at $stage/previous.app"; fi
        fi ;;
    *) usage ;;
esac
if [[ -n "$address" && "$mode" != --check ]]; then
    dest="$HOME/.config/hcb-cc"
    mkdir -p "$dest"
    tmp="$(mktemp "$dest/.preset.XXXXXX")"
    printf '%s\n' "$address" > "$tmp"
    mv -f "$tmp" "$dest/contest.txt"
fi
echo "HCB CC $mode OK"
