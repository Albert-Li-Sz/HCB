"""Opt-in Linux guest tests. Run only via qemu-smoke.sh in an isolated container."""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time
import urllib.request as request

MAC = "52:54:00:12:34:56"
MACHINE = "PC-525400123456"
ORIGIN = "http://10.0.2.2:8090"
BASE = "http://127.0.0.1:8090"
DISK = Path("guest.raw")
KEY = Path("controller/admin.key")
HTTP = request.build_opener(request.ProxyHandler({}))


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def isolated():
    require(os.environ.get("HCB_PXE_ISOLATED_TEST") == "1" and Path("/.dockerenv").exists(),
            "requires a disposable Docker container")
    require(Path.cwd().resolve() == Path("/tmp/pxe-guest"), "unexpected scratch directory")
    # Some kernels still expose inactive tunnel devices in a new network
    # namespace. Only loopback may be up.
    active = {flags.parent.name for flags in Path("/sys/class/net").glob("*/flags")
              if int(flags.read_text(), 0) & 1}
    require(active == {"lo"} and len(Path("/proc/net/route").read_text().splitlines()) == 1,
            "test network is not isolated")
    for line in Path("/proc/self/mountinfo").read_text().splitlines():
        mount = line.split()[4]
        require(not (mount == "/tmp" or mount.startswith("/tmp/")), "scratch space must be container-local")


def api(action, body=None):
    headers = {"Authorization": "Bearer " + KEY.read_text().strip(), "Content-Type": "application/json"}
    req = request.Request(BASE + "/v1/admin/" + action, None if body is None else json.dumps(body).encode(), headers)
    with HTTP.open(req, timeout=30) as response:
        raw = response.read()
    return json.loads(raw) if raw else None


def batch(kind):
    for _ in range(360):
        try:
            state = api("state")
            break
        except (FileNotFoundError, request.URLError):
            time.sleep(1)
    else:
        raise RuntimeError("controller not available")
    require(not state["demo"] and not state["machines"] and state["deployURL"] == ORIGIN
            and len(state["images"]) == 1 and state["images"][0]["kind"] == kind, "unexpected deployment scope")
    spec = {
        "name": "Disposable QEMU", "area": "A", "siteId": "lab", "tid": "b"*24,
        "server": "http://10.0.2.2:8080", "imageId": state["images"][0]["id"],
        "minutes": 180, "pool": {"mode": "sequential", "hostPrefix": "hcb-a", "prefix": 24,
                                "start": "10.0.2.101", "end": "10.0.2.120", "gateway": "10.0.2.2",
                                "dns": ["10.0.2.3"], "hostIP": "10.0.2.2"},
    }
    return api("batches", spec)["id"]


def uefi(mode):
    return mode == "clone" or (mode == "full" and os.environ.get("HCB_TEST_UEFI") == "1")


def authorize(mode, batch_id, station, size):
    require(station["mac"] == MAC and station["machineId"] == MACHINE
            and station["firmware"] == ("UEFI" if uefi(mode) else "BIOS")
            and len(station["disks"]) == 1, "unexpected guest")
    disk = station["disks"][0]
    require(disk["name"] == "/dev/vda" and disk["serial"] == "HCBVM001"
            and disk["size"] == size and disk["sector"] == 512, "guest disk mismatch")
    selection = {"machineId": MACHINE, "revision": station["revision"]}
    if station["state"] == "pending":
        body = {"batchId": batch_id, "targets": [{**selection, "disk": disk}]}
        api("preview", body)
        api("stage", body)
    elif station["state"] == "staged":
        require(station["disk"] == disk and station["network"]["address"] == "10.0.2.101/24",
                "unexpected IP or disk")
        api("action", {"batchId": batch_id, "targets": [selection], "action": "start", "confirm": "ERASE 1"})


