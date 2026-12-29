"""Diskless OVMF smoke test, launched in verify.sh's network-less container."""

import contextlib
import selectors
import shutil
import socket
import struct
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path


class BootScript(BaseHTTPRequestHandler):
    """End at the MAC-qualified request. Never serve an installer or an image."""

    def do_GET(self):
        if self.path == "/pxe/boot.ipxe":
            data = (b"#!ipxe\nchain --replace http://10.20.0.2:8090/pxe/boot.ipxe"
                    b"?mac=${netX/mac:hexhyp} || exit\n")
        elif self.path.lower() == "/pxe/boot.ipxe?mac=52-54-00-12-34-56":
            data = b"#!ipxe\nexit\n"
            self.server.booted.set()
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


@contextlib.contextmanager
def process(argv, **kwargs):
    with subprocess.Popen(argv, **kwargs) as child:
        try:
            yield child
        finally:
            child.terminate()
            try:
                child.wait(5)
            except subprocess.TimeoutExpired:
                child.kill()


def finish_offload(frame):
    # veth can transit a TCP/UDP packet before Linux fills in the transport
    # checksum. The QEMU socket backend expects a completed Ethernet frame.
    if frame[12:14] != b"\x08\x00" or frame[23] not in (6, 17):
        return frame
    start = 14 + (frame[14] & 15) * 4
    end = 14 + int.from_bytes(frame[16:18], "big")
    pos = start + (16 if frame[23] == 6 else 6)
    pseudo = frame[26:34] + struct.pack("!BBH", 0, frame[23], end - start)
    data = pseudo + frame[start:pos] + bytes(2) + frame[pos + 2:end]
    if len(data) % 2:
        data += bytes(1)
    total = sum(value for value, in struct.iter_unpack("!H", data))
    while total > 65535:
        total = (total & 0xffff) + (total >> 16)
    return frame[:pos] + struct.pack("!H", 65535 - total or 65535) + frame[pos + 2:]


def relay(sel, guest, links):
    # QEMU socket netdev prefixes each frame with a 4-byte length. The only
    # endpoints are this guest and the private veth pairs created by inside.sh.
    pending = b""
    while True:
        for key, _ in sel.select(0.25):
            if key.fileobj is not guest:
                frame, meta = key.fileobj.recvfrom(65535)
                if meta[2] != socket.PACKET_OUTGOING:
                    guest.sendall(struct.pack("!I", len(frame)) + finish_offload(frame))
                continue
            block = guest.recv(65536)
            if not block:
                return
            pending += block
            while len(pending) >= 4:
                length = struct.unpack("!I", pending[:4])[0]
                if len(pending) < length + 4:
                    break
                for link in links:
                    link.send(pending[4:length + 4])
                pending = pending[length + 4:]
        yield


def test(mode):
    net = Path("/sys/class/net")
    if (not Path("/.dockerenv").exists() or (net / "eth0").exists()
            or subprocess.check_output(["ip", "route", "show", "default"])):
        raise RuntimeError("requires verify.sh's isolated container")
    pairs = [("pxe0", "boot0")]
    if mode == "proxy":
        pairs.append(("lease0", "dhcp0"))
    for a, b in pairs:
        if (net / a / "iflink").read_text() != (net / b / "ifindex").read_text():
            raise RuntimeError("unexpected virtual interface")

    with contextlib.ExitStack() as stack:
        server = stack.enter_context(HTTPServer(("10.20.0.2", 8090), BootScript))
        server.booted = threading.Event()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        stack.callback(server.shutdown)
        sel = stack.enter_context(selectors.DefaultSelector())
        links = []
        for a, _ in pairs:
            link = stack.enter_context(socket.socket(socket.AF_PACKET, socket.SOCK_RAW, socket.htons(3)))
            link.bind((a, 0))
            sel.register(link, selectors.EVENT_READ)
            links.append(link)
        guest, qemu = socket.socketpair()
        stack.enter_context(guest)
        stack.enter_context(qemu)
        sel.register(guest, selectors.EVENT_READ)

        dnsmasq = ["dnsmasq", "--no-daemon", "--log-dhcp"]
        services = [stack.enter_context(process(
            dnsmasq + [f"--conf-file=/tmp/{mode}/dnsmasq.conf"]))]
        if mode == "proxy":
            services.append(stack.enter_context(process(dnsmasq + [
                "--port=0", "--conf-file=/dev/null", "--interface=dhcp0",
                "--except-interface=lo", "--bind-interfaces",
                "--dhcp-range=10.20.0.100,10.20.3.240,255.255.248.0,2h",
                "--dhcp-option=option:router", "--dhcp-option=option:dns-server",
                "--dhcp-leasefile=/tmp/existing.leases",
            ])))

        shutil.copyfile("/usr/share/OVMF/OVMF_VARS_4M.fd", "/tmp/vars.fd")
        vm = stack.enter_context(process([
            "qemu-system-x86_64", "-machine", "q35,accel=tcg", "-cpu", "max",
            "-m", "256M", "-smp", "1", "-nodefaults", "-no-reboot",
            "-display", "none", "-serial", "stdio", "-boot", "order=n",
            "-drive", "if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd",
            "-drive", "if=pflash,format=raw,file=/tmp/vars.fd",
            "-netdev", f"socket,id=net0,fd={qemu.fileno()}",
            "-device", "virtio-net-pci,romfile=,netdev=net0,mac=52:54:00:12:34:56,bootindex=1",
        ], pass_fds=[qemu.fileno()]))
        qemu.close()
        deadline = time.monotonic() + 100
        for _ in relay(sel, guest, links):
            if server.booted.is_set():
                print(f"PASS {mode} firmware to MAC-qualified iPXE script")
                return
            if any(p.poll() is not None for p in services + [vm]) or time.monotonic() > deadline:
                break
        raise RuntimeError(f"{mode} firmware did not reach the iPXE script")


if __name__ == "__main__" and sys.argv[1:] in (["proxy"], ["isolated"]):
    test(sys.argv[1])
