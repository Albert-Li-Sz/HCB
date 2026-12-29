'use strict';

const $ = selector => document.querySelector(selector);
const all = selector => Array.from(document.querySelectorAll(selector));
const { base } = document.body.dataset;
const switcher = $('.switcher');
const narrow = matchMedia('(max-width: 980px)');
const article = $('main');
const mobileNav = $('.mobile [data-menu]');
const guideNotes = all('.guide-notes');

// Keep the numbered transcript directly below a small diagram. Once the
// reader has toggled it, subsequent rotations respect their own choice.
const notePreference = new WeakSet();
for (const note of guideNotes) {
    note.querySelector('summary').onclick = () => notePreference.add(note);
}
function sizeNotes() {
    const show = $('article').clientWidth < 720;
    for (const note of guideNotes) {
        if (!notePreference.has(note) && note.open !== show) note.open = show;
    }
}
sizeNotes();
window.addEventListener('resize', sizeNotes);

function theme(mode) {
    document.documentElement.dataset.theme = mode;
    for (const button of all('button[data-theme]')) {
        button.setAttribute('aria-pressed', button.dataset.theme === mode);
    }
}
theme(document.documentElement.dataset.theme || 'auto');
for (const button of all('button[data-theme]')) {
    button.onclick = () => {
        theme(button.dataset.theme);
        try { localStorage.setItem('hcb-docs-theme', button.dataset.theme); } catch {}
    };
}

function drawer(open) {
    if (open === document.body.classList.contains('drawer')) return;
    document.body.classList.toggle('drawer', open);
    mobileNav.setAttribute('aria-expanded', open);
    article.inert = open;
    $('.mobile').inert = open;
    $('.skip').inert = open;
    if (open) {
        $('#sidebar [data-menu]').focus();
        revealCurrent();
    } else if (narrow.matches) mobileNav.focus({ preventScroll: true });
}
mobileNav.onclick = () => drawer(true);
$('.shade').onclick = $('#sidebar [data-menu]').onclick = () => drawer(false);
narrow.addEventListener('change', () => drawer(false));
for (const panel of all('[data-panel]')) panel.onclick = () => {
    const compact = document.body.classList.toggle('compact');
    $(compact ? '.expand' : '#sidebar [data-panel]').focus();
    sizeNotes();
};
document.addEventListener('click', event => {
    if (!switcher.contains(event.target)) switcher.open = false;
});
const current = $('#sidebar a[aria-current]');
const menu = $('#sidebar nav');
function revealCurrent() {
    const rect = current.getBoundingClientRect();
    const frame = menu.getBoundingClientRect();
    if (rect.top < frame.top || rect.bottom > frame.bottom) {
        menu.scrollTop += rect.top - frame.top - frame.height / 2;
    }
}
try { menu.scrollTop = Number(sessionStorage.getItem('hcb-docs-scroll')); } catch {}
if (!narrow.matches) revealCurrent();
window.addEventListener('pagehide', () => {
    try { sessionStorage.setItem('hcb-docs-scroll', menu.scrollTop); } catch {}
});

