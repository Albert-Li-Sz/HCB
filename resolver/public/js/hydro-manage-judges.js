import { detailTable, fieldCells } from './hydro-workspace-table.js';
import { ratioMeter } from './hydro-ui.js';
// /manage judge control: judge accounts, their configs (a new password per copy) and dispatch rules.
import {
    $, adminPassword, copyText, el, formatTime, get, input, notify, openDialog, post, runtime, section,
} from './hydro-manage-common.js';

const state = { judges: [], selected: new Set(), queued: 0, health: { alerts: [], machines: [] } };
const scopes = new Map(runtime.scopes);
const langNames = new Map(runtime.langs);

const status = el('p', { class: 'resolver-muted', role: 'status', hidden: true });
const stats = el('div');
const table = el('table', { class: 'data-table' });
const alerts = el('ul', { class: 'manage-alerts', 'aria-live': 'polite' });
const healthTable = el('table', { class: 'data-table' });
const deleteButton = el('button', { class: 'button', type: 'button', text: '删除所选', disabled: true });
const uname = input({ placeholder: '例如 judge-1', maxlength: 31, required: true, pattern: '[A-Za-z][\\w\\-]{2,30}', 'aria-label': '评测机账号' });
const note = input({ placeholder: '备注（可选），如机房位置、配置', maxlength: 200, 'aria-label': '备注' });

$('manage-overview').replaceChildren(stats, status);
$('manage-root').replaceChildren(
    section('评测机健康', alerts, el('div', { class: 'manage-scroll' }, healthTable)),
    section('评测机账号', el('p', { class: 'supplementary', text: '复制配置会重置该评测机的密码。' }),
        el('div', { class: 'manage-scroll' }, table), el('div', { class: 'resolver-actions' }, deleteButton)),
    section('添加评测机', el('form', { onsubmit: (event) => { event.preventDefault(); create(); } },
        detailTable([fieldCells('评测机账号', uname), fieldCells('备注', note)], '添加评测机'),
        el('button', { class: 'button primary', type: 'submit', text: '添加并复制配置' }))),
);

const scopeText = (rule) => scopes.get(rule.scope) || '保留原有任务范围';
const ruleSummary = (rule) => {
    const parts = [];
    if (!rule.enabled) parts.push(el('span', { class: 'problem__tag-item manage-tag manage-tag--warn', text: '已暂停' }));
    parts.push(el('span', { class: 'problem__tag-item manage-tag', text: rule.concurrency ? `并发 ≤ ${rule.concurrency}` : '并发不限' }));
    if (rule.langs.length) parts.push(el('span', { class: 'problem__tag-item manage-tag', title: rule.langs.map((lang) => langNames.get(lang) || lang).join('、'), text: `${rule.langs.length} 种语言` }));
    if (rule.scope !== 'all') parts.push(el('span', { class: 'problem__tag-item manage-tag', text: scopeText(rule) }));
    return parts;
};

function renderStats() {
    const machines = state.health.machines;
    const online = machines.filter((machine) => machine.online);
    stats.replaceChildren(detailTable([
        [`${online.length} / ${machines.length}`, '在线评测机'],
        [online.reduce((sum, machine) => sum + machine.activeCount, 0), '正在评测'],
        [state.queued, '排队任务'],
    ].map(([value, label]) => [label, String(value)]), '评测概况'));
}


const ago = (seconds) => {
    if (seconds === null || seconds === undefined) return '—';
    if (seconds < 60) return `${seconds} 秒前`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
    return `${Math.floor(seconds / 3600)} 小时前`;
};
const states = { busy: ['评测中', 'manage-tag--ok'], idle: ['空闲', 'manage-tag--ok'], offline: ['离线', 'manage-tag--bad'] };
const meter = (label, value, warn) => ratioMeter(label, value, { tone: value >= warn ? 'bad' : '' });

