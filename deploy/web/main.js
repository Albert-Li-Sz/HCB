import { $, $$, esc, button, smallButton, icon, dot, when, findBatch, calibrate, serverTime } from './ui.js';
import { tabs, createButton, pairButton, exportButton, pageHTML, machineDetail, batchInfo } from './pages.js';
import { Queue } from './queue.js';
import { createBatch, pairing, httpBudget } from './setup.js';
import { chooseDraft, diskEditor, unstage } from './stage.js';
import { approve, batchAction, machineAction, unpair } from './approvals.js';

const gate = $('#gate');
const workspace = $('#workspace');
const login = $('#login');
const content = $('#content');
const dialog = $('dialog');
const form = $('#dialog-form');
const submitButton = () => $('button[type="submit"]', form);
let session;
let page = 'queue';
let queue;
let modal;
let lastList;
let toastTimer;

const isLocal = /^(localhost|127(?:\.\d+){3}|\[::1\])$/.test(location.hostname);
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
function followSystem() {
    document.documentElement.classList.toggle('system-dark', systemTheme.matches);
}
followSystem();
systemTheme.addEventListener('change', followSystem);
$('#http-note').hidden = location.protocol === 'https:' || isLocal;
$('nav').innerHTML = Object.entries(tabs).map(([key, [title, symbol, compact]]) =>
    `<button type="button" data-do="${key}" aria-label="${title}">${icon(symbol)}
      <span class="full">${title}</span><span class="compact">${compact}</span></button>`).join('');
$('.dialog-head button').innerHTML = icon('close');

function utilities() {
    const theme = document.documentElement.dataset.theme || 'auto';
    const title = { auto: '跟随系统', light: '浅色', dark: '深色' }[theme];
    $('#utilities').innerHTML = smallButton('refresh', '刷新状态', 'refresh')
        + smallButton('theme', `切换主题，当前${title}`, { auto: 'auto', light: 'sun', dark: 'moon' }[theme])
        + smallButton('logout', '退出登录', 'exit');
}
utilities();

function message(selector, value = '') {
    const node = $(selector);
    node.textContent = value;
    node.hidden = !value;
}

function toast(text) {
    clearTimeout(toastTimer);
    message('.toast', text);
    toastTimer = setTimeout(() => message('.toast'), 4000);
}

function closeModal() {
    if (dialog.open) dialog.close();
    modal = undefined;
    form.inert = false;
    $('.dialog-head button').disabled = false;
    $('.dialog-body').replaceChildren();
    $('.dialog-foot').replaceChildren();
    $('#dialog-title').textContent = '';
    message('#dialog-error');
    message('#dialog-warning');
    $('.dialog-message').hidden = true;
}

function signOut(reason = '') {
    if (session) {
        session.key = '';
        clearTimeout(session.timer);
        session.controller.abort();
    }
    session = undefined;
    queue = undefined;
    lastList = undefined;
    closeModal();
    clearTimeout(toastTimer);
    message('.toast');
    message('#connection-error');
    message('#login-error', reason);
    content.replaceChildren();
    $('#env').replaceChildren();
    $('#sync').replaceChildren();
    $('#commands').replaceChildren();
    $('#key').value = '';
    document.title = 'HCB Deploy · 装机控制台';
    gate.hidden = false;
    workspace.hidden = $('.skip').hidden = true;
    $('button', login).disabled = false;
    $('#key').focus();
}