def qemu(mode, local=False):
    full = mode == "full"
    boot_order = "c" if local and uefi(mode) else "nc" if full else "n"
    ram = 5120 if local else {"full": 13312, "micro": 4096, "clone": 1536}[mode]
    # Hardware virtualization is only exposed for an explicitly requested
    # x86-64 full-install rehearsal. The only drive remains the scratch file.
    kvm = full and os.environ.get("HCB_TEST_KVM") == "1"
    if kvm:
        require(Path("/dev/kvm").is_char_device(), "KVM device unavailable")
    machine = "q35,accel=kvm" if kvm else "q35,accel=tcg"
    serial = "desktop.log" if local else "installer.log"
    args = ["qemu-system-x86_64", "-no-reboot", "-cpu", "host" if kvm else "max", "-smp", "2", "-m", str(ram),
            "-serial", "file:" + serial, "-monitor", "none",
            "-qmp", "unix:qmp.sock,server=on,wait=off", "-boot", "order=" + boot_order,
            "-drive", "file=guest.raw,if=none,format=raw,id=disposable,discard=unmap,detect-zeroes=unmap",
            "-device", "virtio-blk-pci,drive=disposable,serial=HCBVM001,logical_block_size=512,"
                       "physical_block_size=512,discard=on,write-zeroes=on"]
    args += ["-display", "none", "-vga", "std"] if full else ["-nographic"]
    if not uefi(mode):
        rom = "model=virtio-net-pci" if full else "model=e1000"
        nic = "user," + rom + ",mac=" + MAC + ",bootfile=" + ORIGIN + "/pxe/boot.ipxe"
    else:
        nic = "user,model=e1000,mac=" + MAC
        # Retain the EFI boot entry written by the actual installer.
        if not local:
            shutil.copy("/usr/share/OVMF/OVMF_VARS_4M.fd", "vars.fd")
            Path("tftp").mkdir()
            shutil.copy("/test/ipxe.efi", "tftp/ipxe.efi")
            script = "#!ipxe\nisset ${netX/ip} || dhcp || exit\nchain --replace " + ORIGIN + "/pxe/boot.ipxe || exit\n"
            Path("tftp/autoexec.ipxe").write_text(script)
            nic += ",tftp=" + str(Path("tftp").resolve()) + ",bootfile=ipxe.efi"
        args += ["-drive", "if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd",
                 "-drive", "if=pflash,format=raw,file=vars.fd"]
    Path("qmp.sock").unlink(missing_ok=True)
    return subprocess.Popen(args + ["-machine", machine, "-nic", nic])


def qmp(command, **arguments):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        sock.settimeout(15)
        sock.connect("qmp.sock")
        with sock.makefile("rw") as stream:
            require("QMP" in json.loads(stream.readline()), "missing QMP handshake")
            for obj in [{"execute": "qmp_capabilities"}, {"execute": command, "arguments": arguments}]:
                stream.write(json.dumps(obj)+"\n")
                stream.flush()
                while True:
                    reply = json.loads(stream.readline())
                    if "event" not in reply:
                        require("return" in reply, "QMP command failed: " + obj["execute"])
                        break


def screenshot(filename):
    qmp("screendump", filename=filename, format="png")


def check_room_screen(filename):
    screenshot(filename)
    # Check the guest framebuffer, independent of Firefox or the Agent.
    # A GNOME overview can display a scaled, unfocused kiosk thumbnail.
    qmp("screendump", filename="frame.ppm", format="ppm")
    magic, size, scale, rgb = Path("frame.ppm").read_bytes().split(b"\n", 3)
    width, height = map(int, size.split())
    require(magic == b"P6" and scale == b"255" and len(rgb) == width * height * 3,
            "unexpected guest display format")
    for y in (1, height - 2):
        for x in (1, width - 2):
            offset = (y * width + x) * 3
            require(max(rgb[offset:offset + 3]) < 12, "room does not fill the display")
    require(rgb.count(b"\xff") > 1500, "guest display appears blank")


def wait_for_guest(proc, marker, seconds):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        require(proc.poll() is None, "guest exited unexpectedly")
        if marker in Path("controller.log").read_text().splitlines():
            print(marker, flush=True)
            return
        time.sleep(0.5)
    raise RuntimeError("missing guest event: " + marker)


def exercise_room(proc):
    wait_for_guest(proc, "HCB_AGENT_CONNECTED", 600)
    # Allow Firefox to finish first-run initialization. Do not select a
    # window or click the input: the seat form must own keyboard focus.
    slow = os.environ.get("HCB_TEST_KVM") != "1"
    time.sleep(180 if slow else 35)
    check_room_screen("desktop.png")
    for key in ("a", "1", "ret"):
        qmp("send-key", keys=[{"type": "qcode", "data": key}], **{"hold-time": 80})
        time.sleep(0.4)
    wait_for_guest(proc, "HCB_ROOM_BOUND", 120 if slow else 30)
    time.sleep(5 if slow else 2)
    check_room_screen("waiting.png")
    Path("release-ready").touch(exist_ok=False)
    wait_for_guest(proc, "HCB_BROWSER_TICKET", 300 if slow else 70)
    time.sleep(2)
    screenshot("entry.png")


def only_local_boot(state):
    require(sum(a["action"] == "claim" for a in state["activity"]) == 1, "expected exactly one claim")
    with HTTP.open(BASE + "/pxe/boot.ipxe?mac=" + MAC, timeout=10) as reply:
        require(reply.read().strip() == b"#!ipxe\nexit", "one-time boot was not consumed")


