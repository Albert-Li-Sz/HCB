// Read-only checks and history use independent requests so an unavailable device cannot block a setting.
import { el, get, formatTime, runtime } from './hydro-manage-common.js';

const endpoint = name => runtime.dataUrl.replace(/\/data(?=\?|$)/, '/' + name);
const action = (text, onclick) => el('button', { class: 'button', type: 'button', text, onclick });
const muted = text => el('small', { class: 'resolver-muted', text });
const stages = ['赛前检查', '赛中检查', '赛后检查'];
export const stageOf = phase => phase === 'before' ? 0 : ['sealed', 'ended'].includes(phase) ? 2 : 1;

function report({ contest, board, capture, reactions, balloons, links, services }, health, stage) {
    const flags = services.current.features;
    const rows = [];
    const { roster, judges, printers, screens, storage, recording, review, snapshots } = health;
    const item = (name, detail, state, href, label = '查看') => rows.push({
        name, detail: detail ?? '无法确认，请刷新检查', state: detail == null ? 'warn' : state, href, label,
    });
    const off = (name, href) => item(name, '未启用', 'off', href, '设置');
    const devices = (name, stats, href) => item(name, stats && (stats.total ? stats.online + ' / ' + stats.total + ' 在线' : '尚未连接设备'),
        stats?.online && stats.online === stats.total ? 'ok' : 'warn', href);
    if (stage === 0) {
        const start = Date.parse(contest.beginAt), end = Date.parse(contest.endAt), lock = Date.parse(contest.lockAt);
        item('比赛时间', formatTime(start) + ' 至 ' + formatTime(end), end > start ? 'ok' : 'warn', links.edit, '编辑');
        item('封榜时间', contest.lockAt ? formatTime(lock) : '未启用', !contest.lockAt ? 'off' : lock > start && lock < end ? 'ok' : 'warn', links.edit, '编辑');
        item('参赛队伍', roster && roster.count + ' 支', roster?.count ? 'ok' : 'warn', links.presence);
        if (flags.presence) item('座位分配', roster && (roster.count ? roster.missing + ' 支队伍未分配' : '暂无队伍'), !roster?.count ? 'off' : roster.missing ? 'warn' : 'ok', links.seats || links.presence);
        if (flags.board) item('观众榜单', board.publicAccess ? '公开访问已开启' : '公开访问未启用', board.publicAccess ? 'ok' : 'off', links.publicBoard || links.audience || '#access', '查看');
    }
    if (stage !== 2) {
        if (flags.monitor) devices('评测机', judges, links.judges || links.monitor);
        if (flags.print && contest.allowPrint) item('选手打印', printers == null ? null : printers + ' 台打印服务在线且可用', printers ? 'ok' : 'warn', links.printers || '#venue');
        else if (flags.print) off('选手打印', '#venue');
        if (flags.balloons && balloons.enabled) item('气球配送', '已启用 · ' + ({ hold: '封榜后暂缓', encourage: '封榜后鼓励发放', continue: '封榜后继续发放' })[balloons.afterFreeze], 'ok', links.balloons);
        else if (flags.balloons) off('气球配送', '#venue');
        if (capture?.enabled) devices('采集设备', health.capture, links.capture);
        else if (capture) off('采集设备', capture && '#media');
        if (flags.screens && screens?.total === 0) off('大屏设备', '#screens');
        else if (flags.screens) devices('大屏设备', screens, links.screens);
    }
    if (capture?.enabled && (capture.archive || capture.clips)) {
        if (stage !== 2) item('录制存储', ({ passed: '最近一次全场存储读写通过', failed: '最近一次存储读写失败', untested: '暂无存储读写测试结果' })[storage],
            storage === 'passed' ? 'ok' : 'warn', links.capture + '#tests', '测试');
        if (stage === 0 && health.capacity) {
            const { planned, free, low } = health.capacity;
            const size = bytes => (bytes / 1024 ** 3).toFixed(1) + ' GiB';
            item('全场录制空间', '预计 ' + size(planned) + (free === null ? ' · 可用空间未知' : ' · 可用 ' + size(free))
                + (low ? ' · 请检查剩余空间和预留量' : ''), low || free === null ? 'warn' : 'ok', '#recording');
        }
        if (stage !== 0) item('录像完整性', recording && (recording.missing + ' 个不完整片段 · ' + recording.gaps + ' 处中断'),
            recording?.missing || recording?.gaps ? 'warn' : 'ok', links.capture + '#recordings');
    } else if (capture && (flags.recording || flags.reactions)) off('录制与存储', '#recording');
    if (stage !== 0) {
        item('未完成评测', review && review.pending + ' 条提交', review?.pending ? 'warn' : 'ok', links.monitor, '队列');
        if (stage === 1 && review?.pending && judges && !judges.online) item('评测积压', '有待评测提交，当前没有在线评测机', 'warn', links.monitor);
        if (links.jury) item('暂缓公布', review && review.holds + ' 道题', review?.holds ? 'warn' : 'ok', links.jury + '#holds');
        if (reactions) item('反应视频', reactions.waiting + ' 个等待 · ' + reactions.failed + ' 个失败', reactions.failed ? 'warn' : 'ok', links.reactions);
    }
    if (stage !== 1) {
        const { gold, silver, bronze } = board.medalCounts;
        const total = gold + silver + bronze;
        item('奖项设置', '金 ' + gold + ' · 银 ' + silver + ' · 铜 ' + bronze + ' · 特别奖 ' + board.specialAwards,
            roster && total > roster.count ? 'warn' : total || board.podiumEnabled || board.specialAwards || board.firstSolve ? 'ok' : 'off', '#awards', '核对');
    }
    if (stage === 2) {
        const ended = stageOf(contest.phase) === 2;
        if (links.results) item('成绩快照', snapshots && ('共 ' + snapshots.total + ' 份 · 赛后 ' + snapshots.afterEnd + ' 份'),
            snapshots?.afterEnd ? 'ok' : ended ? 'warn' : 'off', links.results + '#snapshot', '快照');
        const blocker = !ended ? '尚未结束，可先彩排' : !review || !roster ? null : !roster.count ? '暂无参赛队伍'
            : review.pending ? '请等待评测完成' : review.holds ? '请先核对暂缓公布的题目' : !contest.lockAt ? '未设置封榜，请核对滚榜起点' : '';
        if (links.resolver) item('滚榜准备', blocker === '' ? '可以预览，启动前仍会复核版本' : blocker, blocker === '' ? 'ok' : ended ? 'warn' : 'off', links.resolver, '预览');
    }
    return rows;
}

