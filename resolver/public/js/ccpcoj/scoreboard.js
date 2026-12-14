// Shared drawing for the two local themes. Coordinates are in a 1080-high logical viewport.
import { HEIGHT, box, cropImage, mono, sans, seal, star, stroke, teamName, text } from './draw.js';

export const colors = {
    ink: '#101929', soft: '#43516b', muted: '#64728a', line: '#dce2ec', head: '#f7f9fc', page: '#ffffff',
    accent: '#1269ed', judging: '#e4efff', recent: '#f0f6ff',
};
const zones = {
    gold: { fill: '#fac72e', edge: '#e8a108', ink: '#2e2400' }, silver: { fill: '#d3d9e0', edge: '#aab3bd', ink: '#101929' },
    bronze: { fill: '#e3a96f', edge: '#c0854a', ink: '#331b05' }, none: { fill: '#eef0f3', edge: '#dde1e6', ink: '#43516b' },
};
const chips = {
    solved: { fill: '#106c46', deep: '#0f4c2f', ink: '#ffffff' },
    first: { fill: '#2156a1', deep: '#1a3f78', ink: '#ffffff' },
    failed: { fill: '#cc3948', deep: '#a12633', ink: '#ffffff' },
    pending: { fill: '#f4c430', deep: '#d4a514', ink: '#2b2100' },
    untried: { fill: '#eceff4', deep: '#eceff4', ink: '#667287' },
};
const kindOf = cell => cell?.status === 'solved' ? cell.firstToSolve ? 'first' : 'solved'
    : cell?.status === 'failed' || cell?.status === 'pending' ? cell.status : 'untried';

function hexagon(ctx, cx, cy, size, color) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
        const a = Math.PI / 6 + i * Math.PI / 3;
        ctx.lineTo(cx + Math.cos(a) * size * .5, cy + Math.sin(a) * size * .5);
    }
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(cx, cy, size * .2, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
}

export function layout(width, rowsPerScreen, problemCount, classic = false) {
    const count = Math.min(20, Math.max(4, Number(rowsPerScreen) || 12));
    const tableTop = count > 14 ? 52 : 64;
    const pitch = (HEIGHT - tableTop - 4) / count;
    const inner = Math.min(2880, width - (classic ? 28 : 0)), left = (width - inner) / 2;
    const right = left + inner;
    // Keep the score columns bounded on square screens and on short boards with very tall rows.
    const u = Math.min(pitch / 108, 1.52, inner / 1060);
    const rankX = left + 14 * u, rankW = (classic ? 78 : 104) * u;
    const logoX = rankX + rankW + 8 * u, logoW = 72 * u;
    const contentX = logoX + logoW + 6 * u;
    const timeW = classic ? 104 * u : 0, solvedW = classic ? 72 * u : 0;
    const timeX = right - 10 * u - timeW, solvedX = timeX - solvedW;
    const column = (solvedX - contentX - (classic ? 8 * u : 0)) / Math.max(1, problemCount);
    return { width, left, right, inner, count, tableTop, pitch, u, classic, rankX, rankW, logoX, logoW, contentX,
        timeX, timeW, solvedX, solvedW, column };
}

const digit = { align: 'center', family: mono, weight: 800, color: colors.ink };
function header(ctx, L, problems) {
    const { tableTop: h, classic, left, inner, column } = L;
    const color = classic ? '#f6faff' : colors.ink;
    box(ctx, classic ? '#112d54' : colors.head, left, 0, inner, h - 1, classic ? 6 : 0);
    box(ctx, classic ? '#317df5' : '#c8d3e1', left, h - 2, inner, 2);
    const label = (zh, en, x, w) => {
        text(ctx, zh, x + w / 2, h * .36, w, h * .35, { align: 'center', color, weight: 800 });
        text(ctx, en, x + w / 2, h * .75, w, h * .23, { align: 'center', color: classic ? '#b9d4ff' : colors.muted, weight: 500 });
    };
    label('排名', 'Rank', L.rankX, L.rankW);
    label('标志', 'Logo', L.logoX, L.logoW);
    problems.forEach((problem, p) => {
        text(ctx, problem.label, L.contentX + (p + .5) * column, h * .53, column * .86, Math.min(h * .43, column * .7), { ...digit, color });
    });
    if (classic) {
        label('解题', 'Solved', L.solvedX, L.solvedW);
        label('罚时', 'Penalty', L.timeX, L.timeW);
    }
}

