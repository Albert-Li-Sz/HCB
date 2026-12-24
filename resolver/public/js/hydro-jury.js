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

const actionNames = { correction: '全场更正', review: '重测', hold: '暂缓公布', release: '解除本条暂缓', verdict: '人工改判' };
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

const correctionDrafts = new Map();
let selected = '';
const modeLabels = { all: '全部已评测', failed: '仅未通过', accepted: '仅已通过' };

function treatment(h) {
    const card = section(h.label + ' 题 · 更正与重测');
    card.id = 'jury-treatment';
    const msg = el('p', { role: 'status' });
    const draft = correctionDrafts.get(h.id) || { message: '', mode: 'all', reason: '' };
    correctionDrafts.set(h.id, draft);
    const refreshed = h.current?.version && h.statement && h.statement !== h.current.version;
    const statement = h.current?.version ? (refreshed ? '题面已更新 · ' : '当前题面 · ') + h.current.version : '暂时无法核对题面版本';
    const reload = button('刷新核对', () => load());
    const close = button('收起', () => { selected = ''; card.remove(); $(h.id)?.focus(); });
    const controls = el('div', { class: 'xcpcio-actions' }, h.current?.edit &&
        el('a', { class: 'button', text: '在 Hydro 修订题面', href: h.current.edit, target: '_blank', rel: 'noopener' }), reload, close);
    const progress = h.batch ? (h.batch.done ? '已处理 ' : '送评未完成 · 已处理 ') + h.batch.sent + '/' + h.batch.total +
        ' 份，跳过 ' + h.batch.skipped + ' 份。' : '';
    const info = statement + '。' + progress + '本范围仍有 ' + (h.waiting || 0) + ' 份等待评测。' +
        (data.frozen ? '本场正在封榜，恢复公布后继续遵守封榜。' : '恢复前请核对评测队列和榜单。');
    const content = body(el('p', { text: info }), controls);
    const feedback = (text, bad = false) => { msg.textContent = text; msg.classList.toggle('text-red', bad); };
    async function run(node, task) {
        if (card.hasAttribute('aria-busy')) return;
        card.setAttribute('aria-busy', 'true');
        node.disabled = true;
        feedback('正在处理…');
        try { await task(); }
        catch (error) { feedback(error.message, true); }
        finally { card.removeAttribute('aria-busy'); node.disabled = false; }
    }
    if (data.canPublish && h.current?.version) {
        const text = el('textarea', { rows: 3, maxlength: 1000, class: 'textbox', placeholder: '说明改了什么，选手要不要重新提交', 'aria-label': '全场更正内容' });
        text.value = draft.message;
        const send = button('预览更正', () => {
            const value = text.value.trim();
            if (!value) { text.focus(); feedback('请先填写更正内容', true); return; }
            const publish = button('确认发给全场', () => run(publish, async () => {
                const result = await post('correction', { id: h.id, text: value, version: h.current.version, confirm: true });
                draft.message = '';
                await load(result.warning || '已发布全场更正。请核对题目，按需要重测。');
            }));
            const cancel = button('继续编辑', () => { preview.replaceChildren(); text.focus(); });
            preview.replaceChildren(el('p', { text: h.label + ' 题更正 · 面向所有队伍，将提醒选手' }),
                el('p', { class: 'jury-notice', text: value }), publish, cancel);
            feedback('');
            publish.focus();
        });
        const preview = el('div');
        text.oninput = () => { draft.message = text.value; preview.replaceChildren(); };
        content.append(detailTable([fieldCells('全场更正', text, el('div', {}, text, send, preview))], '更正公告'));
    } else content.append(el('p', { text: '请联系有答疑与公告权限的工作人员核对题面后发全场更正。' }));
    if (data.canReview) {
        const mode = el('select', { class: 'select', 'aria-label': '重测范围' }, ...Object.entries(modeLabels).map(([id, name]) => new Option(name, id)));
        mode.value = draft.mode;
        mode.disabled = !!h.batch && !h.batch.done;
        const details = el('div', { 'aria-live': 'polite' });
        const inspect = button(mode.disabled ? '预览剩余提交' : '预览重测范围', () => run(inspect, async () => {
            details.replaceChildren();
            const choice = mode.value;
            const p = await post('review', { id: h.id, mode: choice, preview: true });
            if (choice !== mode.value) { feedback('范围已改变，请再次预览'); return; }
            mode.value = p.mode;
            const scope = (p.resuming ? '继续上次重测' : modeLabels[p.mode]) + ' · ' + p.count + ' 份提交，涉及 ' + p.accounts +
                ' 个账号，其中已通过 ' + p.accepted + ' 份。范围内仍在评测 ' + p.waiting + ' 份。';
            details.append(el('p', { text: scope }));
            feedback('');
            if (!p.count) return;
            const why = input({ maxlength: 200, 'aria-label': '重测原因', placeholder: '重测原因，将写入裁判记录', value: draft.reason });
            why.oninput = () => { draft.reason = why.value; };
            const confirm = button(p.resuming ? '确认继续送评' : '保存快照并重测', () => run(confirm, async () => {
                if (!why.value.trim()) { why.focus(); throw Error('请填写重测原因'); }
                const result = await post('review', { id: h.id, mode: p.mode, through: p.through, version: p.version, confirm: true, reason: why.value.trim() });
                draft.reason = '';
                await load((result.message || '已送评') + '。暂缓仍生效，请核对队列后恢复公布。');
            }));
            details.append(el('p', { text: p.resuming ? '沿用上次快照和提交清单，不重复处理已送评的记录。'
                : '仅重测本场此题暂缓范围内的已评测记录。跳过取消、仍在评测和预览后新增的提交。' }), why, confirm);
            why.focus();
        }));
        mode.onchange = () => { draft.mode = mode.value; details.replaceChildren(); };
        content.append(detailTable([fieldCells('重测范围', mode, el('div', {}, mode, inspect, details))], '核对提交'));
    } else content.append(el('p', { text: '批量重测需要 Hydro 题目重测权限。' }));
    content.append(msg);
    card.append(content);
    return card;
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
        el('div', { class: 'xcpcio-actions' }, el('button', { type: 'button', id: hold.id, class: 'rounded button', text: '更正与重测',
            onclick: () => {
                selected = hold.id;
                $('jury-treatment')?.remove();
                $('jury-confirm')?.remove();
                const item = treatment(hold);
                panel.prepend(item);
                item.querySelector('button')?.focus();
            } }),
        button('公布', (event) => confirmation(`解除 ${hold.label} 题本条暂缓`, 'release', [
            ['恢复范围', (hold.since ? clock(hold.since) + ' 起' : '整道题') + (data.frozen ? '。封榜继续生效。' : '。仅解除本条暂缓。')],
            ...(hold.waiting ? [['尚未完成', hold.waiting + ' 份仍在评测，继续后按正常规则公布。']] : []),
            ...(hold.batch && !hold.batch.done ? [['重测中断', '本批还有未处理的提交，建议先续办。']] : []),
            ...(data.holds.some(other => other.pid === hold.pid && other.id !== hold.id) ? [['其他暂缓', '该题还有其他暂缓记录，相关提交仍将暂缓公布。']] : []),
        ], () => ({ id: hold.id }), '恢复公布', event.currentTarget))),
    ]);
    const target = data.holds.find(h => h.id === selected);
    for (const id of correctionDrafts.keys()) if (!data.holds.some(h => h.id === id)) correctionDrafts.delete(id);
    return [...(target ? [treatment(target)] : []), section('暂缓公布', body(
        el('p', { text: '只暂缓公布判定，选手仍能交题。修订题面后在下方核对版本、发更正并重测，确认无误再恢复。' }),
        data.problems.length ? form : '本场比赛尚未添加题目。')),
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
