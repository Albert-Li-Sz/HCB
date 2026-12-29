import { venueClock } from './venue-time.js';
import { hostInterval, hostRenderer } from './hcb-center-host.js';

const root = document.getElementById('hcb-center');
const $ = key => document.getElementById('hc-' + key);
const clock = venueClock(root.dataset.zone || undefined);
const dates = new Intl.DateTimeFormat('zh-CN', {
    timeZone: root.dataset.zone || undefined, dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23',
});
const renderHost = root.dataset.host && hostRenderer(clock);
const phases = { running: '进行中', upcoming: '即将开始', ended: '已结束' };
const buttons = [...$('phases').querySelectorAll('button')];
const params = new URLSearchParams(location.search);
let phase = buttons.some(b => b.dataset.phase === params.get('phase')) ? params.get('phase') : 'all';
let page = /^[1-9][0-9]{0,4}$/.test(params.get('page')) ? Number(params.get('page')) : 1;
$('search').value = (params.get('q') || '').slice(0, $('search').maxLength);

function text(tag, value, cls = '') {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = value;
    return el;
}

function row(contest) {
    const tr = document.createElement('tr');
    const heading = text('div', '', 'hc-line');
    const status = text('span', phases[contest.phase], 'hc-status');
    status.dataset.phase = contest.phase;
    heading.append(status, text('strong', contest.title));
    tr.insertCell().append(heading, text('div', dates.formatRange(contest.beginAt, contest.endAt), 'hc-note'));
    tr.insertCell().append(text('span', String(contest.rule).toUpperCase()),
        text('span', '已报名 ' + contest.attend + ' · ' + contest.sites + ' 个考点', 'hc-note'));
    const actions = text('div', '', 'hc-line');
    for (const [key, label] of [['center', '进入管理'], ['control', '比赛配置'], ['sites', '考点与分区']]) {
        const url = new URL(contest.links[key], location.href);
        if (url.origin !== location.origin) continue;
        const link = text('a', label, 'compact rounded button');
        link.href = url.href;
        link.dataset.noInstant = '';
        actions.append(link);
    }
    tr.insertCell().append(actions);
    return tr;
}

function showList(data) {
    const pages = Math.ceil(data.counts[phase] / data.pageSize);
    if (data.page > Math.max(1, pages)) { select(phase, Math.max(1, pages)); return; }
    page = data.page;
    for (const button of buttons) button.querySelector('strong').textContent = data.counts[button.dataset.phase];
    $('updated').textContent = '更新于 ' + clock(data.checkedAt);
    $('results').replaceChildren(...data.rows.map(row));
    if (!data.rows.length) {
        const empty = $('results').insertRow().insertCell();
        empty.colSpan = 3;
        empty.className = 'hc-empty';
        empty.textContent = data.counts.all || $('search').value.trim() ? '没有匹配的比赛，请调整搜索内容或比赛阶段。'
            : $('create') ? '还没有可管理的比赛。点击「新建比赛」创建第一场。'
                : '暂无可管理的比赛。请联系域管理员授予比赛管理权限，或前往「浏览比赛」。';
    }
    $('pages').hidden = pages < 2;
    $('page').textContent = '第 ' + page + ' / ' + pages + ' 页';
    $('prev').disabled = page <= 1;
    $('next').disabled = page >= pages;
    const url = new URL(location.href);
    for (const [key, value] of [['phase', phase === 'all' ? '' : phase], ['q', $('search').value.trim()], ['page', page > 1 ? page : '']]) {
        if (value) url.searchParams.set(key, value);
        else url.searchParams.delete(key);
    }
    history.replaceState(history.state, '', url);
}

// Only the active server tab polls. Coalesce input and navigation while a
// request is running, then render only the most recent filter combination.
let loading = false, dirty = true, revision = 0, due = 0, hostDue = 0, timer;
const onHost = () => renderHost && location.hash === '#host' && !document.getElementById('host').hidden;
function schedule() {
    clearTimeout(timer);
    const at = onHost() ? hostDue : dirty ? due : Infinity;
    if (loading || document.hidden || !Number.isFinite(at)) return;
    timer = setTimeout(load, Math.max(0, at - Date.now()));
}
async function load() {
    const host = onHost(), current = revision;
    if (document.hidden || loading || (!host && !dirty)) return;
    loading = true;
    const url = new URL(host ? root.dataset.host : root.dataset.url, location.href);
    if (!host) {
        dirty = false;
        $('refresh').disabled = true;
        $('updated').textContent = '正在读取比赛…';
        $('error').textContent = '';
        url.searchParams.set('phase', phase);
        url.searchParams.set('q', $('search').value.trim());
        url.searchParams.set('page', String(page));
    }
    try {
        const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin',
            headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data || data.url || data.error) {
            const message = typeof data?.error === 'string' ? data.error : data?.error?.message;
            const error = message || '无法读取数据，请检查登录状态与权限。';
            if (host && [401, 403].includes(res.status)) {
                hostDue = Infinity;
                return renderHost({ hostReason: error });
            }
            throw new Error(error);
        }
        if (host) renderHost(data);
        else if (current === revision) showList(data);
    } catch (error) {
        const message = error.name === 'TimeoutError' ? '请求超时，请稍后重试。' : error.message;
        if (host) $('host-error').textContent = message;
        else if (current === revision) {
            $('updated').textContent = '读取失败';
            $('error').textContent = message;
            $('results').replaceChildren();
            $('pages').hidden = true;
            for (const button of buttons) button.querySelector('strong').textContent = '—';
        }
    } finally {
        if (host && hostDue !== Infinity) hostDue = Date.now() + hostInterval;
        $('refresh').disabled = loading = false;
        schedule();
    }
}

function select(key, index = 1, delay = 0) {
    phase = key;
    page = index;
    revision++;
    dirty = true;
    due = Date.now() + delay;
    $('clear').hidden = phase === 'all' && !$('search').value;
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.phase === phase));
    schedule();
}
for (const button of buttons) button.onclick = () => select(button.dataset.phase);
$('search').oninput = event => { if (!event.isComposing) select(phase, 1, 350); };
$('find').onsubmit = event => { event.preventDefault(); select(phase); };
$('clear').onclick = () => { $('search').value = ''; select('all'); };
$('refresh').onclick = () => select(phase, page);
for (const [id, delta] of [['prev', -1], ['next', 1]]) $(id).onclick = () => {
    select(phase, page + delta);
    document.getElementById('contests').scrollIntoView({ block: 'start' });
};
root.addEventListener('xcpcio:sectionchange', schedule);
document.addEventListener('visibilitychange', schedule);
window.addEventListener('pagehide', () => clearTimeout(timer));
window.addEventListener('pageshow', event => { if (event.persisted) select(phase, page); });
select(phase, page);
