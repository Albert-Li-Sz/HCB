'use strict';

const $ = selector => document.querySelector(selector);
const all = selector => Array.from(document.querySelectorAll(selector));
const { base } = document.body.dataset;
const sidebar = $('#sidebar');
const switcher = $('.switcher');
const narrow = matchMedia('(max-width: 980px)');
const article = $('main');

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
    document.body.classList.toggle('drawer', open);
    $('.mobile [data-menu]').setAttribute('aria-expanded', open);
    article.inert = open;
    $('.mobile').inert = open;
    if (open) $('#sidebar [data-menu]').focus();
    else if (narrow.matches) $('.mobile [data-menu]').focus();
}
$('.mobile [data-menu]').onclick = () => drawer(true);
$('.shade').onclick = $('#sidebar [data-menu]').onclick = () => drawer(false);
narrow.addEventListener('change', () => drawer(false));
for (const panel of all('[data-panel]')) panel.onclick = () => {
    const compact = document.body.classList.toggle('compact');
    $(compact ? '.expand' : '#sidebar [data-panel]').focus();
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
revealCurrent();
window.addEventListener('pagehide', () => {
    try { sessionStorage.setItem('hcb-docs-scroll', menu.scrollTop); } catch {}
});

const headings = all('article h2, article h3');
const anchors = all('.toc a, .mobile-toc a');
let previous;
function activeHeading() {
    const end = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
    const heading = end ? headings.at(-1) : headings.findLast(h => h.getBoundingClientRect().top <= 105) || headings[0];
    if (previous === heading) return;
    previous = heading;
    for (const a of anchors) {
        if (a.getAttribute('href') === '#' + heading.id) a.setAttribute('aria-current','location');
        else a.removeAttribute('aria-current');
    }
}
document.addEventListener('scroll', activeHeading, { passive: true });
window.addEventListener('resize', activeHeading);
window.addEventListener('load', activeHeading);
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
for (const link of all('[data-zoom]')) link.onclick = event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    const img = zoom.querySelector('img');
    zoom.querySelector('a').href = link.href;
    img.src = link.href;
    img.alt = link.querySelector('img').alt;
    zoom.showModal();
};
zoom.onclick = event => {
    if (event.target === zoom || event.target.matches('img') || event.target.closest('button')) zoom.close();
};

const dialog = $('#search');
const query = $('#query');
const results = $('#results');
const statusLabel = $('#status');
let entries = window.hcbOfflineSearch;
let selected = 0;
function select(index, scroll) {
    const items = results.children;
    if (!items.length) return;
    if (items[selected]) items[selected].classList.remove('selected');
    selected = (index + items.length) % items.length;
    const active = items[selected];
    active.classList.add('selected');
    if (scroll) active.scrollIntoView({block: 'nearest'});
}
function snippet(text, term) {
    const start = text.toLowerCase().indexOf(term);
    const left = Math.max(0, start - 22);
    const right = start < 0 || !term ? 55 : start + term.length + 44;
    const line = document.createElement('small');
    if (start < 0 || !term) line.textContent = text.slice(0, 55);
    else {
        const mark = document.createElement('mark');
        mark.textContent = text.slice(start, start + term.length);
        line.append(left ? '…' : '', text.slice(left, start), mark, text.slice(start + term.length, right));
    }
    if (right < text.length) line.append('…');
    return line;
}
function search() {
    if (!entries) return;
    const terms = query.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const hits = [];
    for (const entry of entries) {
        const page = entry.page.toLowerCase();
        const section = entry.section.toLowerCase();
        const keywords = entry.keywords?.toLowerCase() || '';
        const body = entry.text.toLowerCase();
        if (!terms.length && section) continue;
        let score = 0;
        for (const term of terms) {
            if (section.includes(term)) score += 8;
            else if (page.includes(term)) score += section ? 2 : 10;
            else if (keywords.includes(term)) score += 7;
            else if (body.includes(term)) score += 4;
            else { score = -1; break; }
        }
        if (score >= 0) hits.push({entry, score});
    }
    hits.sort((a, b) => b.score - a.score);
    results.replaceChildren();
    statusLabel.textContent = !terms.length ? '全部文档' : hits.length ? '找到 ' + hits.length + ' 个结果' : '没有匹配的内容，试试更短的关键词';
    for (const {entry} of hits) {
        const link = document.createElement('a');
        link.href = base + entry.href;
        link.textContent = entry.page + (entry.section ? ' › ' + entry.section : '');
        const term = terms.find(t => entry.text.toLowerCase().includes(t));
        link.append(snippet(entry.text.trim() || entry.group, term || ''));
        const pos = results.children.length;
        link.onpointermove = link.onfocus = () => select(pos, false);
        link.onclick = () => dialog.close();
        results.append(link);
    }
    results.scrollTop = 0;
    select(0, false);
}
async function openSearch() {
    if (dialog.open || zoom.open) return;
    if (document.body.classList.contains('drawer')) drawer(false);
    dialog.showModal();
    query.value = '';
    query.focus();
    if (!entries) {
        statusLabel.textContent = '正在加载索引…';
        try {
            const response = await fetch(base + 'search.json');
            if (!response.ok) throw new Error();
            entries = await response.json();
        } catch {
            statusLabel.textContent = '加载失败，请检查网络，或使用左侧目录。';
            return;
        }
    }
    search();
}
if (!/Mac|iPhone|iPad/.test(navigator.platform)) $('kbd').textContent = 'Ctrl K';
for (const button of all('[data-search]')) button.onclick = openSearch;
dialog.querySelector('[data-close]').onclick = () => dialog.close();
dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
query.oninput = search;
query.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'Enter') results.children[selected]?.click();
    if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault();
        select(selected + (event.key === 'ArrowDown' ? 1 : -1), true);
    }
};
document.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && !dialog.open && !zoom.open) {
        if (switcher.open) switcher.open = false;
        else if (document.body.classList.contains('drawer')) drawer(false);
    }
    if (((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') || (event.key === '/' && !dialog.open)) {
        event.preventDefault();
        openSearch();
    }
});
