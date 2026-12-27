// Checks and history use independent requests so an unavailable device cannot block a setting.
import { el, get, postJson, formatTime, runtime } from './hydro-manage-common.js';

const endpoint = name => runtime.dataUrl.replace(/\/data(?=\?|$)/, '/' + name);
const action = (text, onclick) => el('button', { class: 'button', type: 'button', text, onclick });
const muted = text => el('small', { class: 'resolver-muted', text });
const stages = ['赛前检查', '赛中检查', '赛后检查', '一键检查'];
const full = 3;
const setups = {
    devices: ['print', 'venue'], receipts: ['balloons', 'venue'], presence: ['presence', 'venue'],
    ranking: ['board', 'awards'], screens: ['screens', 'screens'], recording: ['capture', 'media'],
    monitor: ['monitor', 'jury'], jury: ['jury', 'jury'], results: ['results', 'results'], resolver: ['resolver', 'results'],
};
function checklist({ links, services, canGrant }, { report }) {
    const flags = services.current.features;
    const destinations = {
        configuration: '#features', sites: links.sites, presence: links.presence || links.seats, floor: links.seats,
        staff: canGrant && links.staff, ranking: links.board || '#awards', divisions: links.settings && links.settings + '#manual-boards',
        devices: links.printers || '#venue', receipts: links.balloons || '#venue', screens: links.screens, jury: flags.jury && links.jury,
        monitor: links.judges || (flags.monitor && links.monitor), recording: links.capture, archive: links.results,
    };
    const titles = { blocked: '需处理', unknown: '未核实', attention: '提醒', ok: '正常', off: '未启用' };
    const priority = Object.keys(titles);
    return [...report.items].sort((a, b) => priority.indexOf(a.state) - priority.indexOf(b.state)).map(item => ({
        name: item.title, detail: item.detail, tag: item.paused ? '已暂停' : titles[item.state], blocked: item.state === 'blocked',
        state: ['blocked', 'attention', 'unknown'].includes(item.state) ? 'warn' : item.state,
        setup: (item.state === 'off' || (item.page === 'monitor' && !flags.monitor && !links.judges)) && setups[item.page],
        href: item.state === 'off' ? null : (item.section === 'schedule' || item.title === '比赛时间') ? links.edit : destinations[item.page],
        label: item.state === 'off' ? '设置' : '查看',
    }));
}
export const stageOf = phase => phase === 'before' ? 0 : ['sealed', 'ended'].includes(phase) ? 2 : 1;

export const balloonFreezePolicies = [
    ['stop', '封榜即停发（含积压）'], ['hold', '仅暂缓封榜后通过的气球'],
    ['continue', '封榜后继续发放'], ['encourage', '只给气球较少的队伍'],
];

