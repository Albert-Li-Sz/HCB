import { venueClock } from './venue-time.js';
import { detailTable } from './hydro-workspace-table.js';
import { hostInterval, hostRenderer, bytes } from './hcb-center-host.js';

const root = document.getElementById('hcb-center');
const $ = key => document.getElementById('hc-' + key);
const clock = venueClock(root.dataset.zone || undefined);
const date = venueClock(root.dataset.zone || undefined, { month: 'numeric', day: 'numeric', second: '2-digit' });
const renderHost = document.getElementById('host') ? hostRenderer(clock) : null;
const states = { blocked: '受阻', attention: '需关注', unknown: '待核实', ok: '正常', off: '不适用' };
const topics = { admission: '报名与入场', seat: '机位分配', device: '设备连接', login: '登录', print: '打印', capture: '监考与录像', submission: '交题回执' };
const modes = { web: '网页', agent: '机房 Agent', cc: 'CC', pending: '待确定' };
const actions = {
    admission: '核对报名', seat: '安排机位', device: '查看机房', login: '核对登录', print: '检查打印',
    capture: '检查监考', submission: '核对回执', monitor: '查看评测队列', relay: '查看中转', cc: '参赛设置',
};
const order = ['blocked', 'unknown', 'attention', 'ok', 'off'];
const problem = check => ['attention', 'blocked', 'unknown'].includes(check.state);
const byState = (a, b) => order.indexOf(a.state) - order.indexOf(b.state);
const pageSize = 20;
let snapshot, page = 0, teams = [];
let reading = false, writing = false, change = null;
let nextFull = 0, nextHost = 0, timer;

function el(tag, className, ...children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.append(...children.filter(item => item != null));
    return node;
}
const line = (...children) => el('div', 'hc-line', ...children);
const note = text => el('div', 'hc-note', text);
function status(key, label = states[key]) {
    const node = el('span', 'hc-status', label);
    node.dataset.state = key;
    return node;
}

function action(key) {
    const path = snapshot.links?.[key];
    if (!path) return null;
    const url = new URL(path, location.href);
    if (url.origin !== location.origin) return null;
    const link = el('a', 'compact rounded button', actions[key]);
    link.href = url.href;
    link.dataset.noInstant = '';
    return link;
}

function setupFilters() {
    const fields = ['search', 'site', 'state', 'topic'];
    for (const [key, choices] of [['state', states], ['topic', topics]]) {
        for (const [id, name] of Object.entries(choices)) if (id !== 'off') $(key).add(new Option(name, id));
    }
    function filter() { page = 0; renderRows(); }
    for (const key of fields) $(key).addEventListener(key === 'search' ? 'input' : 'change', filter);
    function clear(state = '') {
        for (const key of fields) $(key).value = '';
        $('state').value = state;
        filter();
    }
    $('clear').onclick = () => clear();
    for (const button of $('summary').querySelectorAll('button')) {
        button.onclick = () => {
            clear(button.dataset.state === 'total' ? '' : button.dataset.state);
            root.querySelector('a[href="#teams"]').click();
            $('search').focus({ preventScroll: true });
        };
    }
    function turn(delta) {
        page += delta;
        renderRows();
        $('rows').querySelector('button')?.focus({ preventScroll: true });
        document.getElementById('teams').scrollIntoView({ block: 'start' });
    }
    $('prev').onclick = () => turn(-1);
    $('next').onclick = () => turn(1);
}

const siteKey = team => team.siteId ? 'site:' + team.siteId : 'none';
function prepareRows() {
    const sites = new Map();
    teams = snapshot.teams.map(team => {
        sites.set(siteKey(team), team.siteName || team.siteId || '未指定考点');
        const search = [team.name, team.uid, team.school, team.siteName, team.section, team.seat, team.machineId].join(' ').toLowerCase();
        return { ...team, search, issues: team.checks.filter(problem).sort(byState) };
    });
    const select = $('site');
    const selected = select.value;
    if (selected && !sites.has(selected)) sites.set(selected, select.selectedOptions[0].text);
    const options = [...sites].sort((a, b) => a[1].localeCompare(b[1], 'zh-CN'));
    if (options.length !== select.options.length - 1 || options.some(([id, name], i) =>
        select.options[i + 1].value !== id || select.options[i + 1].text !== name)) {
        select.replaceChildren(new Option('全部考点', ''), ...options.map(([id, name]) => new Option(name, id)));
        select.value = selected;
    }
    renderRows();
}

