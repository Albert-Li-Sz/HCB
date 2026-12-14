// Second generation: score below rank, school first, a full-width ceremony stage.
import { HEIGHT, box, cropImage, seal, stroke, teamName, text, titleLines, unit } from './draw.js';
import { colors } from './scoreboard.js';
import { plaques, spaced, stage, vertical } from './ceremony.js';

export { board, layout as stageLayout } from './scoreboard.js';
export { awardCard } from './ceremony.js';

/** The dark curtain that opens the session; `leave` lifts it off the board. */
export function openingCard(ctx, L, summary, enter, leave = 0, photo) {
    if (leave >= 1) return;
    ctx.save();
    ctx.translate(0, -HEIGHT * leave * leave);
    const g = ctx.createLinearGradient(0, 0, L.width * .65, HEIGHT);
    g.addColorStop(0, '#0b1220');
    g.addColorStop(1, '#123e81');
    box(ctx, g, 0, 0, L.width, HEIGHT);
    if (photo) {
        cropImage(ctx, photo, 0, 0, L.width, HEIGHT, true);
        box(ctx, 'rgba(8,16,32,.72)', 0, 0, L.width, HEIGHT);
    }
    if (!photo) {
        // A quiet blue arc echoes the edge of the school seal.
        ctx.save();
        ctx.strokeStyle = 'rgba(96,160,255,.14)';
        ctx.lineWidth = 1.5;
        for (let i = 0; i < 9; ++i) {
            ctx.beginPath();
            ctx.arc(L.width * .85, -200, 500 + i * 58, 0, 2 * Math.PI);
            ctx.stroke();
        }
        ctx.restore();
    }
    box(ctx, colors.accent, 0, HEIGHT - 6, L.width, 6);
    ctx.globalAlpha *= unit(enter);
    const cx = L.width / 2, span = Math.min(L.inner, 1600);
    spaced(ctx, '闭幕式滚榜  ·  RANK ROLL', cx, 300, span, 24, { align: 'center', color: '#93b4ff' });
    titleLines(ctx, summary.title, cx, 405, span, 80, '#ffffff');
    const tiles = [['参赛队伍', 'TEAMS', summary.teams], ['院校', 'SCHOOLS', summary.schools], ['赛题', 'PROBLEMS', summary.problems]];
    if (summary.freezeMinutes) tiles.push(['封榜', 'FROZEN', summary.freezeMinutes + "'"]);
    const tileW = Math.min(300, span / tiles.length - 24), startX = cx - (tiles.length * (tileW + 24) - 24) / 2;
    tiles.forEach(([zh, en, value], i) => {
        const x = startX + i * (tileW + 24);
        box(ctx, 'rgba(255,255,255,0.06)', x, 520, tileW, 170, 12);
        stroke(ctx, 'rgba(147,180,255,0.25)', x, 520, tileW, 170, 12, 1.5);
        text(ctx, zh, x + 22, 556, tileW * .55, 22, { color: '#cbd5e1', weight: 600 });
        spaced(ctx, en, x + tileW - 22, 556, tileW * .45, 13, { align: 'right', color: '#7c8db5' });
        text(ctx, value, x + tileW / 2, 632, tileW - 30, 64, { align: 'center', color: '#ffffff', weight: 800 });
    });
    const lines = [['gold', '金奖'], ['silver', '银奖'], ['bronze', '铜奖']].filter(([tier]) => summary.medals?.[tier]);
    const lineW = 240, lx = cx - (lines.length * (lineW + 20) - 20) / 2;
    lines.forEach(([tier, zh], i) => {
        const tone = plaques[tier], x = lx + i * (lineW + 20);
        box(ctx, vertical(ctx, 740, 70, tone.top, tone.bottom), x, 740, lineW, 70, 8);
        text(ctx, zh + ' ' + summary.medals[tier] + ' 队', x + lineW / 2, 776, lineW - 24, 30, { align: 'center', color: tone.ink, weight: 800 });
    });
    ctx.restore();
}