const headings = all('article :is(h2, h3, h4, h5, h6)');
const anchors = new Map();
for (const link of all('.toc a, .mobile-toc a')) {
    const id = link.getAttribute('href').slice(1);
    if (!anchors.has(id)) anchors.set(id, []);
    anchors.get(id).push(link);
}
let previous, offsets, end;
function activeHeading() {
    const y = window.scrollY;
    const i = end > 0 && y >= end ? headings.length - 1 : Math.max(0, offsets.findLastIndex(top => top <= y + 105));
    const heading = headings[i];
    if (previous === heading) return;
    for (const link of anchors.get(previous?.id) || []) link.removeAttribute('aria-current');
    previous = heading;
    for (const link of anchors.get(heading.id) || []) {
        link.setAttribute('aria-current', 'location');
        const outline = link.closest('.toc');
        if (outline && !mobileToc.matches) {
            const top = link.offsetTop;
            if (top < outline.scrollTop || top + link.offsetHeight > outline.scrollTop + outline.clientHeight) {
                outline.scrollTop = top - outline.clientHeight / 2;
            }
        }
    }
}
const mobileToc = matchMedia('(max-width: 1150px)');
function measureHeadings() {
    const y = window.scrollY;
    offsets = headings.map(h => h.getBoundingClientRect().top + y);
    end = document.documentElement.scrollHeight - window.innerHeight - 2;
    activeHeading();
}
measureHeadings();
new ResizeObserver(measureHeadings).observe(article);
document.addEventListener('scroll', activeHeading, { passive: true });
window.addEventListener('resize', measureHeadings);
window.addEventListener('load', measureHeadings);
for (const a of all('.mobile-toc a')) a.onclick = () => { $('.mobile-toc').open = false; };
for (const button of all('[data-copy]')) {
    button.onclick = async () => {
        const code = button.closest('.snippet').querySelector('code');
        const label = button.querySelector('span');
        try {
            await navigator.clipboard.writeText(code.textContent);
            button.classList.add('done');
            label.textContent = '已复制';
        } catch {
            const range = document.createRange();
            range.selectNodeContents(code);
            getSelection().removeAllRanges();
            getSelection().addRange(range);
            label.textContent = '已选中，请手动复制';
        }
        clearTimeout(button.resetTimer);
        button.resetTimer = setTimeout(() => {
            label.textContent = '复制';
            button.classList.remove('done');
        }, 2200);
    };
}

const zoom = $('#zoom');
const stage = zoom.querySelector('.zoom-stage');
const photo = stage.querySelector('img');
const scales = Object.fromEntries(all('[data-scale]').map(button => [button.dataset.scale, button]));
let source, fit, scale, drag;
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
function scaleImage(request, point) {
    // Keep the point under the pointer (or the centre of the viewport) in place.
    const view = stage.getBoundingClientRect();
    const before = photo.getBoundingClientRect();
    const x = point?.clientX ?? view.left + stage.clientWidth / 2;
    const y = point?.clientY ?? view.top + stage.clientHeight / 2;
    const u = scale ? clamp((x - before.left) / before.width, 0, 1) : .5;
    const v = scale ? clamp((y - before.top) / before.height, 0, 1) : .5;
    const native = source.querySelector('img');
    const width = +native.getAttribute('width');
    const height = +native.getAttribute('height');
    fit = Math.min(1, stage.clientWidth / width, stage.clientHeight / height);
    const next = { fit, open: Math.max(.75, fit), native: 1, plus: scale * 1.5, minus: scale / 1.5 }[request] ?? request;
    scale = clamp(next, fit, 3);
    const w = Math.floor(width * scale), h = Math.floor(height * scale);
    photo.width = w;
    photo.height = h;
    stage.scrollLeft = u * w - (x - view.left);
    stage.scrollTop = v * h - (y - view.top);
    stage.classList.toggle('pan', scale > fit);
    zoom.querySelector('output').textContent = Math.round(scale * 100) + '%';
    scales.minus.setAttribute('aria-disabled', scale === fit);
    scales.plus.setAttribute('aria-disabled', scale === 3);
    scales.fit.setAttribute('aria-pressed', scale === fit);
    scales.native.setAttribute('aria-pressed', scale === 1);
}
for (const link of all('[data-zoom]')) link.onclick = event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !zoom.showModal) return;
    event.preventDefault();
    source = link;
    const thumbnail = link.querySelector('img');
    const box = thumbnail.getBoundingClientRect();
    zoom.querySelector('a').href = link.href;
    photo.src = link.href;
    photo.alt = thumbnail.alt;
    $('#zoom-caption').textContent = photo.alt;
    zoom.showModal();
    scaleImage('open');
    // On a phone a fitted diagram may be only 25% of its original size.
    // Enlarge the tapped area immediately, or start at the top for a keypress.
    if (scale > fit) {
        const target = event.detail && event.target === thumbnail;
        stage.scrollLeft = target ? (event.clientX - box.left) / box.width * photo.width - stage.clientWidth / 2 : 0;
        stage.scrollTop = target ? (event.clientY - box.top) / box.height * photo.height - stage.clientHeight / 2 : 0;
    }
};
zoom.onclick = event => {
    if (event.target === zoom || event.target.closest('[data-close]')) zoom.close();
    const button = event.target.closest('[data-scale]');
    if (button && button.getAttribute('aria-disabled') !== 'true') scaleImage(button.dataset.scale);
};
const pan = { ArrowLeft: [-90, 0], ArrowRight: [90, 0], ArrowUp: [0, -90], ArrowDown: [0, 90] };
zoom.onkeydown = event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    if (Object.hasOwn(pan, event.key)) {
        event.preventDefault();
        stage.scrollBy(...pan[event.key]);
        return;
    }
    const key = { '+': 'plus', '=': 'plus', '-': 'minus', '0': 'fit', '1': 'native' }[event.key];
    if (key) {
        event.preventDefault();
        scaleImage(key);
    }
};
zoom.onclose = () => {
    if (zoom.open) return;
    photo.removeAttribute('src');
    source?.focus({ preventScroll: true });
    source = drag = scale = undefined;
    stage.classList.remove('dragging');
};
new ResizeObserver(() => {
    if (zoom.open) scaleImage(scale === fit ? 'fit' : scale);
}).observe(stage);
// Keep native touch and keyboard scrolling, add grab-to-pan for mice.
photo.onpointerdown = event => {
    drag = undefined;
    if (event.pointerType !== 'mouse' || event.button !== 0 || scale === fit) return;
    drag = { x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop };
    photo.setPointerCapture(event.pointerId);
};
photo.onpointermove = event => {
    if (!drag || !photo.hasPointerCapture(event.pointerId)) return;
    const dx = drag.x - event.clientX, dy = drag.y - event.clientY;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
    drag.moved = true;
    stage.classList.add('dragging');
    stage.scrollLeft = drag.left + dx;
    stage.scrollTop = drag.top + dy;
};
photo.onlostpointercapture = () => stage.classList.remove('dragging');
photo.onclick = event => {
    if (!drag?.moved) scaleImage(scale < 1 ? 'native' : scale === fit ? 1.5 : 'fit', event);
    drag = undefined;
};