// Every attempted cell keeps both values. Stack the two on narrow columns instead of clipping the minute.
export function chip(ctx, cell, problem, x, y, w, h, { judging = false, pulse = 0, glow = 0, labelled = false } = {}) {
    if (w <= 0 || h <= 0) return;
    const kind = kindOf(cell), style = chips[kind];
    const r = Math.min(5, h * .12), cy = y + h * .51, u = h / 34;
    const size = Math.min(h * .62, 31);
    box(ctx, style.fill, x, y, w, h, r);
    if (kind === 'untried') {
        text(ctx, problem?.label, x + w / 2, cy, w * .9, size, { ...digit, color: style.ink });
    } else {
        const attempts = cell.attempts || 1, minute = cell.time == null ? '?' : cell.time + '′';
        const inset = Math.min(w * .05, 2 * u);
        const stacked = w < 49 * u && !labelled;
        const showLabel = labelled || w > 174 * u;
        const deep = kind !== 'solved' && kind !== 'first' || attempts > 1 || stacked || labelled;
        const sq = Math.min(w * .37, Math.max(h - 2 * inset, w * .23));
        const tone = { ...digit, color: style.ink, squeeze: .52 };
        if (stacked) {
            box(ctx, style.deep, x + inset, y + inset, w - 2 * inset, h * .41, r);
            text(ctx, attempts, x + w / 2, y + h * .27, w * .85, h * .39, tone);
            text(ctx, minute, x + w / 2, y + h * .74, w * .94, h * .42, tone);
        } else {
            if (deep) box(ctx, style.deep, x + inset, y + inset, sq, h - 2 * inset, r * .8);
            text(ctx, labelled ? problem.label : attempts, x + inset + sq / 2, cy, sq * .94, size * .95,
                deep ? tone : { ...tone, color: '#c7ebdc', weight: 500 });
            if (showLabel && !labelled) text(ctx, problem.label, x + w / 2, cy, w * .29, size, tone);
            const room = showLabel && !labelled ? w * .34 : w - sq - inset * 2;
            text(ctx, minute, x + w - inset - room / 2, cy, room * .94, size, tone);
        }
    }
    if (glow > 0) box(ctx, 'rgba(255,255,255,' + (glow * .5).toFixed(3) + ')', x, y, w, h, r);
    if (judging) {
        ctx.save();
        ctx.shadowColor = 'rgba(17,95,224,.62)';
        ctx.shadowBlur = 6 + 9 * pulse;
        stroke(ctx, colors.accent, x - 2, y - 2, w + 4, h + 4, r + 2, 2.5 + pulse);
        stroke(ctx, '#ffffff', x, y, w, h, r, 1.5);
        ctx.restore();
    }
    if (kind === 'first') star(ctx, x + w - 3 * u, y + u, Math.min(18 * u, w * .43), '#ffb400');
}

function scores(ctx, L, row, y, h) {
    const { rankX: x, rankW: w, u, classic } = L;
    const zone = zones[row.medal] || zones.none, solved = row.score?.solved ?? 0, time = row.score?.time ?? 0;
    const top = y + h * (classic ? .13 : .06), height = h * (classic ? .74 : .51);
    box(ctx, zone.fill, x, top, w, height, 5 * u);
    stroke(ctx, zone.edge, x, top, w, height, 5 * u, Math.max(1, u));
    text(ctx, row.rank || '★', x + w / 2, top + height / 2, w - 6 * u, 30 * u, { ...digit, color: zone.ink });
    if (classic) {
        for (const [sx, sw] of [[L.solvedX, L.solvedW], [L.timeX, L.timeW]]) box(ctx, '#d9e2ee', sx, y + h * .2, 1, h * .6);
        text(ctx, solved, L.solvedX + L.solvedW / 2, y + h / 2, L.solvedW * .9, 36 * u, digit);
        text(ctx, time, L.timeX + L.timeW / 2, y + h / 2, L.timeW * .92, 26 * u, { ...digit, color: colors.soft });
        return;
    }
    const split = w * .42, statY = y + h * .64, sh = h * .32;
    for (const [sx, sw, score, size] of [[x, split, solved, 23], [x + split + 4 * u, w - split - 4 * u, time, 17]]) {
        box(ctx, '#ffffff', sx, statY, sw, sh, 4 * u);
        stroke(ctx, '#e3e8f0', sx, statY, sw, sh, 4 * u, Math.max(.8, u));
        text(ctx, score, sx + sw / 2, statY + sh / 2, sw * .95, size * u, { ...digit, color: sx === x ? colors.ink : colors.soft });
    }
}