/** An award shared by many teams: the blue stage with a card per team. */
export function teamListCard(ctx, L, heading, entries, enter, page) {
    ctx.save();
    ctx.globalAlpha *= unit(enter);
    const sheet = stage(ctx, 0, 0, L.width, HEIGHT, heading, 'AWARD WINNERS');
    sheet.draw();
    const { frame, plaque } = sheet;
    const perPage = 12, columns = L.width < 1400 ? 2 : 3;
    const pages = Math.max(1, Math.ceil(entries.length / perPage));
    const shown = entries.slice(page % pages * perPage, (page % pages + 1) * perPage);
    const gridX = plaque.x, gridW = plaque.w, top = plaque.y + plaque.h + 40;
    const cardW = (gridW - (columns - 1) * 20) / columns, cardH = Math.min(120, (frame.y + frame.h - 40 - top) / (perPage / columns) - 16);
    shown.forEach((entry, i) => {
        const x = gridX + (i % columns) * (cardW + 20), y = top + Math.floor(i / columns) * (cardH + 16);
        box(ctx, 'rgba(255,255,255,0.94)', x, y, cardW, cardH, 12);
        box(ctx, colors.accent, x, y + 16, 5, cardH - 32, 2.5);
        text(ctx, entry.title, x + 26, y + cardH * .38, cardW - 46, 32, { weight: 800 });
        text(ctx, entry.detail, x + 26, y + cardH * .72, cardW - 46, 21, { color: colors.muted, weight: 600 });
    });
    if (pages > 1) text(ctx, (page % pages + 1) + ' / ' + pages, frame.x + frame.w - 30, frame.y + frame.h - 30, 200, 22, { align: 'right', color: '#dbe7ff' });
    ctx.restore();
}

/** The close: runner-up, champion and third place on the blue stage. */
export function podiumCard(ctx, L, winners, teamOf, logoOf, cycle, enter, progress, summary) {
    ctx.save();
    ctx.globalAlpha *= unit(enter);
    const sheet = stage(ctx, 0, 0, L.width, HEIGHT, summary.title, '亚军 · 冠军 · 季军');
    sheet.draw();
    const { frame, plaque } = sheet;
    if (!winners.some(Boolean)) {
        text(ctx, '暂无领奖队伍', L.width / 2, HEIGHT / 2 + 60, L.inner, 48, { align: 'center', color: '#dbe7ff' });
        ctx.restore();
        return;
    }
    const names = ['冠军', '亚军', '季军'], tiers = ['gold', 'silver', 'bronze'];
    const slot = plaque.w / 3, base = frame.y + frame.h - 30;
    [1, 0, 2].forEach((rank, column) => {
        const winner = winners[rank];
        if (!winner?.teamIds.length) return;
        const show = unit(progress[rank]);
        const cx = plaque.x + slot * column + slot / 2;
        const plinth = [220, 160, 120][rank] * show, tone = plaques[tiers[rank]];
        ctx.save();
        ctx.globalAlpha *= show;
        box(ctx, vertical(ctx, base - plinth, plinth, tone.top, tone.bottom), cx - slot * .4, base - plinth, slot * .8, plinth, 10);
        text(ctx, rank + 1, cx, base - plinth / 2, slot * .4, Math.min(110, plinth * .62), { align: 'center', color: tone.ink, weight: 900 });
        const cardH = 300, cardY = base - plinth - cardH - 18;
        box(ctx, '#ffffff', cx - slot * .42, cardY, slot * .84, cardH, 14);
        const id = winner.teamIds[cycle % winner.teamIds.length], team = teamOf.get(id);
        const mark = 96;
        if (!cropImage(ctx, logoOf(team), cx - mark / 2, cardY + 22, mark, mark, false)) seal(ctx, (summary.showSchool && team?.organizationName) || teamName(team), cx, cardY + 22 + mark / 2, mark);
        text(ctx, winner.name || names[rank], cx, cardY + 160, slot * .76, rank === 0 ? 46 : 38, { align: 'center', color: tone.ink, weight: 800 });
        text(ctx, teamName(team), cx, cardY + 214, slot * .76, 32, { align: 'center', weight: 800 });
        text(ctx, summary.showSchool ? team?.organizationName : '', cx, cardY + 258, slot * .76, 22, { align: 'center', color: colors.muted, weight: 600 });
        if (winner.teamIds.length > 1) text(ctx, (cycle % winner.teamIds.length + 1) + ' / ' + winner.teamIds.length, cx, cardY - 22, slot * .76, 20, { align: 'center', color: '#dbe7ff' });
        ctx.restore();
    });
    ctx.restore();
}
