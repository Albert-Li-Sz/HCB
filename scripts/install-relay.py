"""HCB Relay installer. No daemon setup, firewall edits or remote shell access."""
import argparse
import difflib
import ipaddress
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

COMPOSE = Path(__file__).resolve().parents[1] / "docs/video-relay.compose.yaml"
DEFAULT_IMAGE = "ghcr.io/albert-li-sz/hcb-relay:latest"


def run(*args, capture=False):
    return subprocess.run(args, text=True, check=True, stdout=subprocess.PIPE if capture else None).stdout


def prerequisites():
    if not shutil.which("docker"):
        raise ValueError("缺少 Docker。请先按 https://docs.docker.com/engine/install/ 安装 Docker Engine。")
    try:
        run("docker", "compose", "version", capture=True)
    except subprocess.CalledProcessError:
        raise ValueError("缺少 Compose。请安装 docker-compose-plugin 后重试。") from None
    try:
        run("docker", "info", "--format", "{{.ServerVersion}}", capture=True)
    except subprocess.CalledProcessError:
        raise ValueError("Docker 服务不可用，请检查服务状态和当前账号权限。") from None


def atomic(file, data, owner=None, mode=0o600):
    with tempfile.NamedTemporaryFile(dir=file.parent, delete=False) as stream:
        try:
            stream.write(data.encode())
            stream.flush()
            os.fsync(stream.fileno())
            if owner and os.geteuid() == 0:
                os.fchown(stream.fileno(), owner.st_uid, owner.st_gid)
            os.fchmod(stream.fileno(), mode)
            os.replace(stream.name, file)
        finally:
            Path(stream.name).unlink(missing_ok=True)


def origin(text):
    text = text.rstrip("/")
    if not re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?", text):
        raise ValueError("请输入 HTTPS 站点地址，例如 https://oj.example.org")
    if urlsplit(text).port == 0:
        raise ValueError("HTTPS 端口无效")
    parts = urlsplit(text)
    return "https://" + parts.hostname.lower() + (":" + str(parts.port) if parts.port and parts.port != 443 else "")


def proxy_rules(same, upstream, scope="both"):
    media = "/ /relay-status.js /healthz /v1/upload /v1/media"
    control = "/v1/pair /v1/status /v1/control /v1/seal /v1/delete /v1/probe"
    routes = media if same or scope == "media" else control if scope == "control" else media + " " + control
    block = ("@hcbRelay path " + routes + "\nhandle @hcbRelay {\n\treverse_proxy " + upstream + "\n}")
    if same:
        block += "\nhandle {\n\trespond 404\n}"
        block = "handle_path /relay/* {\n\t" + block.replace("\n", "\n\t") + "\n}"
    return block


def caddy_patch(original, site, rules):
    # Support one unambiguous site with a conventional, single-line header.
    # Avoid rewriting unrelated site blocks, catch-all hosts or imported snippets.
    marker = "# HCB Relay begin"
    end = "# HCB Relay end"
    block = "\t" + marker + "\n\t" + rules.replace("\n", "\n\t") + "\n\t" + end + "\n"
    if not original.strip():
        return site + " {\n" + block + "}\n"
    pattern = r"(?m)^(?:https://)?" + re.escape(site) + r"[ \t]*\{[ \t]*\n"
    matches = list(re.finditer(pattern, original))
    if len(matches) != 1:
        return None
    pos = matches[0].end()
    tail = original[pos:]
    if marker in original:
        if original.count(marker) != 1 or not tail.startswith("\t" + marker) or "\t" + end + "\n" not in tail:
            return None
        tail = tail.split("\t" + end + "\n", 1)[1]
    if "/relay/" in tail.split("\n}", 1)[0] or "@hcbRelay" in tail.split("\n}", 1)[0]:
        return None
    return original[:pos] + block + tail


