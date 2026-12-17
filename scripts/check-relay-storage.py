"""Live loopback protocol checks. No external buckets, shares or user config."""
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import tempfile
import time


def port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def run(kind):
    with tempfile.TemporaryDirectory(prefix="hcb-remote-") as temp:
        root = Path(temp)
        (root / "bucket").mkdir()
        tool = shutil.which(os.environ.get("HCB_RELAY_RCLONE", "rclone"))
        assert tool
        secret = secrets.token_hex(12)
        address = port()
        host = f"127.0.0.1:{address}"
        config = root / "rclone.conf"
        env = dict(os.environ, RCLONE_CONFIG=str(config), HCB_RELAY_RCLONE=tool, HCB_TEST_REMOTE="trial:bucket/archive")
        obscured = subprocess.check_output([tool, "obscure", secret], env=env, text=True).strip()
        if kind == "s3":
            service = [tool, "serve", "s3", str(root / "bucket"), "--addr", host, "--auth-key", "tester," + secret]
            settings = f"provider = Other\nendpoint = http://{host}\naccess_key_id = tester\nsecret_access_key = {secret}\nforce_path_style = true\n"
        else:
            settings = f"host = 127.0.0.1\nport = {address}\nuser = tester\npass = {obscured}\n"
            if kind == "ftp":
                service = [tool, "serve", "ftp", str(root / "bucket"), "--addr", host, "--user", "tester", "--pass", secret]
            else:
                container = "hcb-smb-" + secrets.token_hex(6)
                image = env.get("HCB_TEST_IMAGE_MIRROR", "") + "dperson/samba@sha256:66088b78a19810dd1457a8f39340e95e663c728083efa5fe7dc0d40b2478e869"
                service = ["docker", "run", "--rm", "--name", container, "-p", host + ":445", image,
                           "-u", "tester;" + secret, "-s", "bucket;/store;yes;no;no;tester", "-p", "-r"]
        config.write_text(f"[trial]\ntype = {kind}\n{settings}")
        config.chmod(0o600)
        print("Testing", kind, flush=True)
        with subprocess.Popen(service, env=env, cwd=temp, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as proc:
            try:
                for _ in range(600):
                    if proc.poll() is not None:
                        raise RuntimeError("test server exited")
                    try:
                        with socket.create_connection(("127.0.0.1", address), timeout=1):
                            break
                    except OSError:
                        time.sleep(0.1)
                if kind == "smb":
                    for _ in range(40):
                        check = subprocess.run([tool, "lsf", "trial:bucket", "--retries", "1", "--timeout", "3s"],
                                               env=env, stderr=subprocess.DEVNULL, timeout=12)
                        if check.returncode == 0:
                            break
                        time.sleep(0.25)
                env.pop("HCB_TEST_MANAGED", None)
                def verify():
                    subprocess.run(["go", "test", "-count=1", "-v", "-run", "^TestRemote$"], env=env, check=True,
                                   cwd=Path(__file__).resolve().parents[1] / "video-relay", timeout=120)

                verify()
                # The S3 fixture is HTTP-only. The management form deliberately requires HTTPS.
                if kind in ("ftp", "smb"):
                    print("Testing managed", kind, flush=True)
                    subprocess.run([tool, "mkdir", env["HCB_TEST_REMOTE"]], env=env, check=True, timeout=20)
                    env["HCB_TEST_MANAGED"] = json.dumps({"kind": kind, "host": "127.0.0.1", "port": address,
                                                         "root": "bucket/archive", "user": "tester", "password": secret})
                    verify()
                if kind == "smb":
                    files = subprocess.check_output(["docker", "exec", container, "find", "/store", "-type", "f"])
                    assert not files.strip(), "SMB retained a recording"
                else:
                    assert not any(x.is_file() for x in (root / "bucket").rglob("*")), "remote retained a recording"
            finally:
                if kind == "smb":
                    subprocess.run(["docker", "stop", "--time", "2", container], stdout=subprocess.DEVNULL, check=False)
                proc.terminate()
                try:
                    proc.wait(4)
                except subprocess.TimeoutExpired:
                    proc.kill()


if __name__ == "__main__":
    for protocol in os.getenv("HCB_TEST_PROTOCOLS", "s3 ftp smb").split():
        run(protocol)