function report({ contest, board, capture, reactions, balloons, links, services }, health, stage) {
    const flags = services.current.features;
    const rows = [];
    const { roster, judges, printers, screens, storage, recording, review, snapshots } = health;
    const sites = roster?.sites;
    const points = ['ioi', 'strictioi'].includes(health.rule || contest.rule);
    const item = (name, detail, state, href, label = '查看', setup) => rows.push({
        name, detail: detail ?? '无法确认，请刷新检查', state: detail == null ? 'warn' : state, href, label, setup,
    });
    const off = (name, page, available) => rows.push({
        name, detail: available ? '已暂停' : '本场未开启', state: 'off', setup: setups[page], label: available ? '设置' : '开启',
    });
    const devices = (name, stats, href) => item(name, stats && (stats.total ? stats.online + ' / ' + stats.total + ' 在线' : '尚未连接设备'),
        stats?.online && stats.online === stats.total ? 'ok' : 'warn', href);
    if (stage !== 2 && sites) {
        item('考点与分区', sites.count + ' 个考点 · 现场 ' + sites.onsite + ' 队 · 线上 ' + sites.online + ' 队 · '
            + (sites.pending ? sites.pending + ' 队待分配，暂不能入场' : sites.entered + ' 队已入场'),
            sites.pending ? 'warn' : 'ok', links.sites, sites.pending ? '安排分区' : '查看');
    }
    if (stage === 0) {
        const start = Date.parse(contest.beginAt), end = Date.parse(contest.endAt), lock = Date.parse(contest.lockAt);
        item('比赛时间', formatTime(start) + ' 至 ' + formatTime(end), end > start ? 'ok' : 'warn', links.edit, '编辑');
        item('封榜时间', contest.lockAt ? formatTime(lock) : '未启用', !contest.lockAt ? 'off' : lock > start && lock < end ? 'ok' : 'warn', links.edit, '编辑');
        item('参赛队伍', roster && roster.count + ' 支', roster?.count ? 'ok' : 'warn', sites ? links.sites : links.presence || links.seats);
        if (roster?.missingWarmup?.length)
            item('CC 自测题', roster.missingWarmup.slice(0, 3).join('、') + ' 未设置自测题', 'warn', links.sites, '设置');
        if (sites?.physical || (!sites && flags.presence))
            item('座位分配', roster && (roster.count ? (sites ? '现场 ' + sites.onsite + ' 队 · ' : '') + roster.missing + ' 支队伍未分配' : '暂无队伍'),
                !roster?.count ? 'off' : roster.missing ? 'warn' : 'ok', links.seats || links.presence);
        else if (!sites) {
            if (links.seats) item('机位分配', '可提前安排座位或更换机位', 'off', links.seats, '设置');
            off('机位监控', 'presence', false);
        }
        if (points) item('计分规则', (health.rule || contest.rule) === 'strictioi' ? '严格 IOI · 各子任务取最高分' : 'IOI · 每题取单次最高分', 'ok', links.board);
        else if (flags.board) item('观众榜单', board.publicAccess ? '公开访问已开启' : '公开访问未启用', board.publicAccess ? 'ok' : 'off', links.publicBoard || links.audience || '#access', '查看');
        else off('观众榜单', 'ranking', false);
    }
    if (stage !== 2) {
        // A training contest still needs a judge when the monitor page is disabled.
        const target = links.judges || (flags.monitor && links.monitor);
        const remedy = target ? '请检查评测机连接' : '请联系技术组检查评测机连接';
        const online = judges?.online;
        item('评测机', !judges ? '暂时无法核实，请刷新或联系技术组' :
            online + ' / ' + judges.total + ' 在线' + (!online ? ' · ' + remedy : ''),
            online && online === judges.total ? 'ok' : 'warn', target, target ? '检查' : '设置', !target && setups.monitor);
        if (!sites || sites.physical) {
            if (flags.print && contest.allowPrint) {
                const check = health.printCheck;
                if (check) item('文档打印', check.detail, check.state === 'off' ? 'off' : check.state === 'ok' ? 'ok' : 'warn',
                    check.state === 'off' && links.sites || links.printers || '#venue', check.state === 'off' ? '设置' : '查看');
                else item('文档打印', printers == null || sites ? null : printers + ' 台打印服务在线且可用',
                    !sites && printers ? 'ok' : 'warn', links.printers || '#venue');
            }
            else off('文档打印', 'devices', flags.print);
        }
        if (!points && flags.balloons && balloons.enabled && (!sites || sites.physical)) {
            const policy = balloonFreezePolicies.find(([key]) => key === balloons.afterFreeze);
            item('气球配送', '已启用 · ' + (policy?.[1] || '请核对封榜后的发放规则'), policy ? 'ok' : 'warn', policy ? links.balloons : '#venue');
        } else if (!points && (!sites || sites.physical)) off('气球配送', 'receipts', flags.balloons);
        if (capture?.enabled) {
            devices('采集设备', health.capture, links.capture);
            const coverage = health.captureCoverage;
            if (coverage?.total) item('监考画面', coverage.online + ' / ' + coverage.total + ' 队画面齐全'
                + (coverage.online < coverage.total ? '，请核查并报告主裁，选手可继续答题' : ''),
                coverage.online === coverage.total ? 'ok' : 'warn', links.capture);
            else if (coverage === null) item('监考画面', null, 'warn', links.capture);
        }
        else off('采集设备', 'recording', !!capture);
        if (!points && (!sites || sites.physical)) {
            if (!flags.screens) off('大屏设备', 'screens', false);
            else if (screens?.total === 0) item('大屏设备', '尚未配对设备', 'off', '#screens', '配对');
            else devices('大屏设备', screens, links.screens);
        }
    }
    if (capture?.enabled && (capture.archive || capture.clips)) {
        if (stage !== 2) item('录制存储', ({ passed: '当前中转已通过存储读写测试', failed: '当前中转存储读写失败', untested: '当前中转尚未验证读写' })[storage],
            storage === 'passed' ? 'ok' : 'warn', links.capture + '#tests', '测试');
        if (stage === 0 && health.capacity) {
            const { planned, free, low } = health.capacity;
            const size = bytes => (bytes / 1024 ** 3).toFixed(1) + ' GiB';
            item('全场录制空间', '预计 ' + size(planned) + (free === null ? ' · 可用空间未知' : ' · 可用 ' + size(free))
                + (low ? ' · 请检查剩余空间和预留量' : ''), low || free === null ? 'warn' : 'ok', '#recording');
        }
        if (stage !== 0) item('录像完整性', recording && (recording.missing + ' 个不完整片段 · ' + recording.gaps + ' 处中断'),
            recording?.missing || recording?.gaps ? 'warn' : 'ok', links.capture + '#recordings');
    } else if (capture) {
        const enabled = flags.recording || flags.reactions;
        rows.push({ name: '录制与存储', state: 'off', detail: enabled ? '未授权录制' : '本场未开启',
            setup: [flags.reactions && !flags.recording ? 'reactions' : 'recording', 'recording'], label: '设置' });
    }
    if (stage !== 0) {
        item('未完成评测', review && review.pending + ' 条提交', review?.pending ? 'warn' : 'ok', links.monitor, '队列');
        if (stage === 1 && review?.pending && judges && !judges.online) item('评测积压', '有待评测提交，当前没有在线评测机', 'warn', links.monitor);
        if (!points && links.jury) item('暂缓公布', review && review.holds + ' 道题', review?.holds ? 'warn' : 'ok', links.jury + '#holds');
        else if (!points) off('裁判操作', 'jury', false);
        if (reactions) item('反应视频', reactions.waiting + ' 个等待 · ' + reactions.failed + ' 个失败', reactions.failed ? 'warn' : 'ok', links.reactions);
    }
    if (!points && stage !== 1) {
        const { gold, silver, bronze } = board.medalCounts;
        const total = gold + silver + bronze;
        item('奖项设置', '金 ' + gold + ' · 银 ' + silver + ' · 铜 ' + bronze + ' · 特别奖 ' + board.specialAwards,
            roster && total > roster.count ? 'warn' : total || board.podiumEnabled || board.specialAwards || board.firstSolve ? 'ok' : 'off', '#awards', '核对');
    }
    if (stage === 2 && points) {
        if (flags.results && links.results) item('成绩与导出', '沿用 Hydro 得分榜，重判完成后核对总分', 'ok', links.results, '核对');
        else off('成绩与导出', 'results', false);
    } else if (stage === 2) {
        const ended = stageOf(contest.phase) === 2;
        if (links.results) item('成绩快照', snapshots && ('共 ' + snapshots.total + ' 份 · 赛后 ' + snapshots.afterEnd + ' 份'),
            snapshots?.afterEnd ? 'ok' : ended ? 'warn' : 'off', links.results + '#snapshot', '快照');
        else off('成绩快照', 'results', false);
        const blocker = !ended ? '尚未结束，可先彩排' : !review || !roster ? null : !roster.count ? '暂无参赛队伍'
            : review.pending ? '请等待评测完成' : review.holds ? '请先核对暂缓公布的题目' : !contest.lockAt ? '未设置封榜，请核对滚榜起点' : '';
        if (links.resolver) item('滚榜准备', blocker === '' ? '可以预览，启动前仍会复核版本' : blocker, blocker === '' ? 'ok' : ended ? 'warn' : 'off', links.resolver, '预览');
        else off('滚榜准备', 'resolver', false);
    }
    return rows;
}