async function request(s, endpoint, payload) {
    const headers = { Authorization: 'Bearer ' + s.key };
    if (endpoint === 'state' && s.etag) headers['If-None-Match'] = s.etag;
    if (payload) headers['Content-Type'] = 'application/json';
    const timeout = AbortSignal.timeout(payload ? 60_000 : 15_000);
    try {
        const response = await fetch('/v1/admin/' + endpoint, {
            method: payload ? 'POST' : 'GET',
            mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
            signal: AbortSignal.any([timeout, s.controller.signal]),
            headers, body: payload ? JSON.stringify(payload) : undefined,
        });
        if (response.status === 401) {
            if (session === s) signOut('管理密钥无效或已失效，请重新登录。');
            throw Error('登录已失效。');
        }
        if (endpoint === 'state') calibrate(response.headers.get('Date'));
        if (endpoint === 'state' && response.status === 304 && s.data) return s.data;
        if (!response.ok) {
            const info = await response.json().catch(() => ({}));
            throw Error(info?.error || `服务返回错误（HTTP ${response.status}）。`);
        }
        if (endpoint === 'export') return await response.blob();
        if (response.status === 204) return;
        const result = await response.json();
        if (endpoint === 'state') {
            if (!result || ['machines', 'batches', 'pairings', 'images', 'activity'].some(k => !Array.isArray(result[k]))) {
                throw Error('设备清单格式有误，请检查部署服务版本。');
            }
            s.etag = response.headers.get('ETag');
        }
        return result;
    } catch (err) {
        if (timeout.aborted || err instanceof TypeError || err instanceof SyntaxError) {
            throw Error(payload ? '未收到有效的操作结果，请先刷新并核对状态，避免重复提交。' : '无法读取部署服务，请检查网络和服务状态。');
        }
        throw err;
    }
}

function modalState() {
    if (!modal || !session) return;
    const warning = modal.submit && (session.stale ? '未能同步清单，请等待恢复后再提交。' : modal.check?.(session.data));
    message('#dialog-warning', warning || '');
    $('.dialog-message').hidden = !warning && $('#dialog-error').hidden;
    const submit = submitButton();
    if (!submit) return;
    const phrase = $('[data-phrase]', form);
    const ack = $('[data-ack]', form);
    submit.disabled = Boolean(session.busy || warning || phrase && phrase.value !== phrase.dataset.phrase || ack && !ack.checked);
    submit.textContent = session.busy ? '正在提交…' : modal.submitLabel;
}

function updateSheet() {
    const machine = session.data.machines.find(m => m.machineId === modal.machineId);
    if (!machine) {
        closeModal();
        toast('设备记录已移除。');
        return;
    }
    const view = machineDetail(session.data, machine, serverTime());
    if (modal.body !== view.body) {
        $('.dialog-body').innerHTML = view.body;
        modal.body = view.body;
    }
    if (modal.footer !== view.footer) {
        $('.dialog-foot').innerHTML = view.footer || button('close', '关闭');
        modal.footer = view.footer;
    }
}

function open(view) {
    clearTimeout(toastTimer);
    message('.toast');
    modal = view;
    dialog.className = view.size || '';
    $('#dialog-title').textContent = view.title;
    message('#dialog-error');
    if (view.machineId) updateSheet();
    else {
        $('.dialog-body').innerHTML = view.body;
        const back = view.back ? button('back', '返回修改') : button('close', '取消');
        $('.dialog-foot').innerHTML = view.footer || (view.submit
            ? `${back}<button type="submit" class="${view.destructive ? 'danger' : 'primary'}">${esc(view.submitLabel)}</button>`
            : button('close', '关闭'));
    }
    view.setup?.(form);
    view.setup = undefined;
    $('.dialog-body').scrollTop = 0;
    modalState();
    if (!dialog.open) dialog.showModal();
    else ($('[autofocus]', form) || $('.dialog-head button')).focus({ preventScroll: true });
}

function render() {
    const { data } = session;
    const now = serverTime();
    if (page === 'queue') {
        if (!queue) queue = new Queue(content, toast);
        queue.render(data, now);
    } else {
        const html = pageHTML(page, data, now);
        if (lastList !== html) {
            const active = content.contains(document.activeElement) ? document.activeElement.dataset : null;
            content.innerHTML = html;
            lastList = html;
            if (active?.do) {
                $$('button', content).find(b => b.dataset.do === active.do && b.dataset.id === active.id)?.focus({ preventScroll: true });
            }
        }
    }
    if (modal?.machineId) updateSheet();
    modalState();
}

