"""Reaction renderer started by HCB Desktop over its private input pipe."""

from __future__ import annotations

import errno
import hashlib
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import NamedTuple
from urllib.parse import quote

import requests

if __package__:
    from .hydro_connection import Connection, load_connection, safe_error
    from .hydro_render import render
else:
    from hydro_connection import Connection, load_connection, safe_error
    from hydro_render import render

VERSION = "1.4.3"
TASK_BATCH = 8
SAFE_ID = re.compile(r"[a-zA-Z0-9_-]{1,100}")
HERE = Path(__file__).resolve().parent


def sound_file(name):
    candidate = HERE / "example" / name
    return candidate if candidate.is_file() else Path("example") / name


def partition(key, count):
    return int.from_bytes(hashlib.sha256(key.encode()).digest(), "big") % count


def request(method, url, *, source=None, attempts=4, secret="", lease="", **kwargs):
    headers = {
        "X-Hydro-Reaction-Template": "icpc-v1",
        "Referer": url,
        "Accept": "application/json",
    }
    if secret:
        if "/reactions/desktop/" in url:
            headers["X-HCB-Desktop"] = secret
        else:
            headers["Authorization"] = "Bearer " + secret
    if lease:
        headers["X-Hydro-Reaction-Lease"] = lease
    kwargs.update(headers=headers, allow_redirects=False)
    for index in range(attempts):
        try:
            if source:
                headers["Content-Type"] = "video/mp4"
                with source.open("rb") as content:
                    response = requests.request(
                        method,
                        url,
                        data=content,
                        timeout=(10, 180),
                        **kwargs,
                    )
            else:
                response = requests.request(method, url, timeout=(10, 45), **kwargs)
            if 300 <= response.status_code < 400:
                response.close()
                raise requests.RequestException(
                    "Unexpected redirection from the media API"
                )
            if (
                response.status_code < 500
                and response.status_code != 429
                or index + 1 == attempts
            ):
                response.raise_for_status()
                return response
            response.close()
        except (requests.ConnectionError, requests.Timeout):
            if index + 1 == attempts:
                raise
        time.sleep(2**index)


def selected_jobs(tasks, total_workers, worker_id, site_id=""):
    # Desktop runs a single partition. Hashing every run in the queue on
    # every refresh would always yield the very same bucket.
    single = total_workers == 1 and worker_id == 0
    return sorted(
        (
            job
            for job in tasks
            if (not site_id or job.get("siteId") == site_id)
            and (single or partition(str(job["runId"]), total_workers) == worker_id)
        ),
        key=lambda job: job["priority"],
    )


class Retry(NamedTuple):
    generation: int
    deadline: float
    attempts: int


class LocalQueue:
    def __init__(self, folder):
        self.folder = folder
        self.retries = {}
        self.failed = set()

    def begin_scan(self):
        self.failed.clear()
        # A page is not an inventory. Keep retries even when temporarily
        # absent, but bound the lifetime of history for vanished tasks.
        now = time.monotonic()
        self.retries = {
            key: retry
            for key, retry in self.retries.items()
            if now <= retry.deadline + 300
        }

    def runnable(self, jobs):
        now = time.monotonic()
        ready = []
        for job in jobs:
            rid, lid = str(job["runId"]), str(job["layoutId"])
            if not SAFE_ID.fullmatch(rid) or not SAFE_ID.fullmatch(lid):
                raise ValueError("Invalid task ID")
            identity = (rid, lid)
            generation = int(job["generation"])
            key = f"{rid}-{lid}-{generation}"
            if (self.folder / (key + ".sent")).exists():
                self.retries.pop(identity, None)
                continue
            if (self.folder / (key + ".err.sent")).exists():
                self.acknowledge_failure(identity)
                continue
            retry = self.retries.get(identity)
            if retry and retry.generation != generation:
                self.retries.pop(identity)
            elif retry and retry.deadline > now:
                continue
            ready.append((job, key))
        return ready

    def defer(self, identity, generation, seconds=None):
        retry = self.retries.get(identity)
        attempts = retry.attempts + 1 if retry else 1
        delay = seconds or min(300, 15 * (2 ** min(attempts - 1, 4)))
        self.retries[identity] = Retry(generation, time.monotonic() + delay, attempts)

    def acknowledge_failure(self, identity):
        self.failed.add(identity)
        self.retries.pop(identity, None)

    def status(self, ready, cursor):
        now = time.monotonic()
        return {
            "queue": ready,
            "queueMore": bool(cursor),
            "backoff": sum(retry.deadline > now for retry in self.retries.values()),
            "failed": len(self.failed),
        }


