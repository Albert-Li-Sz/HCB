import { detailTable, fieldCells } from './hydro-workspace-table.js';
import { $, adminPassword, el, get, input, notify, openDialog, post, runtime, section } from './hydro-manage-common.js';

const button = (text, click, primary = false) => el('button', { type: 'button', class: 'button' + (primary ? ' primary' : ''), text, onclick: click });
const search = input({ type: 'search', placeholder: '搜索编号、队名、学校、座位或 IP', 'aria-label': '搜索名单' });
const status = el('p', { role: 'status', hidden: true }), table = el('div', { class: 'manage-scroll' }), pager = el('div', { class: 'resolver-actions' });
let contests = [], page = 1, sequence = 0;
const lines = value => value.split('\n').map(v => v.trim()).filter(Boolean);
function contestPicker() {
    if (!contests.length) return el('span', { class: 'resolver-muted', text: '当前域暂无可报名的比赛' });
    const prompt = '选择比赛（可多选）';
    const summary = el('summary', { text: prompt });
    const list = el('div', { class: 'manage-langs manage-contests', role: 'group', 'aria-label': '可报名比赛' },
        ...contests.map(({ id, title }) => el('label', {}, el('input', { type: 'checkbox', value: id }), el('span', { text: title }))));
    const picker = el('details', { class: 'manage-contest-picker' }, summary, list);
    picker.addEventListener('change', () => {
        const count = contestKeys(picker).length;
        summary.textContent = count ? `已选 ${count} 场比赛` : prompt;
    });
    return picker;
}
const contestKeys = picker => [...picker.querySelectorAll('input:checked')].map(box => box.value);
function report(result) {
    return el('div', { class: 'manage-scroll' }, el('table', { class: 'data-table' },
        el('thead', {}, el('tr', {}, ...['行', '名单编号', '登录名', '结果'].map(text => el('th', { text })))),
        el('tbody', {}, ...result.rows.map(r => el('tr', {}, el('td', { text: r.line }), el('td', { text: r.id || '—' }),
            el('td', { text: r.name || '—' }), el('td', { text: r.error || r.action, class: r.error ? 'manage-error' : '' }))))));
}
function bulk() {
    const file = input({ type: 'file', accept: '.json,application/json' });
    const text = el('textarea', { class: 'textbox', rows: 6, spellcheck: 'false', 'aria-label': 'JSON 名单', placeholder: '[{"id":"001","name":"team001","displayName":"星火队","seat":"A-01"}]' });
    const picker = contestPicker(), result = el('div', { role: 'status' });
    const request = () => {
        let rows;
        try { rows = JSON.parse(text.value.replace(/^\uFEFF/, '')); } catch { throw new Error('JSON 格式无效，请检查括号、引号和逗号'); }
        return { rows, contests: contestKeys(picker) };
    };
    let approved = '', epoch = 0;
    const check = button('预览导入', async () => {
        const revision = ++epoch;
        try {
            const payload = request(), data = await post('preview_onsite', payload);
            if (revision !== epoch) return;
            result.replaceChildren(report(data)); approved = data.valid ? JSON.stringify(payload) : '';
            ok.disabled = !data.valid;
        } catch (e) { if (revision === epoch) { approved = ''; ok.disabled = true; result.textContent = e.message; } }
    });
    const { dialog } = openDialog({ title: '导入 Onsite Toolkit 名单', confirm: '确认导入',
        body: [detailTable([fieldCells('选择 JSON 文件', file), fieldCells('或粘贴 JSON 名单', text),
            ['同时报名比赛', picker]], '导入设置'), check, result],
        submit: async () => {
            const payload = request();
            if (JSON.stringify(payload) !== approved) throw new Error('请先预览当前名单');
            const data = await post('import_onsite', payload);
            if (!data.valid) { approved = ''; result.replaceChildren(report(data)); throw new Error('已写入 ' + data.written + ' 条，请检查错误后重新预览'); }
            text.value = ''; await refresh(); notify(status, '已导入 ' + data.written + ' 条名单');
        } });
    const ok = dialog.querySelector('button[type=submit]'); ok.disabled = true;
    const invalidate = () => { epoch++; approved = ''; result.replaceChildren(); ok.disabled = true; };
    text.oninput = picker.onchange = invalidate;
    file.onchange = async () => {
        invalidate();
        const selected = file.files[0];
        if (!selected) return;
        try {
            if (selected.size > 2000000) throw new Error('JSON 名单最大为 2 MB');
            text.value = await selected.text();
        } catch (e) { result.textContent = e.message; }
    };
}
function edit(row) {
    const controls = {};
    const labels = { id: '名单编号', name: '登录名', displayName: '显示队名', school: '学校', coach: '教练', seat: '座位' };
    const fields = Object.entries(labels).map(([k, label]) => {
        controls[k] = input({ value: row?.[k] || '', readonly: k === 'id' && !!row, required: ['id', 'name'].includes(k) });
        return fieldCells(label, controls[k]);
    });
    const members = el('textarea', { class: 'textbox', rows: 2 }, (row?.members || []).join('\n'));
    const ips = el('textarea', { class: 'textbox', rows: 2 }, (row?.ips || []).join('\n'));
    const password = input({ type: 'password', autocomplete: 'new-password', placeholder: row ? '留空保留原密码' : '留空随机生成' });
    const picker = contestPicker();
    const rank = el('select', { class: 'select' }, el('option', { value: '', text: '沿用报名设置' }), el('option', { value: 'yes', text: '正式' }), el('option', { value: 'no', text: '打星' }));
    openDialog({ title: row ? '修改 Onsite 账号' : '添加 Onsite 账号', confirm: '保存',
        body: [detailTable([...fields, fieldCells('队员（每行一人）', members),
            fieldCells(row ? 'IP 登录地址（每行一个）' : 'IP 登录地址', ips), fieldCells('密码', password),
            ['同时报名比赛', picker], fieldCells('所选比赛参赛资格', rank)], '现场参赛资料')],
        submit: async () => {
            const entry = Object.fromEntries(Object.entries(controls).map(([key, control]) => [key, control.value]));
            entry.members = lines(members.value);
            const addresses = lines(ips.value);
            if (!row && addresses.length > 1) throw new Error('新建账号可指定一个 IP，保存后可继续添加');
            if (!row && addresses[0]) entry.ip = addresses[0];
            if (password.value) entry.password = password.value;
            if (rank.value) entry.rank = rank.value === 'yes';
            const data = await post('import_onsite', { rows: [entry], contests: contestKeys(picker), ...(row ? { editUid: row.uid, ips: addresses } : {}) });
            if (!data.valid) throw new Error(data.rows.find(r => r.error)?.error || '保存失败');
            if (!row) { search.value = entry.id; page = 1; }
            await refresh(); notify(status, '账号已保存');
        } });
}
function remove(row) {
    const password = adminPassword();
    openDialog({ title: '删除 Onsite 账号', confirm: '删除账号',
        body: [el('p', { text: '删除账号 ' + row.name + ' 并解除其 IP 登录绑定？比赛记录将保留。' }),
            detailTable([fieldCells('管理员密码', password)], '身份确认')],
        submit: async () => { await post('delete_onsite', { uid: row.uid, id: row.id, password: password.value }); await refresh(); notify(status, '账号已删除'); } });
}
async function refresh() {
    const ticket = ++sequence;
    try {
        const data = await get({ q: search.value, page });
        if (ticket !== sequence) return;
        contests = data.contests; page = data.page; notify(status, '');
        importButton.disabled = addButton.disabled = false;
        const body = el('tbody');
        for (const r of data.rows) {
            const change = button('修改', () => edit(r)), del = button('删除', () => remove(r)); change.disabled = del.disabled = r.locked;
            const registrations = (r.registrations || []).map(c => c.title + '（' + (c.rank ? '正式' : '打星') + '）');
            body.append(el('tr', {}, el('td', {}, el('strong', { text: r.name }), el('div', { class: 'manage-small', text: r.id })),
                el('td', {}, el('span', { text: r.displayName || '—' }), el('div', { class: 'manage-small', text: [r.school, ...r.members].filter(Boolean).join(' · ') })),
                el('td', {}, el('span', { text: r.seat || '—' }), el('div', { class: 'manage-small', text: r.ips.join('、') })),
                el('td', { text: registrations.join('、') || '—' }), el('td', { class: 'col-actions manage-nowrap' }, change, del)));
        }
        table.replaceChildren(data.rows.length ? el('table', { class: 'data-table' }, el('thead', {}, el('tr', {}, ...['账号 / 编号', '队伍', '座位 / IP', '已报名比赛'].map(text => el('th', { text })), el('th', { class: 'col-actions', text: '操作' }))), body) : el('p', { text: search.value ? '没有匹配的账号' : '暂无 Onsite 账号' }));
        const prev = button('上一页', () => { page--; refresh(); }), next = button('下一页', () => { page++; refresh(); });
        prev.disabled = page <= 1; next.disabled = page >= data.pages;
        pager.replaceChildren(prev, el('span', { text: page + ' / ' + data.pages + ' 页，共 ' + data.total + ' 个账号' }), next);
    } catch (e) { if (ticket === sequence) notify(status, e.message, true); }
}
let timer;
search.oninput = () => { page = 1; clearTimeout(timer); timer = setTimeout(refresh, 180); };
const importButton = button('导入名单', bulk, true), addButton = button('添加账号', () => edit());
importButton.disabled = addButton.disabled = true;
$('manage-overview').replaceChildren(detailTable([fieldCells('搜索现场账号', search)], '搜索'), status);
$('manage-root').replaceChildren(section('现场账号', table, pager,
    el('div', { class: 'resolver-actions' }, importButton, addButton,
        el('a', { class: 'button', href: runtime.base.replace(/xcpcio-onsite$/, 'xcpcio-users') + '#seats', text: '座位与 IP' }))));
refresh();
