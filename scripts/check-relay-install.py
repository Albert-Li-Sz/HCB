"""Isolated Compose smoke test. Requires a free TCP 8189 and UDP 8190."""
import argparse
import importlib.util
import json
import os
import secrets
import ssl
import subprocess
import sys
import tempfile
import threading
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("installer", ROOT / "scripts/install-relay.py")
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class Gateway(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()

    def relay(self):
        connection = HTTPConnection("127.0.0.1", 8189, timeout=5)
        body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        connection.request(self.command, self.path.removeprefix("/relay"), body,
                           {"Authorization": self.headers.get("Authorization", "")})
        result = connection.getresponse()
        self.send_response(result.status)
        self.end_headers()
        self.wfile.write(result.read())
        connection.close()

    do_OPTIONS = relay
    do_POST = relay


def guard_checks(tmp):
    with patch.object(installer.shutil, "which", return_value=None):
        try:
            installer.prerequisites()
            raise AssertionError("missing Docker accepted")
        except ValueError as error:
            assert "Docker" in str(error)
    server = "oj.example.org"
    config = tmp / "Caddyfile"
    before = server + " {\n\treverse_proxy localhost:8888\n}\n"
    config.write_text(before)
    (tmp / "addon.json").write_text("[]")
    options = argparse.Namespace(dir=tmp / "guard", token=False, mode="same", profile=str(tmp), yes=False,
                                 hydro="https://" + server, https="auto", image="test", ip="192.0.2.20",
                                 caddyfile=str(config))
    with patch.object(installer, "prerequisites"), patch.object(installer.shutil, "which", return_value="/mock"), \
            patch.object(installer, "run"), patch.object(installer.subprocess, "run"), \
            patch.object(installer, "urlopen"), patch.object(installer.sys.stdin, "isatty", return_value=True):
        with patch("builtins.input", return_value="n"):
            installer.install(options)
            assert config.read_text() == before and not options.dir.exists()
        options.yes = True
        with patch.object(installer, "verify", side_effect=ValueError("proxy failed")):
            try:
                installer.install(options)
                raise AssertionError("HTTPS failure accepted")
            except ValueError as error:
                assert str(error) == "proxy failed"
        assert config.read_text() == before and not (tmp / "hcb-relay.json").exists()
        assert next(options.dir.glob("Caddyfile.*.bak")).read_text() == before
    assert "/v1/pair" not in installer.proxy_rules(False, "relay:8189", "media")
    assert "/v1/upload" not in installer.proxy_rules(False, "relay:8189", "control")


def smoke(tmp):
    env = {**os.environ, "COMPOSE_PROJECT_NAME": "hcbtest" + secrets.token_hex(5)}
    image = env.get("HCB_TEST_IMAGE", "hcb-relay:ci")
    domain = "oj.example.org"
    site = "https://" + domain
    source = domain + " {\n\treverse_proxy localhost:8888\n}\n"
    rules = installer.proxy_rules(True, "127.0.0.1:8189")
    patch = installer.caddy_patch(source, domain, rules)
    assert patch == installer.caddy_patch(patch, domain, rules)
    assert not installer.caddy_patch(source + source, domain, rules)
    assert "/v1/pair" not in patch
    assert "/relay-status.js /healthz" in patch and "handle_path /relay/*" in patch
    assert "/healthz" not in installer.proxy_rules(False, "relay:8189", "control")
    other = installer.caddy_patch("", "media.example.org", installer.proxy_rules(False, "relay:8189"))
    caddy = env.get("HCB_TEST_IMAGE_MIRROR", "") + "library/caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0"
    subprocess.run(["docker", "run", "--rm", "-i", caddy, "caddy", "validate",
                    "--adapter", "caddyfile", "--config", "-"], input=patch + other, text=True, check=True)
    key, cert = tmp / "key", tmp / "cert"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-keyout", str(key), "-out", str(cert), "-subj", "/CN=localhost",
                    "-addext", "subjectAltName=DNS:localhost"], check=True, stderr=subprocess.DEVNULL)
    env["SSL_CERT_FILE"] = str(cert)
    server = ThreadingHTTPServer(("127.0.0.1", 0), Gateway)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = "https://localhost:" + str(server.server_port)
    directory = tmp / "node"
    (tmp / "addon.json").write_text("[]")
    cmd = ["bash", str(ROOT / "install-relay.sh"), "--dir", str(directory)]
    options = ["--image", image, "--yes", "--ip", "127.0.0.1", "--https", "external"]
    compose = ["docker", "compose", "--project-directory", str(directory), "-f", str(directory / "compose.yaml")]
    try:
        subprocess.run(cmd + options + ["--hydro", site, "--mode", "separate", "--url", url], env=env, check=True)
        token = subprocess.check_output(cmd + ["--token"], text=True, env=env).strip()
        assert token.startswith("hcb1.") and not (tmp / "hcb-relay.json").exists()
        request = Request(url + "/v1/pair", data=json.dumps({"origin": site, "token": token}).encode())
        client = ssl.create_default_context(cafile=str(cert))
        with urlopen(request, context=client, timeout=10) as response:
            secret = json.load(response)["key"]
        assert len(secret) >= 32
        try:
            urlopen(request, context=client, timeout=10)
            raise AssertionError("pair token reused")
        except HTTPError as exc:
            assert exc.code == 403
        same = cmd + options + ["--hydro", url, "--mode", "same", "--profile", str(tmp)]
        subprocess.run(same, env=env, check=True)
        connection = tmp / "hcb-relay.json"
        assert not connection.exists()
        pairing = directory / "pairing.token"
        assert pairing.read_text().startswith("hcb1.")
        assert pairing.stat().st_mode & 0o777 == 0o600
        assert "HCB_RELAY_KEY=" + secret in (directory / ".env").read_text()
        assert (directory / ".env").stat().st_mode & 0o777 == 0o600
        print("Caddy, Compose, TLS, single-use pairing, same-host token and key persistence passed.")
    finally:
        server.shutdown()
        server.server_close()
        if (directory / "compose.yaml").exists():
            subprocess.run(compose + ["down", "-v"], env=env, check=True)


if __name__ == "__main__":
    if sys.version_info < (3, 9):
        sys.exit("Install Python 3.9+")
    with tempfile.TemporaryDirectory(prefix="hcb-compose-") as temp:
        guard_checks(Path(temp))
        smoke(Path(temp))