function renderRows() {
    const site = $('site').value, state = $('state').value, topic = $('topic').value;
    const words = $('search').value.trim().toLowerCase().split(/\s+/);
    const filtered = teams.filter(team => (!site || siteKey(team) === site) && (!state || team.state === state)
        && (!topic || team.issues.some(check => check.topic === topic)) && words.every(word => team.search.includes(word)));
    const pages = Math.ceil(filtered.length / pageSize);
    page = Math.max(0, Math.min(page, pages - 1));
    $('count').textContent = filtered.length + ' / ' + teams.length + ' 队';
    $('pages').hidden = pages < 2;
    $('prev').disabled = page === 0;
    $('next').disabled = page + 1 >= pages;
    $('page').textContent = '第 ' + (page + 1) + ' / ' + pages + ' 页';
    const rows = filtered.slice(page * pageSize, (page + 1) * pageSize).map(team => {
        const name = el('button', 'hc-team', team.name || 'UID ' + team.uid);
        name.type = 'button';
        name.id = 'hc-team-' + team.uid;
        name.setAttribute('aria-haspopup', 'dialog');
        name.onclick = () => openTeam(team);
        const place = [team.siteName || team.siteId, team.section].filter(Boolean).join(' · ');
        const seat = [modes[team.mode], team.seat || team.machineId].filter(Boolean).join(' · ');
        const issues = team.issues.map(item => topics[item.topic]).join('、\u200b');
        return el('tr', '', el('td', '', name, note([team.school, 'UID ' + team.uid].filter(Boolean).join(' · '))),
            el('td', '', place || '未指定考点', note(seat)), el('td', '', status(team.state)), el('td', '', issues || '—'));
    });
    if (!rows.length) {
        const cell = el('td', 'hc-empty', teams.length ? '没有匹配的队伍，请调整筛选条件。' : '本场暂无报名队伍。');
        cell.colSpan = 4;
        rows.push(el('tr', '', cell));
    }
    $('rows').replaceChildren(...rows);
}

function openDialog(title, content, request = null) {
    change = request;
    $('heading').textContent = title;
    $('close').textContent = request ? '取消' : '关闭';
    $('confirm').hidden = !request;
    $('failure').textContent = '';
    $('detail').replaceChildren(...content);
    $('apply').disabled = reading;
    $('dialog').showModal();
    $('dialog').scrollTop = 0;
    clearTimeout(timer);
}

function openTeam(team) {
    const roster = [team.school, 'UID ' + team.uid, team.siteName || team.siteId, team.section, modes[team.mode], team.seat]
        .filter(Boolean).join(' · ');
    const lines = [line(status(team.state), el('strong', '', roster))];
    if (team.machineId || team.lastSeen || team.mode === 'cc') {
        lines.push(note([team.machineId && '设备 ' + team.machineId, '最后联系 ' + date(team.lastSeen),
            team.mode === 'cc' && 'CC 已收件 ' + (team.received ?? '—') + ' 份 · 待查收 ' + (team.pending ?? '—') + ' 份']
            .filter(Boolean).join(' · ')));
    }
    const checks = [...team.checks].sort(byState).map(check => [topics[check.topic],
        line(status(check.state), el('span', 'hc-explain', check.detail || '—'), problem(check) ? action(check.topic) : null)]);
    lines.push(checks.length ? detailTable(checks, '队伍核对明细') : note('暂无检查项。'),
        note('核对时间 ' + date(snapshot.checkedAt)));
    openDialog(team.name || 'UID ' + team.uid, lines);
}

function renderServices() {
    const s = snapshot.services;
    const online = data => data ? data.online + ' / ' + data.total + ' 台在线' : '暂无数据';
    const row = (name, detail, key) => [name, line(el('span', 'hc-explain', detail), action(key))];
    const capture = { disabled: '未启用', paused: '已暂停', unknown: '配置待核实' }[s.captureState];
    const rows = [
        row('评测机', online(s.judges), 'monitor'),
        row('打印机', !s.printEnabled ? '未启用' : s.printers == null ? '待核实' : s.printers + ' 台可用', 'print'),
        row('监考采集', capture || online(s.capture), 'capture'),
        row('录像完整性', capture || (s.recording ? '缺失 ' + s.recording.missing + ' · 断点 ' + s.recording.gaps
            : s.recordingRequired ? '尚无核对结果' : '本场未要求录像'), 'capture'),
        ...(s.relayRequired || s.freeBytes != null ? [row('录像剩余空间', bytes(s.freeBytes), 'capture')] : []),
    ];
    for (const relay of s.relays) {
        const detail = [relay.active ? '当前使用' : '', relay.online ? '在线' : '离线',
            relay.recordable ? '可录像' : '不可录像', relay.reason].filter(Boolean).join(' · ');
        rows.push(row(relay.role === 'primary' ? '主中转' : '备用中转', detail, 'relay'));
    }
    if (!s.relays.length) rows.push(row('视频中转', capture || (s.relayRequired ? '暂无中转数据' : '本场未要求中转'), 'relay'));
    if (s.relayWarning) rows.push(['中转提醒', el('span', 'hc-error', s.relayWarning)]);
    $('services').replaceChildren(detailTable(rows, '比赛服务运行情况'));
    if (!snapshot.systemAdmin && snapshot.hostReason) $('services').append(el('div', 'section__footer hc-note', snapshot.hostReason));
}