let resumeChecks = null;
export function checks(data, reload, setupLink) {
    const content = el('div', { class: 'control-checklist' });
    const summary = el('p', { role: 'status', text: '正在读取比赛状态…' });
    let stage = resumeChecks?.stage ?? stageOf(data.contest.phase), current;
    let pendingOnly = !!resumeChecks?.pendingOnly;
    let returnTo = resumeChecks?.name;
    resumeChecks = null;
    const pid = el('input', { class: 'textbox', type: 'number', min: 1, step: 1, placeholder: '公开题数字编号', 'aria-label': '试交题号' });
    const status = el('span', { role: 'status' });
    const error = el('div', { role: 'alert', class: 'manage-error' });
    const submit = action('自动试交', () => runTrial());
    const controls = el('div', {}, el('div', { class: 'control-row' }, el('label', {}, '试交题号', pid), submit),
        muted('一键检查会试交填写的题号或全场自测题。使用正赛外公开题运行固定 A+B 程序，仅核对评测通路，不验证正赛判题器。'));
    const trialPanel = el('div', { hidden: true }, el('strong', { text: '独立试交' }), controls, el('p', {}, status), error);
    let serial = 0, timer, sending = false;
    function showTrial() {
        clearTimeout(timer);
        const trial = current?.judgeTrial;
        trialPanel.hidden = !trial || (stage !== 0 && stage !== full) || stageOf(data.contest.phase) !== 0;
        if (trialPanel.hidden) return;
        const pending = trial.state === 'pending';
        controls.hidden = !trial.available;
        pid.placeholder = trial.warmup ? '默认 ' + trial.warmup : '公开题数字编号';
        submit.disabled = pid.disabled = !trial.available || sending || pending;
        status.textContent = sending ? '正在投递…' : [trial.text, trial.at && formatTime(trial.at),
            trial.at && '题号 ' + trial.pid, trial.lang, trial.rid && '记录 ' + trial.rid].filter(Boolean).join(' · ');
        if (pending && !sending) {
            const snapshot = current;
            timer = setTimeout(async () => {
                if (!trialPanel.isConnected || current !== snapshot) return;
                try {
                    const result = await get({ view: 'trial' }, endpoint('checks'));
                    if (current !== snapshot || !trialPanel.isConnected) return;
                    if (!result.judgeTrial) throw Error('未收到试交状态');
                    current.judgeTrial = result.judgeTrial;
                    showTrial();
                    if (result.judgeTrial.state !== 'pending' && stage === full) void read();
                } catch (failure) {
                    if (current === snapshot) error.textContent = '请重新检查试交状态。' + failure.message;
                }
            }, 3000);
        }
    }
    async function runTrial() {
        const snapshot = current;
        if (!snapshot?.judgeTrial?.available || sending || snapshot.judgeTrial.state === 'pending') return;
        const value = pid.value ? Number(pid.value) : snapshot.judgeTrial.warmup;
        if (pid.validity.badInput || !Number.isSafeInteger(value) || value < 1) {
            error.textContent = '请填写正赛题单外的公开题数字编号。';
            return;
        }
        sending = true;
        showTrial();
        error.textContent = '';
        try {
            const result = await postJson(endpoint('checks'), { pid: value });
            if (!result.judgeTrial) throw Error('未收到试交记录');
            if (current === snapshot) current.judgeTrial = result.judgeTrial;
        } catch (failure) {
            error.textContent = '本次试交未确认。' + failure.message;
        } finally {
            sending = false;
            if (current !== snapshot && trialPanel.isConnected) void read();
            else showTrial();
        }
    }
    async function read(autoTrial = false) {
        const version = ++serial;
        clearTimeout(timer);
        trialPanel.hidden = true;
        error.textContent = '';
        summary.textContent = '正在读取比赛状态…';
        filter.hidden = true;
        content.replaceChildren();
        try {
            const health = await get(stage === full ? { view: 'full' } : {}, endpoint('checks'));
            if (version !== serial) return;
            if (stage === full && !health.report?.items) throw Error('请升级 HCB Plugin 后重试');
            current = health;
            render();
            if (autoTrial && stage === full && trialPanel.isConnected && !trialPanel.hidden && (pid.value || health.judgeTrial.warmup))
                void runTrial();
        } catch (error) {
            if (version === serial) summary.textContent = '检查失败，' + error.message;
        }
    }
    const tabs = stages.map((name, index) => action(name, () => {
        stage = index;
        returnTo = null;
        pendingOnly = false;
        if (stage === full || !current) { current = null; void read(stage === full); }
        render();
    }));
    const refresh = action('重新检查', async () => {
        resumeChecks = { stage, pendingOnly };
        refresh.disabled = true;
        try { await reload(); } finally { refresh.disabled = false; }
    });
    const filter = action('只看待核对', () => { pendingOnly = !pendingOnly; render(); });
    filter.hidden = true;
    const wrap = el('div', {}, el('div', { class: 'control-row control-stages' }, ...tabs, refresh),
        el('div', { class: 'control-heading control-summary' }, summary, filter), trialPanel, content);
    function render() {
        tabs.forEach((tab, i) => {
            tab.classList.toggle('primary', i === stage);
            tab.setAttribute('aria-pressed', String(i === stage));
        });
        showTrial();
        if (!current) return;
        const rows = stage === full ? checklist(data, current) : report(data, current, stage).sort((a, b) => Number(b.state === 'warn') - Number(a.state === 'warn'));
        const count = rows.filter(r => r.state === 'warn').length;
        const next = rows.find(r => r.blocked) || rows.find(r => r.state === 'warn');
        const step = next ? ' · 先核对' + next.name : '';
        summary.textContent = (rows.length ? count ? count + ' 项待核对' : '无待核对项' : '当前阶段没有已启用的检查项目') + step +
            (stage === full ? ' · ' + current.report.counts.blocked + ' 项需处理 · ' + current.report.counts.unknown + ' 项未核实' : '') +
            ' · ' + formatTime(current.checkedAt);
        if (!count) pendingOnly = false;
        filter.hidden = !count;
        filter.textContent = pendingOnly ? '显示全部' : '只看待核对';
        filter.setAttribute('aria-pressed', String(pendingOnly));
        const visible = pendingOnly ? rows.filter(r => r.state === 'warn') : rows;
        const { seats, staff, printers, judges, sites } = data.links;
        content.replaceChildren(...visible.map(({ name, detail, state, href, label, tag, blocked, setup }) => el('div', { class: 'control-probe' },
            el('span', { class: 'manage-tag manage-tag--' + (blocked ? 'bad' : state), text: tag || { ok: '正常', warn: '核对', off: '提示' }[state] }),
            el('div', {}, el('strong', { text: name }), muted(detail)),
            data.manager && (setup || (href && [seats, staff, printers, judges, sites].includes(href)))
                ? setupLink(label, name, setup, href, () => { resumeChecks = { stage, pendingOnly, name }; })
                : href ? el('a', { href, text: label, 'aria-label': label + name }) : null)));
        if (returnTo && content.isConnected && document.activeElement === document.body) {
            const row = content.children[visible.findIndex(r => r.name === returnTo)];
            // Reflow may have moved the action off screen while the editor was open.
            (row?.querySelector('a') || tabs[stage]).focus();
        }
        returnTo = null;
    }
    render();
    void read();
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

export function auditPanel() {
    const panel = el('div', { class: 'control-audit' });
    const result = el('div', { class: 'control-checklist' });
    const summary = el('p', { role: 'status', class: 'supplementary' });
    const who = el('input', { class: 'textbox', placeholder: '操作人 UID', 'aria-label': '操作人 UID',
        inputmode: 'numeric', pattern: '[0-9]{1,15}', maxlength: 15 });
    const choose = (label, entries) => el('select', { class: 'select', 'aria-label': label }, new Option(label, ''),
        ...Object.entries(entries).map(([id, name]) => new Option(name, id)));
    const kinds = { ok: '成功', denied: '权限拒绝', failed: '失败' };
    const scope = choose('全部范围', {});
    const state = choose('全部结果', kinds);
    const apply = el('button', { class: 'button primary', type: 'submit', text: '查询' });
    const controls = el('form', { class: 'control-row' }, scope, state, who, apply);
    let serial = 0, pages = [''], next = '', filter = {};
    const back = action('上一页', () => read(pages.slice(0, -1)));
    const more = action('下一页', () => read([...pages, next]));
    const indicator = muted('');
    const nav = el('div', { class: 'control-row' }, back, indicator, more);
    async function read(cursors) {
        const version = ++serial;
        nav.hidden = true;
        summary.textContent = '正在核对审计记录…';
        result.replaceChildren();
        try {
            const data = await get({ ...filter, before: cursors.at(-1) }, endpoint('audit'));
            if (version !== serial) return;
            if (scope.options.length === 1)
                for (const [id, name] of Object.entries(data.scopes)) scope.add(new Option(name, id));
            pages = cursors;
            next = data.next;
            back.disabled = pages.length < 2;
            more.disabled = !next;
            indicator.textContent = '第 ' + pages.length + ' 页';
            nav.hidden = back.disabled && more.disabled;
            summary.textContent = data.entries.length ? '按时间倒序显示，设备标识仅用于追溯。' : '没有符合条件的操作。';
            result.replaceChildren(...data.entries.map(entry => el('div', { class: 'control-probe' },
                el('span', { class: 'manage-tag manage-tag--' + (entry.outcome === 'ok' ? 'ok' : 'bad'), text: kinds[entry.outcome] }),
                el('div', {}, el('strong', { text: [data.scopes[entry.scope], entry.action, entry.target].filter(Boolean).join(' · ') }),
                    muted([formatTime(entry.at), entry.uid ? 'UID ' + entry.uid : '系统', entry.device].join(' · '))),
                muted(String(entry.status)))));
        } catch (error) {
            if (version === serial) summary.textContent = '读取失败，' + error.message;
        }
    }
    controls.addEventListener('submit', event => {
        event.preventDefault();
        filter = { scope: scope.value, outcome: state.value, uid: who.value.trim() };
        read(['']);
    });
    controls.append(action('重置', () => { controls.reset(); controls.requestSubmit(); }));
    panel.append(controls, summary, result, nav);
    read(pages);
    return panel;
}