def verify(endpoint, same):
    last = ""
    for _ in range(12):
        try:
            for path in ("/v1/upload", "/v1/media"):
                with urlopen(Request(endpoint + path, method="OPTIONS"), timeout=4) as response:
                    if response.status != 204 or response.geturl() != endpoint + path:
                        raise ValueError("上传或回放接口返回异常")
            if same:
                with urlopen(endpoint.removesuffix("/relay") + "/", timeout=4) as response:
                    if response.status >= 400:
                        raise ValueError("Hydro 首页不可用")
            return
        except (OSError, ValueError) as exc:
            last = str(exc)
            time.sleep(2)
    raise ValueError("HTTPS 验证失败，请检查解析、证书和代理规则。" + last)


def install(args):
    prerequisites()
    root = Path(args.dir).resolve()
    if re.search(r"[\r\n$#'\"]", str(root)):
        raise ValueError("安装路径中包含不支持的字符")
    env_file = root / ".env"
    compose = ["docker", "compose", "--project-directory", str(root), "--env-file", str(env_file),
               "-f", str(root / "compose.yaml")]
    create_token = [*compose, "exec", "-T", "relay", "/usr/local/bin/hydro-video-relay", "token"]
    if args.token:
        if not env_file.is_file() or not (root / ".hcb-relay").is_file():
            raise ValueError("找不到安装目录，请指定 --dir")
        if "HCB_MODE=separate" not in env_file.read_text().splitlines():
            raise ValueError("同机安装自动接入 Hydro，无需 Token")
        run(*create_token)
        return
    old = {}
    if env_file.exists():
        if not (root / ".hcb-relay").is_file():
            raise ValueError("已有其他 .env，请指定空目录")
        old = dict(line.split("=", 1) for line in env_file.read_text().splitlines() if "=" in line and not line.startswith("#"))
    elif (root / "compose.yaml").exists() or (root / "Caddyfile").exists():
        raise ValueError("目录已有其他服务配置，请使用独立目录")
    if not args.yes and not sys.stdin.isatty():
        sys.stdin = open("/dev/tty", "r", encoding="utf8")

    def ask(value, label, default=""):
        if value:
            return value
        if args.yes:
            if not default:
                raise ValueError("缺少参数 " + label)
            return default
        result = input(label + (" [" + default + "]" if default else "") + " > ").strip()
        if not result and not default:
            raise ValueError("参数不能为空")
        return result or default

    mode = ask(args.mode, "部署方式 1 同机 / 2 分机 (--mode same|separate)", old.get("HCB_MODE", ""))
    if mode not in ("same", "separate", "1", "2"):
        raise ValueError("请选择同机或分机")
    same = mode in ("same", "1")
    hydro = origin(ask(args.hydro, "Hydro 站点 (--hydro)", old.get("HCB_RELAY_ORIGIN", "")))
    url = hydro + "/relay" if same else origin(ask(args.url, "Relay 站点 (--url)", old.get("HCB_RELAY_URL", "")))
    if not same and url == hydro:
        raise ValueError("分机部署请使用独立域名")
    ip = str(ipaddress.IPv4Address(ask(args.ip, "选手机可达的 IPv4 (--ip)", old.get("HCB_RELAY_PUBLIC_IP", ""))))
    profile = Path(args.profile).expanduser()
    if same and not (profile / "addon.json").is_file():
        raise ValueError("未找到 Hydro 配置，请用 --profile 指定运行账号的 .hydro 目录")
    backend = "http://127.0.0.1:8189" if same else origin(args.management_url or (old.get("HCB_RELAY_INTERNAL_URL") if old.get("HCB_RELAY_URL") == url else None) or url)
    https = ask(args.https, "HTTPS 配置 auto 自动 / external 已配置 / manual 生成片段 (--https)",
                "" if args.yes else "auto")
    if https not in ("auto", "external", "manual"):
        raise ValueError("HTTPS 模式无效")
    caddy = Path(args.caddyfile)
    site = urlsplit(url).netloc
    standalone = not same and not caddy.exists() and not shutil.which("caddy")
    current = caddy.read_text() if caddy.is_file() else ""
    original = current.splitlines(keepends=True)
    separate_control = not same and backend != url
    scope = "media" if separate_control else "both"
    snippet = proxy_rules(same, "127.0.0.1:8189", scope)
    patch = caddy_patch(current, site, snippet) if current else None
    gateway = caddy_patch("", site, proxy_rules(False, "relay:8189", scope))
    if separate_control:
        gateway += caddy_patch("", urlsplit(backend).netloc, proxy_rules(False, "relay:8189", "control"))
    if old.get("COMPOSE_PROFILES") == "https" and not (standalone and https == "auto"):
        raise ValueError("此目录正在使用内置 Caddy，请先完成代理迁移或继续选择 auto")
    if https == "auto":
        if standalone and not (root / ".hcb-relay").exists():
            try:
                for address in {url, backend}:
                    if (urlsplit(address).port or 443) != 443:
                        raise ValueError("内置 Caddy 仅支持标准 HTTPS 端口")
                    socket.getaddrinfo(urlsplit(address).hostname, 443)
                for port in (80, 443):
                    with socket.socket() as sock:
                        sock.bind(("0.0.0.0", port))
            except OSError:
                print("域名解析失败或 80/443 端口不可用，保留现有代理。")
                https = "manual"
        if not standalone and (not patch or not shutil.which("caddy") or not shutil.which("systemctl")
                               or not os.access(caddy, os.W_OK) or caddy.is_symlink() or (not same and backend != url)):
            https = "manual"
    image = args.image or old.get("HCB_RELAY_IMAGE", DEFAULT_IMAGE)
    if not re.fullmatch(r"[a-zA-Z0-9./:_@-]+", image):
        raise ValueError("Docker 镜像名无效")
    print("同机部署" if same else "分机部署", "·", image, "·", root)
    print("Hydro", hydro, "· Relay", url, "· 管理", backend, "· WebRTC", ip, "UDP 8190")
    if https == "auto":
        if standalone:
            print(gateway)
        else:
            changes = difflib.unified_diff(original, patch.splitlines(True), str(caddy), "预览", n=0)
            print("".join(changes) or "Caddy 配置无变化")
    elif https == "manual":
        print("请将以下规则放入", site, "站点，验证后重跑并选择 --https external\n" + snippet)
        if separate_control:
            print("将以下管理规则放入", urlsplit(backend).netloc, "站点\n" +
                  proxy_rules(False, "127.0.0.1:8189", "control"))
        if args.yes:
            raise ValueError("需要手动配置反向代理，未修改站点")
        return
    if not args.yes and input("应用上述配置并启动服务？[y/N] ").lower() not in ("y", "yes"):
        print("已取消")
        return
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    if root.stat().st_mode & 0o022:
        raise ValueError("安装目录不能允许其他用户写入")
    (root / "config").mkdir(mode=0o755, exist_ok=True)
    (root / "config").chmod(0o755)
    (root / ".hcb-relay").touch(mode=0o600)
    key = old.get("HCB_RELAY_KEY") or secrets.token_hex(32)
    values = {**old, "HCB_MODE": "same" if same else "separate", "HCB_RELAY_KEY": key,
              "HCB_RELAY_IMAGE": image, "HCB_RELAY_PUBLIC_IP": ip, "HCB_RELAY_ORIGIN": hydro,
              "HCB_RELAY_URL": url, "HCB_RELAY_INTERNAL_URL": backend,
              "HCB_RELAY_CONFIG_DIR": "./config", "COMPOSE_PROFILES": "https" if standalone and https == "auto" else ""}
    backups = {}

    def change(file, data):
        backups[file] = file.read_text() if file.exists() else None
        atomic(file, data)

    modified = False
    try:
        change(env_file, "".join(k + "=" + v + "\n" for k, v in values.items()))
        change(root / "compose.yaml", COMPOSE.read_text())
        if values["COMPOSE_PROFILES"]:
            change(root / "Caddyfile", gateway)
        run(*compose, "config", "--quiet")
        if https == "auto" and not standalone and current != patch:
            candidate = caddy.with_name(".hcb-" + secrets.token_hex(6))
            try:
                atomic(candidate, patch)
                run("caddy", "validate", "--config", str(candidate), "--adapter", "caddyfile")
            finally:
                candidate.unlink(missing_ok=True)
        if image == DEFAULT_IMAGE:
            run(*compose, "pull", "relay")
        run(*compose, "up", "-d", "--wait", "--wait-timeout", "100", "--pull", "missing")
        if standalone and values["COMPOSE_PROFILES"] and backups[root / "Caddyfile"] != gateway:
            run(*compose, "restart", "caddy")
        if https == "auto" and not standalone and current != patch:
            stamp = str(time.time_ns())
            backup = root / ("Caddyfile." + stamp + ".bak")
            atomic(backup, current)
            print("原配置已备份至", backup)
            owner = caddy.stat()
            atomic(caddy, patch, owner, owner.st_mode & 0o777)
            modified = True
            run("systemctl", "reload", "caddy")
        verify(url, same)
        if same:
            check = Request(backend + "/v1/status", data=b"{}", headers={"Authorization": "Bearer " + key})
            with urlopen(check, timeout=5) as response:
                if not isinstance(json.load(response).get("free"), int):
                    raise ValueError("中转服务状态不可用")
        if same:
            file = profile / "hcb-relay.json"
            if file.exists():
                atomic(root / ("relay." + str(time.time_ns()) + ".bak"), file.read_text())
            atomic(file, json.dumps(dict(key=key, url=url, backend=backend)), profile.stat())
            print("已写入 Hydro 连接配置，请在系统管理 → HCB 视频中转核对在线状态。")
        elif args.yes:
            print("Relay 已启动。使用 install-relay.sh --token --dir", root, "生成配对 Token。")
        else:
            print("请在 10 分钟内粘贴到 Hydro 系统管理 → HCB 视频中转。仅可使用一次。", flush=True)
            run(*create_token)
    except (Exception, KeyboardInterrupt):
        if modified:
            atomic(caddy, current, owner, owner.st_mode & 0o777)
            subprocess.run(["systemctl", "reload", "caddy"], check=False)
            if same:
                try:
                    urlopen(hydro + "/", timeout=5).close()
                except OSError:
                    print("已还原 Caddy 配置，但 Hydro 首页仍无法访问，请检查服务。", file=sys.stderr)
        if backups.get(env_file) is not None:
            for file, content in backups.items():
                if content is not None:
                    atomic(file, content)
            subprocess.run([*compose, "up", "-d", "--force-recreate"], check=False)
        elif env_file.exists() and (root / "compose.yaml").exists():
            subprocess.run([*compose, "down"], check=False)
        raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="HCB Relay · Docker Compose 安装")
    parser.add_argument("--mode", choices=["same", "separate"])
    parser.add_argument("--dir", default="/opt/hcb-relay")
    parser.add_argument("--profile", default=str(Path.home() / ".hydro/profiles" / os.environ["HYDRO_PROFILE"]) if os.getenv("HYDRO_PROFILE") else "~/.hydro")
    parser.add_argument("--hydro")
    parser.add_argument("--url")
    parser.add_argument("--management-url")
    parser.add_argument("--ip")
    parser.add_argument("--image")
    parser.add_argument("--https", choices=["auto", "external", "manual"])
    parser.add_argument("--caddyfile", default="/etc/caddy/Caddyfile")
    parser.add_argument("--yes", "--non-interactive", action="store_true")
    parser.add_argument("--token", action="store_true")
    os.umask(0o077)
    try:
        install(parser.parse_args())
    except (OSError, ValueError, subprocess.CalledProcessError, EOFError) as error:
        sys.exit("HCB Relay · " + str(error))
