// Run inside Chrome. Fit the arrows to the visible crop, keeping the original
// screenshot coordinates in the JSON even if an author adjusts the crop.
export function annotate(item) {
    const frame = document.querySelector('.frame');
    const img = frame.querySelector('img');
    const { clientWidth: w, clientHeight: h } = frame;
    const [sx, sy, sw, sh] = item.crop ?? [0, 0, img.naturalWidth, img.naturalHeight];
    const left = (x) => (x - sx) * w / sw;
    const top = (y) => (y - sy) * h / sh;
    const targets = item.steps.map(({ at: [x, y], box, from }, i) => {
        if (x < sx || y < sy || x >= sx + sw || y >= sy + sh) throw new Error(`step ${i + 1} outside crop`);
        const px = left(x), py = top(y);
        const edges = box
            ? [left(box[0]), top(box[1]), left(box[0] + box[2]), top(box[1] + box[3])]
            : [px - 9, py - 9, px + 9, py + 9];
        if (box && (edges[0] < 0 || edges[1] < 0 || edges[2] > w || edges[3] > h)) throw new Error(`step ${i + 1} box outside crop`);
        return { x: px, y: py, edges, from, i };
    });

    // Estimate how much type or detail each marker would cover. Solid regions
    // cost zero in both light and dark screenshots. No pixels are modified.
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
    const pixels = ctx.getImageData(0, 0, w, h).data;
    const gray = (p) => (pixels[p] + pixels[p + 1] * 2 + pixels[p + 2]) / 4;
    function ink({ x, y, r }) {
        let sum = 0;
        for (let a = -r; a <= r; a += 3) {
            for (let b = -r; b <= r; b += 3) {
                if (a * a + b * b > r * r) continue;
                const u = Math.round(x + a), v = Math.round(y + b);
                if (u < 2 || v < 2 || u >= w - 2 || v >= h - 2) continue;
                const p = (v * w + u) * 4;
                const diff = Math.abs(gray(p - 8) - gray(p + 8)) + Math.abs(gray(p - 8 * w) - gray(p + 8 * w));
                sum += Math.min(diff / 100, 1);
            }
        }
        return sum;
    }

    const directions = {
        top: [0, -1], bottom: [0, 1], right: [1, 0], left: [-1, 0],
        'top-right': [1, -1], 'top-left': [-1, -1], 'bottom-right': [1, 1], 'bottom-left': [-1, 1],
    };
    // Circles conservatively cover the badge, shaft, arrowhead and white halo.
    const overlaps = (a, b) => a.some((p) => b.some((q) => (p.x - q.x) ** 2 + (p.y - q.y) ** 2 < (p.r + q.r + 2) ** 2));
    const intersects = ({ x, y, r }, [x1, y1, x2, y2]) =>
        Math.max(0, x1 - x, x - x2) ** 2 + Math.max(0, y1 - y, y - y2) ** 2 < r * r;
    const choices = targets.map(({ x, y, edges: [x1, y1, x2, y2], from, i }) => {
        const routes = [], fallback = [];
        for (const [name, [dx, dy]] of Object.entries(directions)) {
            if (from && name !== from) continue;
            const edge = Math.min(dx === 0 ? Infinity : dx < 0 ? x - x1 : x2 - x, dy === 0 ? Infinity : dy < 0 ? y - y1 : y2 - y);
            const u = dx / Math.hypot(dx, dy), v = dy / Math.hypot(dx, dy);
            const tip = { x: x + edge * dx + u * 6, y: y + edge * dy + v * 6 };
            const disk = (dist, r) => ({ x: tip.x + u * dist, y: tip.y + v * dist, r });
            // At 45° against a flat edge, (6 + 9) / sqrt(2) < 11. Move
            // these tips out by 2px without relaxing any collision checks.
            const diagonal = dx && dy && intersects(disk(9, 11), targets[i].edges);
            if (diagonal) {
                tip.x += u * 2;
                tip.y += v * 2;
            }
            for (const distance of [82, 108, 62, 145]) {
                const marker = disk(distance, 28);
                const shape = [marker, disk(0, 4), disk(9, 11), disk(18, 16)];
                for (let d = 28; d < distance - 20; d += 8) shape.push(disk(d, 8));
                if (shape.some((p) => p.x < p.r || p.y < p.r || p.x + p.r > w || p.y + p.r > h)) continue;
                if (targets.some((t) => shape.some((p) => intersects(p, t.edges)))) continue;
                const score = shape.reduce((sum, p) => sum + ink(p), 0) + Math.abs(distance - 82) / 6 + (dx && dy ? 4 : 0);
                (diagonal ? fallback : routes).push({ i, name, tip, marker, angle: Math.atan2(v, u) * 180 / Math.PI, distance, shape, score });
            }
        }
        if (!routes.length && !fallback.length) throw new Error(`step ${i + 1} has no clear arrow route, change "from", "box" or "crop"`);
        return { routes, fallback };
    });
    // Start with the least flexible step. Backtrack if a preferred direction
    // would leave a later marker with no collision-free position.
    const selected = [];
    function place(options, index) {
        if (index === options.length) return true;
        for (const candidate of options[index]) {
            if (selected.some((route) => overlaps(candidate.shape, route.shape))) continue;
            selected.push(candidate);
            if (place(options, index + 1)) return true;
            selected.pop();
        }
        return false;
    }
    // Keep the original search order for every already-solvable figure.
    function solve(retry) {
        const options = choices.map(({ routes, fallback }) =>
            (retry ? routes.concat(fallback) : routes).sort((a, b) => a.score - b.score));
        return place(options.sort((a, b) => a.length - b.length), 0);
    }
    if (!solve(false) && !solve(true)) throw new Error('arrows would overlap, change "from", "box" or "crop" or split the figure');

    function make(tag, attrs, parent = frame) {
        const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [attr, value] of Object.entries(attrs)) el.setAttribute(attr, value);
        parent.append(el);
        return el;
    }
    const overlay = make('svg', { class: 'overlay', viewBox: `0 0 ${w} ${h}` });
    const accent = getComputedStyle(frame).getPropertyValue('--accent');
    for (const { i, tip, marker, distance, angle } of selected) {
        make('path', {
            d: `M0 0L20 -12V-3H${distance}V3H20V12Z`,
            transform: `translate(${tip.x},${tip.y}) rotate(${angle})`, fill: accent, stroke: 'white',
            'stroke-linejoin': 'round', 'stroke-width': 6, 'paint-order': 'stroke fill',
        }, overlay);
        make('circle', { cx: marker.x, cy: marker.y, r: 24, stroke: 'white', 'stroke-width': 4, fill: accent }, overlay);
        make('text', {
            x: marker.x, y: marker.y, 'text-anchor': 'middle', 'dominant-baseline': 'central',
            fill: 'white', 'font-family': 'Arial, sans-serif', 'font-weight': 700, 'font-size': 29,
        }, overlay).textContent = String(i + 1);
    }
    return selected.sort((a, b) => a.i - b.i).map(({ name, tip, marker }) => ({ from: name, tip, marker }));
}
