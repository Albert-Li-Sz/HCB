// Contest overview screen: polls the overview data, keeps the clock on the server's time.
import { venueClock } from './venue-time.js';
import { inkOn } from './ink.js';
import { openManagementPanel } from './management-panel.js';

const runtime = JSON.parse(document.getElementById('overview-runtime').textContent);
const $ = (id) => document.getElementById(id);
let data = null;
let offset = 0; // server clock minus local clock
const pad = (value) => String(value).padStart(2, '0');
const clock = (ms) => {
    const total = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(total / 3600)}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
};
const minutes = (minute) => `${Math.floor(minute / 60)}:${pad(minute % 60)}`;
const thousands = (value) => Number(value).toLocaleString('zh-CN');
const timeOfDay = venueClock(runtime.timeZone, {});
const timeWithSeconds = venueClock(runtime.timeZone);
const windowTime = venueClock(runtime.timeZone, { year: 'numeric', month: '2-digit', day: '2-digit', second: '2-digit' });
const statusText = { before: '未开始', running: '进行中', frozen: '已封榜', ended: '已结束' };
function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'style') node.style.cssText = value;
        else node.setAttribute(key, value);
    }
    node.append(...children.filter((child) => child !== null && child !== undefined));
    return node;
}
const cell = (text, cls = '', title) => el('td', { class: cls, text, title });

function fill(id, headers, rows, empty) {
    const heading = el('thead', {}, el('tr', {}, ...headers.map((text, i) => el('th', {
        text, scope: 'col', class: rows[0]?.children[i]?.classList.contains('ov-num') ? 'ov-num' : '',
    }))));
    const body = el('tbody', {}, ...(rows.length ? rows : [el('tr', {}, el('td', { colspan: headers.length, class: 'supplementary', text: empty }))]));
    $(id).replaceChildren(heading, body);
}

function balloon(label, color) {
    const node = el('span', { class: 'ov-balloon', text: label });
    if (/^#[0-9a-f]{6}$/i.test(color || '')) {
        node.style.backgroundColor = color;
        node.style.color = inkOn(color, '#000000', '#ffffff');
    }
    return node;
}

function kpi(id, label, value, { format = thousands, unit = '', note = '' } = {}) {
    let item = $(`kpi-${id}`);
    if (!item) {
        item = el('tr', { id: `kpi-${id}` }, el('th', { scope: 'row', text: label }), el('td'));
        const group = ['teams', 'schools', 'problems', 'solved'].includes(id) ? 'teams' : 'runs';
        $('kpis-' + group).append(item);
    }
    item.firstChild.textContent = label;
    item.lastChild.replaceChildren(el('strong', { text: format(value) + (unit ? ' ' + unit : '') }),
        ...(note ? [el('span', { class: 'supplementary', text: note })] : []));
}

function rankPanel(teams) {
    fill('rank', ['名次', '队伍', '学校', '过题', '罚时'], teams.map(team => el('tr', {},
        cell(team.rank, 'ov-num'), cell(team.name), cell(team.school || '—'), cell(team.solved, 'ov-num'), cell(thousands(team.penaltyMinutes), 'ov-num')
    )), '暂无正式队伍');
}

function attendancePanel(sites) {
    $('site-attendance').hidden = !sites;
    if (!sites) return;
    $('site-summary').textContent = sites.count + ' 个考点 · 现场 ' + sites.onsite + ' 队 · 线上 ' + sites.online
        + ' 队 · 已入场 ' + sites.entered + ' 队' + (sites.pending ? ' · 待分区 ' + sites.pending + ' 队' : '');
    const rows = sites.breakdown.map(site => el('tr', {}, cell(site.name), cell(site.onsite, 'ov-num'), cell(site.online, 'ov-num'),
        cell(site.entered, 'ov-num'), cell(site.pending, 'ov-num')));
    if (sites.noSite) rows.push(el('tr', {}, cell('未分配考点'), cell('—', 'ov-num'), cell('—', 'ov-num'),
        cell('—', 'ov-num'), cell(sites.noSite, 'ov-num')));
    fill('site-rows', ['考点', '现场', '线上', '已入场', '待分区'], rows, '暂无考点');
}

