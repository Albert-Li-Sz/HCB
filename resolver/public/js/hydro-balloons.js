import { detailTable, fieldCells } from './hydro-workspace-table.js';
// 气球配送: the balloons a contest owes, by room (seat prefix) and problem, for contest managers
// (with the settings: colours, receipt tickets) and for volunteers on a no-login link.
import { $, copyText, el, get, notify, openDialog, post, runtime, section } from './hydro-manage-common.js';
import { venueClock } from './venue-time.js';

const manager = runtime.mode === 'manager';
const siteView = runtime.mode === 'site';
const storageKey = `xcpcio-balloons:${runtime.mode}:${runtime.base.replace(/\/balloon-desk\/.*$/, '')}`;
const saved = (() => { try { return JSON.parse(localStorage.getItem(storageKey) || '{}'); } catch { return {}; } })();
const view = {
    tab: manager && (location.hash ? location.hash === '#settings' : saved.tab === 'settings') ? 'settings' : 'deliver',
    zones: new Set(Array.isArray(saved.zones) ? saved.zones : []),
    problems: new Set(Array.isArray(saved.problems) ? saved.problems : []),
    status: ['pending', 'delivered', 'held', 'revoked', 'all'].includes(saved.status) ? saved.status : 'pending',
    layout: saved.layout === 'time' ? 'time' : 'teams',
    query: '',
    by: typeof saved.by === 'string' ? saved.by : '',
    selected: new Set(),
};
const remember = () => {
    try {
        localStorage.setItem(storageKey, JSON.stringify({ tab: view.tab, zones: [...view.zones], problems: [...view.problems], status: view.status, layout: view.layout, by: view.by }));
    } catch { /* private window */ }
};

let data = null;
let draft = null;
let dirty = false;
const root = $('balloon-root');
const heading = $('balloon-heading-actions');
const status = el('p', { class: 'resolver-muted', role: 'status', hidden: true });

// ---------------------------------------------------------------- Helpers

const statusLabels = { pending: '待配送', delivered: '已送达', held: '封榜暂缓', revoked: '已撤销', all: '全部' };
const ticketLabels = { none: '—', pending: '待打印', printing: '打印中', printed: '已打印', failed: '打印失败' };
const ticketTones = { pending: 'manage-tag--warn', printing: '', printed: 'manage-tag--ok', failed: 'manage-tag--bad' };

const clock = (at) => {
    const seconds = Math.max(0, Math.floor((new Date(at) - new Date(data.contest.beginAt)) / 1000));
    return `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
};
const wall = venueClock(runtime.timeZone);
const naturally = new Intl.Collator('zh-CN', { numeric: true });
const zoneKey = (team) => (team?.seat ? team.zone || '（无前缀）' : '（未导入座位）');
const stateOf = (balloon) => (balloon.state === 'revoked' ? 'revoked' : balloon.delivered ? 'delivered' : balloon.held ? 'held' : 'pending');
const tones = { 'manage-tag--ok': 'record-status--text pass', 'manage-tag--warn': 'record-status--text progress', 'manage-tag--bad': 'record-status--text fail' };
const tag = (text, tone = '', title) => el('span', { class: tones[tone], text, title });

function lookups() {
    const teams = new Map(data.teams.map((team) => [team.uid, team]));
    const problems = new Map(data.problems.map((problem) => [problem.pid, problem]));
    return { teams, problems };
}

function pill(problem, balloon, onclick) {
    // The colour handed out: the balloon's own when it is not the problem's (teams' own colours, one first-solve balloon).
    const look = balloon && 'color' in balloon ? balloon.color : problem?.color;
    const color = look?.hex || '';
    const state = balloon ? stateOf(balloon) : 'pending';
    const firstText = balloon?.firstLabel || '一血';
    return el(onclick ? 'button' : 'span', {
        class: onclick ? 'button balloon-pill' : 'balloon-pill', type: onclick ? 'button' : undefined,
        title: [`${problem?.label || '?'} 题`, look?.name || '未设颜色', balloon ? statusLabels[state] : '', balloon?.first ? firstText : '',
            balloon?.delivered ? `${balloon.delivered.by} ${wall(balloon.delivered.at)} 送达` : ''].filter(Boolean).join(' · '),
        onclick,
    }, color ? el('span', { class: 'balloon-swatch', style: 'background:' + color }) : null,
    el('span', { text: [problem?.label || '?', look?.name, balloon?.first ? firstText : null, balloon && state !== 'pending' ? statusLabels[state] : null].filter(Boolean).join(' ') }));
}

async function act(name, payload, done) {
    try {
        const result = await post(name, payload);
        if (done) notify(status, done(result));
        await refresh(true);
    } catch (error) { notify(status, error.message, true); }
}
const deliver = (ids, undo = false) => act('deliver', { ids, undo, by: view.by }, (result) => `${undo ? '已撤销送达' : '已标记送达'} ${result.updated} 个气球`);

// ---------------------------------------------------------------- Delivery view

function filtered() {
    const { teams, problems } = lookups();
    const query = view.query.trim().toLowerCase();
    return data.balloons.filter((balloon) => {
        const team = teams.get(balloon.uid);
        const state = stateOf(balloon);
        if (view.status !== 'all' && state !== view.status) return false;
        if (view.zones.size && !view.zones.has(zoneKey(team))) return false;
        if (view.problems.size && !view.problems.has(balloon.pid)) return false;
        if (query && ![team?.name, team?.seat, team?.school, `#${balloon.seq}`, problems.get(balloon.pid)?.label].some((text) => String(text || '').toLowerCase().includes(query))) return false;
        return true;
    });
}

