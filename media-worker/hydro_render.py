"""Compose a Hydro layout in contest time. Only the media machine runs FFmpeg."""

from __future__ import annotations

import concurrent.futures
import json
import math
import re
import subprocess
import time
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import requests
from PIL import Image, ImageColor, ImageDraw, ImageFont

FPS = 25
FONT = Path(__file__).resolve().parent / "fonts/NotoSansSC-VF.ttf"


if not FONT.exists():
    FONT = (
        Path(__file__).resolve().parents[1]
        / "resolver/public/assets/font/NotoSansSC-VF.ttf"
    )


def run(command):
    done = subprocess.run(
        command, stdin=subprocess.DEVNULL, check=False, capture_output=True, timeout=1200
    )
    if done.returncode:
        raise RuntimeError(done.stderr.decode(errors="replace")[-1400:])
    return done.stdout


def ffmpeg(*args):
    return run(
        [
            "ffmpeg",
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            *map(str, args),
        ]
    )


def download(base, url, dest, limit=20 * 1024 * 1024, secret=""):
    # Layouts can refer to public logos elsewhere on this origin. Only worker-owned
    # file routes receive the Bearer; a storage redirect never inherits this header.
    origin = urlsplit(base)
    resolved = urljoin(base + "/", url)
    target = urlsplit(resolved)
    if target[:2] != origin[:2] or target.scheme not in ("https", "http"):
        raise ValueError("Media URL must belong to the contest server")
    prefix = origin.path.rstrip("/") + "/"
    tail = target.path.removeprefix(prefix) if target.path.startswith(prefix) else ""
    protected = re.fullmatch(
        r"(?:files/(?:assets|segments)/[A-Za-z0-9_-]+|clips/[a-fA-F0-9]{24}/(?:screen|webcam))",
        tail,
    )
    headers = {"Authorization": "Bearer " + secret} if secret and protected else {}
    if secret and protected and origin.path.endswith("/reactions/desktop"):
        headers = {"X-HCB-Desktop": secret}
    for attempt in range(3):
        current_url = resolved
        current_headers = dict(headers)
        try:
            for _ in range(6):
                with requests.get(
                    current_url,
                    headers=current_headers,
                    allow_redirects=False,
                    stream=True,
                    timeout=(10, 90),
                ) as response:
                    if response.is_redirect:
                        location = response.headers.get("Location")
                        if not location:
                            raise ValueError("Missing storage redirect location")
                        current_url = urljoin(current_url, location)
                        target = urlsplit(current_url)
                        if (
                            target.scheme not in ("https", "http")
                            or not target.hostname
                            or target.username is not None
                        ):
                            raise ValueError("Invalid storage redirect")
                        current_headers = {}
                        continue
                    response.raise_for_status()
                    size = 0
                    with dest.open("wb") as output:
                        for block in response.iter_content(256 * 1024):
                            size += len(block)
                            if size > limit:
                                raise ValueError("Media exceeds its size limit")
                            output.write(block)
                    return dest
            raise ValueError("Too many storage redirects")
        except requests.RequestException as exc:
            # Only a dropped connection, a timeout, 429 or a server error is worth trying again; 4xx is final.
            status = getattr(getattr(exc, "response", None), "status_code", None)
            retryable = status is None or status == 429 or status >= 500
            if attempt == 2 or not retryable:
                raise
            time.sleep(2**attempt)


def timeline(segments, start, end):
    """Return disjoint spans in wall-clock order, including uncovered intervals."""
    cursor = start
    for segment in sorted(segments, key=lambda s: s["startMs"]):
        left = max(cursor, segment["startMs"])
        right = min(end, segment["endMs"])
        if right <= left:
            continue
        if left > cursor:
            yield None, 0, left - cursor
        yield segment, left - segment["startMs"], right - left
        cursor = right
    if cursor < end:
        yield None, 0, end - cursor


def scale(width, height, fit):
    if fit == "fill":
        return f"scale={width}:{height},setsar=1"
    mode = "increase" if fit == "cover" else "decrease"
    finish = (
        f"crop={width}:{height}"
        if fit == "cover"
        else f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2"
    )
    return f"scale={width}:{height}:force_original_aspect_ratio={mode}:force_divisible_by=2,{finish},setsar=1"