function pointsPanel(data) {
    kpi('schools', '计分规则', data.rule === 'strictioi' ? '严格 IOI' : 'IOI', { format: String });
    kpi('problems', '比赛题目', data.problems, { unit: '题' });
    kpi('accepted', '通过', data.accepted, { format: value => value == null ? '未公开' : thousands(value) });
    fill('rank', ['名次', '队伍 / 选手', '总分'], data.topTeams.map(row => el('tr', {},
        cell(row.rank, 'ov-num'), cell(row.name), cell(row.score, 'ov-num'))), data.scoreVisible ? '暂无正式队伍' : '当前账号暂不可查看得分榜');
    fill('problems', ['题目', '尝试队伍', '提交数', '得分队伍'],
        data.problemStats.map(row => el('tr', {}, cell(row.label), cell(row.attempted, 'ov-num'), cell(row.submissions, 'ov-num'),
            cell(row.scored ?? '未公开', 'ov-num'))), '暂无题目');
}

function problemPanel(problems) {
    const rows = problems.map(problem => {
        const rate = problem.submissions ? problem.accepted / problem.submissions * 100 : 0;
        const first = problem.firstSolve;
        return el('tr', {}, el('td', {}, balloon(problem.label, problem.color)),
            cell(`${problem.solvedTeams} / ${problem.attemptedTeams}`, 'ov-num'), cell(`${rate.toFixed(0)}%`, 'ov-num'),
            first ? cell(`${minutes(first.minute)} ${first.team}`, '', first.school) : cell('尚无人通过', 'supplementary'));
    });
    fill('problems', ['题目', '通过 / 尝试队伍', '通过率', '首解'], rows, '暂无题目');
}

function schoolPanel(schools, total) {
    $('school-hint').textContent = total > schools.length ? `共 ${total} 所 · 按最好名次` : '按最好名次';
    fill('schools', ['学校', '队伍', '过题队', '总题数', '最好名次'], schools.map(school => el('tr', {},
        cell(school.name), cell(school.teams, 'ov-num'), cell(school.solvedTeams, 'ov-num'),
        cell(school.solved, 'ov-num'), cell(school.bestRank ?? '—', 'ov-num')
    )), '暂无学校信息');
}

function recentPanel(accepts) {
    fill('recent', ['时间', '题目', '队伍', '备注'], accepts.map(item => el('tr', {},
        cell(minutes(item.minute), 'ov-num'), el('td', {}, balloon(item.problem, item.color)),
        cell([item.team, item.school].filter(Boolean).join(' · ')),
        cell([item.firstSolve && '首解', item.unofficial && '打星'].filter(Boolean).join('、'))
    )), '暂无通过');
}

function histogramPanel(histogram) {
    const max = Math.max(1, ...histogram.map((item) => item.teams));
    $('histogram').replaceChildren(...histogram.map((item) => el('div', { class: 'ov-hist__col', title: `${item.solved} 题：${item.teams} 队` },
        el('span', { class: 'ov-hist__count', text: item.teams }),
        el('span', { class: `ov-hist__bar${item.teams ? '' : ' ov-hist__bar--zero'}`, style: `height:${(item.teams / max) * 72}%` }),
        el('span', { class: 'ov-hist__label', text: item.solved }))));
}

function verdictPanel(verdicts, total) {
    const rows = verdicts.filter((item) => item.count || item.key === 'ok' || item.key === 'wa');
    fill('verdicts', ['结果', '提交数', '占比'], rows.map(item => el('tr', {},
        cell(item.label), cell(thousands(item.count), 'ov-num'), cell(total ? (item.count / total * 100).toFixed(1) + '%' : '—', 'ov-num')
    )), '暂无提交');
}

