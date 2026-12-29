"""Stage a Linux Agent package into an offline Ubuntu target. Never edits installation media."""
import argparse
import hashlib
import json
import os
import re
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit


# Only replace the exact tools on the ICPC 2026 20261019 image.
STOCK = {
    "submit": "9dddeea4a7647d17ac1eedb7b7c0459869da0c36f14fd6a1327f8273212c3b6a",
    "printfile": "de0c05e79e982d10ab5ef33b37e7390566cb0064edafdaae8ef8e6dc3863866c",
}


def inspect_package(package: Path, user: str):
    if not re.fullmatch(r"[a-z_][a-z0-9_-]{0,30}", user) or user == "root":
        raise ValueError("Expected an unprivileged contestant account name")
    config = json.loads((package / "submit-server.json").read_text(encoding="utf-8"))
    server = config["server"].rstrip("/")
    url = urlsplit(server)
    if (url.scheme not in ("http", "https") or not url.hostname or url.username is not None
            or url.query or url.fragment or any(c.isspace() or c in "?#\\" for c in server)):
        raise ValueError("Expected an HTTP(S) Hydro domain URL")
    if url.port == 0:
        raise ValueError("Invalid server port")
    if not re.fullmatch(r"[0-9a-f]{24}", config["tid"]) or config["tid"] == "0" * 24:
        raise ValueError("Expected a 24-character contest id")
    if not re.fullmatch(r"[a-z][a-z0-9_-]{0,31}", config["siteId"]):
        raise ValueError("Expected a site id from the contest")
    contest = server + "/contest/" + config["tid"]
    agent = (package / "hcb-agent").read_bytes()
    if agent[:6] != b"\x7fELF\x02\x01" or agent[18:20] != b"\x3e\x00":
        raise ValueError("Expected the Linux x86-64 hcb-agent")
    config = dict(server=server, tid=config["tid"], siteId=config["siteId"], room=True)

    return config, agent, contest


def stage(package: Path, target: Path, user: str, autologin=False):
    target = target.resolve(strict=True)
    if target == Path("/") or not target.is_dir():
        raise ValueError("Use an offline target directory, not the running OS")
    config, agent, contest = inspect_package(package, user)

    def path(name):
        result = target / name
        if result.resolve() != result:
            raise ValueError(f"Refusing to follow a link in {name}")
        return result

    def write(name, data, mode=0o644):
        dest = path(name)
        dest.parent.mkdir(parents=True, exist_ok=True)
        if not isinstance(data, bytes):
            data = (data if isinstance(data, str) else json.dumps(data, indent=2) + "\n").encode()
        with NamedTemporaryFile(dir=dest.parent, delete=False) as tmp:
            tmp.write(data)
            os.fchmod(tmp.fileno(), mode)
        os.replace(tmp.name, dest)

    # Avoid changing unrelated tools, including any pre-existing /usr/bin/print.
    links = {}
    path("usr/local/bin").mkdir(parents=True, exist_ok=True)
    for name in ("hcb-agent", "submit", "printfile"):
        link = target / "usr/local/bin" / name
        if link.is_symlink() and os.readlink(link) == "/opt/hcb/hcb-agent":
            continue
        if link.is_symlink() or (link.exists() and (
                name not in STOCK or not link.is_file() or hashlib.sha256(link.read_bytes()).hexdigest() != STOCK[name])):
            raise ValueError(f"Existing command needs review: {link}")
        links[name] = link

    policies_file = "etc/firefox/policies/policies.json"
    file = path(policies_file)
    doc = json.loads(file.read_text(encoding="utf-8")) if file.exists() else {}
    policies = doc.setdefault("policies", {})
    bookmarks = policies.get("Bookmarks", [])
    title = "HCB 比赛入口"
    stock = "https://domjudge/"
    policies["Bookmarks"] = [dict(Title=title, URL=contest, Placement="toolbar")] + [
        b for b in bookmarks if b.get("Title") != title and b.get("URL") != stock
    ]
    homepage = policies.get("Homepage", {})
    if homepage.get("URL") == stock:
        homepage["URL"] = contest
    allow = policies.get("Permissions", {}).get("Notifications", {}).get("Allow", [])
    if stock in allow:
        allow.remove(stock)
    if autologin:
        gdm = "etc/gdm3/custom.conf"
        settings = path(gdm).read_text(encoding="utf-8")
        if settings.count("[daemon]") != 1:
            raise ValueError("Expected one GDM daemon section")
        settings = re.sub(r"(?m)^[ \t]*AutomaticLogin(?:Enable)?[ \t]*=.*\n?", "", settings)
        write(gdm, settings.replace("[daemon]", f"[daemon]\nAutomaticLoginEnable=true\nAutomaticLogin={user}"))
    policies["DisplayBookmarksToolbar"] = "always"
    write("opt/hcb/hcb-agent", agent, 0o755)
    write("opt/hcb/submit-server.json", config)
    write("opt/hcb/start-room", f"""#!/bin/sh
set -eu
[ "$(id -un)" = "{user}" ] || exit 0
browser=$(command -v firefox-esr || command -v firefox)
# GNOME can leave the first fullscreen Firefox window in the Activities
# overview after automatic login. Dismiss that startup view once, without
# changing shell preferences or delaying Agent registration.
case ":${{XDG_CURRENT_DESKTOP:-}}:" in
    *:GNOME:*)
        if [ -x /usr/bin/gdbus ] && [ -n "${{DBUS_SESSION_BUS_ADDRESS:-}}" ]; then
            (
                sleep 3
                /usr/bin/gdbus call --session --timeout 3 --dest org.gnome.Shell \\
                    --object-path /org/gnome/Shell --method org.freedesktop.DBus.Properties.Set \\
                    org.gnome.Shell OverviewActive '<false>'
            ) >/dev/null 2>&1 &
        fi
        ;;
esac
exec /opt/hcb/hcb-agent room --browser "$browser"
""", 0o755)
    write("etc/xdg/autostart/hcb-agent.desktop", """[Desktop Entry]
Type=Application
Name=HCB Agent
Exec=/opt/hcb/start-room
Terminal=false
X-GNOME-Autostart-enabled=true
""")
    write(policies_file, doc)
    for name in ("print", "hcb-print"):
        legacy = target / "usr/local/bin" / name
        if legacy.is_symlink() and os.readlink(legacy) == "/opt/hcb/hcb-agent":
            legacy.unlink()
    for link in links.values():
        if link.exists():
            # Checked above. Retain an offline copy for the venue operator.
            write("opt/hcb/original/" + link.name, link.read_bytes())
            link.unlink()
        link.symlink_to("/opt/hcb/hcb-agent")
    print(f"{user} / {config['siteId']} / {contest}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", type=Path, required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--target", type=Path)
    mode.add_argument("--check", action="store_true", help="Validate media before starting disk setup")
    parser.add_argument("--autologin", action="store_true")
    parser.add_argument("--user", required=True)
    args = parser.parse_args()
    if args.check:
        inspect_package(args.package, args.user)
    else:
        stage(args.package, args.target, args.user, args.autologin)