function navigate(target, batch = '', dest = '') {
    closeModal();
    page = target;
    const title = tabs[page][0];
    $('#title').textContent = title;
    document.title = title + ' · HCB Deploy';
    for (const el of $$('nav button')) {
        if (el.dataset.do === page) el.setAttribute('aria-current', 'page');
        else el.removeAttribute('aria-current');
    }
    $('#commands').innerHTML = ({ queue: exportButton() + createButton(), batches: button('httpBudget', '全场 HTTP 限速', { write: true }) + createButton(), pairings: pairButton() })[page] || '';
    queue = page === 'queue' ? new Queue(content, toast, batch, dest) : undefined;
    lastList = undefined;
    window.scrollTo(0, 0);
    render();
}

async function sync(s) {
    try {
        const data = await request(s, 'state');
        if (s !== session) return;
        const loginSuccess = !s.data;
        s.data = data;
        s.stale = false;
        s.failures = 0;
        gate.hidden = true;
        workspace.hidden = $('.skip').hidden = false;
        workspace.classList.remove('stale');
        message('#connection-error');
        $('#sync').innerHTML = dot(when(Date.now(), true) + ' 同步', 'good');
        $('#demo').hidden = !data.demo;
        $('#env').innerHTML = `<span class="mono">${esc(data.deployURL)}</span>
            <span>${data.pxe ? 'PXE 已启用' : 'PXE 未启用'}</span>${data.trustedLAN ? '<span>可信内网</span>' : ''}`;
        if (loginSuccess) navigate('queue');
        else render();
    } catch (err) {
        if (s !== session) return;
        if (!s.data) return signOut(err.message);
        s.stale = true;
        s.failures++;
        workspace.classList.add('stale');
        $('#sync').innerHTML = dot('同步中断', 'bad');
        message('#connection-error', err.message + ' 正在重连，清单暂时只读。');
        modalState();
    }
}

// At most one state request is in flight. Poll only while the tab is visible.
function refresh(s = session) {
    if (!s || s !== session) return;
    if (s.sync) return s.sync;
    clearTimeout(s.timer);
    s.sync = sync(s).finally(() => {
        s.sync = undefined;
        if (session === s && !document.hidden) {
            s.timer = setTimeout(() => refresh(s), Math.min(30_000, 3000 * 2 ** s.failures));
        }
    });
    return s.sync;
}

function busy(value) {
    session.busy = value;
    form.inert = value;
    $('.dialog-head button').disabled = value;
    modalState();
}

form.addEventListener('input', modalState);
form.addEventListener('submit', async event => {
    event.preventDefault();
    const s = session;
    if (!s || s.busy || !modal?.submit || s.stale) return;
    message('#dialog-error');
    modalState();
    if (submitButton().disabled) return;
    let attempted = false;
    try {
        const task = modal.submit(form);
        busy(true);
        attempted = true;
        const result = await request(s, task.endpoint, task.payload);
        if (session !== s) return;
        if (task.endpoint !== 'preview') {
            // Wait for any older snapshot before requesting the post-write state.
            if (s.sync) await s.sync;
            await refresh(s);
            if (session !== s) return;
        }
        busy(false);
        closeModal();
        task.after?.(result);
        if (task.message && !dialog.open) toast(task.message);
    } catch (err) {
        if (session !== s) return;
        busy(false);
        if (!modal) return toast(err.message);
        message('#dialog-error', err.message);
        modalState();
        if (attempted) refresh(s);
    }
});

dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!session?.busy) closeModal();
});

login.addEventListener('submit', event => {
    event.preventDefault();
    if (session) return;
    const key = $('#key').value.trim();
    if (!/^[a-f0-9]{64}$/.test(key)) {
        message('#login-error', '请输入 64 位小写十六进制管理密钥。');
        $('#key').focus();
        return;
    }
    message('#login-error');
    $('#key').value = '';
    $('button', login).disabled = true;
    session = { key, controller: new AbortController(), failures: 0 };
    refresh();
});