function renderHealth() {
    alerts.replaceChildren(...state.health.alerts.map((alert) => el('li', { class: `manage-alert manage-alert--${alert.level}`, text: alert.text })));
    const machines = state.health.machines;
    healthTable.replaceChildren(
        el('thead', {}, el('tr', {}, ...['评测机', '状态', '正在评测', '最近 5 分钟', '平均用时', '系统错误', 'CPU', '内存', '温度', '机器数据'].map((text) => el('th', { text })))),
        el('tbody', {}, ...machines.length ? machines.map((machine) => {
            const [label, tone] = machine.reportOnly ? ['未连接', 'manage-tag--warn'] : states[machine.state] || [machine.state, ''];
            const metrics = machine.metrics;
            return el('tr', {},
                el('td', {}, machine.name,
                    el('div', { class: 'manage-dim manage-small', text: machine.kind === 'builtin' ? '内置评测（随 Hydro 运行）' : [machine.account, machine.ip].filter(Boolean).join(' · ') || '独立评测机' })),
                el('td', {}, el('span', { class: `problem__tag-item manage-tag ${tone}`, text: label })),
                el('td', { class: 'manage-nowrap', text: machine.online ? (machine.concurrency ? `${machine.activeCount} / ${machine.concurrency}` : String(machine.activeCount)) : '—' }),
                el('td', { class: 'manage-nowrap', text: `${machine.judged5} 个`, title: `最近 15 分钟 ${machine.judged15} 个，累计 ${machine.totalJudged} 个` }),
                el('td', { class: 'manage-nowrap', text: machine.averageSeconds === null ? '—' : `${machine.averageSeconds} 秒` }),
                el('td', { class: machine.systemErrors15 ? 'manage-error' : undefined, text: String(machine.systemErrors15), title: '最近 15 分钟' }),
                el('td', {}, meter('CPU', metrics?.cpu, 95)),
                el('td', {}, meter('内存', metrics?.memoryRate, 90)),
                el('td', { text: metrics?.temperature ? `${Math.round(metrics.temperature)}°C` : '—' }),
                el('td', { class: 'manage-small manage-nowrap', text: !metrics ? '无数据' : metrics.live ? '实时' : `${ago(metrics.reportedSecondsAgo)}上报` }),
            );
        }) : [el('tr', {}, el('td', { class: 'manage-empty', colspan: 10, text: '没有检测到评测机：既没有独立评测机连接，Hydro 也没有加载内置评测（hydrojudge 插件）。' }))]),
    );
}

function renderTable() {
    const all = el('input', { type: 'checkbox', 'aria-label': '选择全部评测机' });
    all.checked = state.judges.length > 0 && state.judges.every((judge) => state.selected.has(judge._id));
    all.addEventListener('change', () => {
        for (const judge of state.judges) if (all.checked) state.selected.add(judge._id); else state.selected.delete(judge._id);
        renderTable();
    });
    deleteButton.disabled = !state.selected.size;
    deleteButton.textContent = state.selected.size ? `删除所选（${state.selected.size}）` : '删除所选';
    table.replaceChildren(
        el('thead', {}, el('tr', {}, el('th', { class: 'col-check' }, all), ...['账号', '状态', '正在评测', '分流规则', '最近登录'].map((text) => el('th', { text })), el('th', { class: 'col-actions', text: '操作' }))),
        el('tbody', {}, ...state.judges.length ? state.judges.map((judge) => {
            const box = el('input', { type: 'checkbox', 'aria-label': `选择 ${judge.uname}` });
            box.checked = state.selected.has(judge._id);
            box.addEventListener('change', () => { if (box.checked) state.selected.add(judge._id); else state.selected.delete(judge._id); renderTable(); });
            const online = judge.connections.length;
            const active = judge.connections.reduce((sum, connection) => sum + connection.active, 0);
            const capacity = judge.connections.reduce((sum, connection) => sum + (connection.concurrency || 1), 0);
            const limit = judge.rule.enabled ? Math.min(capacity, judge.rule.concurrency ? judge.rule.concurrency * online : capacity) : 0;
            return el('tr', { 'data-id': judge._id, class: state.selected.has(judge._id) ? 'is-selected' : undefined },
                el('td', { class: 'col-check' }, box),
                el('td', {}, judge.uname, judge.rule.note ? el('div', { class: 'manage-dim manage-small', text: judge.rule.note }) : null),
                el('td', {}, online
                    ? el('span', { class: 'problem__tag-item manage-tag manage-tag--ok', text: online > 1 ? `在线 ×${online}` : '在线', title: judge.connections.map((connection) => connection.ip).filter(Boolean).join('、') })
                    : el('span', { class: 'problem__tag-item manage-tag', text: '离线' })),
                el('td', { class: 'manage-nowrap', text: online ? `${active} / ${limit}` : '—', title: online ? `评测机自身并发 ${capacity}` : undefined }),
                el('td', {}, ...ruleSummary(judge.rule)),
                el('td', { class: 'manage-nowrap manage-small', text: formatTime(judge.loginat) }),
                el('td', { class: 'col-actions' },
                    el('button', { class: 'button xc-danger', type: 'button', text: '重置密码并复制配置', onclick: () => copyConfig(judge) }),
                    el('button', { class: 'button', type: 'button', text: '设置', onclick: () => editRule(judge) }),
                    el('button', { class: 'button', type: 'button', text: judge.rule.enabled ? '暂停' : '恢复', onclick: () => saveRule(judge, { ...judge.rule, enabled: !judge.rule.enabled }) })),
            );
        }) : [el('tr', {}, el('td', { class: 'manage-empty', colspan: 7, text: '还没有评测机账号，在下方添加一台。' }))]),
    );
}

