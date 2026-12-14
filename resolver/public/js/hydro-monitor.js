// Judge monitoring page: polls the plugin's monitor data and redraws (text only, no HTML).
const runtime = JSON.parse(document.getElementById('monitor-runtime').textContent);
const $ = (id) => document.getElementById(id);
const recordBase = runtime.contestUrl.replace(/\/contest\/[^/]+$/, '/record/');

function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'style') node.style.cssText = value;
        else node.setAttribute(key, value);
    }
    node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
    return node;
}

const duration = (seconds) => {
    if (seconds == null) return '—';
    if (seconds < 60) return `${seconds < 10 && seconds % 1 ? seconds.toFixed(1) : Math.round(seconds)} 秒`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} 分 ${Math.floor(seconds % 60)} 秒`;
    const hours = Math.floor(minutes / 60);
    return hours < 48 ? `${hours} 小时 ${minutes % 60} 分` : `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
};
const ago = (seconds) => {
    if (seconds == null) return '—';
    if (seconds < 5) return '刚刚';
    if (seconds < 60) return `${Math.floor(seconds)} 秒前`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
    return seconds < 172800 ? `${Math.floor(seconds / 3600)} 小时前` : `${Math.floor(seconds / 86400)} 天前`;
};
const bytes = (value) => {
    if (value == null) return '—';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let index = 0;
    while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
    return `${value >= 100 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
};
const percent = (value) => (value == null ? '—' : `${Math.round(value)}%`);
const toneClass = { ok: 'record-status--text pass', busy: 'record-status--text progress', bad: 'record-status--text fail',
    error: 'record-status--text fail', warning: 'record-status--text progress', muted: 'supplementary' };

function summaryItem(label, value, note = '', tone = '') {
    return el('tr', {}, el('th', { scope: 'row', text: label }), el('td', { class: toneClass[tone], text: value }), el('td', { class: 'supplementary', text: note || '—' }));
}

function recordLink(id) {
    return el('span', {}, id.slice(-6) + ' ', el('a', { class: 'button', href: `${recordBase}${id}`, target: '_blank', rel: 'noopener', text: '查看', 'aria-label': '查看提交 ' + id }));
}

function rows(tbody, items, empty, columns, build) {
    tbody.replaceChildren(...(items.length ? items.map(build) : [el('tr', {}, el('td', { colspan: String(columns), class: 'resolver-muted', text: empty }))]));
}

function metricsTable(metrics) {
    return el('div', { class: 'section__table-container' }, el('table', { class: 'data-table' },
        el('thead', {}, el('tr', {}, ...metrics.map(([label]) => el('th', { scope: 'col', text: label })))),
        el('tbody', {}, el('tr', {}, ...metrics.map(([, value, tone]) => el('td', { class: toneClass[tone], text: value }))))));
}

const stateText = (machine) => {
    if (machine.reportOnly) return ['未连接', 'bad'];
    if (!machine.online) return [`已断开 · ${ago(machine.disconnectedSeconds)}`, 'bad'];
    if (machine.state === 'busy') return [machine.concurrency ? `评测中 ${machine.activeCount}/${machine.concurrency}` : `评测中 ${machine.activeCount}`, 'busy'];
    return ['空闲', 'ok'];
};

const openHistory = new Set();
function machineItem(machine) {
    const [state, tone] = stateText(machine);
    const m = machine.metrics;
    const source = !m ? '没有机器数据（评测机尚未上报）' : m.live ? '机器数据：实时采样' : `机器数据：${ago(m.reportedSecondsAgo)}上报`;
    const facts = [
        machine.kind === 'builtin' ? '内置评测（随 Hydro 运行）' : '独立评测机',
        machine.account && machine.ip ? `${machine.account} @ ${machine.ip}` : machine.account || machine.ip,
        machine.connectedSeconds != null ? `已连接 ${duration(machine.connectedSeconds)}` : null,
    ].filter(Boolean).join(' · ');
    const spec = m ? [m.model, m.cores ? `${m.cores} 核` : null, m.memoryTotal ? `内存 ${bytes(m.memoryTotal)}` : null, m.os,
        m.compilers != null ? `${m.compilers} 种语言环境` : null].filter(Boolean).join(' · ') : '';
    const history = el('details', { open: openHistory.has(machine.key) || undefined },
        el('summary', { text: '最近 30 分钟每分钟评测数' }),
        ...[0, 10, 20].map(start => metricsTable(machine.perMinute.slice(start, start + 10).map((count, index) => {
            const minutesAgo = 29 - start - index;
            return [minutesAgo ? minutesAgo + ' 分钟前' : '当前', count];
        }))));
    history.addEventListener('toggle', () => {
        if (!history.isConnected) return;
        if (history.open) openHistory.add(machine.key); else openHistory.delete(machine.key);
    });
    return el('li', { class: 'section__list__item' },
        el('h3', { class: 'section__title' }, machine.name + ' ', el('span', { class: toneClass[tone], text: state })),
        el('p', { class: 'supplementary', text: facts }),
        metricsTable([
            ['并发', machine.concurrency ? machine.activeCount + '/' + machine.concurrency : machine.activeCount],
            ['CPU', percent(m?.cpu)], ['内存', percent(m?.memoryRate)],
            ['CPU 温度', m?.temperature == null ? '—' : Math.round(m.temperature) + '℃', m?.temperature >= 90 ? 'error' : ''],
            ['累计评测', machine.totalJudged], ['最近完成', ago(machine.lastFinishedSeconds)],
        ]),
        metricsTable([
            ['近 1 分钟', machine.judged1], ['近 5 分钟', machine.judged5], ['近 15 分钟', machine.judged15],
            ['平均用时', duration(machine.averageSeconds)], ['最长用时', duration(machine.maxSeconds)],
            ['通过率', percent(machine.judged15 ? machine.accepted15 / machine.judged15 * 100 : null)],
            ['系统错误', machine.systemErrors15, machine.systemErrors15 ? 'error' : ''],
        ]),
        el('p', { class: 'supplementary', text: [source, spec, machine.langs?.length ? '只评测 ' + machine.langs.join('、') : ''].filter(Boolean).join(' · ') }),
        history);
}

function subjectCells(item) {
    return item.inContest
        ? [el('td', {}, recordLink(item.rid)), el('td', { text: item.team }), el('td', { text: item.problem })]
        : [el('td', { class: 'resolver-muted', text: '—' }), el('td', { class: 'resolver-muted', text: '其他评测' }), el('td', { class: 'resolver-muted', text: '—' })];
}

function render(data) {
    const s = data.summary;
    $('alerts').replaceChildren(...data.alerts.map((alert) => el('li', { class: toneClass[alert.level], text: alert.text })));
    $('cards').replaceChildren(
        summaryItem('在线评测机', `${s.judgesOnline}/${s.judgesTotal}`, '', s.judgesOnline ? '' : 'error'),
        summaryItem('正在评测 / 并发', s.capacity ? `${s.activeTasks}/${s.capacity}` : String(s.activeTasks)),
        summaryItem('评测速度', `${s.judgedPerMinute} 条/分`, `15 分钟 ${s.judged15} 条`),
        summaryItem('平均评测用时', duration(s.averageJudgeSeconds)),
        summaryItem('全站排队', s.queueLength, '', s.queueLength > 20 ? 'warning' : ''),
        summaryItem('本场待评测', s.pending, s.pending ? `最久 ${duration(s.oldestPendingSeconds)}` : '', s.oldestPendingSeconds > 180 ? 'error' : s.pending ? 'warning' : ''),
        summaryItem('提交到出结果', duration(s.averageLatencySeconds), `P95 ${duration(s.p95LatencySeconds)}`),
        summaryItem('本场系统错误', s.systemErrors, '', s.systemErrors ? 'error' : ''),
    );
    const machines = $('machines');
    machines.replaceChildren(...(data.machines.length ? data.machines.map(machineItem) : [el('li', { class: 'section__list__item supplementary', text: '没有评测机连接到 Hydro，也没有评测机上报' })]));
    rows($('live'), data.live, '没有正在评测的任务', 8, (item) => el('tr', {},
        el('td', { text: item.judge }), ...subjectCells(item), el('td', { text: item.lang }), el('td', { text: item.status }),
        el('td', {}, item.progress == null ? String(item.casesDone) : item.casesDone + ' 个测试点（' + percent(item.progress) + '）'),
        el('td', { class: item.elapsedSeconds > 60 ? toneClass.error : '', text: duration(item.elapsedSeconds) })));
    rows($('finished'), data.finished, '还没有评测结果（插件启动后开始记录）', 10, (item) => el('tr', {},
        el('td', { text: ago(item.agoSeconds) }), el('td', { text: item.judge }), ...subjectCells(item), el('td', { text: item.lang }),
        el('td', { class: toneClass[item.tone], text: item.status }), el('td', { text: duration(item.durationSeconds) }),
        el('td', { text: item.timeMs != null ? `${item.timeMs} ms` : '—' }), el('td', { text: item.memoryKb != null ? bytes(item.memoryKb * 1024) : '—' })));
    rows($('pending'), data.pending, '没有待评测的提交', 6, (item) => el('tr', {},
        el('td', {}, recordLink(item.id)), el('td', { text: item.team }), el('td', { text: item.problem }),
        el('td', { text: item.lang }), el('td', { text: item.status }),
        el('td', { class: item.ageSeconds > 180 ? toneClass.error : '', text: duration(item.ageSeconds) })));
    rows($('system-errors'), data.systemErrors, '没有系统错误', 4, (item) => el('tr', {},
        el('td', {}, recordLink(item.id)), el('td', { text: item.team }), el('td', { text: item.problem }), el('td', { text: item.lang })));
    $('updated').textContent = `每 ${runtime.refreshMs / 1000} 秒刷新 · 更新于 ${new Date(data.now).toLocaleTimeString('zh-CN', { hour12: false })}`;
}

async function poll() {
    try {
        const response = await fetch(runtime.dataUrl, { cache: 'no-store', headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        render(await response.json());
    } catch (error) {
        $('updated').textContent = `更新失败（${error.message || error}），稍后重试`;
    } finally {
        setTimeout(poll, runtime.refreshMs);
    }
}

$('contest-title').textContent = runtime.title;
$('back-link').href = runtime.contestUrl;
poll();