async function exportCSV(s, el) {
    el.disabled = true;
    try {
        const blob = await request(s, 'export');
        if (session !== s) return;
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'hcb-deploy.csv';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (err) {
        if (session === s) toast(err.message);
    } finally {
        el.disabled = false;
    }
}

async function copy(id) {
    const node = document.getElementById(id);
    if (!node) return;
    let feedback;
    try {
        await navigator.clipboard.writeText(node.value || node.textContent);
        feedback = '已复制。';
    } catch {
        if (node.select) {
            node.focus();
            node.select();
        } else {
            const range = document.createRange();
            range.selectNodeContents(node);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
        }
        feedback = '浏览器限制了自动复制，已选中内容，请按 Ctrl+C 或 ⌘C。';
    }
    if (dialog.open && $('#copy-message')) message('#copy-message', feedback);
    else toast(feedback);
}

function startEditor(id) {
    const machines = queue.selected();
    if (!machines.length) {
        closeModal();
        toast('请重新选择待编组设备。');
        return;
    }
    if (!id) return open(chooseDraft(session.data, machines.length));
    const b = findBatch(session.data, id);
    if (!b || b.state !== 'draft') return open(chooseDraft(session.data, machines.length));
    open(diskEditor(session.data, b, machines, open, () => navigate('queue', b.id)));
}

document.addEventListener('click', async event => {
    const el = event.target.closest('button[data-do]');
    const s = session;
    if (!el || !s?.data || el.disabled || s.busy) return;
    if (el.hasAttribute('data-write') && s.stale) return toast('同步中断，请刷新后重试。');
    const { do: action, id } = el.dataset;
    if (Object.hasOwn(tabs, action)) return navigate(action);
    const data = s.data;
    const batch = id ? findBatch(data, id) : undefined;
    switch (action) {
    case 'logout': signOut(); break;
    case 'refresh':
        el.disabled = true;
        await refresh(s);
        el.disabled = false;
        if (s === session && !s.stale) toast('已同步最新状态。');
        break;
    case 'theme': {
        const root = document.documentElement;
        root.dataset.theme = ({ auto: 'dark', dark: 'light', light: 'auto' })[root.dataset.theme || 'auto'];
        utilities();
        $('[data-do="theme"]').focus({ preventScroll: true });
        break;
    }
    case 'copy': copy(id); break;
    case 'close': closeModal(); break;
    case 'back': modal.back(); break;
    case 'export': exportCSV(s, el); break;
    case 'httpBudget':
        if (id && !batch) return toast('该批次已变更，请刷新。');
        open(httpBudget(data, batch));
        break;
    case 'create': {
        const selected = queue && !queue.batchId && queue.selected().length > 0;
        open(createBatch(data, b => {
            if (s.stale) return;
            if (selected) startEditor(b.id);
            else navigate('queue', '', b.id);
        }));
        break;
    }
    case 'view': navigate('queue', id); break;
    case 'batchInfo': open(batchInfo(data, batch)); break;
    case 'machine': open({ machineId: id, title: id, size: 'sheet' }); break;
    case 'add': navigate('queue', '', id); break;
    case 'stage': startEditor(id || queue.addTo); break;
    case 'unstage': open(unstage(findBatch(data, queue.batchId), queue.selected())); break;
    case 'start': open(approve(data, batch)); break;
    case 'pause':
    case 'resume':
    case 'send':
    case 'cancel': open(batchAction(action, batch)); break;
    case 'retry':
    case 'reset':
    case 'abandon':
    case 'release': open(machineAction(action, data.machines.find(m => m.machineId === id))); break;
    case 'pair': open(pairing(data, batch, open)); break;
    case 'unpair': open(unpair(data.pairings.find(p => p.id === id))); break;
    default: queue?.action(action, id);
    }
});

document.addEventListener('keydown', event => {
    if (event.key === '/' && !event.ctrlKey && !event.altKey && !event.metaKey && queue && !dialog.open
        && !event.target.matches('input,select,textarea')) {
        event.preventDefault();
        queue.search.focus();
    }
});
document.addEventListener('visibilitychange', () => {
    if (!session) return;
    if (document.hidden) clearTimeout(session.timer);
    else refresh();
});
window.addEventListener('online', () => { if (session?.data) refresh(); });
window.addEventListener('pagehide', () => signOut());