def color(value, fallback="#172435"):
    return (
        value
        if isinstance(value, str) and re.fullmatch(r"#[a-fA-F0-9]{6}", value)
        else fallback
    )


def has_audio(path):
    streams = run(
        [
            "ffprobe",
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-format_whitelist",
            "mov,matroska,webm",
            "-select_streams",
            "a",
            "-show_entries",
            "stream=index",
            "-of",
            "json",
            str(path),
        ]
    )
    return bool(json.loads(streams)["streams"])


# Limit decoder surfaces, open files and command length on fragmented captures.
# Most reactions contain a single recording (or two adjoining segments).
DIRECT_SPANS = 8
SAMPLE_RATE = 48000


def frame_spans(segments, start, end, fps):
    """Round cumulative boundaries, never each span independently."""
    frames = elapsed = 0
    for segment, offset, length in timeline(segments, start, end):
        elapsed += length
        last = round(elapsed * fps / 1000)
        if last > frames:
            yield segment, offset, last - frames
            frames = last
    if not frames:
        yield None, 0, 1


class Composition:
    """One FFmpeg graph. Keep each normal input in memory until final encode."""

    def __init__(self, folder, assets, fps, bg):
        self.folder = folder
        self.assets = assets
        self.fps = fps
        self.bg = bg
        self.args = []
        self.graph = []
        self.inputs = 0
        self.has_audio = {}

    def input(self, path, *options):
        idx = self.inputs
        self.inputs += 1
        self.args += ["-protocol_whitelist", "file,pipe", *options, "-i", path]
        return idx

    def tracks(self, name, item, spans):
        if len(spans) > DIRECT_SPANS:
            return self._staged(name, item, spans)
        w, h, fps = item["width"], item["height"], self.fps
        voice = item["kind"] == "webcam"
        video, audio = [], []
        for index, (segment, offset, frames) in enumerate(spans):
            label = f"{name}_{index}"
            source_audio = None
            if segment:
                path = self.assets[segment["url"]]
                src = self.input(
                    path,
                    "-format_whitelist", "mov,matroska,webm",
                    "-threads", 2 if len(spans) == 1 else 1,
                    "-ss", f"{offset / 1000:.3f}",
                    "-t", f"{frames / fps:.6f}",
                )
                # Some clips end before their advertised wall time. Hold the
                # last frame up to the exact cut; never bleed into the next clip.
                picture = (
                    f"[{src}:v:0]{scale(w, h, item.get('fit'))},"
                    f"fps={fps}:start_time=0,tpad=stop_mode=clone:stop={frames}"
                )
                if voice:
                    if path not in self.has_audio:
                        self.has_audio[path] = has_audio(path)
                    if self.has_audio[path]:
                        source_audio = f"[{src}:a:0]aresample={SAMPLE_RATE}:first_pts=0"
            else:
                picture = f"color=c={self.bg}:s={w}x{h}:r={fps}"
            video.append(f"[{label}v]")
            self.graph.append(
                f"{picture},trim=end_frame={frames},format=yuv420p,setpts=PTS-STARTPTS{video[-1]}"
            )
            if voice:
                # Both output rates divide 48 kHz. PCM filtering avoids adding
                # AAC encoder priming samples at every join.
                samples = frames * SAMPLE_RATE // fps
                audio.append(f"[{label}a]")
                self.graph.append(
                    (source_audio or f"anullsrc=r={SAMPLE_RATE}:cl=stereo")
                    + f",aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_len={samples}"
                    + f",atrim=end_sample={samples},asetpts=N/SR/TB{audio[-1]}"
                )
        if len(spans) == 1:
            return video[0], audio[0] if voice else None

        # concat derives a duration from timestamps and can round a one-frame
        # splice to zero. Reassign exact PTS from the emitted frame count.
        self.graph.append(
            "".join(video)
            + f"concat=n={len(video)}:v=1:a=0,settb=1/{fps},setpts=N[{name}v]"
        )
        if voice:
            self.graph.append(
                "".join(audio)
                + f"concat=n={len(audio)}:v=0:a=1,asetpts=N/SR/TB[{name}a]"
            )
        return f"[{name}v]", f"[{name}a]" if voice else None

    def _staged(self, name, item, spans):
        # Bound peak memory for unusually fragmented clips. Only these need
        # intermediate files. Names are internal, never supplied by the server.
        manifest = self.folder / f"{name}.ffconcat"
        lines = ["ffconcat version 1.0"]
        for offset in range(0, len(spans), DIRECT_SPANS):
            part = spans[offset : offset + DIRECT_SPANS]
            batch = Composition(self.folder, self.assets, self.fps, self.bg)
            batch.has_audio = self.has_audio
            video, audio = batch.tracks(name, item, part)
            out = self.folder / f"{name}-{offset}.nut"
            ffmpeg(
                *batch.args,
                "-filter_complex_threads", 2,
                "-filter_complex", ";".join(batch.graph),
                "-map", video,
                *(["-map", audio, "-c:a", "pcm_s16le"] if audio else []),
                "-c:v", "libx264", "-preset", "veryfast", "-crf", 17,
                "-pix_fmt", "yuv420p", "-r", self.fps,
                out,
            )
            duration = sum(frames for _, _, frames in part) / self.fps
            lines += [f"file '{out.name}'", f"duration {duration:.6f}"]
        manifest.write_text("\n".join(lines) + "\n", encoding="ascii")
        src = self.input(manifest, "-f", "concat", "-safe", "1")
        self.graph.append(f"[{src}:v:0]settb=1/{self.fps},setpts=N[{name}v]")
        if audio:
            self.graph.append(f"[{src}:a:0]asetpts=N/SR/TB[{name}a]")
        return f"[{name}v]", f"[{name}a]" if audio else None