const bytes = (value) => {
    if (value == null) return '—';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let index = 0;
    while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
    return `${value >= 100 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
};
const loadClass = rate => rate >= 90 ? 'record-status--text fail' : rate >= 70 ? 'record-status--text progress' : '';
const percent = (rate) => (rate == null ? '—' : `${Math.round(rate)}%`);
const ago = (seconds) => (seconds < 60 ? '实时' : seconds < 3600 ? `${Math.floor(seconds / 60)} 分前` : `${Math.floor(seconds / 3600)} 时前`);
const duration = (seconds) => (seconds >= 86400 ? `${Math.floor(seconds / 86400)} 天` : `${Math.floor(seconds / 3600)} 小时`);

/** This server sampled live; judge machines as of their last report to Hydro. */
function systemPanel(system) {
    if (!system) return;
    const { host, judges, queue } = system;
    $('cpu').textContent = percent(host.cpu);
    $('cpu').className = loadClass(host.cpu);
    $('cpu-note').textContent = host.load ? `负载 ${host.load[0]} / ${host.cores} 核` : `${host.cores} 核`;
    $('mem').textContent = percent(host.memoryRate);
    $('mem').className = loadClass(host.memoryRate);
    $('mem-note').textContent = `${bytes(host.memoryUsed)} / ${bytes(host.memoryTotal)}`;
    $('sys-process').textContent = bytes(host.processRss);
    $('sys-queue').textContent = thousands(queue);
    $('sys-uptime').textContent = duration(host.uptimeSeconds);
    fill('judges', ['评测机', 'CPU', '内存', '数据'], judges.map(judge => el('tr', {},
        cell(judge.name), cell(percent(judge.cpu), `ov-num ${loadClass(judge.cpu)}`), cell(percent(judge.memoryRate), `ov-num ${loadClass(judge.memoryRate)}`),
        cell(ago(judge.reportedSecondsAgo), '', judge.kind === 'local' ? '与服务器同机，实时' : '评测机每 20 分钟上报一次')
    )), '没有评测机上报');
}

function chart(trend, totalMinutes) {
    const svg = $('chart');
    // Drawn at the element's own pixel size, so lines and labels stay crisp at any resolution.
    const width = Math.max(240, svg.clientWidth || 1200);
    const height = Math.max(100, svg.clientHeight || 220);
    const font = Math.round(Math.min(20, Math.max(11, height / 12)));
    const padding = { left: font * 3.4, right: font * 1.2, top: font, bottom: font * 1.9 };
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const NS = 'http://www.w3.org/2000/svg';
    const make = (tag, attrs, text) => {
        const node = document.createElementNS(NS, tag);
        for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
        if (text != null) node.textContent = text;
        return node;
    };
    const max = Math.max(1, ...trend.map((point) => point.submissions));
    const x = (minute) => padding.left + (minute / Math.max(1, totalMinutes)) * (width - padding.left - padding.right);
    const y = (value) => height - padding.bottom - (value / max) * (height - padding.top - padding.bottom);
    const area = (key, cls) => {
        if (!trend.length) return null;
        const points = [[x(0), y(0)], ...trend.map((point) => [x(point.minute), y(point[key])])];
        const line = points.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(' L');
        return make('path', { d: `M${line}`, class: cls });
    };
    const nodes = [area('submissions', 'ov-area--sub'), data.visibleRecords !== false && area('accepted', 'ov-area--ok')].filter(Boolean);
    nodes.push(make('text', { x: padding.left - 8, y: padding.top + font * 0.8, class: 'ov-axis', 'font-size': font, 'text-anchor': 'end' }, thousands(max)));
    nodes.push(make('text', { x: padding.left - 8, y: height - padding.bottom, class: 'ov-axis', 'font-size': font, 'text-anchor': 'end' }, '0'));
    const marks = width - padding.left - padding.right < 16 * font ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1];
    for (const part of marks) {
        const minute = Math.round(totalMinutes * part);
        nodes.push(make('text', { x: x(minute), y: height - font * 0.4, class: 'ov-axis', 'font-size': font, 'text-anchor': part === 0 ? 'start' : part === 1 ? 'end' : 'middle' },
            minutes(minute)));
    }
    svg.replaceChildren(...nodes);
}

function render() {
    if (!data) return;
    $('title').textContent = data.title;
    document.title = `${data.title} · 赛况总览`;
    const status = $('status');
    status.hidden = false;
    status.dataset.status = data.status;
    status.textContent = statusText[data.status];
    kpi('teams', '参赛队伍', data.teams, { note: data.unofficialTeams ? `正式 ${thousands(data.officialTeams)} · 打星 ${thousands(data.unofficialTeams)}` : '全部为正式队伍' });
    kpi('submissions', '总提交', data.submissions, { note: data.pending ? `评测中 ${thousands(data.pending)}` : '' });
    attendancePanel(data.sites);
    if (data.rule === 'ioi' || data.rule === 'strictioi') {
        pointsPanel(data);
    } else {
        kpi('schools', '参赛学校', data.schools);
        kpi('problems', '已解出题目', data.solvedProblems, { unit: `/ ${data.problems}` });
        kpi('accepted', '通过', data.accepted, { note: data.submissions ? `通过率 ${data.acceptRate.toFixed(1)}%` : '暂无提交' });
        kpi('solved', '已过题队伍', data.solvedTeams, { note: data.teams ? `占参赛队伍 ${data.solvedTeamsRate.toFixed(1)}%` : '暂无队伍' });
        kpi('average', '队均过题', data.averageSolved, { format: (v) => v.toFixed(1), unit: '题' });
        rankPanel(data.topTeams);
        problemPanel(data.problemStats);
        schoolPanel(data.schoolStats, data.schools);
        recentPanel(data.recentAccepts);
        histogramPanel(data.histogram);
    }
    const end = Math.min(data.serverTime, data.endAt);
    const start = Math.max(data.beginAt, end - 600_000);
    kpi('recent', data.status === 'ended' ? '赛末 10 分钟提交' : '近 10 分钟提交', data.recentSubmissions,
        { note: data.recentAccepted == null ? '' : `其中通过 ${thousands(data.recentAccepted)}` });
    $('kpi-recent').title = end < start ? '比赛尚未开始' : `${windowTime(start)} 至 ${windowTime(end)}`;
    const totalMinutes = Math.round((data.endAt - data.beginAt) / 60_000);
    $('accepted-key').hidden = data.visibleRecords === false;
    if (data.visibleRecords === false) fill('verdicts', ['评测结果'], [], '当前账号暂不可查看评测结果');
    else verdictPanel(data.verdicts, data.submissions);
    systemPanel(data.system);
    chart(data.trend, totalMinutes);
    const lockShown = data.lockAt && data.lockAt < data.endAt;
    $('begin-at').textContent = `开始 ${timeOfDay(data.beginAt)}`;
    $('end-at').textContent = `结束 ${timeOfDay(data.endAt)}`;
    $('lock-at').textContent = lockShown ? `封榜 ${timeOfDay(data.lockAt)}` : '';
    if (lockShown) {
        const share = (data.endAt - data.lockAt) / (data.endAt - data.beginAt);
        placeLockMark(1 - share);
    }
    $('updated').textContent = `更新于 ${timeWithSeconds(data.serverTime)}`;
}

/** Puts the freeze time under its point on the bar, kept clear of the start and end times. */
let lastLockAt = null;
function placeLockMark(at) {
    lastLockAt = at;
    const mark = $('lock-at');
    const marks = mark.parentElement;
    const width = marks.clientWidth;
    const half = mark.offsetWidth / 2;
    const min = $('begin-at').offsetWidth + 16 + half;
    const max = width - $('end-at').offsetWidth - 16 - half;
    const fits = width > 0 && min <= max;
    marks.classList.toggle('ov-progress__marks--stacked', !fits);
    const center = fits ? Math.min(max, Math.max(min, at * width)) : Math.min(width - half, Math.max(half, at * width));
    mark.style.left = width > 0 ? `${center}px` : `${at * 100}%`;
}
if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => { if (lastLockAt !== null) placeLockMark(lastLockAt); }).observe($('lock-at').parentElement);
}

function tick() {
    const now = Date.now() + offset;
    $('now').textContent = timeWithSeconds(now);
    if (data) {
        const total = data.endAt - data.beginAt;
        if (now < data.beginAt) {
            $('clock-label').textContent = '距开始';
            $('clock').textContent = clock(data.beginAt - now);
            $('remain-label').textContent = '比赛时长';
            $('remain').textContent = clock(total);
            $('progress').value = 0;
        } else {
            const elapsed = Math.min(total, now - data.beginAt);
            $('clock-label').textContent = '已进行';
            $('clock').textContent = clock(elapsed);
            $('remain-label').textContent = now >= data.endAt ? '比赛已结束' : '剩余';
            $('remain').textContent = clock(data.endAt - Math.min(now, data.endAt));
            $('progress').value = elapsed / Math.max(total, 1) * 100;
        }
        // The status changes with the clock between polls (start, freeze, end).
        const status = now < data.beginAt ? 'before' : now >= data.endAt ? 'ended' : data.lockAt && now >= data.lockAt ? 'frozen' : 'running';
        if ($('status').dataset.status !== status) {
            $('status').dataset.status = status;
            $('status').textContent = statusText[status];
            if (status !== data.status && !polling) {
                clearTimeout(pollTimer);
                poll();
            }
        }
    }
}

let polling = false;
let pollTimer;
const denied = el('p', { role: 'alert', text: '登录已失效或无权查看赛况总览，请检查 Hydro 登录和比赛权限。' });
async function poll() {
    if (document.hidden || polling) return;
    polling = true;
    try {
        const response = await fetch(runtime.dataUrl, { cache: 'no-store', headers: { Accept: 'application/json' } });
        if ([401, 403, 404].includes(response.status) || response.redirected) {
            data = null;
            if (document.fullscreenElement === overview) await document.exitFullscreen().catch(() => {});
            overview.hidden = true;
            overview.before(denied);
            return;
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        data = await response.json();
        denied.remove();
        overview.hidden = false;
        offset = data.serverTime - Date.now();
        tick();
        render();
    } catch (error) {
        $('updated').textContent = `更新失败：${error.message || error}，稍后重试`;
    } finally {
        polling = false;
        if (!document.hidden) pollTimer = setTimeout(poll, runtime.refreshMs);
    }
}

// F and the button toggle fullscreen. Esc exits through the browser.
const overview = $('overview');
const full = $('full');
async function toggleFull() {
    const feedback = $('full-status');
    feedback.textContent = '';
    try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else if (document.fullscreenEnabled) await overview.requestFullscreen({ navigationUI: 'hide' });
        else feedback.textContent = '当前浏览器未启用全屏';
    } catch {
        feedback.textContent = '未能切换全屏，请使用浏览器的全屏菜单';
    }
}
full.addEventListener('click', (event) => { event.stopPropagation(); toggleFull(); });
$('manage-sites')?.addEventListener('click', event => openManagementPanel(event));
overview.addEventListener('click', (event) => {
    if (!document.fullscreenElement && !event.target.closest('a, button, details') && !window.getSelection()?.toString()) toggleFull();
});
window.addEventListener('keydown', (event) => { if (event.key.toLowerCase() === 'f' && !event.ctrlKey && !event.metaKey && !event.altKey) toggleFull(); });
document.addEventListener('fullscreenchange', () => {
    scheduleRender();
    showControls();
    full.textContent = document.fullscreenElement ? '退出全屏' : '全屏';
});
let idleTimer;
function showControls() {
    overview.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => overview.classList.add('idle'), 3000);
}
window.addEventListener('pointermove', showControls, { passive: true });
showControls();

let resizeFrame = 0;
function scheduleRender() {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(render);
}
window.addEventListener('resize', scheduleRender);
document.addEventListener('xcpcio:sectionchange', scheduleRender);
document.addEventListener('visibilitychange', () => {
    clearTimeout(pollTimer);
    if (!document.hidden) poll();
});
setInterval(tick, 250);
tick();
poll();
