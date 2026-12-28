"""Stage a Linux Agent package into an offline Ubuntu target. Never edits installation media."""
import argparse
import json
import os
import re
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit


def stage(package: Path, target: Path, user: str):
    target = target.resolve(strict=True)
    if target == Path("/") or not target.is_dir():
        raise ValueError("Use an offline target directory, not the running OS")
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
    if not re.fullmatch(r"[0-9a-f]{24}", config["tid"]):
        raise ValueError("Expected a 24-character contest id")
    if not re.fullmatch(r"[a-z][a-z0-9_-]{0,31}", config["siteId"]):
        raise ValueError("Expected a site id from the contest")
    contest = server + "/contest/" + config["tid"]
    agent = (package / "hcb-agent").read_bytes()
    if agent[:6] != b"\x7fELF\x02\x01" or agent[18:20] != b"\x3e\x00":
        raise ValueError("Expected the Linux x86-64 hcb-agent")
    config = dict(server=server, tid=config["tid"], siteId=config["siteId"], room=True, printCommands=True)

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
    for name in ("hcb-agent", "submit", "print", "hcb-print"):
        link = target / "usr/local/bin" / name
        if link.is_symlink() and os.readlink(link) == "/opt/hcb/hcb-agent":
            continue
        if link.exists() or link.is_symlink():
            raise ValueError(f"Existing command needs review: {link}")
        links[name] = link

    policies_file = "etc/firefox/policies/policies.json"
    file = path(policies_file)
    doc = json.loads(file.read_text(encoding="utf-8")) if file.exists() else {}
    policies = doc.setdefault("policies", {})
    bookmarks = policies.get("Bookmarks", [])
    title = "HCB 比赛入口"
    policies["Bookmarks"] = [b for b in bookmarks if b.get("Title") != title] + [
        dict(Title=title, URL=contest, Placement="toolbar")
    ]
    policies["DisplayBookmarksToolbar"] = "always"
    write("opt/hcb/hcb-agent", agent, 0o755)
    write("opt/hcb/submit-server.json", config)
    write("opt/hcb/start-room", f"""#!/bin/sh
set -eu
[ "$(id -un)" = "{user}" ] || exit 0
browser=$(command -v firefox-esr || command -v firefox)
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
    for link in links.values():
        link.symlink_to("/opt/hcb/hcb-agent")
    print(f"{user} / {config['siteId']} / {contest}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", type=Path, required=True)
    parser.add_argument("--target", type=Path, required=True)
    parser.add_argument("--user", required=True)
    args = parser.parse_args()
    stage(args.package, args.target, args.user)