def process_partition(
    base,
    out,
    worker_id,
    total_workers,
    encoder="cpu",
    poll=3,
    once=False,
    with_sound=True,
    shutdown=None,
    site_id="",
):
    if not (total_workers > 0 and 0 <= worker_id < total_workers and poll > 0):
        raise ValueError("Invalid partition or poll interval")
    connection = base if isinstance(base, Connection) else load_connection(base)
    base = connection.base
    namespace = hashlib.sha256(base.encode()).hexdigest()[:16]
    folder = Path(out) / namespace
    folder.mkdir(parents=True, exist_ok=True)
    name = f"{socket.gethostname()}-{worker_id}"
    state = {
        "name": name,
        "version": VERSION,
        "template": "icpc-v1",
        "partition": f"{worker_id}/{total_workers}",
        "siteId": site_id,
    }
    query = {"partition": state["partition"], "siteId": site_id, "limit": TASK_BATCH}
    cursor = None
    queue = LocalQueue(folder)
    counts = queue.status(0, cursor)
    shutdown = shutdown or threading.Event()
    stop = threading.Event()
    endpoint = base + "/reactions"
    active = None

    def api(method, url, **kwargs):
        return request(method, url, secret=connection.token, **kwargs)

    def announce():
        current, lease = active or (None, "")
        api(
            "POST",
            endpoint + "/worker",
            json={**state, **counts, "current": current},
            lease=lease,
            attempts=1,
        )

    def heartbeats():
        while not stop.wait(15):
            try:
                announce()
            except requests.RequestException as exc:
                print(safe_error(exc, connection), file=sys.stderr, flush=True)

    thread = threading.Thread(target=heartbeats, daemon=True)
    thread.start()

    def report_failure(endpoint, identity, generation, lease, error, message):
        # A local error is pending until the server acknowledges this generation.
        if not error.exists():
            error.write_text(message, encoding="utf-8")
        try:
            api(
                "POST",
                endpoint + "/error",
                lease=lease,
                json={"generation": generation, "error": message},
            )
        except requests.RequestException as exc:
            print(safe_error(exc, connection), file=sys.stderr, flush=True)
            return False
        error.with_suffix(".err.sent").touch()
        queue.acknowledge_failure(identity)
        return True

    try:
        while not shutdown.is_set():
            rediscover = False
            try:
                if not cursor:
                    queue.begin_scan()
                params = {**query, "cursor": cursor} if cursor else query
                catalog = api("GET", endpoint + "/layouts.json", params=params).json()
                if cursor and catalog.get("next") == cursor:
                    raise ValueError("Repeated render queue cursor")
                cursor = catalog.get("next")
                layouts = {
                    str(v.get("id", v.get("_id"))): v for v in catalog["layouts"]
                }
                # Old servers ignore the query and return an unpaged contest feed.
                jobs = selected_jobs(catalog["tasks"], total_workers, worker_id, site_id)
                ready = queue.runnable(jobs)
                if not ready and cursor:
                    continue
                counts = queue.status(len(ready), cursor)
                report("idle", **counts)
                announce()
                succeeded = False
                for index, (job, key) in enumerate(ready):
                    if shutdown.is_set():
                        return
                    rid, lid = str(job["runId"]), str(job["layoutId"])
                    identity = (rid, lid)
                    generation = int(job["generation"])
                    error = folder / (key + ".err")
                    marker = folder / (key + ".ready")
                    done = folder / (key + ".sent")
                    current = {
                        "runId": rid,
                        "layoutId": lid,
                        "generation": generation,
                    }
                    result = endpoint + f"/results/{rid}/{lid}"
                    output = folder / (key + ".mp4")
                    succeeded = False
                    lease = ""
                    counts = queue.status(len(ready) - index - 1, cursor)

                    def progress(stage):
                        report("rendering", stage=stage, run=rid, **counts)

                    try:
                        claim = api(
                            "POST",
                            endpoint + "/worker",
                            json={**state, **counts, "current": current, "claim": True},
                            attempts=1,
                        )
                        lease = claim.json().get("lease")
                        if not isinstance(lease, str) or not re.fullmatch(
                            r"[A-Za-z0-9_-]{32}", lease
                        ):
                            raise requests.RequestException(
                                "Upgrade the Hydro plugin to receive a task lease"
                            )
                        active = (current, lease)
                        if error.exists():
                            message = safe_error(
                                error.read_text(encoding="utf-8"), connection
                            )
                            if not report_failure(
                                result, identity, generation, lease, error, message
                            ):
                                queue.defer(identity, generation, 60)
                            continue
                        if not (output.exists() and marker.exists()):
                            progress("downloading")
                            detail = api(
                                "GET", endpoint + "/fullRuns/" + quote(rid)
                            ).json()
                            layout = job.get("layout") or layouts[lid]
                            sound_name = (
                                "success.mp3"
                                if detail.get("result", {})
                                .get("verdict", {})
                                .get("isAccepted")
                                else "fail.mp3"
                            )
                            with tempfile.TemporaryDirectory(dir=folder) as temp:
                                work = Path(temp)
                                duration = render_auto(
                                    base,
                                    {**job, "layout": layout},
                                    detail,
                                    work,
                                    work / "out.mp4",
                                    encoder,
                                    secret=connection.token,
                                    stage=progress,
                                    sound=sound_file(sound_name)
                                    if with_sound
                                    else None,
                                )
                                os.replace(work / "out.mp4", output)
                            marker.write_text(str(duration))
                        progress("uploading")
                        api(
                            "PUT",
                            result,
                            source=output,
                            lease=lease,
                            params={
                                "generation": generation,
                                "durationMs": int(marker.read_text()),
                                "codec": "h264",
                            },
                        )
                        report("complete", run=rid, **counts)
                        done.touch()
                        queue.retries.pop(identity, None)
                        if not once:
                            output.unlink(missing_ok=True)
                            marker.unlink(missing_ok=True)
                        succeeded = True
                    except requests.RequestException as exc:
                        if not active and exc.response is not None and exc.response.status_code == 409:
                            # A competing renderer won. This is not a local retry.
                            continue
                        # The encoded file stays available for a retry after an upload/network interruption;
                        # back off per-job so one broken item cannot starve other queued renders.
                        print(safe_error(exc, connection), file=sys.stderr, flush=True)
                        if once:
                            raise
                        queue.defer(identity, generation)
                    except OSError as exc:
                        message = safe_error(exc, connection)
                        print(message, file=sys.stderr, flush=True)
                        if once:
                            raise
                        if (
                            exc.errno in (errno.ENOSPC, errno.EDQUOT)
                            or active
                            and not report_failure(
                                result, identity, generation, lease, error, message
                            )
                        ):
                            queue.defer(identity, generation, 60)
                    except (
                        RuntimeError,
                        ValueError,
                        KeyError,
                        TypeError,
                        subprocess.TimeoutExpired,
                    ) as exc:
                        if not active:
                            raise
                        message = safe_error(exc, connection)
                        if not report_failure(
                            result, identity, generation, lease, error, message
                        ):
                            queue.defer(identity, generation, 60)
                        if once:
                            raise
                    finally:
                        active = None
                        counts = queue.status(len(ready) - index - 1, cursor)
                    if succeeded and not once:
                        rediscover = counts["queue"] > 0 or bool(cursor)
                        cursor = None
                        break  # Rediscover priority after each completed render.
                if cursor:
                    continue
                if ready and not rediscover:
                    if not succeeded:
                        report("idle", **counts)
                    announce()
                if once:
                    return
            except (requests.RequestException, ValueError, OSError) as exc:
                if once:
                    raise
                cursor = None
                counts = queue.status(0, cursor)
                report("retry", **counts)
                print(safe_error(exc, connection), file=sys.stderr, flush=True)
            # Skip the idle poll delay only after a successful handoff when
            # more work is pending. Empty, busy and error queues still back off.
            if not rediscover:
                shutdown.wait(poll)
    finally:
        stop.set()
        thread.join(timeout=1)