let rememberedStage = null;
export function checks(data, reload) {
    const content = el('div', { class: 'control-checklist' });
    const summary = el('p', { role: 'status', text: '正在读取比赛状态…' });
    let stage = rememberedStage ?? stageOf(data.contest.phase), current;
    rememberedStage = null;
    const tabs = stages.map((name, index) => action(name, () => { stage = index; render(); }));
    const refresh = action('重新检查', async () => {
        rememberedStage = stage;
        refresh.disabled = true;
        try { await reload(); } finally { refresh.disabled = false; }
    });
    let pendingOnly = false;
    const filter = action('只看待核对', () => { pendingOnly = !pendingOnly; render(); });
    filter.hidden = true;
    const wrap = el('div', {}, el('div', { class: 'control-row control-stages' }, ...tabs, refresh),
        el('div', { class: 'control-heading control-summary' }, summary, filter), content);
    function render() {
        tabs.forEach((tab, i) => {
            tab.classList.toggle('primary', i === stage);
            tab.setAttribute('aria-pressed', String(i === stage));
        });
        if (!current) return;
        const rows = report(data, current, stage).sort((a, b) => Number(b.state === 'warn') - Number(a.state === 'warn'));
        const count = rows.filter(r => r.state === 'warn').length;
        summary.textContent = (count ? count + ' 项待核对' : '无待核对项') + ' · ' + formatTime(current.checkedAt);
        if (!count) pendingOnly = false;
        filter.hidden = !count;
        filter.textContent = pendingOnly ? '显示全部' : '只看待核对';
        filter.setAttribute('aria-pressed', String(pendingOnly));
        const visible = pendingOnly ? rows.filter(r => r.state === 'warn') : rows;
        content.replaceChildren(...visible.map(({ name, detail, state, href, label }) => el('div', { class: 'control-probe' },
            el('span', { class: 'manage-tag manage-tag--' + state, text: { ok: '正常', warn: '核对', off: '提示' }[state] }),
            el('div', {}, el('strong', { text: name }), muted(detail)),
            href ? el('a', { href, text: label, 'aria-label': label + name }) : null)));
    }
    render();
    get({}, endpoint('checks')).then(health => { current = health; render(); })
        .catch(error => { summary.textContent = '检查失败，' + error.message; });
    return wrap;
}

export function historyPanel() {
    const panel = el('div', { class: 'control-history' });
    async function refresh() {
        panel.replaceChildren(muted('加载中…'));
        try {
            const { entries } = await get({}, endpoint('history'));
            panel.replaceChildren(muted(entries.length ? '最近 100 条工作台和配置记录' : '暂无配置记录'),
                ...entries.map(entry => el('details', {},
                    el('summary', {}, el('strong', { text: entry.action, class: entry.failed ? 'manage-error' : '' }),
                        muted(formatTime(entry.at) + ' · ' + (entry.uid ? 'UID ' + entry.uid : '系统') + ' · ' + entry.reason)),
                    ...entry.changes.map(field => el('div', { class: 'control-diff' }, el('b', { text: field.label }),
                        el('span', { text: '原值 ' + field.before }), el('span', { text: '新值 ' + field.after }))))));
        } catch (error) {
            panel.replaceChildren(muted(error.message), action('重试', refresh));
        }
    }
    refresh();
    return panel;
}
