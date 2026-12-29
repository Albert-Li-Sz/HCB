"""The fixed ICPC compositions. The published worker includes the pinned upstream package."""

import threading
from pathlib import Path
from unicodedata import east_asian_width

from PIL import Image, ImageFont, ImageOps

HERE = Path(__file__).resolve().parent
PORTRAIT = HERE / "templates/portrait.png"
if not PORTRAIT.exists():
    PORTRAIT = HERE.parent / "resolver/public/assets/reaction-template/portrait.png"

_font_local = threading.local()


def cjk_font(weight):
    # Keep FreeTypeFont instances thread-local because FT_Face variation axes are not thread-safe.
    cache = getattr(_font_local, "fonts", None)
    if cache is None:
        cache = {}
        _font_local.fonts = cache
    if weight in cache:
        return cache[weight]

    # Pillow calls font_variant as the upstream fitter measures and resizes a label.
    class LabelFont(ImageFont.FreeTypeFont):
        def font_variant(self, *args, **kwargs):
            font = super().font_variant(*args, **kwargs)
            font.set_variation_by_axes([weight])
            return font

    path = HERE / "fonts/NotoSansSC-VF.ttf"
    if not path.exists():
        path = HERE.parent / "resolver/public/assets/font/NotoSansSC-VF.ttf"
    font = LabelFont(str(path), 10)
    cache[weight] = font
    return font


def label_font(label, original, weight):
    if any(ord(c) > 255 and east_asian_width(c) in ("W", "F", "A") for c in label):
        return cjk_font(weight)
    return original


def rectangles(template):
    from reactions_generator.composition import _aligned_position
    from reactions_generator.defaults import Defaults

    suffix = {"icpc-portrait": "", "icpc-landscape": "_h"}[template]
    layers = []
    for kind in ("webcam", "screen", "card"):
        rect = getattr(Defaults, kind + "_position" + suffix)
        x, y, width, height = _aligned_position(rect)
        layers.append({"kind": kind, "x": x, "y": y, "width": width, "height": height, "fit": "fill"})
    return layers


def backdrop(folder, artwork):
    if not artwork:
        return PORTRAIT
    with Image.open(PORTRAIT) as source, Image.open(artwork) as custom:
        frame = source.convert("RGB")
        strip = ImageOps.fit(
            ImageOps.exif_transpose(custom).convert("RGBA"),
            (1080, 192),
            method=Image.Resampling.LANCZOS,
        )
        frame.paste("white", (0, 1728, 1080, 1920))
        frame.paste(strip, (0, 1728), strip)
        target = folder / "backdrop.png"
        frame.save(target)
        return target


def submission_card(detail, logo_path, reveal, fps):
    from reactions_generator.card import Card

    class ContestCard(Card):
        def time_to_string(self, frame):
            # A lead-in for a submission near the start of the contest can
            # precede 00:00:00. Negative modulo would display 00:59:59.
            if self.time * self.fps < (self.animation_start - frame) * 1000:
                return "00:00:00"
            return super().time_to_string(frame)

    team = detail["team"]
    org = team.get("organization") or {}
    verdict = (detail.get("result") or {}).get("verdict") or {}
    logo = Image.new("RGBA", (152, 152))
    if logo_path:
        with Image.open(logo_path) as source:
            logo = source.convert("RGBA")
    hashtag = team.get("hashTag") or ""
    return ContestCard(
        title=team.get("displayName") or team.get("fullName") or "",
        subtitle=(team.get("customFields") or {}).get("clicsTeamFullName")
        or org.get("fullName")
        or org.get("displayName")
        or "",
        hashtag=("#" + hashtag.lstrip("#")) if hashtag else "",
        task=detail["problem"].get("letter", ""),
        time=detail.get("time", 0),
        outcome=verdict.get("shortName", ""),
        success=bool(verdict.get("isAccepted")),
        rank_before=team.get("rankBefore") or 1,
        rank_after=team.get("rankAfter") or team.get("rankBefore") or 1,
        logo=logo,
        animation_start=reveal,
        fps=fps,
        width=1000,
        height=306,
    )


class CardFrames:
    """Send only changing ICPC card frames, retaining the exact presentation times."""

    def __init__(self, card, last):
        self.card = card
        self.frames = []
        previous = None
        for frame in range(last + 1):
            # In the pinned layout only the clock, ellipsis and background
            # change before the 15-frame lead-in to the moving rank badge.
            state = (
                card.time_to_string(frame),
                card.outcome_animation(frame),
                card.color_animation(frame),
            )
            if frame >= card.animation_start - 15 or previous != state:
                self.frames.append(frame)
            previous = state

    def render_frame(self, index):
        return self.card.render_frame(self.frames[index])

    def pts(self, start, stop):
        # A balanced lookup keeps expression nesting bounded even on 120 s
        # clips. Represent consecutive equally-spaced frames with one line.
        frames = self.frames
        if stop == start + 1:
            return str(frames[start])
        step = frames[start + 1] - frames[start]
        if all(frames[i] - frames[i - 1] == step for i in range(start + 2, stop)):
            return f"{frames[start]}+(N-{start})*{step}"
        middle = (start + stop) // 2
        return f"if(lt(N,{middle}),{self.pts(start, middle)},{self.pts(middle, stop)})"


def animated_card(folder, detail, logo, start, duration, fps):
    from reactions_generator.rendering import run_card_command

    last_frame = max(0, round(duration * fps) - 1)
    reveal = max(0, round((detail.get("judgedAtMs", start) - start) * fps / 1000))
    card = submission_card(detail, logo, reveal, fps)
    samples = CardFrames(card, min(last_frame, reveal + 10))
    target = folder / "card.mov"
    run_card_command(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "-s",
            "1000x306",
            "-r",
            str(fps),
            "-i",
            "pipe:0",
            "-an",
            "-vf",
            f"setpts='{samples.pts(0, len(samples.frames))}'",
            "-fps_mode",
            "passthrough",
            "-c:v",
            "qtrle",
            "-pix_fmt",
            "argb",
            str(target),
        ],
        samples,
        len(samples.frames) - 1,
        str(target),
        False,
    )
    return target
