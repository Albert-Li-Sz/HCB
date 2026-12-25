import { setupServiceLink } from './hydro-service-links.js';
import { detailTable, fieldCells } from './hydro-workspace-table.js';
import { screenIcon } from './hydro-screen-icons.js';
// Hydro big-screen administration page. Both pickers control the same editor.
const runtime = JSON.parse(document.getElementById('screens-runtime').textContent);
const $ = (id) => document.getElementById(id);
const message = $('message');
let config = structuredClone(runtime.config);
let links = runtime.links;
let dirty = false;
let savedConfig = structuredClone(config);
let refreshSessions = () => {};

function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
}

function select(options, value, onChange) {
    const field = el('select', { class: 'select' });
    for (const [optionValue, label] of options) field.add(new Option(label, optionValue));
    field.value = value;
    field.addEventListener('change', () => { onChange(field.value); changed(); });
    return field;
}

// Settings save themselves a moment after the last change; open screens pick them up on their next poll.
let saveTimer = null;
let saving = null;
// One incomplete screen must not prevent another screen from saving or opening.
const invalidCards = new Map();
function validateCards() {
    invalidCards.clear();
    for (const section of $('screen-panel').children) {
        const field = section.querySelector('input:invalid, textarea:invalid, select:invalid');
        if (field) invalidCards.set(section.dataset.type, field);
    }
    const current = $('screen-type').value;
    const key = invalidCards.has(current) ? current : invalidCards.keys().next().value;
    const fix = $('fix-screen');
    fix.hidden = !key;
    fix.textContent = key ? '请修正' + runtime.labels[key] + '的' + invalidCards.get(key).labels[0].textContent : '';
    fix.dataset.type = key || '';
}
function focusInvalid(key) {
    const field = invalidCards.get(key);
    if (!field) return;
    if ($('screen-type').value !== key) {
        location.hash = 'screen-' + key;
        choose(key);
    }
    field.focus();
    field.reportValidity();
}
$('fix-screen').addEventListener('click', () => focusInvalid($('fix-screen').dataset.type));

function changed() {
    dirty = true;
    validateCards();
    $('save-status').removeAttribute('data-state');
    $('save-status').textContent = '有未保存的更改';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => save(), 700);
}

$('retry-screen').onclick = () => save();
$('reload-screen').onclick = () => {
    if (saving || !confirm('重新加载会放弃全部未保存的画面设置，确认继续？')) return;
    clearTimeout(saveTimer);
    dirty = false;
    invalidCards.clear();
    location.reload();
};

async function save(target) {
    while (saving) if (!await saving) return false;
    if (!dirty && !invalidCards.size) return true;
    validateCards();
    if (invalidCards.has(target)) { focusInvalid(target); return false; }
    const sent = structuredClone(config);
    const items = {};
    for (const type of runtime.types) {
        if (invalidCards.has(type)) continue;
        const changes = Object.entries(sent.items[type]).filter(([field, value]) => field !== 'images' && savedConfig.items[type][field] !== value);
        if (changes.length) items[type] = Object.fromEntries(changes);
    }
    const patch = { items, ...sent.locale !== savedConfig.locale ? { locale: sent.locale } : {} };
    $('retry-screen').hidden = $('reload-screen').hidden = true;
    const status = $('save-status');
    status.removeAttribute('data-state');
    dirty = false;
    if (!Object.keys(items).length && !('locale' in patch)) {
        status.textContent = invalidCards.size ? '部分画面未保存' : '已保存';
        return true;
    }
    status.textContent = '正在保存…';
    saving = request({ config: JSON.stringify(patch) }).then(({ config: saved }) => {
        for (const [type, fields] of Object.entries(items)) {
            for (const field of Object.keys(fields)) {
                savedConfig.items[type][field] = saved.items[type][field];
                if (config.items[type][field] === sent.items[type][field]) config.items[type][field] = saved.items[type][field];
            }
        }
        if ('locale' in patch) savedConfig.locale = saved.locale;
        status.textContent = dirty ? '有未保存的更改' : invalidCards.size ? '其他画面已保存' : '已保存';
        return true;
    }).catch((error) => {
        dirty = true;
        status.dataset.state = 'error';
        status.textContent = '保存失败，输入已保留。' + error.message;
        $('retry-screen').hidden = $('reload-screen').hidden = false;
        return false;
    }).finally(() => { saving = null; });
    return (await saving) && (!dirty || await save(target));
}

const toLocalInput = (iso) => {
    if (!iso) return '';
    const date = new Date(iso);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

const linkFor = (type) => new URL(links[type] + (runtime.query || ''), location.href).href;
const imageFor = (id) => `${links.poster}/images/${id}`;

function readImage(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error('无法读取图片'));
        reader.readAsDataURL(file);
    });
}