function identity(ctx, L, team, logo, showSchool, cy, h) {
    const { u, logoW, logoX, contentX, solvedX, classic } = L;
    const school = showSchool && team?.organizationName;
    const name = teamName(team), logoY = cy + h * .18 - logoW / 2;
    box(ctx, '#f8fafe', logoX, logoY, logoW, logoW, 9 * u);
    stroke(ctx, '#dbe3ef', logoX, logoY, logoW, logoW, 9 * u, Math.max(1, u));
    if (!showSchool || !cropImage(ctx, logo, logoX + 3 * u, logoY + 3 * u, logoW - 6 * u, logoW - 6 * u, false, 5 * u)) {
        seal(ctx, school || name, logoX + logoW / 2, logoY + logoW / 2, logoW * .98);
    }
    const icon = 21 * u, center = contentX + 18 * u;
    if (team?.unrank) star(ctx, center, cy, icon * 1.18, '#76869f');
    else hexagon(ctx, center, cy, icon, '#406fba');
    const start = center + icon, room = solvedX - start - 14 * u;
    const primary = classic ? name : school || name, secondary = school && (classic ? school : name);
    const size = 32 * u;
    ctx.font = '800 ' + size + 'px ' + sans;
    const firstWidth = secondary ? Math.min(room * .56, Math.ceil(ctx.measureText(primary).width)) : room;
    text(ctx, primary, start, cy, firstWidth, size, { weight: 800, color: colors.ink });
    if (secondary) {
        const bar = start + firstWidth + 12 * u, next = bar + 12 * u, width = start + room - next;
        const members = !classic && h >= 78 && team?.members?.join(' · ');
        box(ctx, colors.accent, bar, cy - h * .21, Math.max(2, 2 * u), h * .42);
        text(ctx, secondary, next, cy - (members ? h * .092 : 0), width, 24 * u, { color: colors.soft, weight: 600 });
        if (members) text(ctx, members, next, cy + h * .137, width, 15 * u, { color: colors.muted, weight: 500 });
    }
}

export function board(ctx, L, data, teamOf, problems, logoOf, fx) {
    const { left, inner, pitch, u, classic, column } = L;
    box(ctx, classic ? '#e8eef6' : colors.page, 0, 0, L.width, HEIGHT);
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, L.tableTop, inner, HEIGHT - L.tableTop);
    ctx.clip();
    for (const row of data.rows) {
        const team = teamOf.get(row.id);
        const gutter = classic ? pitch * .045 : 0, y = L.tableTop + row.position * pitch + gutter, h = pitch - gutter;
        const fill = row.judging ? colors.judging : row.recent ? colors.recent : colors.page;
        box(ctx, fill, left, y, inner, h, classic ? 7 * u : 0);
        if (!classic) box(ctx, colors.line, left, y + h - 1, inner, 1);
        if (row.judging) {
            box(ctx, colors.accent, left, y, 6 * u, h);
            stroke(ctx, '#8eb7ff', left + 1, y + 1, inner - 2, h - 2, classic ? 7 * u : 0, 2);
        }
        scores(ctx, L, row, y, h);
        identity(ctx, L, team, logoOf(team), data.showSchool, y + h * .32, h);
        const cells = row.cells || data.state.results[row.id] || [];
        const gap = Math.min(column * .09, 5 * u);
        problems.forEach((problem, p) => {
            const focus = row.judging && data.problemIndex === p;
            chip(ctx, cells[p], problem, L.contentX + p * column + gap / 2, y + h * .64, column - gap, h * .304,
                focus ? { judging: true, pulse: fx.pulse, glow: fx.glow } : {});
        });
    }
    ctx.restore();
    header(ctx, L, problems);
}
