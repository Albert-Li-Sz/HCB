"""Bundle the private renderer with Desktop. Only standard input carries the current grant."""

import argparse
import io
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

PIN = "5d42acb846870b032605d161cf26f26ca556e77e"
UPSTREAM = "https://github.com/icpc/reactions-generator.git"
HERE = Path(__file__).resolve().parent


def prepare(source, modules=HERE):
    """Use the same pinned templates and fonts for builds and local measurements."""
    pkg = source / "reactions_generator"
    for name in [
        "hydro_connection.py",
        "hydro_render.py",
        "hydro_template.py",
        "hydro_worker.py",
    ]:
        shutil.copy2(modules / name, pkg)

    shutil.copy2(HERE / "LICENSE-upstream-MIT.txt", source / "LICENSE")
    (pkg / "fonts").mkdir()
    shutil.copy2(
        HERE.parent / "resolver/public/assets/font/NotoSansSC-VF.ttf", pkg / "fonts"
    )
    shutil.copy2(HERE.parent / "licenses/Noto-Sans-SC-OFL.txt", pkg / "fonts")
    (pkg / "templates").mkdir()
    shutil.copy2(
        HERE.parent / "resolver/public/assets/reaction-template/portrait.png",
        pkg / "templates",
    )
    card = pkg / "card.py"
    card_source = card.read_text()
    headline = "                load_bold(10),"
    caption = "                load_regular(10),"
    assert card_source.count(headline) == 2 and card_source.count(caption) == 1
    card.write_text(
        card_source.replace(
            "from reactions_generator.colors import Colors",
            "from reactions_generator.colors import Colors\nfrom reactions_generator.hydro_template import label_font",
        )
        .replace(
            headline,
            "                label_font(self.title, load_bold(10), 700),",
            1,
        )
        .replace(
            caption,
            '                label_font(f"{self.subtitle} {self.hashtag}", load_regular(10), 400),',
        )
    )
    return pkg


def build(output, checkout):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        if checkout is None:
            checkout = root / "repo"
            subprocess.run(
                [
                    "git",
                    "clone",
                    "--filter=blob:none",
                    "--no-checkout",
                    UPSTREAM,
                    str(checkout),
                ],
                check=True,
            )
        archive = subprocess.check_output(["git", "-C", str(checkout), "archive", PIN])
        source = root / "src"
        with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
            tar.extractall(source, filter="data")
        (source / ".dockerignore").write_text(
            ".env\n.env.*\nout/\n.git/\n.venv/\n__pycache__/\n"
        )
        pkg = prepare(source)
        shutil.copy2(HERE / "test_hydro_worker.py", source / "tests")
        # Run against this exact pinned renderer and its fonts, including real two-track encoding.
        subprocess.run(
            [
                sys.executable,
                "-m",
                "unittest",
                "discover",
                "-s",
                "tests",
                "-p",
                "test_hydro_worker.py",
                "-v",
            ],
            cwd=source,
            check=True,
        )
        binaries = []
        for name in ("ffmpeg", "ffprobe"):
            executable = shutil.which(name)
            if not executable:
                raise RuntimeError("Missing " + name)
            binaries += [
                "--add-binary",
                str(Path(executable).resolve()) + os.pathsep + "bin",
            ]
        entry = source / "app.py"
        entry.write_text(
            "from reactions_generator.hydro_worker import desktop\ndesktop()\n"
        )
        data = []
        for item, dest in [
            (source / "fonts", "fonts"),
            (pkg / "templates", "reactions_generator/templates"),
            (pkg / "fonts", "reactions_generator/fonts"),
            (source / "LICENSE", "licenses"),
            (source / "example" / "success.mp3", "reactions_generator/example"),
            (source / "example" / "fail.mp3", "reactions_generator/example"),
        ]:
            data.extend(["--add-data", str(item) + os.pathsep + dest])
        subprocess.run(
            [
                sys.executable,
                "-m",
                "PyInstaller",
                "--clean",
                "--noconfirm",
                "--onefile",
                "--distpath",
                str(output.resolve()),
                "--name",
                "hcb-renderer",
                "--log-level",
                "WARN",
                "--collect-submodules",
                "ffmpeg",
                "--collect-submodules",
                "ffmpeg_core",
                *binaries,
                *data,
                str(entry),
            ],
            check=True,
            cwd=source,
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--checkout", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    build(args.output, args.checkout)