let refreshPosters = () => {};
function posterControls(item) {
    const file = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
    const list = el('ol', { class: 'screen-posters' });
    const apply = async (body) => {
        message.hidden = true;
        file.disabled = true;
        for (const button of list.querySelectorAll('button')) button.disabled = true;
        try {
            item.images = (await request(body)).images;
        } catch (error) { showError(error); }
        finally { refreshPosters(); }
    };
    // Choosing a file uploads it.
    file.addEventListener('change', async () => {
        const selected = file.files[0];
        if (!selected) return;
        try {
            if (selected.size > 2 * 1024 * 1024) throw new Error('图片不能超过 2 MiB');
            await apply({ operation: 'upload_poster', image: await readImage(selected) });
        } catch (error) { showError(error); } finally { file.value = ''; }
    });
    refreshPosters = () => {
        list.replaceChildren(...item.images.map((id, index) => {
            const remove = el('button', { type: 'button', class: 'button', text: '移除', 'aria-label': `移除图片 ${index + 1}` });
            remove.addEventListener('click', () => apply({ operation: 'remove_poster', imageId: id }));
            return el('li', {}, el('img', { src: imageFor(id), alt: `图片 ${index + 1}`, loading: 'lazy' }), remove);
        }));
        file.disabled = item.images.length >= 20;
    };
    refreshPosters();
    return el('div', { class: 'screen-poster-controls' }, el('label', { text: '添加图片（PNG、JPEG、WebP，≤ 2 MiB，最多 20 张）' }, file), list);
}