def lettering(canvas, text, ink, box, font_path, *, weight=400, align="left"):
    """Fit CJK, descenders and right bearings inside the requested rectangle."""
    text = " ".join(str(text).splitlines())[:250]
    x, y, w, h = box
    if not text or w < 1 or h < 1:
        return
    draw = ImageDraw.Draw(canvas)
    size = max(1, min(200, int(h * 0.74)))
    while True:
        font = ImageFont.truetype(str(font_path), size)
        if font_path == FONT:
            font.set_variation_by_axes([weight])
        left, top, right, bottom = draw.textbbox((0, 0), text, font=font)
        width, height = right - left, bottom - top
        if width <= w and height <= h:
            break
        if size <= 1:
            return
        size = max(1, min(size - 1, int(size * min(w / max(width, 1), h / max(height, 1)))))
    offset = {"left": 0, "center": (w - width) // 2, "right": w - width}[align]
    draw.text((x + offset - left, y + (h - height) // 2 - top), text, font=font, fill=ink)


def mix(background, foreground, amount):
    a, b = ImageColor.getrgb(background), ImageColor.getrgb(foreground)
    return tuple(round(x + (y - x) * amount) for x, y in zip(a, b))


def graphic(folder, idx, item, layout, detail, logo, font, judged=True):
    w, h = item["width"], item["height"]
    props = item.get("props", {})
    im = Image.new("RGBA", (w, h))
    if item["kind"] == "text":
        lettering(im, props.get("text", ""), color(props.get("color"), "#ffffff"), (0, 0, w, h), font)
    else:
        # Historical HCB layouts have field masks. Keep the fixed ICPC
        # templates separate and never expose a hidden organisation or verdict.
        card = layout.get("card", {})
        primary, ink = color(card.get("primary")), color(card.get("text"), "#ffffff")
        im.paste(primary, (0, 0, w, h))
        draw = ImageDraw.Draw(im)
        team, problem = detail["team"], detail["problem"]
        org = team.get("organization") or {}
        verdict = (detail.get("result") or {}).get("verdict") or {}
        fields = set(card.get("fields", ["team", "problem", "verdict", "time", "rank"]))
        margin = max(1, int(min(w, h) * 0.0625))
        usable = max(1, w - 2 * margin)
        room = max(1, h - 2 * margin)
        header = round(room * 0.20) if {"rank", "time"} & fields else 0
        name = (team.get("displayName") or team.get("fullName")) if "team" in fields else None
        school = (org.get("displayName") or org.get("fullName")) if "school" in fields else None
        has_team = bool(name or school or ("logo" in fields and logo))
        has_score = bool({"problem", "verdict"} & fields)
        wide = w >= 1.6 * h and has_team and has_score
        footer = round(room * 0.26) if has_score and has_team and not wide else 0

        def badge(text, x, y, width, height, fill, foreground):
            if width <= 1 or height <= 1:
                return
            radius = max(1, height // 5)
            draw.rounded_rectangle((x, y, x + width - 1, y + height - 1), radius, fill=fill)
            padding = max(1, min(height // 6, width // 8))
            lettering(
                im, text, foreground, (x + padding, y + padding, width - 2 * padding, height - 2 * padding),
                font, weight=700, align="center",
            )

        if header:
            rank_width = min(usable // 2, round(header * 3.8)) if "rank" in fields else 0
            if rank_width:
                before, after = team.get("rankBefore") or "–", team.get("rankAfter")
                rank = f"#{before} → #{after}" if judged and after and before != after else f"#{before}"
                badge(rank, margin, margin, rank_width, header, mix(primary, ink, 0.15), ink)
            if "time" in fields:
                seconds = max(0, int(detail.get("time", 0)) // 1000)
                clock = f"{seconds // 3600:02d}:{seconds // 60 % 60:02d}:{seconds % 60:02d}"
                clock_left = rank_width + (margin if rank_width else 0)
                lettering(im, clock, ink, (margin + clock_left, margin, usable - clock_left, header), font, align="right")

        top = margin + header + (margin if header else 0)
        center = room - header - footer - margin * (bool(header) + bool(footer))
        team_width = round(usable * 0.62) if wide else usable
        x = margin
        if center > 0 and "logo" in fields and logo:
            with Image.open(logo) as source:
                icon = source.convert("RGBA")
                icon.thumbnail((max(1, team_width // 4 if name or school else team_width), center))
                im.alpha_composite(icon, (margin, top + (center - icon.height) // 2))
                x += icon.width + margin
        remaining = margin + team_width - x
        headline = round(center * 0.64) if name and school else center if name else 0
        if name:
            lettering(im, name, ink, (x, top, remaining, headline), font, weight=700)
        if school:
            lettering(im, school, mix(primary, ink, 0.84),
                      (x, top + headline, remaining, center - headline), font)
        if has_score:
            x = team_width + 2 * margin if wide else margin
            score_width = w - margin - x
            height = footer or min(center, max(1, round(score_width * 0.38)))
            y = h - margin - height if footer else top + (center - height) // 2
            problem_width = min(score_width // 3, height) if "problem" in fields else 0
            if problem_width:
                accent = color(problem.get("color"), ink)
                r, g, b = ImageColor.getrgb(accent)
                foreground = "#101c28" if 299 * r + 587 * g + 114 * b > 145000 else "#ffffff"
                badge(problem.get("letter", ""), x, y, problem_width, height, accent, foreground)
            if "verdict" in fields:
                result = verdict.get("shortName", "") if judged else "评测中"
                accepted = verdict.get("isAccepted", result == "AC")
                fill = "#0b704f" if accepted else "#a22c42"
                if not judged or not result:
                    fill = "#705119"
                x += problem_width + (margin if problem_width else 0)
                badge(result, x, y, w - margin - x, height, fill, "#ffffff")
    out = folder / f"layer-{idx}-{int(judged)}.png"
    im.save(out)
    return out


def render(
    base, task, detail, work, output, encoder="cpu", font=FONT, sound=None, secret="",
    stage=None, asset_cache=None,
):
    layout = task["layout"]
    template = layout.get("template")
    if template:
        if __package__:
            from . import hydro_template as official
        else:
            import hydro_template as official
        if template not in ("icpc-portrait", "icpc-landscape"):
            raise ValueError("Unknown ICPC layout")
    fps = 30 if template else FPS
    width, height = (
        ((1080, 1920) if template == "icpc-portrait" else (1920, 1080))
        if template
        else (int(layout["canvas"][k]) for k in ("width", "height"))
    )
    if not all(16 <= n <= 3840 and n % 2 == 0 for n in (width, height)):
        raise ValueError("Invalid canvas")
    media = {
        r["hydro"]["stream"]: r["hydro"]
        for r in detail["reactionVideos"]
        if r.get("hydro")
    }
    if not media:
        raise ValueError("No recording window for this submission")
    window = next(iter(media.values()))
    start, end = window["windowStartMs"], window["windowEndMs"]
    duration = (end - start) / 1000
    if not math.isfinite(duration) or not 0 < duration <= 120:
        raise ValueError("Invalid recording window")
    bg = {"color": "#ffffff"} if template else layout.get("background", {})
    background = color(bg.get("color"))
    if template:
        items = official.rectangles(template)
    else:
        items = sorted(
            (dict(item) for item in layout["items"] if item.get("visible", True)),
            key=lambda item: item["z"],
        )
    artwork = layout.get("artwork") if template == "icpc-portrait" else None
    urls = {artwork} if artwork else set()
    org = detail.get("team", {}).get("organization") or {}
    logo = (org.get("logo") or {}).get("url")
    if logo and (
        template
        or any(
            i["kind"] == "logo"
            or (
                i["kind"] == "card"
                and "logo" in layout.get("card", {}).get("fields", [])
            )
            for i in items
        )
    ):
        urls.add(logo)
    if bg.get("image"):
        urls.add(bg["image"])
    tracks = {}
    for item in items:
        if not all(
            isinstance(item[k], int) and 1 <= item[k] <= 7680
            for k in ("width", "height")
        ):
            raise ValueError("Invalid layer size")
        # Chroma subsampling requires even rectangles; round before checking CUDA canvas bounds.
        item["width"] += item["width"] % 2
        item["height"] += item["height"] % 2
        if encoder == "nvidia_full" and (
            item["x"] < 0
            or item["y"] < 0
            or item["x"] + item["width"] > width
            or item["y"] + item["height"] > height
        ):
            raise ValueError("CUDA overlays must fit inside the canvas")
        kind = item["kind"]
        if kind in ("webcam", "screen") and kind not in tracks:
            spans = list(frame_spans(media.get(kind, {}).get("segments", []), start, end, fps))
            tracks[kind] = spans
            # Overlapping captures can contain an entirely superseded file.
            # Never fetch a signed segment that contributes no output frames.
            urls.update(segment["url"] for segment, _, _ in spans if segment)
        elif kind == "image" and item.get("props", {}).get("image"):
            urls.add(item["props"]["image"])
    assets = asset_cache if asset_cache is not None else {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        jobs = {
            url: pool.submit(download, base, url, work / f"input-{i}", secret=secret)
            for i, url in enumerate(sorted(urls))
            if url not in assets
        }
        for url, job in jobs.items():
            assets[url] = job.result()
    if stage:
        stage("composing")
    cuda = encoder == "nvidia_full"
    comp = Composition(work, assets, fps, "#000000" if template else background)
    args, graph = comp.args, comp.graph
    upload = ",hwupload" if cuda else ""
    main = "[layer0]"
    if template == "icpc-portrait":
        # The opaque portrait background never changes. Decode, convert and
        # scale once, then reuse its YUV frame, including a custom footer.
        src = comp.input(official.backdrop(work, assets.get(artwork)), "-framerate", fps)
        graph.append(
            f"[{src}:v]format=yuv420p,setsar=1,loop=loop=-1:size=1:start=0,"
            f"setpts=N/({fps}*TB){upload}{main}"
        )
    elif template == "icpc-landscape":
        # Official landscape starts with an opaque, full-frame webcam.
        main = None
    else:
        graph.append(f"color=c={background}:s={width}x{height}:r={fps},setsar=1{upload}{main}")
        if bg.get("image"):
            items.insert(
                0, {"kind": "image", "props": {"image": bg["image"]},
                    "width": width, "height": height, "x": 0, "y": 0, "fit": "cover"}
            )
    voice = None
    for idx, item in enumerate(items, 1):
        kind = item["kind"]
        name = f"asset{idx}"
        if kind in ("screen", "webcam"):
            layer, mic = comp.tracks(name, item, tracks[kind])
            if mic:
                if voice is not None:
                    graph.append(f"{voice}anullsink")
                voice = mic
            if cuda:
                graph.append(f"{layer}hwupload[{name}]")
                layer = f"[{name}]"
        else:
            still = True
            if template and kind == "card":
                asset = official.animated_card(
                    work, detail, assets.get(logo), start, duration, fps
                )
                still = False
            elif kind in ("card", "text"):
                asset = graphic(work, idx, item, layout, detail, assets.get(logo), font)
                fields = layout.get("card", {}).get("fields", ["rank", "verdict"])
                if kind == "card" and ("rank" in fields or "verdict" in fields):
                    # Legacy cards must not disclose the outcome even one frame
                    # before the judge event. Round its boundary up to a frame.
                    offset = min(end - start, detail.get("judgedAtMs", start) - start)
                    reveal = max(0, math.ceil(offset * fps / 1000)) / fps
                else:
                    reveal = 0
                if reveal > 0:
                    before = graphic(
                        work, idx, item, layout, detail, assets.get(logo), font, judged=False
                    )
                    manifest = work / f"card-{idx}.ffconcat"
                    manifest.write_text(
                        f"ffconcat version 1.0\nfile '{before.name}'\nduration {reveal:.3f}\nfile '{asset.name}'\n"
                    )
                    asset, still = manifest, False
            elif kind in ("logo", "image"):
                asset = assets.get(logo if kind == "logo" else item.get("props", {}).get("image"))
                if not asset:
                    continue
            else:
                continue
            # Framesync holds the converted final frame for static overlays.
            src = comp.input(asset, *(["-framerate", fps] if still else []))
            fmt = ",format=yuva420p,hwupload" if cuda else ""
            layer = f"[{name}]"
            graph.append(
                f"[{src}:v]{scale(item['width'], item['height'], item.get('fit'))}{fmt}{layer}"
            )
        if main is None:
            main = layer
            continue
        x, y = int(item["x"]), int(item["y"])
        graph.append(
            f"{main}{layer}{'overlay_cuda' if cuda else 'overlay'}=x={x}:y={y}:eof_action=repeat[layer{idx}]"
        )
        main = f"[layer{idx}]"
    aud = []
    if voice is not None:
        aud.append(voice)
    if sound and Path(sound).is_file():
        src = comp.input(sound)
        offset = max(0, min(end - start, detail.get("judgedAtMs", end) - start))
        graph.append(f"[{src}:a]adelay={int(offset)}:all=1[sfx]")
        aud.append("[sfx]")
    if aud:
        graph.append("".join(aud) + f"amix=inputs={len(aud)}:normalize=0,apad[audio]")
    codecs = {
        "cpu": ["libx264", "-crf", "22", "-preset", "veryfast"],
        "apple": ["h264_videotoolbox", "-q:v", "65"],
        "amd": ["h264_amf", "-quality", "balanced"],
        "nvidia": ["h264_nvenc", "-cq", "26", "-rc", "vbr", "-b:v", "0"],
        "qsv": ["h264_qsv", "-global_quality", "24"],
    }
    codecs["nvidia_full"] = codecs["nvidia"]
    codecs["vaapi"] = ["h264_vaapi", "-qp", "24"]
    device = (
        ["-init_hw_device", "cuda=gpu:0", "-filter_hw_device", "gpu"] if cuda else []
    )
    out_label = main
    if encoder == "vaapi":
        device = ["-vaapi_device", "/dev/dri/renderD128"]
        graph.append(f"{out_label}format=nv12,hwupload[vaout]")
        out_label = "[vaout]"
    if encoder not in codecs:
        raise ValueError(f"Unsupported encoder {encoder}")
    ffmpeg(
        *device,
        *args,
        "-filter_complex_threads",
        2,
        "-filter_complex",
        ";".join(graph),
        "-map",
        out_label,
        *(["-map", "[audio]", "-c:a", "aac"] if aud else []),
        "-c:v",
        *codecs[encoder],
        *([] if cuda or encoder == "vaapi" else ["-pix_fmt", "yuv420p"]),
        "-t",
        f"{duration:.3f}",
        "-movflags",
        "+faststart",
        output,
    )
    return round(duration * 1000)
