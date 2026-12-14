// Local award presentation for both CCPCOJ-inspired views.
import { HEIGHT, box, cropImage, mono, seal, star, stroke, teamName, text, unit } from './draw.js';
import { chip, colors } from './scoreboard.js';

export const plaques = {
    gold: { top: '#fdf0b8', bottom: '#f1d27a', edge: '#c9a43a', ink: '#6b4e00', en: 'Gold' },
    silver: { top: '#f4f6f8', bottom: '#d5dbe2', edge: '#9aa5b1', ink: '#374151', en: 'Silver' },
    bronze: { top: '#f8e2cf', bottom: '#e2ae80', edge: '#b67a45', ink: '#5a3210', en: 'Bronze' },
};

export function vertical(ctx, y, h, top, bottom) {
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, top);
    g.addColorStop(1, bottom);
    return g;
}

export function spaced(ctx, value, x, y, width, size, options = {}) {
    const has = 'letterSpacing' in ctx;
    if (has) ctx.letterSpacing = (options.spacing ?? size * .14) + 'px';
    text(ctx, value, x, y, width, size, { weight: 600, squeeze: .7, ...options });
    if (has) ctx.letterSpacing = '0px';
}

/** A flat medal: a ribbon over a disc with a star, for an award without a team photo. */
function medal(ctx, cx, cy, size, tier) {
    const tone = plaques[tier] || { top: '#e5e7eb', bottom: '#c9ced6', edge: '#9aa5b1' };
    ctx.save();
    for (const [side, color] of [[-1, '#e2e8f0'], [1, '#dc2626']]) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(cx + side * size * .05, cy - size * .02);
        ctx.lineTo(cx + side * size * .32, cy - size * .62);
        ctx.lineTo(cx + side * size * .12, cy - size * .62);
        ctx.lineTo(cx - side * size * .12, cy - size * .1);
        ctx.closePath();
        ctx.fill();
    }
    ctx.fillStyle = vertical(ctx, cy - size * .3, size * .6, tone.top, tone.bottom);
    ctx.beginPath(); ctx.arc(cx, cy + size * .12, size * .3, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = size * .025;
    ctx.strokeStyle = tone.edge;
    ctx.beginPath(); ctx.arc(cx, cy + size * .12, size * .3, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy + size * .12, size * .23, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    star(ctx, cx, cy + size * .12, size * .3, tone.edge);
}

/** The blue photo stage shared by the full-screen sheets. Returns the framed area. */
export function stage(ctx, x, y, w, h, title, caption) {
    const g = ctx.createLinearGradient(x, y, x + w, y + h);
    g.addColorStop(0, '#0e2046');
    g.addColorStop(.55, '#153a7d');
    g.addColorStop(1, '#236ed6');
    box(ctx, g, x, y, w, h);
    ctx.save();
    ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    for (const [cx, cy, r] of [[x + w * .1, y + h * .18, h * .34], [x + w * .86, y + h * .82, h * .4]]) {
        ctx.fillStyle = 'rgba(255,255,255,0.07)';
        ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
    const frame = { x: x + w * .045, y: y + h * .07, w: w * .91, h: h * .86 };
    box(ctx, 'rgba(255,255,255,0.04)', frame.x, frame.y, frame.w, frame.h, 22);
    stroke(ctx, 'rgba(255,255,255,0.28)', frame.x, frame.y, frame.w, frame.h, 22, 2);
    const plaque = { x: frame.x + frame.w * .07, y: frame.y + frame.h * .07, w: frame.w * .86, h: 140 };
    return { frame, plaque, draw() {
        box(ctx, 'rgba(15,35,80,0.55)', plaque.x, plaque.y, plaque.w, plaque.h, 18);
        stroke(ctx, 'rgba(255,255,255,0.35)', plaque.x, plaque.y, plaque.w, plaque.h, 18, 2);
        text(ctx, title, plaque.x + plaque.w / 2, plaque.y + 54, plaque.w - 60, 44, { align: 'center', color: '#ffffff', weight: 800, squeeze: .55 });
        spaced(ctx, caption, plaque.x + plaque.w / 2, plaque.y + 104, plaque.w - 60, 19, { align: 'center', color: '#bcd0ff' });
    } };
}

function field(ctx, x, y, w, zh, en, value, size) {
    text(ctx, zh, x, y, w * .5, 17, { color: colors.soft, weight: 700 });
    spaced(ctx, en, x + w, y, w * .5, 12, { align: 'right', color: colors.muted });
    text(ctx, value, x + w / 2, y + 46, w, size, { align: 'center', weight: 800, squeeze: .55 });
    box(ctx, colors.line, x, y + 84, w, 1);
    return y + 104;
}

/** A line ending in a diamond, the ornament at each end of an award plaque. */
function ornament(ctx, x, y, length, color, flip) {
    ctx.save();
    ctx.translate(x, y);
    if (flip) ctx.scale(-1, 1);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, -7); ctx.lineTo(7, 0); ctx.lineTo(0, 7); ctx.lineTo(-7, 0);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(10, -1, length, 2);
    ctx.beginPath(); ctx.arc(length + 14, 0, 2.5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
}

// Keep a real 4:3 photo intact, including faces at the edges. The title belongs only on the fallback stage.
function teamStage(ctx, w, h, info, photo, summary) {
    const sheet = stage(ctx, 0, 0, w, h, summary.title, 'AWARD CEREMONY');
    if (photo?.naturalWidth && photo.naturalHeight) {
        box(ctx, '#0f2651', 0, 0, w, h);
        cropImage(ctx, photo, 0, 0, w, h, false);
        return;
    }
    sheet.draw();
    const { frame, plaque } = sheet;
    const top = plaque.y + plaque.h, bottom = frame.y + frame.h;
    const size = Math.min((bottom - top) * .69, frame.w * .59);
    const cx = w / 2;
    medal(ctx, cx, top + (bottom - top) * .46, size, info.medal);
    text(ctx, teamName(info.team), cx, bottom - 92, frame.w * .88, Math.min(62, w * .058),
        { align: 'center', weight: 800, color: '#ffffff' });
    const school = summary.showSchool && info.team?.organizationName;
    if (school) text(ctx, school, cx, bottom - 39, frame.w * .88, 27, { align: 'center', color: '#dbebff', weight: 500 });
}

function prize(ctx, x, y, w, info) {
    const tone = plaques[info.medal] || { top: '#eef4ff', bottom: '#dbe7ff', edge: '#93b4ff', ink: '#1e3a8a' };
    text(ctx, '奖项', x, y, w * .5, 17, { color: colors.soft });
    spaced(ctx, 'AWARDS', x + w, y, w * .5, 12, { align: 'right', color: colors.muted });
    y += 20;
    box(ctx, vertical(ctx, y, 102, tone.top, tone.bottom), x, y, w, 102, 6);
    stroke(ctx, tone.edge, x, y, w, 102, 6, 1.5);
    stroke(ctx, tone.edge, x + 6, y + 6, w - 12, 90, 4, 1);
    const pad = Math.min(70, w * .14);
    ornament(ctx, x + 18, y + 51, pad - 34, tone.edge, false);
    ornament(ctx, x + w - 18, y + 51, pad - 34, tone.edge, true);
    const en = tone.en && !info.title.toLowerCase().includes(tone.en.toLowerCase()) ? '  ' + tone.en : '';
    text(ctx, info.title + en, x + w / 2, y + 51, w - pad * 2, 42,
        { align: 'center', color: tone.ink, weight: 800, squeeze: .52 });
    y += 117;
    if (info.others.length) {
        text(ctx, info.others.join(' · '), x + w / 2, y + 18, w, 22, { align: 'center', color: '#174998' });
        y += 47;
    }
    return y;
}

// The problem letter replaces the attempt count on awards, where there is no column header.
function problemGrid(ctx, info, x, y, w, available) {
    const n = info.problems.length;
    if (!n) return;
    text(ctx, '解题情况', x, y, w * .5, 17, { color: colors.soft });
    spaced(ctx, 'PROBLEMS', x + w, y, w * .5, 12, { align: 'right', color: colors.muted });
    const cols = Math.min(n, Math.max(4, Math.min(6, Math.floor(w / 82))));
    const gap = 6, rows = Math.ceil(n / cols);
    const cw = (w + gap) / cols - gap, ch = Math.min(42, (available - 24) / rows - gap);
    info.problems.forEach((problem, i) => chip(ctx, info.cells[i], problem,
        x + i % cols * (cw + gap), y + 22 + Math.floor(i / cols) * (ch + gap), cw, ch, { labelled: true }));
}

function totals(ctx, x, y, w, info) {
    const stats = [['全场排名', 'OVERALL RANK', info.rank], ['解题数', 'SOLVED', info.solved],
        ['罚时', 'PENALTY', info.time + '′'], ['一血', 'FIRST SOLVE', info.firsts || '—']];
    const line = 62;
    box(ctx, '#ffffff', x, y, w, line * stats.length, 8);
    stroke(ctx, colors.line, x, y, w, line * stats.length, 8, 1.5);
    stats.forEach(([zh, en, value], i) => {
        const top = y + i * line;
        if (i) box(ctx, colors.line, x, top, w, 1);
        text(ctx, zh, x + 16, top + 23, w * .4, 18, { color: colors.soft });
        spaced(ctx, en, x + 16, top + 44, w * .42, 11, { color: colors.muted });
        text(ctx, value, x + w - 16, top + 32, w * .5, i === 3 ? 25 : 33,
            { align: 'right', weight: 800, squeeze: .55, family: mono, color: colors.ink });
    });
}

export function awardCard(ctx, L, info, enter, photo, logo, summary) {
    const show = unit(enter);
    const h = L.classic ? 956 : HEIGHT;
    const width = Math.min(L.width - (L.classic ? 80 : 0), h * 4 / 3 + 540);
    const panel = Math.min(540, Math.max(392, width - h * 4 / 3, width * .24));
    const stageW = width - panel;
    ctx.save();
    ctx.globalAlpha *= show;
    box(ctx, L.classic ? 'rgba(8,24,53,.76)' : '#0a1934', 0, 0, L.width, HEIGHT);
    ctx.translate((L.width - width) / 2, (HEIGHT - h) / 2 + (1 - show) * 30);
    teamStage(ctx, stageW, h, info, photo, summary);
    box(ctx, '#f8fafd', stageW, 0, panel, h);
    const x = stageW + 22, w = panel - 44, school = summary.showSchool && info.team?.organizationName;
    if (school) {
        ctx.save();
        ctx.globalAlpha *= .14;
        if (!cropImage(ctx, logo, width - 222, 20, 200, 200, false)) seal(ctx, school, width - 122, 120, 210);
        ctx.restore();
    }
    let y = 46;
    if (school) y = field(ctx, x, y, w, '院校 / 组织', 'ORGANIZATION', school, 39);
    y = field(ctx, x, y, w, '队名', 'TEAM', teamName(info.team), school ? 35 : 42);
    if (info.team?.members?.length) y = field(ctx, x, y, w, '成员', 'MEMBERS', info.team.members.join('、'), 27);
    y = prize(ctx, x, y + 8, w, info) + 16;
    const top = h - 272;
    problemGrid(ctx, info, x, y, w, top - y - 10);
    totals(ctx, x, top, w, info);
    ctx.restore();
}
