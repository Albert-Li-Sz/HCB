import { el, formatTime, get, runtime } from './hydro-manage-common.js';
import { detailTable } from './hydro-workspace-table.js';

const checkUrl = runtime.dataUrl.replace(/\/data(?=\?|$)/, '/checks');
const p = text => el('p', { text });
const link = (text, href) => href ? el('a', { class: 'button', text, href }) : null;

function clockDetails(report) {
    const entries = [];
    if (report.at >= report.end) entries.push(p('比赛已结束。请核对最后一次收件与录像补传。'));
    else if (!(report.hasCC ?? (report.mode === 'cc'))) entries.push(p('本场用浏览器参赛。请现场核对页面时间，逐队通知离线机位。'));
    else if (!report.stations) entries.push(p('尚无绑定的 CC 机位，请先核对队伍是否已入场。'));
    else {
        entries.push(p('开赛与截止时间 · ' + report.synced + ' / ' + report.stations + ' 台已同步 · ' +
            report.waiting + ' 台待回报 · ' + report.offline + ' 台失联'));
        if (report.attention?.length) {
            const summary = '需人工核对 ' + report.attention.length + ' 台';
            entries.push(el('details', {}, el('summary', { text: summary }), el('ul', {},
                ...report.attention.map(r => el('li', { text: '队伍 ' + r.team + (r.offline ? ' · 失联' : ' · 待回报') +
                    (r.seen ? ' · 最后联系 ' + formatTime(r.seen) : ' · 未收到心跳') })))));
        }
        entries.push(el('small', { class: 'resolver-muted',
            text: 'CC 下次心跳会回报时间。超过 45 秒无联系计为失联。旧版可能无回报。公告送达需另查。' }));
    }
    if (report.hasCC || report.mode === 'cc' || report.pending || report.received)
        entries.push(p('CC 提交 · 已收件 ' + report.received + ' 份 · 待查收 ' + report.pending + ' 份。按原回执核对，避免重复交题。'));
    return entries;
}

// Keep this panel above every workbench section. It never writes to the contest.
export function incidentPanel(state, refreshPage, { taskLink, settingsLink }, openEntry) {
    const { links, services, contest } = state;
    const flags = services.current.features;
    const message = el('div', { class: 'incident-status', 'aria-live': 'polite' });
    const inspect = state.canInspectIncidents;
    const points = ['ioi', 'strictioi'].includes(contest.rule);
    const reconcile = !points && flags.results && links.results ? links.results + '#reconcile' : null;
    const reload = el('button', { type: 'button', class: 'button primary', text: '核对机位与回执' });
    const actions = [];
    const line = (name, help, ...choices) => {
        const buttons = choices.filter(Boolean);
        actions.push([name, p(help), ...(buttons.length ? [el('div', { class: 'control-links' }, ...buttons)] : [])]);
    };
    line('机房断网', '主办方调整赛程后，请通知离线队伍，再查一次机位回报。',
        taskLink('desk', 'jury', '检查公告送达', links.desk), taskLink('presence', 'venue', '查看失联机位', links.presence));
    const grouped = state.participation?.bySite;
    line('无法入场', grouped ? '先在报名名单核对考点和分区。已入场的现场队换机后沿用原分区。'
        : '单队故障先换机。全场受影响时先通知保存代码，再由主办方预览入口切换。',
        settingsLink('分配备用机', links.seats),
        grouped ? settingsLink('核对考点和分区', links.sites) :
            state.participation && el('button', { class: 'button', type: 'button', text: '核对参赛方式', onclick: openEntry }));
    if (state.manager || flags.jury || flags.monitor) line('题目或评测异常', points ? '核对受影响的提交，修订后在 Hydro 复评。'
        : '请裁判核对影响范围，按题暂缓公布，修订后再决定是否重测。',
        taskLink('jury', 'jury', '处理争议题', links.jury), taskLink('monitor', 'jury', '查看评测队列', links.monitor));
    if (state.manager || flags.print) line('卡纸或漏单', '请打印员在 Desktop 的「文档打印」暂停接单，按任务号核对出纸，确认缺页后再补打。',
        taskLink('print', 'venue', '核对打印回执', reconcile));
    if (flags.capture || (state.manager && !services.unavailable?.capture)) line('监看中断', '请技术组确认受影响来源，核对备用节点。切换后查首帧和录像断点。',
        taskLink('capture', 'media', '检查采集与中转', links.capture));
    const snapshot = el('span', { class: 'resolver-muted' });
    const panel = el('section', { class: 'incident-panel', id: 'control-incident', 'aria-label': '处理意外', hidden: true },
        inspect ? el('div', { class: 'control-links' }, reload, snapshot) : null,
        inspect ? message : null, detailTable(actions, '现场处理与负责岗位'),
        el('div', { class: 'control-links' }, link('查看处理记录', '#history'),
            link('登记与复测', reconcile)));
    const update = async () => {
        reload.disabled = true;
        snapshot.textContent = '核对中…';
        message.replaceChildren();
        try {
            const r = await get({ view: 'incident' }, checkUrl);
            snapshot.textContent = '检查于 ' + formatTime(r.at);
            if (r.begin !== Date.parse(contest.beginAt) || r.end !== Date.parse(contest.endAt) ||
                r.lock !== (contest.unlocked ? null : Date.parse(contest.lockAt) || null) ||
                (state.participation && state.participation.mode !== r.mode)) {
                message.append(p('赛程或入口已变化。请先刷新比赛，再决定下一步。'),
                    el('button', { type: 'button', class: 'button', text: '刷新比赛', onclick: refreshPage }));
            } else message.append(...clockDetails(r));
        } catch (e) {
            snapshot.textContent = '未能核对';
            message.append(p(e.message + '。请联系现场控制负责人，或人工核对机位。'));
        } finally { reload.disabled = false; }
    };
    reload.onclick = update;
    const button = el('button', { class: 'button', type: 'button', 'aria-controls': panel.id, 'aria-expanded': 'false', text: '处理意外' });
    const toggle = (open) => {
        panel.hidden = !open;
        button.textContent = open ? '收起处理步骤' : '处理意外';
        button.setAttribute('aria-expanded', String(open));
        if (open && inspect && !reload.disabled) update();
    };
    button.onclick = () => toggle(panel.hidden);
    return { button, panel, toggle };
}
