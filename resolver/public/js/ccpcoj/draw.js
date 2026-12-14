// Canvas 2D drawing primitives shared by the CCPCOJ-style resolver themes. Every function
// paints in logical pixels: the stage is 1080 high and L.width wide.
export const HEIGHT = 1080;
export const sans = '"Contest Heros", "Contest Noto Sans SC", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';
/** Figures on a scoreboard: fixed-width digits so columns of minutes and ranks line up. */
export const mono = '"JetBrains Mono", "SF Mono", "SFMono-Regular", Menlo, Consolas, "Roboto Mono", "DejaVu Sans Mono", monospace';
export const unit = x => Math.max(0, Math.min(1, x));

export function teamName(team) {
    const name = team?.name || team?.displayName || '—';
    const school = team?.organizationName;
    if (school) {
        for (const suffix of ['（' + school + '）', ' (' + school + ')']) {
            if (name.endsWith(suffix) && name.length > suffix.length) return name.slice(0, -suffix.length).trim();
        }
    }
    return name;
}

/**
 * One line of text within `width`. A long line is narrowed horizontally (as a condensed face
 * would be) down to `squeeze` of its width, then cut with an ellipsis.
 */
export function text(ctx, value, x, y, width, size, {
    color = '#212529', align = 'left', weight = 700, squeeze = .62, family = sans,
} = {}) {
    if (value == null || value === '' || width <= 0) return;
    let label = String(value);
    ctx.font = weight + ' ' + size + 'px ' + family;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = color;
    const natural = ctx.measureText(label).width;
    const ratio = natural > width ? Math.max(squeeze, width / natural) : 1;
    if (natural * ratio > width) {
        const chars = Array.from(label);
        let lo = 0, hi = chars.length;
        while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            if (ctx.measureText(chars.slice(0, mid).join('') + '…').width * ratio <= width) lo = mid;
            else hi = mid - 1;
        }
        label = chars.slice(0, lo).join('') + '…';
    }
    if (ratio === 1) {
        ctx.textAlign = align;
        ctx.fillText(label, x, y);
        return;
    }
    const w = ctx.measureText(label).width * ratio;
    const left = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
    ctx.save();
    ctx.translate(left, y);
    ctx.scale(ratio, 1);
    ctx.textAlign = 'left';
    ctx.fillText(label, 0, 0);
    ctx.restore();
}

// Split a long banner title near its measured midpoint and keep each line inside its panel.
export function titleLines(ctx, title, cx, cy, width, size, color) {
    const chars = Array.from(title || '');
    ctx.font = '800 ' + size + 'px ' + sans;
    const total = ctx.measureText(title).width;
    const options = { align: 'center', weight: 800, squeeze: .55, color };
    if (total <= width * 1.22) return text(ctx, title, cx, cy, width, size, options);
    const lineSize = size * .78;
    let i = 1;
    while (i < chars.length && ctx.measureText(chars.slice(0, i).join('')).width < total / 2) i++;
    text(ctx, chars.slice(0, i).join('').trim(), cx, cy - lineSize * .58, width, lineSize, options);
    text(ctx, chars.slice(i).join('').trim(), cx, cy + lineSize * .58, width, lineSize, options);
}

export function path(ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

export function box(ctx, fill, x, y, w, h, r = 0) {
    ctx.fillStyle = fill;
    if (!r) { ctx.fillRect(x, y, w, h); return; }
    path(ctx, x, y, w, h, r);
    ctx.fill();
}

export function stroke(ctx, color, x, y, w, h, r, width, dash = null) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    if (dash) ctx.setLineDash(dash);
    path(ctx, x + width / 2, y + width / 2, w - width, h - width, r);
    ctx.stroke();
    ctx.restore();
}

export function cropImage(ctx, img, x, y, w, h, cover, radius = 0) {
    if (!img?.naturalWidth || !img.naturalHeight) return false;
    const fit = cover ? Math.max : Math.min;
    const ratio = fit(w / img.naturalWidth, h / img.naturalHeight);
    const iw = img.naturalWidth * ratio, ih = img.naturalHeight * ratio;
    ctx.save();
    path(ctx, x, y, w, h, radius);
    ctx.clip();
    ctx.drawImage(img, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
    ctx.restore();
    return true;
}

export function hash(value) {
    let h = 2166136261;
    for (const ch of String(value || '')) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
    return h >>> 0;
}

/** A round seal with the school's first characters, standing in for a missing logo. */
export function seal(ctx, name, cx, cy, size) {
    const hue = hash(name) % 360, color = 'hsl(' + hue + ', 62%, 42%)';
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = size * .06;
    ctx.beginPath(); ctx.arc(cx, cy, size * .44, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = size * .02;
    ctx.setLineDash([size * .04, size * .03]);
    ctx.beginPath(); ctx.arc(cx, cy, size * .35, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    const short = Array.from(String(name || '队').replace(/大学|学院|学校|University|College/g, '')).slice(0, 2).join('') || '队';
    text(ctx, short, cx, cy + size * .02, size * .62, size * .26, { align: 'center', color, weight: 800, squeeze: .8 });
}

export function star(ctx, cx, cy, size, color) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + i * Math.PI / 5, r = size * (i % 2 ? .2 : .46);
        ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
}