_reporting = False
_current_encoder = None


def report(status, **details):
    if _reporting:
        print(
            json.dumps({"status": status, "encoder": _current_encoder, **details}),
            flush=True,
        )


def probe_encoder():
    candidates = ["apple"] if sys.platform == "darwin" else ["nvidia", "qsv", "amd"]
    for name in candidates:
        codec = {
            "apple": "h264_videotoolbox",
            "nvidia": "h264_nvenc",
            "qsv": "h264_qsv",
            "amd": "h264_amf",
        }[name]
        result = subprocess.run(
            [
                "ffmpeg",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=black:s=640x360:r=25",
                "-frames:v",
                "2",
                "-pix_fmt",
                "yuv420p",
                "-c:v",
                codec,
                "-f",
                "null",
                "-",
            ],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=20,
            check=False,
        )
        if result.returncode == 0:
            return name
    return "cpu"


def render_auto(base, task, detail, work, output, encoder, **kwargs):
    global _current_encoder
    if encoder != "auto":
        return render(base, task, detail, work, output, encoder, **kwargs)
    actual = _current_encoder or "cpu"
    if actual != "cpu":
        # Retry from the same already-downloaded originals. This cache never
        # leaves the current lease or its temporary directory.
        kwargs["asset_cache"] = {}
    try:
        return render(base, task, detail, work, output, actual, **kwargs)
    except (RuntimeError, subprocess.TimeoutExpired) as error:
        if actual == "cpu" or not re.search(
            r"nvenc|videotoolbox|\bqsv\b|h264_qsv|h264_amf|cuda|device (?:lost|failed)|opening (?:output )?encoder|hardware encoder",
            str(error),
            re.IGNORECASE,
        ):
            raise
        _current_encoder = "cpu"
        report("fallback", run=str(task.get("runId", "")))
        output.unlink(missing_ok=True)
        with tempfile.TemporaryDirectory(dir=work) as folder:
            return render(base, task, detail, Path(folder), output, "cpu", **kwargs)


