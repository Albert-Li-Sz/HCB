"""Run against a temporary offline root. No mount, root access or Ubuntu ISO needed."""
import hashlib
import json
import runpy
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

installer = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/install-contest-agent.py"))
stage = installer["stage"]


class ContestImageTest(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.pkg = Path(workspace.name)
        self.root = self.pkg / "target"
        self.commands = self.root / "usr/local/bin"
        self.commands.mkdir(parents=True)
        (self.pkg / "hcb-agent").write_bytes(bytes.fromhex("7f454c460201") + bytes(12) + b"\x3e\0")
        self.config = dict(server="http://10.0.0.8/d/school/", tid="1" * 24, siteId="hall-a", secret="ignore")
        self.save()

    def save(self, **changes):
        (self.pkg / "submit-server.json").write_text(json.dumps({**self.config, **changes}))

    def test_offline_install_and_repeat(self):
        gdm = self.root / "etc/gdm3/custom.conf"
        gdm.parent.mkdir(parents=True)
        gdm.write_text("[daemon]\nAutomaticLogin=old\n[security]\n")
        policies = self.root / "etc/firefox/policies/policies.json"
        policies.parent.mkdir(parents=True)
        old, other = "https://domjudge/", {"Title": "Documentation", "URL": "https://devdocs.io/"}
        policies.write_text(json.dumps({"policies": {"Bookmarks": [{"URL": old}, other],
                                                   "Homepage": {"URL": old, "Locked": True}}}))
        (self.commands / "submit").write_bytes(b"old")
        with patch.dict(installer["STOCK"], submit=hashlib.sha256(b"old").hexdigest()):
            stage(self.pkg, self.root, "contestant", True)
            stage(self.pkg, self.root, "contestant", True)
        self.assertEqual({p.name for p in self.commands.iterdir()}, {"submit", "printfile", "hcb-agent"})
        for name in ("submit", "printfile", "hcb-agent"):
            self.assertEqual(str((self.commands / name).readlink()), "/opt/hcb/hcb-agent")
        self.assertEqual((self.root / "opt/hcb/original/submit").read_bytes(), b"old")
        self.assertNotIn("secret", json.loads((self.root / "opt/hcb/submit-server.json").read_text()))
        policy = json.loads(policies.read_text())["policies"]
        url = "http://10.0.0.8/d/school/contest/" + self.config["tid"]
        self.assertEqual(policy["Homepage"], {"URL": url, "Locked": True})
        self.assertEqual(policy["Bookmarks"], [{"Title": "HCB 比赛入口", "Placement": "toolbar", "URL": url}, other])
        self.assertEqual(gdm.read_text(), "[daemon]\nAutomaticLoginEnable=true\nAutomaticLogin=contestant\n[security]\n")
        launcher = self.root / "opt/hcb/start-room"
        subprocess.run(["/bin/sh", "-n", str(launcher)], check=True)
        script = launcher.read_text()
        self.assertEqual(script.count("org.gnome.Shell OverviewActive '<false>'"), 1)
        self.assertLess(script.index('id -un'), script.index('XDG_CURRENT_DESKTOP'))
        self.assertLess(script.index('DBUS_SESSION_BUS_ADDRESS'), script.index('OverviewActive'))
        self.assertTrue(script.rstrip().endswith('exec /opt/hcb/hcb-agent room --browser "$browser"'))

    def test_cleanup_only_agent_links(self):
        for name in ("print", "hcb-print"):
            (self.commands / name).symlink_to("/opt/hcb/hcb-agent")
        stage(self.pkg, self.root, "contestant")
        for name in ("print", "hcb-print"):
            self.assertFalse((self.commands / name).is_symlink())
        (self.commands / "print").write_bytes(b"local")
        (self.commands / "hcb-print").symlink_to("/usr/bin/other")
        stage(self.pkg, self.root, "contestant")
        self.assertEqual((self.commands / "print").read_bytes(), b"local")
        self.assertEqual(str((self.commands / "hcb-print").readlink()), "/usr/bin/other")

    def test_stop_before_writes(self):
        for bad in [dict(tid="0" * 24), dict(server="https://user@hcb"), dict(siteId="../")]:
            self.save(**bad)
            with self.assertRaises(ValueError):
                installer["inspect_package"](self.pkg, "contestant")
        self.save()
        with self.assertRaises(ValueError):
            stage(self.pkg, Path("/"), "contestant")
        for link in [False, True]:
            unknown = self.commands / "submit"
            if link:
                unknown.symlink_to(self.pkg / "missing")
            else:
                unknown.write_bytes(b"local tool")
            with self.assertRaises(ValueError):
                stage(self.pkg, self.root, "contestant")
            self.assertFalse((self.root / "opt").exists())
            unknown.unlink()


if __name__ == "__main__":
    unittest.main()