const dialog = $('#search');
const query = $('#query');
const results = $('#results');
const statusLabel = $('#status');
let entries, loading;
let selected = 0;
let hits = [];
let terms = [];

async function loadIndex() {
    const url = base + document.body.dataset.searchIndex;
    let data;
    if (url.endsWith('.js')) {
        // A copied file:// handbook cannot fetch JSON. Load its adjacent
        // script only when the operator first opens search.
        const script = document.createElement('script');
        script.src = url;
        await new Promise((resolve, reject) => {
            script.onload = resolve;
            script.onerror = reject;
            document.head.append(script);
        });
        data = window.hcbOfflineSearch;
        delete window.hcbOfflineSearch;
    } else {
        const response = await fetch(url);
        if (!response.ok) throw new Error();
        data = await response.json();
    }
    // Normalize once for all keystrokes, retaining original case for snippets.
    return data.map(entry => ({
        page: entry.page.toLowerCase(),
        section: entry.section.toLowerCase(),
        keywords: entry.keywords?.toLowerCase() || '',
        body: entry.text.toLowerCase(),
        display: entry.text.trim() || entry.group,
        title: entry.page + (entry.section ? ' › ' + entry.section : ''),
        href: entry.href,
    }));
}

function snippet(text, term) {
    const start = term ? text.toLowerCase().indexOf(term) : -1;
    const left = Math.max(0, start - 22);
    const right = start < 0 ? 55 : start + term.length + 44;
    const line = document.createElement('small');
    if (start < 0) line.textContent = text.slice(0, 55);
    else {
        const mark = document.createElement('mark');
        mark.textContent = text.slice(start, start + term.length);
        line.append(left ? '…' : '', text.slice(left, start), mark, text.slice(start + term.length, right));
    }
    if (right < text.length) line.append('…');
    return line;
}

