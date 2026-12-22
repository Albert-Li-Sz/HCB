// Pure geometry shared by the layout preview and the actual output. Slot order never changes.
const references = {
    scoreboard: [960, 540], resolver: [1080, 620], leaders: [680, 390], tiles: [740, 475],
    queue: [480, 480], 'first-solves': [540, 460], 'rank-trend': [780, 420], 'problem-stats': [640, 360],
    clock: [480, 240], countdown: [480, 240], message: [480, 240], poster: [520, 350], floor: [800, 500],
    balloons: [800, 500], reactions: [640, 360], announce: [500, 280],
};
const layouts = {
    single: [[1], [1], ['全屏']],
    left: [[65, 35], [1, 2], ['左侧', '右上', '右下']],
    top: [[1, 1], [3, 2], ['上方', '左下', '右下']],
    grid: [[1, 1], [1, 1], ['左上', '右上', '左下', '右下']],
};
const candidates = [[], ['single'], ['columns', 'rows'], ['left', 'top', 'columns', 'rows'], ['grid', 'columns', 'rows']];
export function screenLayout(width, height, panes, prior = '', lock = false) {
    const n = panes.length;
    function evaluate(name) {
        const horizontal = name === 'columns';
        const equal = Array(n).fill(1);
        const [columns, rows, positions] = layouts[name] || [
            horizontal ? equal : [1], horizontal ? [1] : equal,
            n === 2 ? (horizontal ? ['左侧', '右侧'] : ['上方', '下方']) :
                equal.map((_, i) => '第' + (i + 1) + (horizontal ? '列' : '行')),
        ];
        const sum = a => a.reduce((x, y) => x + y, 0);
        const sizes = panes.map(({ type, scale }, i) => {
            const column = name === 'left' && i ? 1 : name === 'top' && i ? i - 1 : i % columns.length;
            const row = name === 'top' && i ? 1 : name === 'left' && i ? i - 1 : Math.floor(i / columns.length);
            const w = i === 0 && name === 'top' ? width : width * columns[column] / sum(columns);
            const h = i === 0 && name === 'left' ? height : height * rows[row] / sum(rows);
            const [mw, mh] = references[type] || [600, 400];
            // Blanking a region must not move the other presentations, even on reload.
            const score = Math.min(w / mw, h / mh) / (scale || 1);
            const x = width * sum(columns.slice(0, column)) / sum(columns);
            const y = height * sum(rows.slice(0, row)) / sum(rows);
            return { x, y, w, h, score, column, row };
        });
        const score = Math.min(...sizes.map(s => s.score));
        const tracks = a => a.map(size => 'minmax(0,' + size + 'fr)').join(' ');
        return { name, positions, sizes, score, columns: tracks(columns), rows: tracks(rows) };
    }
    const choices = candidates[n].map(evaluate);
    // Prefer normal reading order on a tie; avoid thrashing during slight changes in size.
    const best = choices.reduce((a, b) => b.score > a.score ? b : a);
    const current = choices.find(c => c.name === prior);
    return current && (lock || current.score * 1.08 >= best.score) ? current : best;
}
// ICPC Tools uses fixed pixel insets and a minimum 30px problem cell, plus a 5px gap.
// Give its renderer a large enough backing surface. CSS object-fit contains the whole result.
export function paneCanvasSize(w, h, dpr, type, problems, scale = 1) {
    let aspect = Math.max(1, w) / Math.max(1, h);
    let width = Math.max(1, w * dpr);
    if (type === 'queue' || type === 'scoreboard' || type === 'leaders' || type === 'first-solves') {
        const rows = type === 'queue' ? 12 : Math.max(4, Math.round(12 / scale));
        // The port reserves three row heights and 70px for rank/logo and totals.
        // Leave room for attempt counts and three-digit times without hiding columns.
        aspect = Math.max(aspect, 0.8, (3 + problems * 0.72) / rows);
        const cells = 70 + 35 * problems;
        width = Math.max(width, 900, (cells + 2) / (1 - 3 / (rows * aspect)));
    }
    width = Math.min(3840, Math.ceil(width), Math.floor(Math.sqrt(8300000 * aspect)));
    return { width: Math.max(1, width), height: Math.max(1, Math.round(width / aspect)) };
}

export function arrange(root, layout) {
    root.dataset.arrangement = layout.name;
    root.style.gridTemplateColumns = layout.columns;
    root.style.gridTemplateRows = layout.rows;
    for (const [i, el] of [...root.children].entries()) {
        const { column, row } = layout.sizes[i];
        el.style.gridColumn = i === 0 && layout.name === 'top' ? '1 / -1' : String(column + 1);
        el.style.gridRow = i === 0 && layout.name === 'left' ? '1 / -1' : String(row + 1);
    }
}
