import { detailTable, fieldCells } from './hydro-workspace-table.js';
import { $, el, formatTime, get, post, runtime } from './hydro-manage-common.js';

const panel = $('jury-panel');
const status = $('jury-status');
const menu = [...$('jury-menu').querySelectorAll('a[href^="#"]')];
let data;
let filter = '';

const clock = (seconds) => `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
function parseClock(value) {
    const text = value.trim();
    if (/^\d+$/.test(text)) return Number(text) * 60;
    if (!/^\d+:[0-5]?\d(?::[0-5]?\d)?$/.test(text)) return NaN;
    const [hours, minutes, seconds = 0] = text.split(':').map(Number);
    return hours * 3600 + minutes * 60 + seconds;
}

const actionNames = { hold: '暂缓公布', release: '解除本条暂缓', verdict: '人工改判' };
const button = (text, onclick) => el('button', { class: 'rounded button', type: 'button', text, onclick });
const input = (attributes = {}) => el('input', { class: 'textbox', type: 'text', required: true, ...attributes });
const body = (...content) => el('div', { class: 'section__body' }, ...content);

function section(title, ...children) {
    return el('section', { class: 'section visible' },
        el('div', { class: 'section__header' }, el('h2', { class: 'section__title', text: title })), ...children);
}

function table(headings, rows, empty) {
    return el('div', { class: 'section__table-container' }, el('table', { class: 'data-table jury-table' },
        el('thead', {}, el('tr', {}, ...headings.map((text) => el('th', { scope: 'col', text })))),
        el('tbody', {}, ...(rows.length ? rows.map((cells) => el('tr', {}, ...cells.map((value) => el('td', {}, value)))) : [el('tr', {}, el('td', { colspan: headings.length, text: empty }))]))));
}

function actionForm(operation, fields, payload, label, onCancel) {
    const reason = input({ maxlength: 200 });
    const error = el('p', { class: 'text-red', role: 'alert', hidden: true });
    const submit = el('button', { class: 'rounded primary button', type: 'submit', text: label });
    const rows = [...fields, ['原因', reason]];
    for (const [name, control] of rows) if (control instanceof HTMLElement) control.setAttribute('aria-label', name);
    const form = el('form', {}, detailTable(rows, label), error,
        el('div', { class: 'section__footer xcpcio-actions' }, submit, onCancel && button('取消', onCancel)));
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        error.hidden = true;
        submit.disabled = true;
        try {
            if (!reason.value.trim()) throw new Error('请填写原因');
            await post(operation, { ...payload(), reason: reason.value.trim() });
        } catch (failure) {
            error.textContent = failure.message;
            error.hidden = false;
            submit.disabled = false;
            return;
        }
        // An accepted action must not be resubmitted if the following refresh fails.
        form.remove();
        await load(`已${actionNames[operation]}。`);
    });
    return form;
}

function confirmation(title, operation, fields, payload, label, trigger) {
    $('jury-confirm')?.remove();
    const dismiss = () => { card.remove(); trigger?.focus(); };
    const form = actionForm(operation, fields, payload, label, dismiss);
    const card = section(title, body(form));
    card.id = 'jury-confirm';
    panel.prepend(card);
    form.querySelector('select, input')?.focus();
}

function holds() {
    const problem = el('select', { class: 'select' }, ...data.problems.map((item) => new Option(`${item.label} 题`, item.pid)));
    const since = input({ value: '0:00', placeholder: '3:20' });
    const form = actionForm('hold', [
        ['题目', problem], ['比赛时间起点（时:分）', since],
    ], () => {
        const seconds = parseClock(since.value);
        if (!Number.isSafeInteger(seconds) || seconds > data.duration) throw new Error('请填写比赛时间内的起点，例如 3:20');
        return { pid: Number(problem.value), since: seconds };
    }, '暂缓公布');
    const rows = data.holds.map((hold) => [
        `${hold.label} 题`, hold.since ? clock(hold.since) : '整道题', hold.reason, hold.operator, formatTime(hold.at),
        button('公布', (event) => confirmation(`解除 ${hold.label} 题本条暂缓`, 'release',
            data.holds.some(other => other.pid === hold.pid && other.id !== hold.id) ? [['其他暂缓', '该题还有其他暂缓记录，相关提交仍将暂缓公布。']] : [], () => ({ id: hold.id }), '恢复公布', event.currentTarget)),
    ]);
    return [section('暂缓公布', body(data.problems.length ? form : '本场比赛尚未添加题目。')),
        section('暂缓中的题目', table(['题目', '起点', '原因', '操作人', '操作时间', '操作'], rows, '当前没有暂缓公布的题目。'))];
}

function verdict(run, trigger) {
    const choice = el('select', { class: 'select' }, ...runtime.verdicts.map(([code, short, name]) => new Option(`${short} · ${name}`, code)));
    const password = input({ type: 'password', autocomplete: 'current-password' });
    confirmation(`改判 ${run.team} 的 ${run.label} 题提交`, 'verdict', [
        ['提交时间', clock(run.time)], ['原判定', run.status], ['改判为', choice], ['当前账号密码', password],
    ], () => ({ rid: run.rid, status: Number(choice.value), password: password.value }), '确认改判', trigger);
}

function verdicts() {
    const search = input({ type: 'search', value: filter, required: false, placeholder: '队伍、题号或提交编号' });
    const results = el('div');
    const refresh = () => {
        const needle = filter.trim().toLowerCase();
        const runs = data.submissions.filter((run) => `${run.team} ${run.label} ${run.rid}`.toLowerCase().includes(needle)).slice(0, 200);
        const rows = runs.map((run) => [clock(run.time), run.team, run.label, run.status,
            run.rid.slice(-6), el('div', { class: 'xcpcio-actions' },
                el('a', { class: 'button', href: runtime.recordBase + run.rid, target: '_blank', rel: 'noopener', text: '查看提交' }),
                button('改判', (event) => verdict(run, event.currentTarget)))]);
        results.replaceChildren(table(['比赛时间', '队伍', '题目', '结果', '提交', '操作'], rows, '没有符合条件的提交。'));
    };
    search.addEventListener('input', () => { filter = search.value; refresh(); });
    refresh();
    return [section('人工改判', body(detailTable([fieldCells('筛选提交', search)], '查询条件')), results)];
}

function history() {
    const rows = data.log.map((entry) => [formatTime(entry.at), actionNames[entry.action] || '历史操作', entry.text, entry.reason, entry.operator]);
    return [section('操作记录', table(['时间', '操作', '内容', '原因', '操作人'], rows, '还没有裁判操作。'))];
}

function render() {
    const active = menu.find((link) => link.hash === location.hash) || menu[0];
    for (const link of menu) {
        link.classList.toggle('active', link === active);
        if (link === active) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    }
    if (data) panel.replaceChildren(...({ '#holds': holds, '#verdicts': verdicts, '#log': history }[active.hash])());
}

async function load(message = '') {
    try {
        data = await get();
        status.textContent = message;
        status.hidden = !message;
        render();
    } catch (error) {
        status.replaceChildren(`${message} 加载失败：${error.message} `, button('重试', () => load(message)));
        status.hidden = false;
    }
}

addEventListener('hashchange', render);
render();
load();