function renderStats() {
    const counts = { pending: 0, delivered: 0, held: 0, revoked: 0 };
    const tickets = { pending: 0, printing: 0, failed: 0 };
    for (const balloon of data.balloons) {
        counts[stateOf(balloon)]++;
        if (balloon.state === 'active' && !balloon.delivered && tickets[balloon.ticket.status] !== undefined) tickets[balloon.ticket.status]++;
    }
    const items = [[counts.pending, '待配送', 'pending'], [counts.delivered, '已送达', 'delivered']];
    if (counts.held) items.push([counts.held, '封榜暂缓', 'held']);
    if (counts.revoked) items.push([counts.revoked, '成绩撤销', 'revoked']);
    if (data.tickets) items.push([tickets.pending + tickets.printing, '小票待打印'], [tickets.failed, '小票打印失败']);
    return el('div', { class: 'balloon-stats' }, ...items.map(([value, label, state]) => {
        const count = [label + ' ', el('strong', { text: value })];
        if (!state) return el('span', { class: 'supplementary' }, ...count);
        return el('button', { class: 'button', type: 'button', disabled: !value, title: `定位第一个${label}的格子`, onclick: () => {
            teamMatrix.open = true;
            fillTeamMatrix();
            const cell = teamMatrix.querySelector(`[data-state="${state}"]`);
            if (cell) { cell.focus({ preventScroll: true }); cell.scrollIntoView({ block: 'center', inline: 'nearest' }); }
        } }, ...count);
    }));
}

let teamMatrix, matrixOpen = false;
const cellTones = { pending: 'progress', delivered: 'pass', held: 'pending', revoked: 'fail' };

function fillTeamMatrix() {
    if (!teamMatrix.open || teamMatrix.querySelector('table')) return;
    const cells = new Map(data.balloons.map(balloon => [`${balloon.uid}/${balloon.pid}`, balloon]));
    const teams = new Map(data.teams.map(team => [team.uid, team]));
    for (const { uid } of data.balloons) if (!teams.has(uid)) teams.set(uid, { uid, name: `UID ${uid}`, seat: '' });
    const table = el('table', { class: 'data-table', 'aria-label': '队伍 × 题目' },
        el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: '队伍 / 座位' }), ...data.problems.map(p => el('th', { scope: 'col', text: p.label, title: p.title })))),
        el('tbody', {}, ...[...teams.values()].sort((a, b) => naturally.compare(a.seat, b.seat) || naturally.compare(a.name, b.name)).map(team =>
            el('tr', {}, el('th', { scope: 'row', text: [team.seat, team.name].filter(Boolean).join(' · ') }), ...data.problems.map(problem => {
                const b = cells.get(`${team.uid}/${problem.pid}`);
                if (!b) return el('td', { class: 'manage-dim', text: '·' });
                const state = stateOf(b);
                const label = `${team.name} ${problem.label} ${statusLabels[state]}`;
                return el('td', { 'data-state': state, class: 'record-status--text ' + cellTones[state], tabindex: '-1', 'aria-label': label, title: label, text: statusLabels[state] });
            })))));
    teamMatrix.append(el('div', { class: 'section__table-container' }, table));
}

function renderTeamMatrix() {
    teamMatrix = el('details', { class: 'section visible balloon-matrix balloon-team-matrix', open: matrixOpen,
        ontoggle: event => {
            if (event.target !== teamMatrix) return;
            matrixOpen = teamMatrix.open;
            fillTeamMatrix();
        } }, el('summary', { class: 'section__header section__title', text: '队伍 × 题目气球总览' }));
    fillTeamMatrix();
    return teamMatrix;
}

