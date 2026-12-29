import base64
import copy
import hashlib
import importlib.util
import json
import os
import stat
import subprocess
import tempfile
import threading
import unittest
from array import array
from contextlib import chdir
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import Mock, patch

import requests

if (Path(__file__).resolve().parent / "hydro_worker.py").exists():
    import hydro_connection as connection
    import hydro_render as media
    import hydro_worker as worker
else:
    from reactions_generator import hydro_connection as connection
    from reactions_generator import hydro_render as media
    from reactions_generator import hydro_worker as worker


MACHINE = "a" * 24
CONTEST = "b" * 24
API_PATH = f"/d/system/contest/{CONTEST}/reactions-api/workers/{MACHINE}"
TEST_KEY = "fixture-media-key-123456"


def connection_code(base, **changes):
    data = {"v": 1, "url": base, "id": MACHINE, "token": TEST_KEY, **changes}
    return (
        "hydro-reactions:"
        + base64.urlsafe_b64encode(json.dumps(data).encode()).rstrip(b"=").decode()
    )


class WorkerTests(unittest.TestCase):
    def test_backoff_expires_and_a_new_generation_never_inherits_it(self):
        job = {"runId": "abc", "layoutId": "portrait", "generation": 1}
        identity = ("abc", "portrait")
        with tempfile.TemporaryDirectory() as tmp, patch.object(worker.time, "monotonic") as now:
            now.return_value = 20
            queue = worker.LocalQueue(Path(tmp))
            queue.defer(identity, 1)
            queue.begin_scan()
            self.assertEqual(queue.runnable([job]), [])
            self.assertEqual(queue.status(0, None)["backoff"], 1)
            now.return_value = 35
            self.assertEqual(len(queue.runnable([job])), 1)
            self.assertEqual(queue.status(1, None)["backoff"], 0)
            queue.defer(identity, 1)
            now.return_value = 51
            self.assertEqual(queue.runnable([job]), [])
            self.assertEqual(len(queue.runnable([{**job, "generation": 2}])), 1)
            self.assertEqual(queue.status(1, None)["backoff"], 0)

    def test_reported_failure_and_completed_markers_are_not_claimable(self):
        base = "https://example.invalid"
        jobs = [
            {"runId": rid, "layoutId": "portrait", "generation": 1, "priority": 1}
            for rid in ("failed", "done", "elsewhere")
        ]
        jobs[-1]["siteId"] = "west"
        jobs[0]["siteId"] = jobs[1]["siteId"] = "main"
        beats = []

        def request(method, url, **kwargs):
            if url.endswith("/layouts.json"):
                self.assertEqual(kwargs["params"]["siteId"], "main")
                # An older server ignores the new filters.
                return Mock(json=lambda: {"tasks": jobs, "layouts": []})
            self.assertTrue(url.endswith("/worker"))
            beats.append(kwargs["json"])

        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(worker, "request", request),
            patch.object(worker, "report") as reports,
        ):
            folder = Path(tmp) / hashlib.sha256(base.encode()).hexdigest()[:16]
            folder.mkdir()
            (folder / "failed-portrait-1.err.sent").touch()
            (folder / "done-portrait-1.sent").touch()
            worker.process_partition(worker.Connection(base), tmp, 0, 1, once=True, site_id="main")
        counts = {"queue": 0, "queueMore": False, "backoff": 0, "failed": 1}
        reports.assert_called_once_with("idle", **counts)
        self.assertTrue(beats)
        for beat in beats:
            self.assertIsNone(beat["current"])
            self.assertEqual({key: beat[key] for key in counts}, counts)

    def test_acknowledgement_clears_the_current_job_before_the_next_poll(self):
        stop = threading.Event()
        job = {"runId": "abc", "layoutId": "portrait", "priority": 1, "generation": 1}
        beats = []

        def request(method, url, **kwargs):
            reply = {}
            if url.endswith("/layouts.json"):
                reply = {"tasks": [job], "layouts": [{"id": "portrait"}], "next": None}
            elif url.endswith("/worker"):
                beat = kwargs["json"]
                beats.append(beat)
                if beat.get("claim"):
                    reply = {"lease": "a" * 32}
            elif url.endswith("/error"):
                stop.set()
            return Mock(json=lambda: reply)

        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(worker, "request", request),
            patch.object(worker, "render", side_effect=RuntimeError("missing clip")),
            patch.object(worker, "report") as reports,
        ):
            worker.process_partition(worker.Connection("https://example.invalid"), tmp, 0, 1, shutdown=stop)
        self.assertEqual(beats[1]["queue"], 0)
        self.assertEqual(beats[1]["current"]["runId"], "abc")
        self.assertIsNone(beats[-1]["current"])
        self.assertEqual((beats[-1]["queue"], beats[-1]["failed"]), (0, 1))
        reports.assert_called_with("idle", queue=0, queueMore=False, backoff=0, failed=1)

    def test_blocked_pages_do_not_starve_later_work_or_erase_backoff(self):
        base = "https://example.invalid"
        stop = threading.Event()
        claimed, pages, completed, beats = [], [], [], []

        def request(method, url, **kwargs):
            reply = {}
            if url.endswith("/layouts.json"):
                params = kwargs["params"]
                self.assertEqual(params["partition"], "0/1")
                self.assertEqual(params["limit"], worker.TASK_BATCH)
                cursor = params.get("cursor")
                pages.append(cursor)
                if len(pages) > 12:
                    self.fail("queue did not advance")
                ids, following = {
                    None: (["failed", "busy"], "empty"),
                    "empty": ([], "racing"),
                    "racing": (["racing"], "available"),
                    "available": (["a", "b"], None),
                }[cursor]
                reply = {
                    "layouts": [{"id": "portrait"}],
                    "tasks": [
                        {"runId": rid, "layoutId": "portrait", "priority": 1, "generation": 1}
                        for rid in ids if rid not in completed
                    ],
                    "next": following,
                }
            elif url.endswith("/worker"):
                beat = kwargs["json"]
                beats.append(beat)
                if beat.get("claim"):
                    rid = beat["current"]["runId"]
                    claimed.append(rid)
                    if rid == "busy":
                        raise requests.ConnectionError("retry later")
                    if rid == "racing":
                        response = requests.Response()
                        response.status_code = 409
                        raise requests.HTTPError(response=response)
                    reply = {"lease": "r" * 32}
            elif method == "PUT":
                completed.append(url.split("/")[-2])
                if len(completed) == 2:
                    stop.set()
            return Mock(json=lambda: reply)

        def render(_base, _task, _detail, _work, output, _encoder, **kwargs):
            output.write_bytes(b"mock")
            return 1000

        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(worker, "request", request),
            patch.object(worker, "report") as reports,
            patch.object(worker, "render", render),
            patch.object(worker.time, "monotonic", return_value=1000),
            patch.object(stop, "wait", return_value=False),
        ):
            folder = Path(tmp) / hashlib.sha256(base.encode()).hexdigest()[:16]
            folder.mkdir()
            (folder / "failed-portrait-1.err.sent").touch()
            worker.process_partition(worker.Connection(base), tmp, 0, 1, shutdown=stop)
        self.assertEqual(pages, [None, "empty", "racing", "available"] * 2)
        self.assertEqual(claimed, ["busy", "racing", "a", "racing", "b"])
        self.assertEqual(completed, ["a", "b"])
        self.assertTrue(beats[0]["queueMore"])
        self.assertEqual(beats[0]["queue"], 1)
        self.assertIsNone(beats[-1]["current"])
        self.assertEqual((beats[-1]["queue"], beats[-1]["backoff"], beats[-1]["failed"]), (0, 1, 1))
        reports.assert_any_call("complete", run="b", queue=0, queueMore=False, backoff=1, failed=1)

    def test_site_queue_preserves_priority_and_legacy_jobs(self):
        tasks = [
            {"runId": "1", "siteId": "west", "priority": 2},
            {"runId": "2", "siteId": "main", "priority": 1},
            {"runId": "3", "siteId": "west", "priority": 0},
            {"runId": "4", "priority": 1},
        ]
        self.assertEqual(worker.selected_jobs(tasks, 1, 0, "west"), [tasks[2], tasks[0]])
        self.assertEqual(len(worker.selected_jobs(tasks, 1, 0)), 4)
        self.assertEqual(worker.selected_jobs(tasks, 1, 0, "other"), [])
        with patch.object(worker, "partition", side_effect=AssertionError("unnecessary hash")):
            self.assertEqual(worker.selected_jobs(tasks, 1, 0), [tasks[2], tasks[1], tasks[3], tasks[0]])
        split = [worker.selected_jobs(tasks, 2, i) for i in range(2)]
        self.assertCountEqual(split[0] + split[1], tasks)

    def test_backlog_refreshes_priority_without_the_idle_poll_delay(self):
        stop = threading.Event()
        tasks = [
            {"runId": rid, "layoutId": "portrait", "priority": 1, "generation": 1}
            for rid in ("a", "b")
        ]
        seen = []

        def request(method, url, **kwargs):
            reply = {}
            if url.endswith("layouts.json"):
                reply = {
                    "layouts": [{"id": "portrait"}],
                    "tasks": [t for t in tasks if t["runId"] not in seen],
                }
            elif url.endswith("/worker") and kwargs["json"].get("claim"):
                reply = {"lease": "a" * 32}
            elif method == "PUT":
                seen.append(url.split("/")[-2])
                if len(seen) == 1:
                    tasks.append({**tasks[0], "runId": "priority", "priority": 0})
                if len(seen) == 3:
                    stop.set()
            return Mock(json=lambda: reply)

        def render(base, task, detail, work, output, encoder, **kwargs):
            kwargs["stage"]("composing")
            output.write_bytes(b"local mock")
            return 1000

        def idle(_seconds):
            if not stop.is_set():
                self.fail("Unexpected idle delay with remaining work")

        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(worker, "request", request),
            patch.object(worker, "render", render),
            patch.object(stop, "wait", side_effect=idle),
            patch.object(worker, "report") as reports,
        ):
            worker.process_partition(worker.Connection("https://example.invalid"), folder, 0, 1, shutdown=stop)
        self.assertEqual(seen, ["a", "priority", "b"])
        self.assertEqual(
            [c.kwargs["stage"] for c in reports.call_args_list if c.args[0] == "rendering"],
            ["downloading", "composing", "uploading"] * 3,
        )
        self.assertEqual(
            [c.kwargs["queue"] for c in reports.call_args_list if c.args[0] == "complete"],
            [1, 1, 0],
        )

    def test_rediscovery_preserves_another_tasks_retry_deadline(self):
        stop = threading.Event()
        polls, claimed = [], []

        def request(method, url, **kwargs):
            data = {}
            if url.endswith("layouts.json"):
                polls.append(None)
                ids = {1: ["busy", "a"], 2: ["b", "busy"], 3: ["busy"]}.get(len(polls))
                if ids is None:
                    stop.set()
                    ids = []
                data = {
                    "layouts": [{"id": "portrait"}],
                    "tasks": [
                        {"runId": rid, "layoutId": "portrait", "priority": 1, "generation": 1}
                        for rid in ids
                    ],
                }
            elif url.endswith("/worker") and kwargs["json"].get("claim"):
                rid = kwargs["json"]["current"]["runId"]
                claimed.append(rid)
                if rid == "busy":
                    raise requests.ConnectionError("temporary")
                data = {"lease": "b" * 32}
            return Mock(json=lambda: data)

        def render(_base, _task, _detail, _work, output, _encoder, **kwargs):
            output.write_bytes(b"local mock")
            return 1000

        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(worker, "request", request),
            patch.object(worker, "render", render),
            patch.object(worker.time, "monotonic", return_value=1000),
            patch.object(stop, "wait", return_value=False),
        ):
            worker.process_partition(worker.Connection("https://example.invalid"), folder, 0, 1, shutdown=stop)
        self.assertEqual(claimed, ["busy", "a", "b"])

    def test_desktop_control_is_private_and_eof_stops_the_worker(self):
        read_end, write_end = os.pipe()
        stop = threading.Event()
        with os.fdopen(read_end, "rb") as source:
            try:
                with patch.object(worker.sys, "stdin", source):
                    worker.monitor_desktop(stop)
                self.assertFalse(stat.S_ISFIFO(os.fstat(source.fileno()).st_mode))
                self.assertFalse(stop.is_set())
            finally:
                os.close(write_end)
            self.assertTrue(stop.wait(3))

    def test_media_processes_have_no_desktop_input(self):
        with patch.object(subprocess, "run", return_value=Mock(returncode=0, stdout=b"ok")) as run:
            self.assertEqual(media.run(["ffprobe", "input.mp4"]), b"ok")
            worker.probe_encoder()
            self.assertEqual(run.call_count, 2)
            for call in run.call_args_list:
                self.assertEqual(call.kwargs["stdin"], subprocess.DEVNULL)

    def test_hardware_failure_retries_same_job_on_cpu_and_stays_on_cpu(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(worker, "_current_encoder", "apple"):
            out = Path(tmp) / "movie.mp4"
            out.write_bytes(b"incomplete")
            with patch.object(worker, "render", side_effect=[RuntimeError("h264_videotoolbox device lost"), 123, 456]) as run:
                args = ("https://example.test", {"runId": "42"}, {}, Path(tmp), out, "auto")
                self.assertEqual(worker.render_auto(*args), 123)
                self.assertFalse(out.exists())
                self.assertEqual(worker.render_auto(*args), 456)
                self.assertEqual([c.args[5] for c in run.call_args_list], ["apple", "cpu", "cpu"])
            with patch.object(worker, "render", side_effect=RuntimeError("missing segment")) as invalid:
                with self.assertRaisesRegex(RuntimeError,"missing segment"):
                    worker.render_auto(*args)
                self.assertEqual(invalid.call_count,1)

    def test_failed_ffmpeg_encoder_retries_to_a_decodable_cpu_movie(self):
        # Keep the actual composition, FFmpeg process, cleanup and retry. Only
        # the hardware profile is deliberately invalidated after the probe.
        hardware = worker.probe_encoder()
        selected = hardware if hardware != "cpu" else "nvidia"
        codecs = []
        ffmpeg = media.ffmpeg

        def reject_hardware_profile(*args):
            if "-c:v" in args:
                codec = args[args.index("-c:v") + 1]
                codecs.append(codec)
                if codec != "libx264":
                    args = (*args[:-1], "-profile:v", "hcb_fault_injection", args[-1])
            return ffmpeg(*args)

        with tempfile.TemporaryDirectory() as tmp, patch.object(worker, "_current_encoder", selected):
            out = Path(tmp) / "retry.mp4"
            task = {"runId": "retry", "layout": {"canvas": {"width": 640, "height": 360}, "items": []}}
            detail = {"reactionVideos": [{"hydro": {
                "stream": "screen", "windowStartMs": 0, "windowEndMs": 1000, "segments": [],
            }}]}
            with patch.object(media, "ffmpeg", side_effect=reject_hardware_profile):
                self.assertEqual(worker.render_auto("", task, detail, Path(tmp), out, "auto"), 1000)
            self.assertEqual(worker._current_encoder, "cpu")
            self.assertEqual(len(codecs), 2)
            self.assertEqual(codecs[-1], "libx264")
            self.assertNotEqual(codecs[0], codecs[-1])
            info = json.loads(subprocess.check_output([
                "ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0",
                "-show_entries", "stream=codec_name,nb_read_frames", "-of", "json", out,
            ]))
            self.assertEqual(info["streams"][0]["codec_name"], "h264")
            self.assertEqual(int(info["streams"][0]["nb_read_frames"]), media.FPS)
            print("Encoder probe:", hardware, "fault injection:", codecs, "decoded frames:", media.FPS)

    def test_fallback_reuses_only_this_tasks_downloads(self):
        def fetch(_base, _url, dest, **_kwargs):
            dest.write_bytes(b"original")
            return dest

        def encode(*args):
            self.assertEqual(args[args.index("-i") + 1].read_bytes(), b"original")
            if "h264_videotoolbox" in args:
                raise RuntimeError("VideoToolbox device lost")
            args[-1].write_bytes(b"complete")

        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(worker, "_current_encoder", "apple"),
            patch.object(media, "download", side_effect=fetch) as downloads,
            patch.object(media, "ffmpeg", side_effect=encode) as encodes,
        ):
            task = {"layout": {
                "canvas": {"width": 64, "height": 64},
                "items": [{"kind": "screen", "x": 0, "y": 0, "width": 64, "height": 64, "z": 1}],
            }}
            detail = {"reactionVideos": [{"hydro": {
                "stream": "screen", "windowStartMs": 0, "windowEndMs": 1000,
                "segments": [{"url": "screen", "startMs": 0, "endMs": 1000}],
            }}]}
            folder = Path(tmp)
            for _ in range(2):
                worker.render_auto("", task, detail, folder, folder / "result.mp4", "auto")
            self.assertEqual(downloads.call_count, 2)
            self.assertEqual(encodes.call_count, 3)

    def test_new_connection_file_and_legacy_environment(self):
        base = "https://hydro.example" + API_PATH
        code = connection_code(base)
        with (
            tempfile.TemporaryDirectory() as folder,
            chdir(folder),
            patch.dict(os.environ, {}, clear=True),
        ):
            Path(".env").write_text(
                "# media desk\nHYDRO_MEDIA_CONNECTION='" + code + "' # current key\n"
            )
            conn = connection.load_connection()
            self.assertEqual((conn.base, conn.token), (base, TEST_KEY))
            self.assertNotIn(TEST_KEY, repr(conn))
            self.assertNotIn(code, repr(conn))
            Path(".env").unlink()
            with self.assertRaisesRegex(ValueError, "Set HYDRO_MEDIA_CONNECTION"):
                connection.load_connection()
            legacy = "https://old.example/reactions-api/legacyKey"
            with patch.dict(os.environ, {"HYDRO_REACTIONS_API": legacy}):
                self.assertEqual(connection.load_connection().base, legacy)
                self.assertFalse(connection.load_connection().token)

    def test_rejects_invalid_connection_without_echo(self):
        base = "https://hydro.example" + API_PATH
        for code in [
            connection_code(base, v=2),
            connection_code(base, id="0" * 24),
            connection_code(base + "?debug=1"),
            connection_code("file:///tmp/" + MACHINE),
            connection_code(
                "https://example.org/d/bad/contest/x/reactions-api/workers/" + MACHINE
            ),
            connection_code(base.replace("://", "://someone@")),
            "hydro-reactions:@invalid",
        ]:
            with (
                self.subTest(codeLength=len(code)),
                self.assertRaises(ValueError) as raised,
            ):
                connection.parse_connection(code)
            self.assertNotIn(code, str(raised.exception))
            self.assertNotIn(TEST_KEY, str(raised.exception))

    def test_log_redaction(self):
        base = "https://example.org" + API_PATH
        code = connection_code(base)
        message = connection.safe_error(
            RuntimeError(
                f"{code} {TEST_KEY} https://store/object?X-Amz-Signature=storage-secret"
                " https://relay.example/v1/media?ticket=media-secret&expires=1700000000"
            ),
            connection.parse_connection(code),
        )
        for secret in (code, TEST_KEY, "storage-secret", "media-secret", "1700000000"):
            self.assertNotIn(secret, message)

    def test_icpc_decoration_changes_only_the_footer(self):
        from PIL import Image, ImageChops

        if (Path(__file__).resolve().parent / "hydro_worker.py").exists():
            import hydro_template as template
        else:
            from reactions_generator import hydro_template as template
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            replacement = folder / "strip.png"
            Image.new("RGB", (90, 110), "cyan").save(replacement)
            with Image.open(template.PORTRAIT) as source, Image.open(template.backdrop(folder, replacement)) as rendered:
                changed = ImageChops.difference(source.convert("RGB"), rendered)
                self.assertEqual(changed.getbbox(), (0, 1728, 1080, 1920))
                self.assertEqual(rendered.getpixel((0, 1728)), (0, 255, 255))

    @unittest.skipUnless(importlib.util.find_spec("reactions_generator"), "requires the packaged upstream renderer")
    def test_sparse_icpc_animation_keeps_every_frame_at_its_original_time(self):
        from reactions_generator import hydro_template as template

        start, fps, reveal = 1000, 30, 71
        detail = {
            "team": {"displayName": "示例队", "rankBefore": 123, "rankAfter": 4},
            "problem": {"letter": "C"}, "time": 1360,
            "judgedAtMs": start + round(reveal * 1000 / fps),
            "result": {"verdict": {"shortName": "AC", "isAccepted": True}},
        }
        card = template.submission_card(detail, None, reveal, fps)
        self.assertEqual(card.time_to_string(0), "00:00:00")
        self.assertEqual(card.time_to_string(reveal), "00:00:01")
        sequence = template.CardFrames(card, reveal + 10)
        self.assertLess(len(sequence.frames), (reveal + 11) // 2)
        previous = None
        for frame in range(reveal + 11):
            pixels = card.render_frame(frame).tobytes()
            if frame not in sequence.frames:
                self.assertEqual(pixels, previous)
            previous = pixels
        with tempfile.TemporaryDirectory() as tmp:
            result = template.animated_card(Path(tmp), detail, None, start, 3, fps)
            frames = json.loads(media.run([
                "ffprobe", "-v", "error", "-select_streams", "v:0",
                "-show_entries", "frame=pts_time", "-of", "json", str(result)
            ]))["frames"]
            self.assertEqual(
                [round(float(frame["pts_time"]) * fps) for frame in frames],
                sequence.frames,
            )

    @unittest.skipUnless(importlib.util.find_spec("reactions_generator"), "requires the packaged upstream renderer")
    def test_fixed_templates_encode_both_sources_and_the_upstream_card(self):
        import io

        from PIL import Image
        from reactions_generator import hydro_template as template

        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            assets = {}
            streams = []
            for kind, color in (("screen", "blue"), ("webcam", "red")):
                source = folder / (kind + ".mp4")
                subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                                f"color=c={color}:s=96x54:r=24", "-t", "1", "-c:v", "libx264", str(source)], check=True)
                assets[kind] = source
                streams.append({"hydro": {"stream": kind, "windowStartMs": 1000, "windowEndMs": 2000,
                                          "segments": [{"url": kind, "startMs": 1000, "endMs": 2000}]}})
            detail = {"team": {"displayName": "示例队", "rankBefore": 8, "rankAfter": 4},
                      "problem": {"letter": "A"}, "result": {"verdict": {"shortName": "AC", "isAccepted": True}},
                      "time": 60000, "judgedAtMs": 1500, "reactionVideos": streams}
            card = template.submission_card(detail, None, 15, 30)
            hardware = worker.probe_encoder()
            encoders = ["cpu"] if hardware == "cpu" else ["cpu", hardware]
            print("Testing full portrait and landscape composition on", encoders, flush=True)
            for orientation, encoder in [(o, e) for o in ("icpc-portrait", "icpc-landscape") for e in encoders]:
                working = folder / (orientation + "-" + encoder)
                working.mkdir()
                target = working / "result.mp4"
                with patch.object(media, "download", side_effect=lambda _, url, dest, **kwargs: assets[url]):
                    duration = media.render("http://localhost", {"layout": {"template": orientation}}, detail, working, target, encoder)
                self.assertEqual(duration, 1000)
                layers = {item["kind"]: item for item in template.rectangles(orientation)}
                for frame in (3, 24):
                    data = subprocess.check_output(["ffmpeg", "-loglevel", "error", "-i", str(target),
                        "-vf", f"select=eq(n\\,{frame})", "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"])
                    with Image.open(io.BytesIO(data)) as output:
                        self.assertEqual(output.size, (1080, 1920) if orientation.endswith("portrait") else (1920, 1080))
                        for kind, channel in (("screen", 2), ("webcam", 0)):
                            item = layers[kind]
                            x, y = item["x"] + item["width"] // 2, item["y"] + item["height"] // 2
                            self.assertGreater(output.getpixel((x, y))[channel], 230)
                        item = layers["card"]
                        expected = card.render_frame(frame).getpixel((500, 100))[:3]
                        actual = output.getpixel((item["x"] + 500, item["y"] + 100))[:3]
                        self.assertLess(max(abs(a-b) for a,b in zip(actual, expected)), 14)

    def test_timeline(self):
        a = {"startMs": 900, "endMs": 1400}
        b = {"startMs": 1350, "endMs": 1500}
        c = {"startMs": 1700, "endMs": 2300}
        self.assertEqual(
            list(media.timeline([c, b, a], 1000, 2000)),
            [(a, 100, 400), (b, 50, 100), (None, 0, 200), (c, 0, 300)],
        )

    def test_short_spans_round_only_the_cumulative_cut_points(self):
        parts = [{"startMs": i, "endMs": i + 11} for i in range(0, 1000, 11)]
        for fps in (25, 30):
            spans = list(media.frame_spans(parts, 0, 1000, fps))
            self.assertEqual(sum(length for _, _, length in spans), fps)
            self.assertEqual(list(media.frame_spans([], 0, 1, fps)), [(None, 0, 1)])

    def test_overlaps_and_fractional_slivers_do_not_download_unused_media(self):
        task = {"layout": {
            "canvas": {"width": 320, "height": 180},
            "items": [{"kind": "screen", "x": 0, "y": 0, "width": 320, "height": 180, "z": 1}],
        }}
        detail = {"reactionVideos": [{"hydro": {
            "stream": "screen", "windowStartMs": 0, "windowEndMs": 1000,
            "segments": [
                {"url": "before", "startMs": -1000, "endMs": -10},
                {"url": "uses", "startMs": 0, "endMs": 990},
                {"url": "overlap", "startMs": 20, "endMs": 970},
                {"url": "tiny", "startMs": 990, "endMs": 1000},
            ],
        }}]}
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(media, "download", return_value=Path("clip")) as download,
            patch.object(media, "ffmpeg") as encode,
        ):
            media.render("", task, detail, Path(tmp), Path(tmp) / "sample.mp4")
            self.assertEqual([c.args[1] for c in download.call_args_list], ["uses"])
            encode.assert_called_once()

    def test_historical_card_respects_field_mask_and_exact_verdict_boundary(self):
        from PIL import Image

        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            item = {"kind": "card", "x": 0, "y": 0, "width": 240, "height": 150, "z": 0}
            layout = {
                "canvas": {"width": 240, "height": 150}, "items": [item],
                "card": {"fields": ["team", "verdict"]},
            }
            detail = {
                "team": {"displayName": "示例", "rankBefore": 10, "rankAfter": 3},
                "problem": {"letter": "F"}, "judgedAtMs": 401,
                "result": {"verdict": {"shortName": "AC", "isAccepted": True}},
                "reactionVideos": [{"hydro": {
                    "stream": "screen", "windowStartMs": 0, "windowEndMs": 1000, "segments": [],
                }}],
            }
            masked = copy.deepcopy(detail)
            masked["team"].update(rankAfter=13, organization={"displayName": "hidden"})
            masked["problem"] = {"letter": "B", "color": "#00ff00"}
            masked["time"] = 1234000
            def pixels(data, index):
                path = media.graphic(folder, index, item, layout, data, folder / "absent.png", media.FONT)
                with Image.open(path) as image:
                    return image.tobytes()

            self.assertEqual(pixels(masked, 1), pixels(detail, 2))
            out = folder / "card.mp4"
            media.render("", {"layout": layout}, detail, folder, out)
            colors = media.ffmpeg(
                "-i", out, "-vf", "format=rgb24,crop=1:1:164:75", "-f", "rawvideo", "pipe:1"
            )
            # A result at 401 ms must first appear at frame 11 (440 ms).
            self.assertEqual([r < g for r, g in zip(colors[::3], colors[1::3])],
                             [False] * 11 + [True] * 14)

    def test_mixed_audio_one_frame_splice_gap_and_short_fragment(self):
        # Red has no audio. Blue is shorter than the second advertised shot,
        # so its last frame must hold while its sound falls back to silence.
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            for name in ("red", "blue"):
                sound = ["-f", "lavfi", "-i", "sine=sample_rate=44100:duration=0.2"]
                media.ffmpeg(
                    "-f", "lavfi", "-i", f"color=c={name}:s=96x54:r=25:d=0.2",
                    *(sound if name == "blue" else []),
                    "-c:v", "libx264", "-c:a", "aac", folder / f"{name}.mp4"
                )
            task = {"layout": {
                "canvas": {"width": 96, "height": 54},
                "background": {"color": "#000000"},
                "items": [{"kind": "webcam", "x": 0, "y": 0, "width": 96, "height": 54, "z": 1}],
            }}
            detail = {"reactionVideos": [{"hydro": {
                "stream": "webcam", "windowStartMs": 0, "windowEndMs": 1000,
                "segments": [
                    {"url": "blue", "startMs": 0, "endMs": 200},
                    {"url": "red", "startMs": 200, "endMs": 240},
                    {"url": "blue", "startMs": 400, "endMs": 800},
                    {"url": "red", "startMs": 800, "endMs": 1000},
                ],
            }}]}
            for limit in (media.DIRECT_SPANS, 2):
                output = folder / f"joined-{limit}.mp4"
                with (
                    self.subTest(batch=limit),
                    patch.object(media, "DIRECT_SPANS", limit),
                    patch.object(media, "download", side_effect=lambda _, url, dest, **kw: folder / f"{url}.mp4"),
                    patch.object(media, "has_audio", wraps=media.has_audio) as probes,
                ):
                    media.render("", task, detail, folder, output)
                    self.assertEqual(probes.call_count, 2)
                    pixels = media.ffmpeg(
                        "-i", output, "-vf", "format=rgb24,crop=1:1:32:32",
                        "-an", "-f", "rawvideo", "pipe:1"
                    )
                    sequence = "".join(
                        "r" if r > 175 else "b" if b > 175 else "-"
                        for r, b in zip(pixels[::3], pixels[2::3])
                    )
                    self.assertEqual(sequence, "bbbbb" + "r" + "----" + "b" * 10 + "r" * 5)
                    samples = array("h", media.ffmpeg(
                        "-i", output, "-vn", "-ac", 1, "-ar", 48000, "-f", "s16le", "pipe:1"
                    ))
                    for ms, expected in ((100, True), (300, False), (500, True), (700, False), (900, False)):
                        at = ms * 48
                        amplitude = max(abs(v) for v in samples[at - 1000:at + 1000])
                        self.assertEqual(amplitude > 300, expected, (ms, amplitude))

    def test_partition(self):
        self.assertEqual(worker.partition("abc", 3), worker.partition("abc", 3))
        self.assertEqual({worker.partition(str(i), 2) for i in range(20)}, {0, 1})

    def test_asset_url(self):
        with self.assertRaises(ValueError):
            media.download("https://contest.test/d/a", "file:///tmp/a", Path("unused"))

    def test_download_retries_only_transient_failures(self):
        hits = {"missing": 0, "busy": 0}

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                name = "missing" if "missing" in self.path else "busy"
                hits[name] += 1
                if name == "missing" or hits[name] < 2:
                    self.send_response(404 if name == "missing" else 503)
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"ok")

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_address[1]}/d/system/contest/{CONTEST}"
        try:
            with tempfile.TemporaryDirectory() as root, patch.object(media.time, "sleep"):
                with self.assertRaises(media.requests.HTTPError):
                    media.download(base + "/a", base + "/files/assets/missing", Path(root) / "a")
                self.assertEqual(hits["missing"], 1)
                media.download(base + "/a", base + "/files/assets/busy", Path(root) / "b")
                self.assertEqual(hits["busy"], 2)
                self.assertEqual((Path(root) / "b").read_bytes(), b"ok")
        finally:
            server.shutdown()
            server.server_close()

    def test_R20_offline_failure_report_does_not_blacklist_a_pending_task(self):
        job = {"runId": "abc", "layoutId": "portrait", "generation": 1, "priority": 1}
        catalog = {"tasks": [job], "layouts": [{"id": "portrait"}]}
        errors = []

        def request(method, url, **kwargs):
            reply = {}
            if url.endswith("/layouts.json"):
                reply = catalog
            elif url.endswith("/worker") and kwargs["json"].get("claim"):
                reply = {"lease": "a" * 32}
            elif url.endswith("/error"):
                errors.append(kwargs["json"])
                if len(errors) == 1:
                    raise requests.ConnectionError("test offline")
            return Mock(json=lambda: reply)

        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(worker, "request", request),
            patch.object(
                worker, "render", side_effect=RuntimeError("test render failure")
            ) as render,
        ):
            # First delivery fails, the next lease retries, subsequent polls skip the acknowledged error.
            for _ in range(3):
                try:
                    worker.process_partition(
                        worker.Connection("https://example.invalid"),
                        Path(folder),
                        0,
                        1,
                        once=True,
                        with_sound=False,
                    )
                except RuntimeError as exc:
                    self.assertEqual(str(exc), "test render failure")
            self.assertEqual(len(errors), 2)
            self.assertEqual(errors[0], errors[1])
            render.assert_called_once()
            job["generation"] += 1
            with self.assertRaisesRegex(RuntimeError, "test render failure"):
                worker.process_partition(worker.Connection("https://example.invalid"), Path(folder), 0, 1, once=True, with_sound=False)
            self.assertEqual(render.call_count, 2)
            self.assertEqual(errors[-1]["generation"], 2)

    def test_render_upload_and_retry(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            segment = folder / "red.mp4"
            media.ffmpeg(
                "-f",
                "lavfi",
                "-i",
                "color=c=red:s=64x64:r=25:d=1",
                "-f",
                "lavfi",
                "-i",
                "sine=duration=1",
                "-shortest",
                "-c:v",
                "libx264",
                "-c:a",
                "aac",
                segment,
            )
            layout = {
                "id": "square",
                "canvas": {"width": 128, "height": 128},
                "background": {"color": "#000000"},
                "card": {
                    "fields": ["team", "verdict"],
                    "text": "#ffffff",
                    "primary": "#294060",
                },
                "items": [
                    {
                        "id": "cam",
                        "kind": "webcam",
                        "x": 0,
                        "y": 0,
                        "width": 64,
                        "height": 64,
                        "z": 0,
                        "fit": "cover",
                    },
                    {
                        "id": "card",
                        "kind": "card",
                        "x": 0,
                        "y": 64,
                        "width": 128,
                        "height": 64,
                        "z": 1,
                    },
                ],
            }
            task = {
                "layout": layout,
                "runId": "abc",
                "layoutId": "square",
                "priority": 0,
                "generation": 1,
            }

            def video(blob):
                return {
                    "type": "Video",
                    "hydro": {
                        "stream": "webcam",
                        "windowStartMs": 100,
                        "windowEndMs": 2100,
                        "segments": [
                            {"url": blob, "startMs": 0, "endMs": 900},
                            {"url": blob, "startMs": 1300, "endMs": 2200},
                        ],
                    },
                }

            writes = []
            beats = []
            observed = []
            result_leases = []
            fixture_lease = "l" * 32
            media_path = API_PATH + "/files/segments/testsegment"

            class Server(BaseHTTPRequestHandler):
                def log_message(self, *args):
                    pass

                def send_blob(self, status, data):
                    self.send_response(status)
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)

                def do_GET(self):
                    observed.append((self.path, self.headers.get("Authorization")))
                    if self.path == media_path:
                        self.send_response(302)
                        self.send_header("Location", "/storage/temporary")
                        self.end_headers()
                        return
                    if self.path == "/storage/temporary":
                        self.send_blob(200, segment.read_bytes())
                        return
                    data = (
                        {"layouts": [layout], "tasks": [task]}
                        if self.path.split("?", 1)[0].endswith("layouts.json")
                        else {
                            "judgedAtMs": 1250,
                            "team": {"displayName": "示例队伍", "organization": {}},
                            "problem": {"letter": "A"},
                            "result": {"verdict": {"shortName": "AC"}},
                            "reactionVideos": [video(media_path)],
                        }
                    )
                    self.send_blob(200, json.dumps(data).encode())

                def do_POST(self):
                    observed.append((self.path, self.headers.get("Authorization")))
                    beats.append(
                        json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                    )
                    response = {"lease": fixture_lease} if beats[-1].get("claim") else {}
                    self.send_blob(200, json.dumps(response).encode())

                def do_PUT(self):
                    observed.append((self.path, self.headers.get("Authorization")))
                    result_leases.append(self.headers.get("X-Hydro-Reaction-Lease"))
                    writes.append(self.rfile.read(int(self.headers["Content-Length"])))
                    self.send_blob(503 if len(writes) == 1 else 200, b"{}")

            server = ThreadingHTTPServer(("127.0.0.1", 0), Server)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with patch.object(worker.time, "sleep", return_value=None):
                    worker.process_partition(
                        connection_code(
                            f"http://127.0.0.1:{server.server_port}" + API_PATH
                        ),
                        folder,
                        0,
                        1,
                        once=True,
                        with_sound=False,
                    )
            finally:
                server.shutdown()
                server.server_close()
                thread.join()
            self.assertIn(("/storage/temporary", None), observed)
            for path, auth in observed:
                self.assertNotIn(TEST_KEY, path)
                if path.startswith(API_PATH + "/"):
                    self.assertEqual(auth, "Bearer " + TEST_KEY, path)
            final = next(folder.glob("*/*.mp4"))
            for body in writes:
                self.assertIn(final.read_bytes(), body)
            self.assertEqual(len(writes), 2)
            self.assertEqual(result_leases, [fixture_lease, fixture_lease])
            self.assertTrue(any(b["current"] for b in beats))
            info = json.loads(
                media.run(
                    [
                        "ffprobe",
                        "-v",
                        "error",
                        "-show_streams",
                        "-show_format",
                        "-of",
                        "json",
                        str(final),
                    ]
                )
            )
            self.assertEqual(
                [(s["codec_type"], s["codec_name"]) for s in info["streams"]],
                [("video", "h264"), ("audio", "aac")],
            )
            self.assertAlmostEqual(float(info["format"]["duration"]), 2, delta=0.08)
            self.assertLess(
                final.read_bytes().index(b"moov"), final.read_bytes().index(b"mdat")
            )
            for at, red in [(0.24, True), (1.00, False), (1.60, True)]:
                pixel = media.ffmpeg(
                    "-ss",
                    at,
                    "-i",
                    final,
                    "-frames:v",
                    1,
                    "-vf",
                    "format=rgb24,crop=1:1:32:32",
                    "-f",
                    "rawvideo",
                    "pipe:1",
                )
                self.assertEqual(pixel[0] > 160 and pixel[1] < 65, red, (at, pixel))


if __name__ == "__main__":
    unittest.main()
