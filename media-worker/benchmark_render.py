"""Compare two local renderers on identical, synthetic, dual-stream ICPC clips.

Example from the repository root:
    desktop/.tooling/renderer/bin/python media-worker/benchmark_render.py \
      --checkout desktop/.tooling/reactions-upstream --baseline 7c178fe --runs 3

No credentials, contest service or Internet connection are needed. Times cover
composition through a closed, fast-start MP4, excluding fixture preparation,
network I/O and validation. FFmpeg and Python versions should match the build.
"""

import argparse
import io
import json
import platform
import re
import statistics
import subprocess
import sys
import tarfile
import tempfile
import time
import timeit
from pathlib import Path
from unittest.mock import patch

from package import HERE, PIN, prepare

TEMPLATES = ("icpc-portrait", "icpc-landscape")
TRACKS = {"screen": ("1280x720", 10, 1000), "webcam": ("854x480", 15, 500)}


def capture(*command):
    return subprocess.check_output(command, stdin=subprocess.DEVNULL)


def extract(repo, revision, destination, *paths):
    archive = capture("git", "-C", repo, "archive", revision, *paths)
    with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
        tar.extractall(destination, filter="data")


def prepare_input(folder, seconds, segment_seconds):
    for name, (size, rate, bitrate) in TRACKS.items():
        silent = ["-f", "lavfi", "-i", f"anullsrc=r=48000:cl=stereo:d={seconds}"]
        capture(
            "ffmpeg", "-loglevel", "error",
            "-f", "lavfi", "-i", f"testsrc2=s={size}:r={rate}:d={seconds}",
            *(silent if name == "webcam" else []),
            "-c:v", "libx264", "-threads", "2", "-preset", "veryfast",
            *(["-bf", "0", "-force_key_frames", f"expr:gte(t,n_forced*{segment_seconds})"]
              if segment_seconds else []),
            "-b:v", f"{bitrate}k", "-pix_fmt", "yuv420p", folder / f"{name}.mp4",
        )
        if segment_seconds:
            # The capture client rolls reaction recordings every ten seconds.
            # Keep the original for SSIM and remux the exact frames without
            # introducing another generation of lossy video compression.
            capture(
                "ffmpeg", "-loglevel", "error", "-i", folder / f"{name}.mp4",
                "-map", "0", "-c", "copy", "-f", "segment", "-segment_time", str(segment_seconds),
                "-reset_timestamps", "1", folder / f"{name}-%d.mp4",
            )
            for i, start in enumerate(range(0, seconds, segment_seconds)):
                expected = min(segment_seconds, seconds - start) * rate
                actual = capture("ffprobe", "-v", "error", "-select_streams", "v:0",
                                 "-show_entries", "stream=nb_frames", "-of", "csv=p=0", folder / f"{name}-{i}.mp4")
                if int(actual) != expected:
                    raise RuntimeError(f"Unexpected frame count for {name} segment {i}")