/** Waiting balloons per room and problem: how many of which colour each room needs. */
function renderMatrix() {
    const { teams } = lookups();
    const pending = data.balloons.filter((balloon) => stateOf(balloon) === 'pending');
    const zones = [...new Set([...data.teams.map(zoneKey), ...pending.map((balloon) => zoneKey(teams.get(balloon.uid)))])].sort(naturally.compare);
    const count = new Map();
    for (const balloon of pending) {
        const key = `${zoneKey(teams.get(balloon.uid))}\n${balloon.pid}`;
        count.set(key, (count.get(key) || 0) + 1);
    }
    const pick = (zone, pid) => {
        if (zone !== null) { view.zones = new Set([zone]); }
        if (pid !== null) { view.problems = new Set([pid]); }
        view.status = 'pending';
        remember(); renderDeliver();
    };
    const header = el('tr', {}, el('th', { text: '考场' }),
        ...data.problems.map((problem) => el('th', { class: 'balloon-matrix-problem' }, el('button', { type: 'button', class: 'button', onclick: () => pick(null, problem.pid), title: problem.title },
            pill(problem, null)))), el('th', { text: '合计' }));
    const rows = zones.map((zone) => {
        const cells = data.problems.map((problem) => count.get(`${zone}\n${problem.pid}`) || 0);
        const total = cells.reduce((sum, value) => sum + value, 0);
        return el('tr', { class: total ? '' : 'manage-dim' }, el('th', {}, el('button', { type: 'button', class: 'button', text: zone, onclick: () => pick(zone, null) })),
            ...cells.map((value, index) => el('td', { class: value ? 'balloon-matrix-hot' : '' },
                value ? el('button', { type: 'button', class: 'button', text: String(value), onclick: () => pick(zone, data.problems[index].pid) }) : '·')),
            el('td', { text: total || '·' }));
    });
    const totals = data.problems.map((problem) => pending.filter((balloon) => balloon.pid === problem.pid).length);
    rows.push(el('tr', { class: 'balloon-matrix-total' }, el('th', { text: '合计' }), ...totals.map((value) => el('td', { text: value || '·' })), el('td', { text: pending.length })));
    return el('details', { class: 'section visible balloon-matrix', open: saved.matrix !== false, ontoggle: (event) => {
        saved.matrix = event.target.open;
        try { localStorage.setItem(storageKey, JSON.stringify({ ...JSON.parse(localStorage.getItem(storageKey) || '{}'), matrix: saved.matrix })); } catch { /* ignore */ }
    } }, el('summary', { class: 'section__header section__title', text: '各考场待配送（点击数字筛选）' }), el('div', { class: 'section__table-container' }, el('table', { class: 'data-table' }, el('thead', {}, header), el('tbody', {}, ...rows))));
}

function renderFilters() {
    const { teams } = lookups();
    const zones = [...new Set(data.teams.map(zoneKey))].sort(naturally.compare);
    const pendingIn = (zone) => data.balloons.filter((balloon) => stateOf(balloon) === 'pending' && zoneKey(teams.get(balloon.uid)) === zone).length;
    const chip = (label, active, onclick, extra) => el('button', { type: 'button', class: `button${active ? ' primary' : ''}`, 'aria-pressed': active ? 'true' : 'false', onclick }, label, extra);
    const toggle = (set, value) => { if (set.has(value)) set.delete(value); else set.add(value); view.selected.clear(); remember(); renderDeliver(); };
    const search = el('input', { class: 'textbox', type: 'search', placeholder: '搜索队伍、座位、学校或编号', value: view.query, 'aria-label': '搜索' });
    search.addEventListener('input', () => { view.query = search.value; renderList(); });
    const statusSelect = el('select', { class: 'select', 'aria-label': '状态' }, ...Object.entries(statusLabels).map(([value, label]) => new Option(label, value, false, view.status === value)));
    statusSelect.addEventListener('change', () => { view.status = statusSelect.value; view.selected.clear(); remember(); renderDeliver(); });
    const layout = el('div', { class: 'manage-tabs balloon-layout', role: 'radiogroup', 'aria-label': '视图' },
        ...[['teams', '按队伍'], ['time', '按时间']].map(([value, label]) => el('button', { type: 'button', class: view.layout === value ? 'button primary' : 'button', role: 'radio', 'aria-checked': view.layout === value ? 'true' : 'false', text: label,
            onclick: () => { view.layout = value; remember(); renderDeliver(); } })));
    return el('div', { class: 'balloon-filters' },
        el('div', { class: 'balloon-filter-row' }, el('b', { text: '考场' }),
            chip('全部', !view.zones.size, () => { view.zones.clear(); remember(); renderDeliver(); }),
            ...zones.map((zone) => {
                const waiting = pendingIn(zone);
                return chip(zone, view.zones.has(zone), () => toggle(view.zones, zone), waiting ? '（' + waiting + '）' : null);
            })),
        el('div', { class: 'balloon-filter-row' }, el('b', { text: '题目' }),
            chip('全部', !view.problems.size, () => { view.problems.clear(); remember(); renderDeliver(); }),
            ...data.problems.map((problem) => chip(pill(problem, null), view.problems.has(problem.pid), () => toggle(view.problems, problem.pid)))),
        el('div', { class: 'manage-toolbar balloon-filter-tools' }, statusSelect, search, layout));
}