// Render enough rows to fill the pane plus a buffer. More are appended on
// approach to its lower edge. Keyboard wrapping can land on any result.
function renderUntil(end) {
    const next = document.createDocumentFragment();
    for (let i = results.childElementCount; i < Math.min(hits.length, end); i++) {
        const { entry } = hits[i];
        const link = document.createElement('a');
        link.href = base + entry.href;
        link.id = 'result-' + i;
        link.tabIndex = -1;
        link.setAttribute('role', 'option');
        link.setAttribute('aria-posinset', i + 1);
        link.setAttribute('aria-setsize', hits.length);
        link.textContent = entry.title;
        link.append(snippet(entry.display, terms.find(t => entry.body.includes(t))));
        next.append(link);
    }
    results.append(next);
}
function select(index, scroll) {
    if (!hits.length) return;
    const items = results.children;
    const previous = items[selected];
    previous?.classList.remove('selected');
    previous?.removeAttribute('aria-selected');
    selected = (index + hits.length) % hits.length;
    if (selected >= items.length) renderUntil(selected + 12);
    const active = items[selected];
    active.classList.add('selected');
    active.setAttribute('aria-selected', 'true');
    query.setAttribute('aria-activedescendant', active.id);
    if (scroll) active.scrollIntoView({ block: 'nearest' });
}
function fillPane() {
    if (results.childElementCount < hits.length && results.scrollHeight - results.scrollTop - results.clientHeight < 200) {
        renderUntil(results.childElementCount + 12);
    }
}
results.onscroll = fillPane;
new ResizeObserver(fillPane).observe(results);
results.onpointermove = event => {
    const item = event.target.closest('a');
    if (!item || item.classList.contains('selected') || event.pointerType === 'touch') return;
    select(+item.getAttribute('aria-posinset') - 1, false);
};
results.onclick = event => {
    if (event.target.closest('a') && !event.metaKey && !event.ctrlKey && !event.shiftKey) dialog.close();
};
function search() {
    if (!entries) return;
    terms = query.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    hits = [];
    for (const entry of entries) {
        const { page, section, keywords, body } = entry;
        if (!terms.length && section) continue;
        let score = 0;
        for (const term of terms) {
            if (section.includes(term)) score += 8;
            else if (page.includes(term)) score += section ? 2 : 10;
            else if (keywords.includes(term)) score += 7;
            else if (body.includes(term)) score += 4;
            else { score = -1; break; }
        }
        if (score >= 0) hits.push({ entry, score });
    }
    hits.sort((a, b) => b.score - a.score);
    query.removeAttribute('aria-activedescendant');
    results.replaceChildren();
    statusLabel.textContent = !terms.length ? '全部文档' : hits.length ? '找到 ' + hits.length + ' 个结果' : '没有匹配的内容，试试更短的关键词';
    renderUntil(Math.max(12, Math.ceil(innerHeight / 90) + 2));
    results.scrollTop = 0;
    select(0, false);
}
async function openSearch() {
    if (dialog.open || zoom.open) return;
    drawer(false);
    switcher.open = false;
    dialog.showModal();
    query.value = '';
    query.focus();
    if (!entries) {
        statusLabel.textContent = '正在加载索引…';
        try {
            entries = await (loading ??= loadIndex());
        } catch {
            loading = undefined;
            statusLabel.textContent = '加载失败，请检查网络，或使用手册导航。';
            return;
        }
    }
    if (dialog.open) search();
}
if (!/Mac|iPhone|iPad/.test(navigator.platform)) $('kbd').textContent = 'Ctrl K';
for (const button of all('[data-search]')) button.onclick = openSearch;
dialog.querySelector('[data-close]').onclick = () => dialog.close();
dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
query.oninput = search;
query.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        dialog.close();
    }
    if (event.key === 'Enter') results.children[selected]?.click();
    if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault();
        select(selected + (event.key === 'ArrowDown' ? 1 : -1), true);
    }
};
document.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && !dialog.open && !zoom.open) {
        if (switcher.open) {
            switcher.open = false;
            switcher.querySelector('summary').focus();
        } else drawer(false);
    }
    if (((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') || (event.key === '/' && !dialog.open)) {
        event.preventDefault();
        openSearch();
    }
});
