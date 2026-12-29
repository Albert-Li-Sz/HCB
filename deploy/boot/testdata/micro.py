"""Build only the small, non-installing Casper fixture for qemu-smoke.sh."""
from pathlib import Path
import shutil
import subprocess
import sys

from qemu import isolated


def record(name, data=b"", ino=1):
    # Linux newc. Each record has a 110-byte header, NUL-terminated filename,
    # 4-byte alignment, then payload and 4-byte alignment.
    name = name.encode("ascii") + b"\0"
    fields = (ino, 0o100755, 0, 0, 1, 0, len(data), 0, 0, 0, 0, len(name), 0)
    header = b"070701" + b"".join(f"{n:08x}".encode("ascii") for n in fields) + name
    return header + b"\0"*(-len(header) % 4) + data + b"\0"*(-len(data) % 4)


def main():
    isolated()
    root = Path("live-root")
    for d in ("opt", "run", "dev", "proc", "sys", "etc", "tmp", "bin", "sbin", "var/log",
              "var/cache/debconf", "var/crash", "usr/bin", "usr/sbin"):
        (root / d).mkdir(exist_ok=True, parents=True)
    for f in ("var/cache/debconf/config.dat", "var/cache/debconf/passwords.dat", "etc/debconf.conf"):
        (root / f).touch()
    shutil.copy("/test/liveinit", root / "sbin/init")
    for cmd in ("mktemp", "debconf-copydb", "debconf-communicate"):
        (root / "usr/bin" / cmd).symlink_to("/sbin/init")

    base = Path("media/casper")
    base.mkdir(parents=True)
    files = ["/.disk", "/casper/vmlinuz", "/casper/initrd", "/casper/install-sources.yaml"]
    extract = ["xorriso", "-osirrox", "on", "-indev", "/source.iso"]
    for path in files:
        extract.extend(["-extract", path, "media" + path])
    subprocess.run(extract + ["-end"], check=True)

    # The fixture has no desktop programs. Omit the desktop-specific setup
    # scripts, keeping Ubuntu's real root switch, layering and media mounts.
    initrd = base / "initrd"
    initrd.chmod(0o600)
    with initrd.open("ab") as f:
        f.write(b"\0"*(-f.tell() % 4))
        f.write(record("scripts/casper-bottom/ORDER",
                       b'/scripts/casper-bottom/05mountpoints "$@"\n/scripts/casper-bottom/99casperboot "$@"\n'))
        f.write(record("TRAILER!!!", ino=2))
    for directory, layer in ((root, "minimal"), (Path("standard"), "minimal.standard"),
                             (Path("live"), "minimal.standard.live")):
        directory.mkdir(exist_ok=True)
        subprocess.run(["mksquashfs", directory, base / (layer+".squashfs"), "-quiet", "-processors", "1",
                        "-noappend", "-all-root"], check=True)
    subprocess.run(["xorriso", "-as", "mkisofs", "-R", "-J", "-V", "HCB-PROBE", "-o", "probe.iso", "media"],
                   check=True)


if __name__ == "__main__":
    sys.exit(main())