const channelName = { stable: '正式版', preview: '预览版' };
const channelStates = {
    ready: ['ok', '已核验'], pending: ['unknown', '待核验'], frozen: ['ok', '已冻结'],
    invalid: ['blocked', '记录异常'], missing: ['attention', '无记录'], ended: ['off', '已结束'],
};
function renderCC() {
    const cc = snapshot.cc;
    const summary = $('cc-note');
    $('channels').replaceChildren();
    if (!cc?.enabled) {
        summary.replaceChildren(line(cc ? '本场未启用 CC。' : '暂时无法读取 CC 版本。', action('cc')));
        return;
    }
    summary.replaceChildren(line('开赛时间 ' + date(cc.beginAt), action('cc')),
        note('赛前 24 小时内可按通道在线核验并冻结。提前冻结需使用支持赛前冻结的 CC，赛前给备用机保留同版安装包。'));
    const rows = cc.channels.map(channel => {
        const name = channelName[channel.channel];
        const details = el('div', 'hc-channel', line(status(...channelStates[channel.state]),
            channel.version && el('strong', '', channel.version)), el('div', '', channel.message));
        if (channel.checkedAt) details.append(note('核验于 ' + date(channel.checkedAt)));
        if (channel.frozenAt) details.append(note('冻结于 ' + date(channel.frozenAt) + (channel.by ? ' · UID ' + channel.by : '')));
        if (channel.canRelease && !Number.isSafeInteger(channel.frozenAt)) {
            details.append(note('无法核对冻结时间，请先检查版本记录。'));
        } else if (channel.canFreeze || channel.canRelease) {
            const release = channel.canRelease;
            const button = el('button', 'compact rounded button' + (release ? '' : ' primary'), release ? '撤销冻结' : '提前冻结');
            button.id = 'hc-change-' + channel.channel;
            button.type = 'button';
            button.setAttribute('aria-haspopup', 'dialog');
            button.onclick = () => {
                const input = { action: release ? 'release' : 'freeze', channel: channel.channel, beginAt: cc.beginAt };
                if (release) input.frozenAt = channel.frozenAt;
                $('apply').textContent = release ? '确认撤销冻结' : '确认核验并冻结';
                openDialog((release ? '撤销冻结' : '提前冻结') + ' · CC ' + name, [
                    el('strong', '', snapshot.contest.title), note('开赛时间 ' + date(cc.beginAt)),
                    el('p', '', release
                        ? '将撤销本场' + name + (channel.version ? ' ' + channel.version : '') + '的冻结记录。后续入场可能需要重新联网核验版本。'
                        : '服务器将联网核验' + name + '的最新签名清单，并把核验通过的版本用于本场比赛。请为备用机保留同版安装包。'),
                    note(release ? '原冻结时间 ' + date(channel.frozenAt) : '开赛前可撤销。更改开赛时间后需重新核验。'),
                ], input);
            };
            details.append(button);
        }
        return [name, details];
    });
    $('channels').append(detailTable(rows, 'CC 通道版本'));
}

function render(data) {
    const focused = document.activeElement;
    snapshot = data;
    $('title').textContent = data.contest.title;
    $('phase').textContent = data.checkedAt < data.contest.beginAt ? '未开始 · ' + date(data.contest.beginAt) + ' 开赛'
        : data.checkedAt < data.contest.endAt ? '进行中 · ' + date(data.contest.endAt) + ' 结束' : '已结束';
    $('updated').textContent = '更新于 ' + clock(data.checkedAt) + ' · 每 20 秒';
    $('summary').hidden = false;
    for (const button of $('summary').querySelectorAll('button')) {
        button.querySelector('strong').textContent = data.summary[button.dataset.state];
    }
    $('warnings').hidden = !data.warnings.length;
    $('warnings').querySelector('summary').textContent = data.warnings.length + ' 条运行提醒';
    $('warnings').querySelector('ul').replaceChildren(...data.warnings.map(item => el('li', '', item)));
    prepareRows();
    renderServices();
    $('result').hidden = true;
    renderCC();
    if (focused?.id && !focused.isConnected) document.getElementById(focused.id)?.focus({ preventScroll: true });
}