let listBox = null;
function renderList() {
    if (!listBox) return;
    const { teams, problems } = lookups();
    const list = filtered();
    const actionsFor = (balloon) => {
        const state = stateOf(balloon);
        return [
            state === 'pending' || state === 'held' ? el('button', { class: 'button primary', type: 'button', text: '送达', onclick: () => deliver([balloon.id]) }) : null,
            state === 'delivered' ? el('button', { class: 'button', type: 'button', text: '撤销送达', onclick: () => deliver([balloon.id], true) }) : null,
        ];
    };
    const ticket = (balloon) => (balloon.ticket.status === 'none' ? el('span', { class: 'manage-dim', text: '—' })
        : tag(`${ticketLabels[balloon.ticket.status]}${balloon.ticket.prints > 1 ? ` ×${balloon.ticket.prints}` : ''}`, ticketTones[balloon.ticket.status],
            [balloon.ticket.server, balloon.ticket.printer, balloon.ticket.error].filter(Boolean).join(' · ') || undefined));
    if (!list.length) {
        listBox.replaceChildren(el('p', { class: 'manage-empty', text: data.balloons.length ? '没有符合筛选条件的气球' : '还没有气球：队伍首次通过题目后会出现在这里' }));
        return;
    }
    if (view.layout === 'time') {
        // Waiting ones oldest first (delivery order); otherwise the newest on top.
        const rows = [...list].sort((a, b) => (view.status === 'pending' ? a.seq - b.seq : b.seq - a.seq));
        const all = el('input', { type: 'checkbox', 'aria-label': '全选', checked: rows.length > 0 && rows.every((balloon) => view.selected.has(balloon.id)) });
        all.addEventListener('change', () => { for (const balloon of rows) { if (all.checked) view.selected.add(balloon.id); else view.selected.delete(balloon.id); } renderList(); });
        const selected = rows.filter((balloon) => view.selected.has(balloon.id));
        listBox.replaceChildren(
            el('div', { class: 'manage-toolbar' },
                el('span', { class: 'resolver-muted', text: `共 ${rows.length} 个${selected.length ? `，已选 ${selected.length} 个` : ''}` }), el('span', { class: 'manage-spacer' }),
                el('button', { class: 'button', type: 'button', text: '所选标记送达', disabled: !selected.length, onclick: () => deliver(selected.map((balloon) => balloon.id)) }),
                null),
            el('div', { class: 'section__table-container' }, el('table', { class: 'data-table balloon-table' },
                el('thead', {}, el('tr', {}, el('th', { class: 'col-check' }, all), ...['编号', '通过时间', '座位', '队伍', '题目', '状态'].map((text) => el('th', { text })),
                    data.tickets ? el('th', { text: '小票' }) : null, el('th', { class: 'col-actions', text: '' }))),
                el('tbody', {}, ...rows.map((balloon) => {
                    const team = teams.get(balloon.uid);
                    const check = el('input', { type: 'checkbox', checked: view.selected.has(balloon.id), 'aria-label': `选择气球 #${balloon.seq}` });
                    check.addEventListener('change', () => { if (check.checked) view.selected.add(balloon.id); else view.selected.delete(balloon.id); renderList(); });
                    const state = stateOf(balloon);
                    return el('tr', { class: view.selected.has(balloon.id) ? 'is-selected' : '' },
                        el('td', { class: 'col-check' }, check),
                        el('td', { class: 'manage-nowrap', text: `#${balloon.seq}` }),
                        el('td', { class: 'manage-nowrap', title: wall(balloon.at), text: clock(balloon.at) }),
                        el('td', { class: 'manage-nowrap balloon-seat', text: team?.seat || '—' }),
                        el('td', {}, el('div', { text: `${team?.name || `UID ${balloon.uid}`}${team?.unofficial ? '（打星）' : ''}` }), team?.school ? el('div', { class: 'manage-dim manage-small', text: team.school }) : null),
                        el('td', {}, pill(problems.get(balloon.pid), balloon)),
                        el('td', {}, tag(statusLabels[state], state === 'delivered' ? 'manage-tag--ok' : state === 'revoked' ? 'manage-tag--bad' : state === 'held' ? '' : 'manage-tag--warn',
                            balloon.delivered ? `${balloon.delivered.by} ${wall(balloon.delivered.at)}` : state === 'revoked' ? '成绩变更后不再通过，已送出的请收回' : undefined)),
                        data.tickets ? el('td', {}, ticket(balloon)) : null,
                        el('td', { class: 'col-actions' }, ...actionsFor(balloon)));
                })))));
        return;
    }
    // Group deliveries by team and order the rows by seat.
    const byTeam = new Map();
    for (const balloon of list) {
        if (!byTeam.has(balloon.uid)) byTeam.set(balloon.uid, []);
        byTeam.get(balloon.uid).push(balloon);
    }
    const order = [...byTeam.keys()].sort((a, b) => naturally.compare(teams.get(a)?.seat || '~', teams.get(b)?.seat || '~') || naturally.compare(teams.get(a)?.name || '', teams.get(b)?.name || ''));
    const teamRows = order.map((uid) => {
        const team = teams.get(uid);
        const owed = byTeam.get(uid).sort((a, b) => data.problems.findIndex((p) => p.pid === a.pid) - data.problems.findIndex((p) => p.pid === b.pid));
        const waiting = owed.filter((balloon) => stateOf(balloon) === 'pending');
        // Everything the team has, so a runner sees which balloons should already be at the desk.
        const has = data.balloons.filter((balloon) => balloon.uid === uid && balloon.state === 'active').length;
        return el('tr', {},
            el('th', { scope: 'row', text: team?.seat || '未导入座位' }),
            el('td', {}, el('div', { text: `${team?.name || `UID ${uid}`}${team?.unofficial ? '（打星）' : ''}` }),
                team?.school ? el('small', { class: 'supplementary', text: team.school }) : null),
            el('td', { text: has }),
            el('td', {}, el('div', { class: 'balloon-inline' }, ...owed.map((balloon) => {
                const state = stateOf(balloon);
                return pill(problems.get(balloon.pid), balloon, state === 'revoked' ? null : () => {
                    if (state === 'pending' || state === 'held') deliver([balloon.id]);
                    else if (state === 'delivered') openDialog({ title: '撤销送达', confirm: '撤销', body: [el('p', { text: `把 ${team?.seat || ''} ${team?.name || ''} 的 ${problems.get(balloon.pid)?.label} 题气球改回待配送？` })],
                        submit: async () => { await post('deliver', { ids: [balloon.id], undo: true, by: view.by }); await refresh(true); } });
                });
            }))),
            el('td', { class: 'col-actions' },
                waiting.length > 1 ? el('button', { class: 'button primary', type: 'button', text: `全部送达（${waiting.length}）`, onclick: () => deliver(waiting.map((balloon) => balloon.id)) }) : null,
                data.tickets && waiting.length ? el('span', { class: 'manage-small manage-dim' }, ...waiting.map((balloon) => (balloon.ticket.status === 'failed' ? tag(`#${balloon.seq} 小票失败`, 'manage-tag--bad', balloon.ticket.error) : null))) : null));
    });
    listBox.replaceChildren(el('div', { class: 'section__table-container' }, el('table', { class: 'data-table', 'aria-label': '按队伍配送' },
        el('thead', {}, el('tr', {}, ...['座位', '队伍', '通过题数', '气球', '操作'].map(text => el('th', { scope: 'col', text })))),
        el('tbody', {}, ...teamRows))));
}