const screenDependencies = {
    balloons: ['气球配送', 'venue'], reactions: ['反应视频', 'media'], resolver: ['滚榜与颁奖', 'results'],
};
function disabled(type) {
    return !!screenDependencies[type] && runtime.wallTypes && !runtime.wallTypes.includes(type);
}
function inactiveScreen(type) {
    const [name, section] = screenDependencies[type];
    const body = el('div', { class: 'section__body' }, el('p', { text: '本场未开启' + name + '，开启后才能预览或投放此画面。' }));
    if (runtime.canManageFeatures) {
        const href = runtime.base.replace(/\/screens$/, '/control') + '?setup=' + type + '#' + section;
        const link = el('a', { class: 'button', href, 'data-hcb-service': type }, '开启' + name);
        setupServiceLink(link, () => {
            runtime.wallTypes.push(type);
            $('screen-type').querySelector('option[value="' + type + '"]').textContent = runtime.labels[type];
            menuLinks.get(type).replaceChildren(screenIcon(type), runtime.labels[type]);
            const old = $('screen-card-' + type);
            const feedback = $('screen-feedback');
            old.replaceWith(card(type));
            $('screen-card-' + type).querySelector('.section__body').append(feedback);
            choose(type);
            const first = $('screen-card-' + type).querySelector('button, input, select');
            first?.focus({ preventScroll: true });
            window.dispatchEvent(new Event('hcb:screen-types'));
        });
        body.append(link);
    }
    return el('section', { class: 'section visible screen-card', id: 'screen-card-' + type, 'data-type': type, hidden: '' },
        el('div', { class: 'section__header screen-heading' },
            el('h2', { class: 'section__title' }, screenIcon(type), runtime.labels[type])), body);
}
function card(type) {
    if (disabled(type)) return inactiveScreen(type);
    const item = config.items[type];
    const fields = [];
    if (runtime.standingsTypes.includes(type)) {
        const options = runtime.boards.map((board) => [board.id, board.name]);
        if (!runtime.boards.some((board) => board.id === item.boardId)) options.push([item.boardId, `${item.boardId}（已不存在）`]);
        fields.push(fieldCells('分榜', select(options, item.boardId, (value) => { item.boardId = value; })));
    }
    if (runtime.variants[type]) {
        fields.push(fieldCells('样式', select(runtime.variants[type], item.variant, (value) => { item.variant = value; })));
    }
    if (type === 'reactions') {
        const layouts = [['', '使用公开页版式'], ...(runtime.reactionLayouts || []).map(layout => [layout.id, layout.name])];
        if (item.layoutId && !layouts.some(([id]) => id === item.layoutId)) layouts.push([item.layoutId, item.layoutId]);
        fields.push(fieldCells('轮播版式', select(layouts, item.layoutId || '', value => { item.layoutId = value; })));
    }
    if (type === 'groups') {
        fields.push(fieldCells('分组方式', select(runtime.groupSources, item.source, (value) => { item.source = value; })));
    }
    if (runtime.intervalTypes.includes(type)) {
        const input = el('input', { class: 'textbox', type: 'number', min: '2', max: '600', step: '1', required: '' });
        input.value = item.interval;
        input.addEventListener('input', () => { item.interval = input.valueAsNumber; changed(); });
        fields.push(fieldCells('切换间隔（秒）', input));
    }
    if (type === 'countdown') {
        const time = el('input', { class: 'textbox', type: 'datetime-local' });
        time.value = toLocalInput(item.targetTime);
        const update = () => { time.disabled = item.target !== 'custom'; time.required = item.target === 'custom'; };
        time.addEventListener('input', () => { item.targetTime = time.value ? new Date(time.value).toISOString() : null; changed(); });
        fields.push(fieldCells('倒计时到', select([['end', '比赛结束'], ['start', '比赛开始'], ['custom', '指定时间']], item.target, (value) => {
            item.target = value;
            update();
        })), fieldCells('指定时间', time));
        update();
    }
    if (type === 'message') {
        const text = el('textarea', { class: 'textbox', maxlength: '2000' });
        text.value = item.text;
        text.addEventListener('input', () => { item.text = text.value; changed(); });
        fields.push(fieldCells('公告文字', text));
    }
    if (type === 'resolver') {
        const field = select([], item.sessionId, (value) => { item.sessionId = value; });
        const populate = (sessions) => {
            field.replaceChildren(new Option('等待主持人投屏', ''));
            for (const session of sessions) field.add(new Option(
                `${session.board} · ${session.rehearsal ? '彩排' : '正式'} · ${new Date(session.createdAt).toLocaleString('zh-CN')}`, session.id));
            if (item.sessionId && !sessions.some((session) => session.id === item.sessionId)) field.add(new Option('其他管理员的会话或已删除的会话', item.sessionId));
            field.value = item.sessionId;
        };
        let refreshId = 0;
        refreshSessions = async () => {
            const id = ++refreshId;
            const selected = item.sessionId;
            try {
                const data = await request({ operation: 'resolver_sessions' });
                if (id !== refreshId) return;
                if (!saving && item.sessionId === selected && item.sessionId === savedConfig.items.resolver.sessionId) {
                    item.sessionId = savedConfig.items.resolver.sessionId = data.sessionId;
                }
                populate(data.sessions.map((row) => ({ ...row, rehearsal: row.config.rehearsal,
                    board: runtime.boards.find((board) => board.id === row.config.boardId)?.name || row.config.boardId })));
            } catch (error) { showError(error); }
        };
        populate(runtime.sessions);
        fields.push(fieldCells('跟随的滚榜会话', field));
        addEventListener('focus', () => { if (location.hash === '#screen-resolver') refreshSessions(); });
    }
    const link = el('input', { class: 'textbox', readonly: '', 'aria-label': `${runtime.labels[type]}链接` });
    link.value = linkFor(type);
    link.dataset.type = type;
    const copyLabel = el('span', { 'aria-live': 'polite', text: '复制链接' });
    const copy = el('button', { class: 'button', type: 'button' }, screenIcon('copy'), copyLabel);
    let copyTimer;
    copy.addEventListener('click', async () => {
        if (!await save(type)) return;
        try { await navigator.clipboard.writeText(link.value); copyLabel.textContent = '已复制'; }
        catch { link.select(); copyLabel.textContent = '请手动复制'; }
        clearTimeout(copyTimer);
        copyTimer = setTimeout(() => { copyLabel.textContent = '复制链接'; }, 2000);
    });
    const open = el('a', { class: 'button', target: '_blank', rel: 'noopener', href: link.value }, screenIcon('open'), '新窗口打开');
    open.dataset.type = type;
    open.addEventListener('click', async (event) => {
        if (invalidCards.has(type)) { event.preventDefault(); focusInvalid(type); return; }
        if (!dirty && !saving) return;
        event.preventDefault();
        const tab = window.open('about:blank', '_blank');
        if (tab) tab.opener = null;
        if (await save(type)) {
            if (tab) tab.location.replace(linkFor(type));
            else $('save-status').textContent = '浏览器已阻止新窗口，请允许弹出窗口后重试';
        }
        else tab?.close();
    });
    const preview = el('button', { class: 'button primary', type: 'button' }, screenIcon('preview'), '预览');
    preview.addEventListener('click', async () => {
        clearTimeout(saveTimer);
        if (!await save(type)) return;
        $('preview-title').textContent = runtime.labels[type];
        $('screen-preview-frame').src = linkFor(type);
        $('screen-preview').showModal();
    });
    const body = el('div', { class: 'section__body' });
    if (type === 'poster') fields.push(['海报', posterControls(item)]);
    fields.push(fieldCells('画面链接', link, el('div', { class: 'screen-link' }, link, copy)));
    body.append(detailTable(fields, runtime.labels[type]));
    // Not the hash's id: a matching id would make the browser jump to the card on every load.
    return el('section', { class: 'section visible screen-card', id: `screen-card-${type}`, 'data-type': type, hidden: '' },
        el('div', { class: 'section__header screen-heading' },
            el('h2', { class: 'section__title' }, screenIcon(type), runtime.labels[type]),
            el('div', { class: 'screen-actions' }, preview, open)), body);
}