async function request(hostOnly, input) {
    const url = new URL(root.dataset.url, location.href);
    if (hostOnly) url.searchParams.set('view', 'host');
    const response = await fetch(url, {
        method: input ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
        headers: { Accept: 'application/json', ...(input && { 'Content-Type': 'application/json' }) },
        body: input && JSON.stringify(input), signal: AbortSignal.timeout(15000),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.error || data.url) {
        const message = typeof data?.error === 'string' ? data.error : data?.error?.message;
        throw Object.assign(new Error(message || '请求失败，请检查登录状态与权限。'), { status: response.status });
    }
    return data;
}

// There is one read in flight at most. A full response already includes the
// host sample. Never issue a simultaneous host request on the same tick.
function watchingHost() {
    // Mobile uses native hash navigation. The URL can change one task before
    // hydro-section-nav hides the old panel and reschedules its timer.
    return renderHost && snapshot?.systemAdmin && location.hash === '#host' && !document.getElementById('host').hidden;
}
function schedule() {
    clearTimeout(timer);
    if (reading || writing || document.hidden || $('dialog').open) return;
    const due = watchingHost() ? Math.min(nextFull, nextHost) : nextFull;
    timer = setTimeout(() => refresh(due < nextFull), Math.max(0, due - Date.now()));
}
async function refresh(hostOnly = false) {
    if (reading || writing || document.hidden || $('dialog').open) return;
    if (hostOnly && !watchingHost()) { schedule(); return; }
    clearTimeout(timer);
    reading = true;
    $('refresh').disabled = true;
    if (!hostOnly) $('updated').textContent = '正在刷新…';
    try {
        const data = await request(hostOnly);
        if (!hostOnly) {
            if (!Array.isArray(data.teams)) throw new Error('未能读取队伍状态，请刷新重试。');
            render(data);
            $('error').textContent = '';
        }
        renderHost?.(data);
    } catch (error) {
        const denied = [401, 403].includes(error.status);
        const message = error.name === 'TimeoutError' ? '读取超时，请稍后重试。' : error.message;
        if (hostOnly) {
            if (denied) {
                snapshot.systemAdmin = false;
                renderHost({ hostReason: message });
            } else $('host-error').textContent = '采样失败，' + message;
        } else {
            if (denied) {
                snapshot = null;
                teams = [];
                $('summary').hidden = $('warnings').hidden = true;
                for (const key of ['rows', 'channels', 'services', 'cc-note', 'result']) $(key).replaceChildren();
                $('site').replaceChildren(new Option('全部考点', ''));
                $('pages').hidden = true;
                $('count').textContent = '';
                renderHost?.({ hostReason: message });
                if ($('dialog').open) $('dialog').close();
            }
            $('error').textContent = message;
            $('updated').textContent = snapshot ? '刷新失败 · 上次更新 ' + clock(snapshot.checkedAt) : '比赛数据不可用';
        }
    } finally {
        reading = $('refresh').disabled = $('apply').disabled = false;
        if (!hostOnly) nextFull = Date.now() + 20000;
        nextHost = Date.now() + hostInterval;
        schedule();
    }
}

$('close').onclick = () => $('dialog').close();
$('dialog').oncancel = event => { if (writing) event.preventDefault(); };
$('dialog').onclose = () => { change = null; schedule(); };
$('apply').onclick = async () => {
    if (!change || writing || reading) return;
    writing = $('apply').disabled = $('close').disabled = true;
    $('failure').textContent = '';
    const { channel, action } = change;
    $('apply').textContent = action === 'release' ? '正在撤销…' : '正在核验…';
    try {
        const data = await request(false, change);
        if (!data.cc?.channels) throw new Error('未能核对操作结果。');
        snapshot.cc = data.cc;
        const current = data.cc.channels.find(item => item.channel === channel);
        renderCC();
        $('result').hidden = false;
        $('result').textContent = 'CC ' + channelName[channel] + ' · ' + (action === 'release' && !current?.canRelease
            ? '已撤销本场冻结。' : current?.message || '版本记录已更新。');
        $('dialog').close();
        $('result').focus({ preventScroll: true });
    } catch (error) {
        $('failure').textContent = (error.name === 'TimeoutError' ? '操作超时。' : error.message) + ' 关闭后将重新核对。';
        $('apply').textContent = '请重新核对';
        $('close').textContent = '关闭';
        nextFull = 0;
    } finally {
        writing = $('close').disabled = false;
    }
};

setupFilters();
$('refresh').onclick = () => refresh();
root.addEventListener('xcpcio:sectionchange', schedule);
document.addEventListener('visibilitychange', () => {
    if (!document.hidden) nextFull = 0;
    schedule();
});
window.addEventListener('pagehide', () => clearTimeout(timer));
window.addEventListener('pageshow', event => {
    if (event.persisted) { nextFull = 0; schedule(); }
});
schedule();
