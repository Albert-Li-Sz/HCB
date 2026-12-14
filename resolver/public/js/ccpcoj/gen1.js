// First generation: compact score columns and light dialogs over the frozen standings.
import { HEIGHT, box, cropImage, seal, stroke, teamName, text, titleLines, unit } from './draw.js';
import { colors, layout } from './scoreboard.js';
import { spaced, vertical } from './ceremony.js';

export { board } from './scoreboard.js';
export { awardCard } from './ceremony.js';
export const stageLayout = (width, rows, count) => layout(width, rows, count, true);

function dialog(ctx, L, title, caption, enter, { width = 1680, height = 900 } = {}) {
    const show = unit(enter);
    const w = Math.min(width, L.width - 80), h = Math.min(height, HEIGHT - 80);
    const x = (L.width - w) / 2, y = (HEIGHT - h) / 2 + 36 * (1 - show);
    ctx.globalAlpha *= show;
    box(ctx, 'rgba(8,24,53,.72)', 0, 0, L.width, HEIGHT);
    box(ctx, '#ffffff', x, y, w, h, 12);
    box(ctx, vertical(ctx, y, 80, '#1a437b', '#102d56'), x, y, w, 80, 10);
    box(ctx, colors.accent, x, y + 76, w, 4);
    text(ctx, title, x + 32, y + 40, w * .55, 32, { color: '#ffffff', weight: 800 });
    spaced(ctx, caption, x + w - 32, y + 40, w * .4, 18, { align: 'right', color: '#cadaff' });
    return { x: x + 32, y: y + 104, w: w - 64, h: h - 132 };
}

export function openingCard(ctx, L, summary, enter, _leave, photo) {
    ctx.save();
    const body = dialog(ctx, L, '闭幕式滚榜', 'RANK ROLL', enter, { width: 1420, height: 560 });
    if (photo?.naturalWidth) {
        const width = body.w * .4;
        cropImage(ctx, photo, body.x, body.y, width, body.h, false, 8);
        body.x += width + 32;
        body.w -= width + 32;
    }
    const cx = body.x + body.w / 2;
    titleLines(ctx, summary.title, cx, body.y + 136, body.w - 22, photo ? 56 : 72, colors.ink);
    const stats = [['参赛队伍', summary.teams], ['赛题', summary.problems]];
    if (summary.freezeMinutes) stats.push(['封榜时长', summary.freezeMinutes + '′']);
    const slot = body.w / stats.length;
    box(ctx, '#f1f6ff', body.x, body.y + 258, body.w, 152, 8);
    stats.forEach(([label, value], i) => {
        const x = body.x + slot * i;
        if (i) box(ctx, '#ccdaee', x, body.y + 287, 1, 94);
        text(ctx, label, x + slot / 2, body.y + 298, slot, 24, { align: 'center', color: colors.soft });
        text(ctx, value, x + slot / 2, body.y + 362, slot, 54, { align: 'center', weight: 800, color: '#194c9f' });
    });
    ctx.restore();
}

/** A list of teams in a dialog, for an award shared by many teams. */
export function teamListCard(ctx, L, heading, entries, enter, page) {
    ctx.save();
    const body = dialog(ctx, L, '获奖名单', 'AWARD WINNERS', enter);
    text(ctx, heading, body.x, body.y + 40, body.w, 56, { weight: 800 });
    const columns = 2, perPage = 12;
    const pages = Math.max(1, Math.ceil(entries.length / perPage));
    const shown = entries.slice(page % pages * perPage, (page % pages + 1) * perPage);
    const perColumn = Math.max(1, Math.ceil(shown.length / columns));
    const colW = (body.w - 16) / columns, rowH = Math.min(100, (body.h - 110) / (perPage / columns));
    shown.forEach((entry, i) => {
        const col = Math.floor(i / perColumn), x = body.x + col * (colW + 16), y = body.y + 100 + (i % perColumn) * rowH;
        box(ctx, i % 2 ? '#f7f9fc' : '#edf4ff', x, y, colW, rowH - 10, 4);
        text(ctx, entry.title, x + 18, y + (rowH - 10) * .36, colW - 36, 30);
        text(ctx, entry.detail, x + 18, y + (rowH - 10) * .74, colW - 36, 20, { color: colors.muted, weight: 600 });
    });
    if (pages > 1) text(ctx, (page % pages + 1) + ' / ' + pages, body.x + body.w, body.y + body.h - 10, 200, 22, { align: 'right', color: colors.muted });
    ctx.restore();
}


/** The podium at the close: champion in the middle, runner-up left and third place right. */
export function podiumCard(ctx, L, winners, teamOf, logoOf, cycle, enter, progress, summary) {
    ctx.save();
    const body = dialog(ctx, L, '领奖台', 'PODIUM', enter, { height: 860 });
    if (!winners.some(Boolean)) {
        text(ctx, '暂无领奖队伍', body.x + body.w / 2, body.y + body.h / 2, body.w, 48, { align: 'center', color: colors.muted });
        ctx.restore();
        return;
    }
    const tones = ['#865600', '#58667a', '#854224'];
    const names = ['冠军', '亚军', '季军'];
    const slot = body.w / 3;
    [1, 0, 2].forEach((rank, column) => {
        const winner = winners[rank];
        if (!winner?.teamIds.length) return;
        const show = unit(progress[rank]);
        const cx = body.x + slot * column + slot / 2;
        const top = body.y + 30 + [0, 50, 90][rank] + (1 - show) * 30;
        ctx.save();
        ctx.globalAlpha *= show;
        const id = winner.teamIds[cycle % winner.teamIds.length], team = teamOf.get(id);
        const badge = 140;
        box(ctx, '#ffffff', cx - badge / 2, top, badge, badge, 6);
        if (!cropImage(ctx, logoOf(team), cx - badge / 2, top, badge, badge, false, 6)) seal(ctx, (summary.showSchool && team?.organizationName) || teamName(team), cx, top + badge / 2, badge);
        stroke(ctx, '#dee2e6', cx - badge / 2, top, badge, badge, 6, 2);
        text(ctx, winner.name || names[rank], cx, top + badge + 66, slot - 40, rank === 0 ? 80 : 64, { align: 'center', color: tones[rank], weight: 800 });
        text(ctx, teamName(team), cx, top + badge + 142, slot - 40, 40, { align: 'center' });
        text(ctx, summary.showSchool ? team?.organizationName : '', cx, top + badge + 190, slot - 40, 26, { align: 'center', color: colors.muted, weight: 600 });
        if (winner.teamIds.length > 1) {
            text(ctx, (cycle % winner.teamIds.length + 1) + ' / ' + winner.teamIds.length, cx, top + badge + 230, slot - 40, 22, { align: 'center', color: colors.muted });
        }
        const base = body.y + body.h, plinth = [200, 150, 110][rank] * show;
        box(ctx, ['#f9c540', '#d5dfed', '#e6ad7c'][rank], cx - slot * .36, base - plinth, slot * .72, plinth, 6);
        text(ctx, rank + 1, cx, base - plinth / 2, slot * .5, Math.min(100, plinth * .6), { align: 'center', color: tones[rank], weight: 900 });
        ctx.restore();
    });
    ctx.restore();
}
