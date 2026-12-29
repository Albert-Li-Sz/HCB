// These functions execute in Chromium, with only data (never author HTML) crossing the boundary.
export async function drawFigure({ item, data }) {
    const main = document.querySelector('main');
    main.replaceChildren();
    const html = (parent, tag, className = '', text = '') => {
        const el = document.createElement(tag);
        if (className) el.className = className;
        if (text) {
            text.split(/(`[^`]+`)/g).forEach((part, i) => {
                if (i % 2) {
                    const code = document.createElement('code');
                    code.textContent = part.slice(1, -1);
                    el.append(code);
                } else el.append(part);
            });
        }
        parent.append(el);
        return el;
    };
    const svg = (parent, tag, attrs) => {
        const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [attr, value] of Object.entries(attrs)) el.setAttribute(attr, value);
        parent.append(el);
        return el;
    };
    const icons = {
        desktop: 'M3 4h18v12H3z M12 16v4 M7 20h10',
        server: 'M3 3h18v7H3z M3 14h18v7H3z M6 6.5h1 M6 17.5h1 M15 6.5h3 M15 17.5h3',
        network: 'M9 2h6v5H9z M3 16h6v5H3z M15 16h6v5h-6z M12 7v5 M6 16v-4h12v4',
        package: 'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5v4',
        team: 'M12 8a4 4 0 1 1-8 0a4 4 0 1 1 8 0 M2 21v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2 M16 5a3.5 3.5 0 0 1 0 7 M17 15a5 5 0 0 1 5 5v1',
        clock: 'M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0 M12 6v6l4 2',
        camera: 'M3 6h12v12H3z M15 10l6-4v12l-6-4z',
        print: 'M6 8V3h12v5 M6 17H2V8h20v9h-4 M6 14h12v7H6z M17 11h1',
        file: 'M5 2h9l5 5v15H5z M14 2v6h5 M9 12h6 M9 16h6',
        terminal: 'M2 4h20v16H2z M6 9l3 3-3 3 M12 15h5',
        download: 'M12 3v12 M7 10l5 5 5-5 M3 15v6h18v-6',
        upload: 'M12 15V3 M7 8l5-5 5 5 M3 15v6h18v-6',
        eye: 'M2 12Q12-4 22 12Q12 28 2 12z M15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0',
        check: 'M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0 M7 12l3.5 3.5L17 9',
    };
    function icon(parent, name) {
        if (!Object.hasOwn(icons, name)) throw new Error(`unknown flow icon "${name}"`);
        const symbol = svg(parent, 'svg', { class: 'symbol', viewBox: '0 0 24 24' });
        svg(symbol, 'path', { d: icons[name], fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    }

    const head = html(main, 'header');
    html(head, 'h1', '', item.title);
    if (item.caption) html(head, 'p', '', item.caption);
    const section = html(main, 'section', data ? 'screen' : 'flow');
    const count = item.steps.length;
    const long = item.steps.some((step) => step.label.length > 16 || step.detail?.length > 45);
    let layout = item.layout || (count > 3 || long ? 'list' : 'path');
    if (data) {
        const frame = html(section, 'div', 'frame');
        const img = html(frame, 'img');
        img.src = data;
        await img.decode();
        const [x, y, w, h] = item.crop ?? [0, 0, img.naturalWidth, img.naturalHeight];
        if (x + w > img.naturalWidth || y + h > img.naturalHeight) throw new Error('crop outside source image');
        const ratio = w / h;
        layout = item.layout || (ratio < 1.25 ? 'right' : 'bottom');
        const width = layout === 'right' ? Math.min(710, Math.round(1120 * ratio)) : 1200;
        const height = Math.round(width / ratio);
        if (height < 90 || width < 200 || height > 2400) throw new Error('crop or layout results in an unreadable screenshot');
        if (layout === 'right') section.style.gridTemplateColumns = `${width}px 1fr`;
        Object.assign(frame.style, { width: width + 'px', height: height + 'px' });
        Object.assign(img.style, {
            width: img.naturalWidth * width / w + 'px', height: img.naturalHeight * height / h + 'px',
            left: -x * width / w + 'px', top: -y * height / h + 'px',
        });
    }
    section.classList.add(layout);
    if (layout === 'list' && item.steps.some((s) => s.label.length > 16)) section.classList.add('stacked');
    const ol = html(section, 'ol');
    const cols = count <= 3 ? count : Math.ceil(count / 2);
    if (layout === 'bottom') ol.style.gridTemplateColumns = `repeat(${count === 3 ? 3 : Math.min(count, 2)}, 1fr)`;
    if (layout === 'path') {
        ol.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
        if (count > cols) ol.style.marginRight = '64px';
    }
    item.steps.forEach((step, i) => {
        const li = html(ol, 'li');
        if (layout === 'path' && i >= cols) {
            li.style.gridColumn = 2 * cols - i;
            li.style.gridRow = '2';
        }
        const node = html(li, 'div', 'node');
        if (layout === 'path' && step.icon) icon(node, step.icon);
        html(node, 'span', 'number', String(i + 1));
        const text = data ? html(li, 'div') : li;
        html(text, 'h2', '', step.label);
        if (layout === 'list' && step.icon) icon(li, step.icon);
        if (step.detail) html(text, 'p', '', step.detail);
    });
    await document.fonts.ready;
    if (!data) {
        const rect = section.getBoundingClientRect();
        const arrows = svg(section, 'svg', { class: 'overlay' });
        const nodes = [...section.querySelectorAll('.node')].map((node) => {
            const { left, top, width, height } = node.getBoundingClientRect();
            return { x: left + width / 2 - rect.x, y: top + height / 2 - rect.y - 2, w: width, h: height };
        });
        for (let i = 1; i < nodes.length; i++) {
            const a = nodes[i - 1], b = nodes[i];
            let line;
            if (layout === 'list') {
                const end = b.y - b.h / 2 - 9;
                line = `M${a.x} ${a.y + a.h / 2 + 9} V${end} m-10 -10 l10 10 10 -10`;
            } else {
                const dir = i < cols ? 1 : -1;
                const end = b.x - dir * (b.w / 2 + 34);
                if (i === cols) {
                    const right = rect.width - 8;
                    line = `M${a.x + a.w / 2 + 34} ${a.y} H${right - 25} q25 0 25 25 V${b.y - 25} q0 25 -25 25 H${end}`;
                } else {
                    const start = a.x + dir * (a.w / 2 + 34);
                    line = `M${start} ${a.y} C${(start + end) / 2} ${a.y},${(start + end) / 2} ${b.y},${end} ${b.y}`;
                }
                line += ` m${-dir * 15} -14 l${dir * 15} 14 ${-dir * 15} 14`;
            }
            svg(arrows, 'path', { d: line, fill: 'none', stroke: '#aa3b09', 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
        }
    }
    return layout;
}

export function inspectFigure() {
    const main = document.querySelector('main');
    const { width, height } = main.getBoundingClientRect();
    if (height > 3200 || main.scrollWidth > width) throw new Error('figure is too large, shorten text or adjust layout');
    const luminance = (rgb) => rgb.match(/\d+/g).slice(0, 3).reduce((sum, v, i) => {
        const c = Number(v) / 255;
        return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    }, 0);
    const occupied = [];
    for (const el of main.querySelectorAll('h1,h2,p,code,.number')) {
        const { left, right, top, bottom } = el.getBoundingClientRect();
        if (left < 0 || right > width || top < 0 || bottom > height || el.scrollWidth > el.clientWidth + 1) {
            throw new Error(`text overflow in ${el.textContent}`);
        }
        // Inline code is already contained in its parent paragraph or heading.
        if (el.tagName !== 'CODE') {
            if (occupied.some((r) => r.left < right && r.right > left && r.top < bottom && r.bottom > top)) {
                throw new Error(`overlapping text in ${el.textContent}`);
            }
            occupied.push({ left, right, top, bottom });
        }
        let bg = el;
        while (getComputedStyle(bg).backgroundColor === 'rgba(0, 0, 0, 0)') bg = bg.parentNode;
        const a = luminance(getComputedStyle(el).color), b = luminance(getComputedStyle(bg).backgroundColor);
        if ((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < 4.5) throw new Error(`low contrast in ${el.textContent}`);
    }
    for (const arrow of main.querySelectorAll('.flow .overlay path')) {
        const { left, top, right, bottom } = arrow.ownerSVGElement.getBoundingClientRect();
        const length = arrow.getTotalLength();
        for (let offset = 0; offset < length; offset += 3) {
            const point = arrow.getPointAtLength(offset);
            const x = left + point.x, y = top + point.y;
            if (x < left + 3 || x > right - 3 || y < top + 3 || y > bottom - 3) throw new Error('flow arrow clipped');
            if (occupied.some((r) => r.left - 3 < x && r.right + 3 > x && r.top - 3 < y && r.bottom + 3 > y)) {
                throw new Error('flow arrow covers text');
            }
        }
    }
    return { width: main.offsetWidth, height: main.offsetHeight };
}