def render_one(folder, seconds, layout, output, encoder, segment_seconds=0):
    # This fresh process runs from a prepared copy of the pinned upstream
    # package, including its own fonts and the matching HCB modules.
    sys.path.insert(0, str(Path.cwd()))
    from reactions_generator import hydro_render as media
    from reactions_generator import hydro_template, hydro_worker

    end = 1000 + seconds * 1000
    detail = {
        "team": {"displayName": "云帆队", "rankBefore": 16, "rankAfter": 9,
                 "organization": {"displayName": "东海大学"}},
        "problem": {"letter": "C"},
        "result": {"verdict": {"shortName": "AC", "isAccepted": True}},
        "time": 7713000,
        "judgedAtMs": 1000 + round(seconds * 1000 / 3),
        "reactionVideos": [
            {"hydro": {
                "stream": name, "windowStartMs": 1000, "windowEndMs": end,
                "segments": [
                    {"url": f"{name}-{i}", "startMs": 1000 + t * 1000,
                     "endMs": min(end, 1000 + (t + segment_seconds) * 1000)}
                    for i, t in enumerate(range(0, seconds, segment_seconds))
                ] if segment_seconds else [{"url": name, "startMs": 1000, "endMs": end}],
            }} for name in TRACKS
        ],
    }

    def local(_base, name, _dest, **_kwargs):
        return folder / f"{name}.mp4"

    card_time = 0
    original = hydro_template.animated_card

    def timed_card(*args):
        nonlocal card_time
        start = time.perf_counter()
        result = original(*args)
        card_time += time.perf_counter() - start
        return result

    with (
        tempfile.TemporaryDirectory(dir=folder) as work,
        patch.object(media, "download", local),
        patch.object(hydro_template, "animated_card", timed_card),
    ):
        started = time.perf_counter()
        duration = media.render(
            "http://127.0.0.1", {"layout": {"template": layout}}, detail, Path(work), output,
            encoder=encoder,
        )
        elapsed = time.perf_counter() - started
        if duration != seconds * 1000:
            raise RuntimeError("Incorrect duration returned")
    # Benchmark queue selection separately from composition. Hydro returns
    # tasks in priority order and Desktop uses a single partition.
    tasks = [{"runId": f"{i:024x}", "priority": i // 400} for i in range(800)]

    def select():
        return hydro_worker.selected_jobs(tasks, 1, 0)

    if select() != tasks:
        raise RuntimeError("Queue order or content changed")
    queue = statistics.median(timeit.repeat(select, repeat=5, number=20)) / 20
    print(json.dumps({"seconds": elapsed, "cardSeconds": card_time, "queue800Seconds": queue}))


def check_movie(path, template, seconds):
    probe = json.loads(capture("ffprobe", "-v", "error", "-show_streams", "-of", "json", path))
    video, audio = probe["streams"]
    shape = (1080, 1920) if template == "icpc-portrait" else (1920, 1080)
    if (
        video["codec_name"] != "h264" or video["pix_fmt"] != "yuv420p"
        or (video["width"], video["height"]) != shape or video["r_frame_rate"] != "30/1"
        or int(video["nb_frames"]) != 30 * seconds or float(video["duration"]) != seconds
        or audio["codec_name"] != "aac" or audio["channels"] != 2
        or int(audio["sample_rate"]) != 48000 or abs(float(audio["duration"]) - seconds) > 0.04
    ):
        raise RuntimeError(f"Invalid output streams: {probe}")


def screen_ssim(folder, path, template):
    # Compare the visible screen area against the original recording after
    # fitting it to the official rectangle. Keep this work out of timed runs.
    width, height, x, y = (
        (1000, 562, 40, 1162) if template == "icpc-portrait" else (640, 360, 1264, 16)
    )
    graph = (
        f"[0:v]crop={width}:{height}:{x}:{y},setsar=1[screen];"
        f"[1:v]scale={width}:{height},setsar=1,fps=30[ref];"
        "[screen][ref]ssim"
    )
    result = subprocess.run(
        [
            "ffmpeg", "-hide_banner", "-nostats", "-xerror", "-threads", "2", "-i", path,
            "-threads", "2", "-i", folder / "screen.mp4",
            "-filter_complex_threads", "2", "-filter_complex", graph, "-an", "-f", "null", "-",
        ],
        check=True, capture_output=True, text=True, stdin=subprocess.DEVNULL,
    )
    return float(re.search(r"All:([0-9.]+)", result.stderr).group(1))


def compare(folder, args):
    if not re.fullmatch("[a-f0-9]{7,40}", args.baseline):
        raise ValueError("Specify a local commit hash")
    if not 1 <= args.seconds <= 120 or not 1 <= args.runs <= 100:
        raise ValueError("Expected 1..120 seconds and 1..100 runs")
    if not 0 <= args.segment_seconds <= 120:
        raise ValueError("Expected 0..120 seconds per segment")
    print(json.dumps({
        "baseline": args.baseline, "upstream": PIN, "system": platform.platform(),
        "python": platform.python_version(), "seconds": args.seconds, "runs": args.runs,
        "ffmpeg": capture("ffmpeg", "-version").decode().splitlines()[0],
        "inputs": TRACKS, "encoder": args.encoder, "segmentSeconds": args.segment_seconds,
        "output": "H.264 1080p30, AAC 48 kHz stereo",
    }), flush=True)
    prepare_input(folder, args.seconds, args.segment_seconds)
    extract(HERE.parent, args.baseline, folder / "old", "media-worker")
    variants = {"baseline": folder / "old/media-worker", "current": HERE}
    for name, source in variants.items():
        extract(args.checkout, PIN, folder / name, "reactions_generator", "fonts")
        prepare(folder / name, source)
    for template in args.layouts:
        samples = {key: [] for key in variants}
        paths = {key: folder / f"{key}-{template}.mp4" for key in variants}
        for run in range(args.runs):
            for variant in (variants if run % 2 == 0 else reversed(variants)):
                measurements = json.loads(subprocess.check_output(
                    [
                        sys.executable, Path(__file__).resolve(), "--measure", folder,
                        str(args.seconds), template, paths[variant], args.encoder, str(args.segment_seconds),
                    ],
                    cwd=folder / variant, stdin=subprocess.DEVNULL,
                ))
                check_movie(paths[variant], template, args.seconds)
                samples[variant].append(measurements)
                print(json.dumps({
                    "template": template, "run": run + 1, "variant": variant,
                    **measurements,
                }), flush=True)
        medians = {
            metric: {k: statistics.median(row[metric] for row in v) for k, v in samples.items()}
            for metric in samples["baseline"][0]
        }
        quality = {k: screen_ssim(folder, v, template) for k, v in paths.items()}
        print(json.dumps({
            "template": template, "medians": medians, "screenSSIM": quality,
            "timeReductionPercent": {
                k: 100 * (1 - v["current"] / v["baseline"]) for k, v in medians.items()
            },
        }), flush=True)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--measure"]:
        render_one(Path(sys.argv[2]), int(sys.argv[3]), sys.argv[4], Path(sys.argv[5]), sys.argv[6],
                   int(sys.argv[7]) if len(sys.argv) > 7 else 0)
    else:
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument("--checkout", type=Path, required=True, help="Local reactions-generator Git checkout")
        parser.add_argument("--baseline", default="7c178fe")
        parser.add_argument("--seconds", type=int, default=60)
        parser.add_argument("--segment-seconds", type=int, default=0,
                            help="Set 10 for live clip cadence, 0 for one file per source")
        parser.add_argument("--runs", type=int, default=3)
        parser.add_argument("--encoder", choices=("cpu", "apple", "nvidia", "amd", "qsv"), default="cpu")
        parser.add_argument("--layouts", nargs="+", choices=TEMPLATES, default=TEMPLATES)
        with tempfile.TemporaryDirectory() as tmp:
            compare(Path(tmp).resolve(), parser.parse_args())