function renderDeliver() {
    if (!data || view.tab !== 'deliver') return;
    if (!data.enabled) {
        root.replaceChildren(status, intro());
        return;
    }
    listBox = el('div', { class: 'balloon-list' });
    const notes = [];
    if (data.afterFreeze === 'stop' && data.contest.locked) notes.push('已封榜，气球小票和配送均已暂停。请收回在途气球，解封后再核对。');
    if (data.afterFreeze === 'hold' && data.contest.locked) notes.push('已封榜：封榜后的通过暂缓配送，解除封榜后自动转为待配送。');
    if (data.afterFreeze === 'encourage' && data.contest.locked) notes.push(`已封榜：气球不足 ${data.encourageCount} 个的队伍继续配送，其余暂缓到解除封榜。`);
    if (data.teams.length && !data.teams.some((team) => team.seat)) notes.push('还没有分配座位号。请先在机房管理中排座并发布座位表。');
    for (const row of data.backlog || []) {
        notes.push(row.zone + ' · 待核对 ' + row.count + ' 个，已领票或已打印 ' + row.inTransit + ' 个，最久等待 ' + row.minutes + ' 分钟。');
    }
    root.replaceChildren(status, section('配送情况', ...notes.map(text => el('p', { text })), renderStats()), renderMatrix(), renderTeamMatrix(),
        section('配送清单', renderFilters(), listBox));
    renderList();
}

function intro() {
    const controls = manager ? [el('button', { class: 'button primary', type: 'button', text: '开启气球配送',
        onclick: () => act('enable', { enabled: true }, () => '已开启气球配送') })] : [];
    if (siteView) controls.push('请联系比赛管理员开启全场气球配送。');
    return section('气球配送设置', detailTable([['配送状态', '已关闭 ', ...controls]], '气球配送'));
}