async function request(body) {
    const response = await fetch(runtime.base, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.url) throw new Error((typeof data.error === 'string' ? data.error : data.error?.message) || '请求失败，请检查登录状态');
    return data;
}

function showError(error) {
    message.textContent = error.message || String(error);
    message.hidden = false;
}

$('contest-title').textContent = runtime.title;
$('hydro-screens').querySelectorAll('[data-screen-icon]').forEach(node => node.prepend(screenIcon(node.dataset.screenIcon)));
$('back-link').href = runtime.contestUrl;
$('locale').value = config.locale;
$('locale').addEventListener('change', () => { config.locale = $('locale').value; changed(); });
$('screen-panel').append(...runtime.types.map(card));

// Both layouts use the same groups and fragment links, without rebuilding edited fields.
const menuLinks = new Map();
for (const [label, types] of runtime.categories) {
    const items = el('div', { class: 'screen-options' });
    $('screen-menu').append(el('div', { class: 'screen-group', role: 'group', 'aria-label': label },
        el('strong', { text: label, 'aria-hidden': 'true' }), items));
    const choices = el('optgroup', { label });
    $('screen-type').append(choices);
    for (const type of types) {
        const text = runtime.labels[type] + (disabled(type) ? ' · 未开启' : '');
        const link = el('a', { class: 'menu__link', href: `#screen-${type}` }, screenIcon(type), text);
        choices.append(new Option(text, type));
        items.append(link);
        menuLinks.set(type, link);
    }
}
function choose(type) {
    if (!runtime.types.includes(type)) type = runtime.types[0];
    for (const section of $('screen-panel').children) section.hidden = section.dataset.type !== type;
    for (const [key, link] of menuLinks) {
        link.classList.toggle('active', key === type);
        if (key === type) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
    }
    $('screen-type').value = type;
    $('screen-card-' + type).querySelector('.section__body').append($('screen-feedback'));
    if (invalidCards.size) validateCards();
    if (type === 'resolver') refreshSessions();
}
function followScreenLink() {
    if (location.hash === '#screen-devices') {
        if (!document.querySelector('#screen-menu [aria-current]')) choose(runtime.types[0]);
        $('screen-devices').scrollIntoView({ block: 'start' });
        return;
    }
    const type = location.hash.replace(/^#screen-/, '');
    choose(type);
    const hash = '#screen-' + $('screen-type').value;
    if (location.hash !== hash) history.replaceState(history.state, '', hash);
}
// Keep the query and native history when jumping to devices. Hydro otherwise
// replaces this anchor click with a pushState that discards the query.
$('screen-picker').querySelector('a[href="#screen-devices"]').addEventListener('click', event => event.stopPropagation());
followScreenLink();
addEventListener('hashchange', followScreenLink);
$('screen-type').addEventListener('change', () => { location.hash = 'screen-' + $('screen-type').value; });
$('reset-token').addEventListener('click', () => {
    $('reset-confirm').returnValue = '';
    $('reset-confirm').showModal();
});
$('reset-confirm').addEventListener('close', async () => {
    const reset = $('reset-token');
    if ($('reset-confirm').returnValue !== 'confirm' || reset.disabled) return;
    const result = $('reset-status');
    reset.disabled = true;
    result.textContent = '正在重新生成…';
    result.removeAttribute('data-state');
    try {
        links = (await request({ operation: 'reset_token' })).links;
        for (const node of document.querySelectorAll('#screen-panel input[data-type], #screen-panel a[data-type]')) {
            if (node.tagName === 'INPUT') node.value = linkFor(node.dataset.type);
            else node.href = linkFor(node.dataset.type);
        }
        refreshPosters();
        result.textContent = '已生成新链接，旧链接已失效';
    } catch (error) {
        result.dataset.state = 'error';
        result.textContent = '重新生成失败，' + error.message;
    } finally { reset.disabled = false; }
});
$('screen-preview').addEventListener('close', () => $('screen-preview-frame').removeAttribute('src'));
addEventListener('beforeunload', (event) => { if (dirty || saving || invalidCards.size) event.preventDefault(); });

import { deviceAdmin } from './screen-device-admin.js';
deviceAdmin(runtime, el, showError);