def verify_first_boot(report):
    checks = {item["name"]: item["ok"] for item in report.get("checks", [])}
    print("First boot", report.get("ip"), list(checks.items()), flush=True)
    require(report.get("phase") == "ready" and report.get("ip") == "10.0.2.101",
            "missing first-boot readiness or unexpected address")
    # There is intentionally no Internet NTP service in this environment.
    # Assert actual machine checks, not only the final controller state.
    for name in ("操作系统", "系统标识", "IPv4 地址", "主机名", "装机服务", "比赛网站", "Agent 配置",
                 "Agent", "submit", "printfile", "Firefox ESR", "GCC 14", "G++ 14", "Java", "Python 3",
                 "VS Code", "CLion", "IntelliJ IDEA", "PyCharm", "Code::Blocks"):
        require(checks.get(name) is True, "failed or missing first-boot check: " + name)


def run(mode):
    isolated()
    require(mode in ("micro", "full", "clone"), "unknown test mode")
    size = (1 if mode == "clone" else 32) << 30
    with DISK.open("xb") as disk:
        disk.write(b"HCB-PXE-PROBE\n")
        disk.truncate(size)
    batch_id = batch("clone" if mode == "clone" else "iso")
    print("Guest firmware:", "UEFI" if uefi(mode) else "BIOS", flush=True)
    start = time.monotonic()
    proc = qemu(mode)
    last = None
    desktop = False
    next_log = 0
    try:
        while time.monotonic() - start < (14400 if mode == "full" else 360):
            elapsed = int(time.monotonic() - start)
            if uefi(mode) and not desktop and Path("tftp/ipxe.efi").stat().st_size > 65536:
                # SLIRP supplies a single TFTP filename. After OVMF has loaded
                # the EFI program, return a chain script to the iPXE client.
                if Path("installer.log").exists() and "NBP file downloaded successfully" in Path("installer.log").read_text(errors="replace"):
                    shutil.copy("tftp/autoexec.ipxe", "tftp/ipxe.efi")
            state = api("state")
            if not state["machines"] and os.environ.get("HCB_TEST_KVM") == "1":
                require(elapsed < 300, "no PXE inventory after 5 minutes with KVM")
            if state["machines"]:
                require(len(state["machines"]) == 1, "unexpected guest count")
                station = state["machines"][0]
                authorize(mode, batch_id, station, size)
                r = station["report"]
                status = (station["state"], r.get("phase"))
                if status != last or elapsed >= next_log:
                    print(elapsed, "s", status, r.get("bytes", 0), r.get("total", 0),
                          "disk MiB", DISK.stat().st_blocks // 2048, r.get("message", ""), flush=True)
                    last = status
                    next_log = elapsed + 60
                if station["state"] == "failed":
                    # Health reports may contain device data. Keep only names
                    # of failed checks in the public test log.
                    failed = [c["name"] for c in r.get("checks", []) if not c["ok"]]
                    if failed:
                        print("Failed first-boot checks:", failed, flush=True)
                    raise RuntimeError("guest reported a deployment failure")
                if mode == "micro" and station["state"] == "installing":
                    if "HCB_PROBE_SEED_MATCH" in Path("installer.log").read_text(errors="replace"):
                        only_local_boot(state)
                        with DISK.open("rb") as disk:
                            require(disk.read(14) == b"HCB-PXE-PROBE\n", "ISO probe touched the disk")
                        break
                if r.get("phase") == "rebooting" and not desktop:
                    only_local_boot(state)
                    proc.wait(timeout=600 if mode == "full" else 35)
                    with DISK.open("rb") as disk:
                        header = disk.read(1024)
                    if uefi(mode):
                        require(header[512:520] == b"EFI PART", "missing GPT header")
                    if mode == "clone":
                        require("I/O error" not in Path("installer.log").read_text(errors="replace"), "guest I/O failure")
                        break
                    require(header[510:512] == b"\x55\xaa", "missing boot record")
                    print("Rebooting the installed Ubuntu guest", flush=True)
                    proc = qemu(mode, local=True)
                    desktop = True
                if desktop and station["state"] == "done":
                    verify_first_boot(r)
                    exercise_room(proc)
                    only_local_boot(api("state"))
                    break
            require(proc.poll() is None, "guest exited unexpectedly")
            time.sleep(1 if mode == "full" else 0.5)
        else:
            raise RuntimeError("timed out")
        print("HCB_QEMU_PASS", mode, "one claim, next boot local", flush=True)
    except Exception:
        if mode == "full" and proc.poll() is None:
            try:
                screenshot("failure.png")
            except (OSError, ValueError, RuntimeError):
                print("Could not capture guest display", flush=True)
        raise
    finally:
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=20)


if __name__ == "__main__":
    run(sys.argv[1])