// ---------------------------------------------------------------- Settings (managers)

function renderSettings() {
    if (!data || view.tab !== 'settings') return;
    if (!draft) draft = structuredClone(data.settings);
    const saveHint = el('span', { class: 'supplementary', role: 'status', text: dirty ? '有未保存的更改' : '' });
    const markDirty = () => { dirty = true; saveButton.disabled = false; discard.hidden = false; saveHint.textContent = '有未保存的更改'; };
    const saveButton = el('button', { class: 'button primary', type: 'button', text: '保存设置', disabled: !dirty, onclick: async () => {
        try {
            root.inert = true;
            saveHint.textContent = '保存中…';
            await post('settings', { settings: draft });
            dirty = false;
            draft = null;
            notify(status, '设置已保存');
            await refresh(true);
        } catch (error) {
            saveHint.textContent = '保存失败，输入已保留。' + error.message;
            saveButton.textContent = '重试保存';
            discard.textContent = '重新加载';
        } finally { root.inert = false; }
    } });
    const discard = el('button', { class: 'button', type: 'button', text: '放弃修改', hidden: !dirty, onclick: async () => {
        if (!confirm('放弃未保存的气球设置并重新加载？')) return;
        dirty = false;
        draft = null;
        await refresh(true);
        renderSettings();
    } });

    // Basics
    const afterFreeze = el('select', { class: 'select' },
        new Option('继续发放（现场可从气球看出封榜后的通过）', 'continue', false, draft.afterFreeze === 'continue'),
        new Option('封榜即停发（含积压小票和在途气球）', 'stop', false, draft.afterFreeze === 'stop'),
        new Option('仅暂缓封榜后通过的气球', 'hold', false, draft.afterFreeze === 'hold'),
        new Option('只给气球较少的队伍继续发放（鼓励气球）', 'encourage', false, draft.afterFreeze === 'encourage'));
    afterFreeze.addEventListener('change', () => { draft.afterFreeze = afterFreeze.value; markDirty(); renderSettings(); });
    const encourageCount = el('input', { class: 'textbox', type: 'number', min: 1, max: 20, step: 1, value: draft.encourageCount ?? 3, 'aria-label': '鼓励气球个数' });
    encourageCount.addEventListener('change', () => { if (encourageCount.checkValidity()) { draft.encourageCount = Number(encourageCount.value); markDirty(); } });
    // CCPC 新榜单模式: a first-solve balloon that does not tell the problem, and colours of each team's own.
    draft.first = { style: 'problem', color: { name: '金', hex: '#d4af37' }, labels: 'number', ...draft.first };
    const firstStyle = el('select', { class: 'select' },
        new Option('题目颜色，标记一血', 'problem', false, draft.first.style === 'problem'),
        new Option('统一的一血气球', 'uniform', false, draft.first.style === 'uniform'),
        new Option('统一的一血气球，按全场顺序编号', 'sequence', false, draft.first.style === 'sequence'));
    firstStyle.addEventListener('change', () => { draft.first.style = firstStyle.value; markDirty(); renderSettings(); });
    const firstPicker = el('input', { type: 'color', value: draft.first.color.hex, 'aria-label': '一血气球颜色' });
    const firstName = el('input', { class: 'textbox', list: 'balloon-color-names', maxlength: 12, value: draft.first.color.name, 'aria-label': '一血气球颜色名称' });
    const updateFirst = () => { draft.first.color = { hex: firstPicker.value, name: firstName.value.trim() }; markDirty(); };
    firstPicker.addEventListener('input', updateFirst); firstName.addEventListener('input', updateFirst);
    const firstLabels = el('select', { class: 'select' },
        new Option('1、2、3…', 'number', false, draft.first.labels === 'number'), new Option('A、B、C…', 'letter', false, draft.first.labels === 'letter'));
    firstLabels.addEventListener('change', () => { draft.first.labels = firstLabels.value; markDirty(); });
    const teamColors = el('input', { type: 'checkbox', checked: !!draft.teamColors, 'aria-label': '每队使用各自的颜色对应' });
    teamColors.addEventListener('change', () => { draft.teamColors = teamColors.checked; markDirty(); });
    const desk = el('input', { class: 'textbox', readonly: true, value: new URL(data.deskUrl, location.href).href, 'aria-label': '配送员链接' });
    const basics = section('基本设置',
        detailTable([
            ['气球配送', el('div', { class: 'balloon-inline' }, tag(data.enabled ? '已开启' : '已关闭', data.enabled ? 'manage-tag--ok' : 'manage-tag--warn'),
                el('button', { class: 'button', type: 'button', text: data.enabled ? '关闭' : '开启', onclick: () => {
                    if (!data.enabled) { act('enable', { enabled: true }, () => '已开启气球配送'); return; }
                    openDialog({ title: '关闭气球配送', confirm: '关闭', body: [el('p', { text: '关闭后不再生成新气球、不再打印小票，配送员链接暂停使用；已有的气球和送达记录保留，重新开启后继续。' })],
                        submit: async () => { await post('enable', { enabled: false }); await refresh(true); } });
                } }))],
            fieldCells('封榜时的发放', afterFreeze),
            ...(draft.afterFreeze === 'encourage' ? [fieldCells('每队最多气球（含封榜前）', encourageCount)] : []),
            fieldCells('一血气球', firstStyle),
            ...(draft.first.style !== 'problem' ? [['一血气球颜色', firstPicker, firstName]] : []),
            ...(draft.first.style === 'sequence' ? [fieldCells('一血编号', firstLabels)] : []),
            fieldCells('每队使用各自的颜色对应', teamColors),
        ], '配送设置'),
        el('label', {}, runtime.sites?.length ? '全场配送员链接（免登录）。只需负责一个考点时，请先选择该考点再复制链接。'
            : '配送员链接（免登录，可查看并标记气球，请只发给志愿者）'),
        el('div', { class: 'manage-toolbar' }, desk,
            el('button', { class: 'button', type: 'button', text: '复制', onclick: async (event) => { event.target.textContent = await copyText(desk.value) ? '已复制' : '请手动复制'; } }),
            el('button', { class: 'button', type: 'button', text: '作废并重新生成', onclick: () => openDialog({ title: '作废配送员链接', confirm: '作废并重新生成',
                body: [el('p', { text: runtime.sites?.length ? '所有考点的旧链接都会失效，请重新发给配送员。'
                    : '旧链接立即失效，已打开的配送员页面需要换用新链接。' })],
                submit: async () => { await post('resetToken', {}); await refresh(true); } }) })));

    // Colours
    const presets = el('datalist', { id: 'balloon-color-names' }, ...['红', '橙', '黄', '绿', '浅绿', '青', '蓝', '浅蓝', '紫', '粉', '白', '黑', '灰', '棕', '金', '银'].map((name) => el('option', { value: name })));
    const colorRows = data.problems.map((problem, index) => {
        const current = draft.colors[problem.pid] || null;
        const hydro = data.hydroColors[index];
        const hydroHex = typeof hydro === 'string' ? hydro : hydro?.color;
        const picker = el('input', { type: 'color', value: current?.hex || problem.color?.hex || '#cccccc', 'aria-label': `${problem.label} 题颜色` });
        const name = el('input', { class: 'textbox', list: 'balloon-color-names', maxlength: 12, placeholder: problem.color?.name || '颜色名', value: current?.name || '', 'aria-label': `${problem.label} 题颜色名称` });
        const update = () => { draft.colors[problem.pid] = { hex: picker.value, name: name.value.trim() }; markDirty(); };
        picker.addEventListener('input', update);
        name.addEventListener('input', update);
        const clear = el('button', { class: 'button', type: 'button', text: '恢复默认', disabled: !current, onclick: () => { delete draft.colors[problem.pid]; markDirty(); renderSettings(); } });
        return el('tr', {},
            el('td', {}, pill({ ...problem, color: current ? { hex: current.hex, name: current.name } : problem.color }, null)),
            el('td', { text: problem.title }),
            el('td', {}, picker), el('td', {}, name),
            el('td', { class: 'manage-small' }, hydroHex ? el('span', { class: 'balloon-swatch', style: `background:${hydroHex}` }) : null, hydroHex ? ` ${hydroHex}` : el('span', { class: 'manage-dim', text: '未设置' })),
            el('td', { class: 'col-actions' }, clear));
    });
    const colors = section('气球颜色',
        el('div', { class: 'manage-toolbar' },
            el('button', { class: 'button', type: 'button', text: '从 Hydro 气球颜色导入', onclick: () => {
                data.problems.forEach((problem, index) => {
                    const hydro = data.hydroColors[index];
                    const hex = typeof hydro === 'string' ? hydro : hydro?.color;
                    if (hex && /^#?[\da-f]{3,6}$/i.test(hex)) draft.colors[problem.pid] = { hex: hex.startsWith('#') ? hex : `#${hex}`, name: '' };
                });
                markDirty(); renderSettings();
            } })),
        presets,
        el('div', { class: 'section__table-container' }, el('table', { class: 'data-table' },
            el('thead', {}, el('tr', {}, ...['题目', '标题', '颜色', '名称', 'Hydro 颜色'].map((text) => el('th', { text })), el('th', { class: 'col-actions', text: '' }))),
            el('tbody', {}, ...colorRows))));

    const tickets = section('小票打印',
        el('p', { text: data.tickets ? '已开启气球小票。' : '气球小票未开启。' }),
        el('p', { class: 'supplementary', text: '在 HCB Desktop 的「现场服务 → 气球小票」设置打印内容、座区和题目分配。' }));

    root.replaceChildren(status, basics, colors, tickets, el('div', { class: 'section visible xc-savebar' },
        el('div', { class: 'section__body resolver-actions' }, saveButton, discard, saveHint)));
}

// ---------------------------------------------------------------- Page

function renderHeading() {
    if (heading && (manager || siteView)) {
        const tools = el('div', { class: 'manage-toolbar' });
        if (runtime.sites?.length > 1) {
            const selector = el('select', { class: 'select', 'aria-label': '配送考点' },
                ...runtime.sites.map(site => new Option(site.name, site.id, false, site.id === runtime.siteId)));
            selector.addEventListener('change', () => {
                if (dirty && !confirm('要放弃未保存的设置并切换考点吗？')) {
                    selector.value = runtime.siteId;
                    return;
                }
                dirty = false;
                const next = new URL(location.href);
                if (selector.value) next.searchParams.set('siteId', selector.value);
                else next.searchParams.delete('siteId');
                next.hash = 'deliver';
                location.assign(next);
            });
            tools.append(el('label', { class: 'balloon-inline' }, '配送考点', selector));
        } else if (siteView) tools.append(el('strong', { text: runtime.siteName }));
        if (siteView && data?.deskUrl) {
            const link = new URL(data.deskUrl, location.href).href;
            const actions = el('div', { class: 'balloon-inline' });
            actions.append(el('button', { class: 'button', type: 'button', text: '复制本考点配送员链接',
                onclick: async (event) => {
                    if (await copyText(link)) event.target.textContent = '已复制本考点链接';
                    else prompt('复制本考点配送员链接', link);
                } }),
            el('button', { class: 'button', type: 'button', text: '重置链接', onclick: () => openDialog({
                title: '重置本考点配送员链接', confirm: '重置',
                body: [el('p', { text: runtime.siteName + ' 的旧链接会立即失效，其他考点不受影响。' })],
                submit: async () => { await post('resetToken', {}); await refresh(true); },
            }) }));
            tools.append(actions);
        }
        if (siteView) tools.append(el('a', { href: runtime.contestUrl, text: '返回比赛' }));
        if (tools.childElementCount) heading.replaceChildren(tools);
        if (siteView) return;
    }
    if (manager) {
        for (const link of $('balloon-tabs').querySelectorAll('a')) {
            const current = link.hash === '#' + view.tab;
            link.classList.toggle('active', current);
            link.setAttribute('aria-selected', String(current));
            if (current) link.setAttribute('aria-current', 'page');
            else link.removeAttribute('aria-current');
        }
        $('balloon-contest').href = runtime.contestUrl;
        return;
    }
    const name = el('input', { class: 'textbox', value: view.by, maxlength: 20, placeholder: '你的名字（记录谁送达）', 'aria-label': '配送员姓名' });
    name.addEventListener('change', () => { view.by = name.value.trim(); remember(); });
    heading.replaceChildren(el('label', {}, '配送员姓名', name));
}

function render() {
    if (view.tab === 'settings') renderSettings();
    else renderDeliver();
}

let refreshing = false;
async function refresh(force = false) {
    if (refreshing && !force) return;
    refreshing = true;
    try {
        const response = await get(force || !data ? {} : { rev: data.revision });
        if (response.unchanged) return;
        const linkChanged = data?.deskUrl !== response.deskUrl;
        data = response;
        if (siteView && linkChanged) renderHeading();
        // The settings form keeps what is being edited; everything else follows the server.
        if (view.tab === 'settings') { if (!dirty && !root.contains(document.activeElement)) { draft = null; renderSettings(); } }
        else renderDeliver();
    } catch (error) {
        if (error.status === 403 || error.status === 404) {
            data = null;
            if (siteView) heading?.replaceChildren();
        }
        notify(status, `刷新失败：${error.message}`, true);
        if (!data) root.replaceChildren(status);
    } finally { refreshing = false; }
}

if (manager) addEventListener('hashchange', () => {
    const next = location.hash === '#settings' ? 'settings' : 'deliver';
    if (next === view.tab) return;
    if (dirty && !confirm('离开前放弃未保存的气球设置？')) {
        history.replaceState(history.state, '', '#' + view.tab);
        return;
    }
    dirty = false;
    draft = null;
    view.tab = next;
    remember();
    renderHeading();
    if (data) render();
});
addEventListener('beforeunload', (event) => { if (dirty) event.preventDefault(); });
renderHeading();
refresh(true);
setInterval(() => { if (!document.hidden) refresh(); }, 3000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