async function load() {
    try {
        const data = await get();
        Object.assign(state, { judges: data.judges, queued: data.queued, health: data.health });
        for (const id of [...state.selected]) if (!state.judges.some((judge) => judge._id === id)) state.selected.delete(id);
        renderStats();
        renderHealth();
        renderTable();
    } catch (error) { notify(status, error.message, true); }
}

function showConfig(title, config, copied) {
    const text = el('textarea', { class: 'textbox manage-config', readonly: true, spellcheck: 'false' });
    text.value = config;
    openDialog({
        title,
        confirm: '完成',
        body: [
            el('p', { class: copied ? 'resolver-muted' : 'manage-error', text: copied ? '已复制，保存为评测机的 ~/.hydro/judge.yaml。' : '请手动复制以下内容。' }),
            text,
        ],
    });
    if (!copied) { text.focus(); text.select(); }
}

async function create() {
    if (!uname.reportValidity()) return;
    try {
        const result = await post('create', { uname: uname.value.trim(), note: note.value, origin: location.origin });
        const copied = await copyText(result.config);
        uname.value = '';
        note.value = '';
        notify(status, `已添加评测机 ${result.uname}`);
        showConfig(`评测机 ${result.uname} 的配置`, result.config, copied);
        await load();
    } catch (error) { notify(status, error.message, true); }
}

async function copyConfig(judge) {
    const impact = judge.connections.length ? '现有连接不受影响，重新连接时必须使用新配置。' : '旧配置将无法用于连接。';
    if (!confirm('确定重置 ' + judge.uname + ' 的密码并复制新配置？' + impact)) return;
    try {
        const result = await post('copy', { uid: judge._id, origin: location.origin });
        showConfig(`评测机 ${judge.uname} 的配置（新密码）`, result.config, await copyText(result.config));
    } catch (error) { notify(status, error.message, true); }
}

async function saveRule(judge, rule) {
    try {
        await post('rule', { uid: judge._id, rule });
        notify(status, `已更新 ${judge.uname} 的设置`);
        await load();
    } catch (error) { notify(status, error.message, true); }
}

function editRule(judge) {
    const rule = judge.rule;
    const enabled = el('input', { type: 'checkbox', checked: rule.enabled });
    const concurrency = input({ type: 'number', min: 1, max: 256, step: 1, value: rule.concurrency ?? '', placeholder: '不限（使用评测机自身配置）' });
    const options = scopes.has(rule.scope) ? runtime.scopes : [[rule.scope, scopeText(rule)], ...runtime.scopes];
    const scope = el('select', { class: 'select' }, ...options.map(([value, label]) => new Option(label, value, false, value === rule.scope)));
    const memo = input({ value: rule.note, maxlength: 200 });
    const chosen = new Set(rule.langs);
    const known = [...runtime.langs, ...rule.langs.filter((lang) => !langNames.has(lang)).map((lang) => [lang, lang])];
    const langs = el('div', { class: 'manage-langs' }, ...known.map(([key, label]) => {
        const box = el('input', { type: 'checkbox', value: key, checked: chosen.has(key) });
        return el('label', { title: key }, box, el('span', { text: label }));
    }));
    openDialog({
        title: `评测机 ${judge.uname} 的设置`,
        confirm: '保存并生效',
        body: [detailTable([
            fieldCells('接收新任务', enabled), fieldCells('并发上限', concurrency),
            fieldCells('任务范围', scope), ['语言（不选为全部）', langs], fieldCells('备注', memo),
        ], '调度设置')],
        submit: async () => {
            await post('rule', {
                uid: judge._id,
                rule: {
                    enabled: enabled.checked, concurrency: concurrency.value === '' ? null : Number(concurrency.value), scope: scope.value, note: memo.value,
                    langs: [...langs.querySelectorAll('input:checked')].map((box) => box.value),
                },
            });
            notify(status, `已更新 ${judge.uname} 的设置`);
            await load();
        },
    });
}

deleteButton.addEventListener('click', () => {
    const judges = state.judges.filter((judge) => state.selected.has(judge._id));
    const password = adminPassword();
    openDialog({
        title: `删除 ${judges.length} 台评测机`,
        confirm: '确认删除',
        body: [
            el('p', { text: '评测账号会被删除，在线的评测机立即断开，其手头任务退回队列由其他评测机评测。' }),
            el('ul', { class: 'manage-list' }, ...judges.map((judge) => el('li', { text: judge.uname }))),
            detailTable([fieldCells('管理员密码', password)], '身份确认'),
        ],
        submit: async () => {
            const result = await post('delete', { uids: judges.map((judge) => judge._id), password: password.value });
            state.selected.clear();
            notify(status, `已删除 ${result.deleted.length} 台评测机${result.skipped.length ? `；跳过：${result.skipped.join('；')}` : ''}`, !!result.skipped.length);
            await load();
        },
    });
    password.focus();
});

load();
setInterval(() => { if (!document.hidden && !document.querySelector('dialog[open]')) load(); }, 5000);