def monitor_desktop(stop):
    # The first line is the grant. Only this monitor may read the pipe after
    # that. A blocking read on Windows stdin can also block libraries that
    # inspect the same CRT descriptor while loading an encoder.
    source = sys.stdin.fileno()
    control = os.dup(source)
    try:
        with open(os.devnull, "rb") as empty:
            os.dup2(empty.fileno(), source)
    except BaseException:
        os.close(control)
        raise

    def wait_for_close():
        try:
            os.read(control, 1)
        finally:
            os.close(control)
            stop.set()

    threading.Thread(target=wait_for_close, daemon=True).start()


def desktop():
    global _reporting, _current_encoder
    _reporting = True
    root = Path(getattr(sys, "_MEIPASS", HERE))
    os.environ["PATH"] = str(root / "bin") + os.pathsep + os.environ.get("PATH", "")
    os.chdir(root)
    if hasattr(os, "nice"):
        os.nice(8)
    cfg = json.loads(sys.stdin.readline())
    if cfg.get("check"):
        for tool in ("ffmpeg", "ffprobe"):
            subprocess.run([tool, "-version"], stdout=subprocess.DEVNULL, check=True)
        report("ready", hardware=probe_encoder())
        return
    if not re.fullmatch("[a-f0-9]{64}", cfg["proof"]):
        raise ValueError("Missing Desktop session")
    if not re.fullmatch(
        r"https?://[^/?#@]+/d/[\w.-]+/contest/[a-f0-9]{24}/reactions/desktop",
        cfg["base"],
    ):
        raise ValueError("Invalid contest")
    stop = threading.Event()

    monitor_desktop(stop)
    report("probe")
    try:
        _current_encoder = probe_encoder()
    except subprocess.TimeoutExpired:
        _current_encoder = "cpu"
    report("idle", queue=0)
    process_partition(
        Connection(cfg["base"], cfg["proof"]),
        cfg["out"],
        0,
        1,
        encoder="auto",
        shutdown=stop,
        site_id=cfg.get("siteId") or os.environ.get("HCB_RENDER_SITE", "").strip(),
    )


if __name__ == "__main__":
    desktop()
