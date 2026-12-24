import { venueClock } from './venue-time.js';

const $ = id => document.getElementById(id);
const panel = $('reconcile');
const content = $('reconcile-content');
const status = $('reconcile-state');
const form = $('reconcile-issue');
const refresh = $('reconcile-refresh'), download = $('reconcile-download'), create = $('reconcile-new');
const time = venueClock(undefined, { month: '2-digit', day: '2-digit', second: '2-digit' });
const lengthOf = duration => duration ? (duration / 1000).toFixed(1) + ' 秒' : '—';
const eventNames = { enter:'入场', failed:'入场未完成', replacement:'换机', help:'求助', gap:'共享异常', recovered:'共享恢复', return:'心跳恢复', exit:'离场' };
const node = (tag, text) => {
    const part = document.createElement(tag);
    if (text != null) part.textContent = String(text);
    return part;
};
let report, editing;
function table(headers, rows) {
    const wrapper = node('div');
    wrapper.className = 'results-table';
    const grid = node('table');
    grid.className = 'data-table';
    const head = grid.createTHead().insertRow();
    headers.forEach(h => head.append(node('th', h)));
    const body = grid.createTBody();
    for (const item of rows) {
        const row = body.insertRow();
        for (const field of item) row.insertCell().append(field ?? '—');
    }
    wrapper.append(grid);
    return wrapper;
}
function group(title, count, open = false) {
    const part = node('details');
    part.open = open;
    part.append(node('summary', title + ' · ' + count));
    content.append(part);
    return part;
}
function show(r) {
    const { cc, grades: g, issues, recording, print, activity, reports } = r;
    const open = reports?.filter(x => !x.closed) || [];
    const flags = [!r.ended && '比赛尚未结束', r.frozen && '仍在封榜', r.holds && r.holds + ' 项暂缓公布',
        issues.length && issues.length + ' 条提交或成绩待核对', print?.pending.length && print.pending.length + ' 份打印待查',
        recording?.missing && recording.missing + ' 处录像缺段', open.length && open.length + ' 个问题未关闭'].filter(Boolean);
    content.replaceChildren(node('strong', flags.join('，') || '已检查的项目没有待办，请确认未检查的项目和现场反馈。'));
    const totals = [
        ['CC 回执', cc.matched + ' / ' + cc.total + ' 已匹配', '待查收 ' + cc.pending + '，其中已入库 ' + cc.recoverable + '，拒收 ' + cc.rejected],
        ['Hydro 计分', g.matched + ' / ' + g.total + ' 一致', '评测中 ' + g.waiting + '，不在当前题单或赛时 ' + g.outside],
        ['打印', print ? print.printed + ' / ' + print.total + ' 已打印' : '未检查', print ?
            (print.receipts ? 'CC 打印回执匹配 ' + print.matched + ' / ' + print.receipts + '，' : '') + '纸张送达需另行确认' : '请联系文档打印负责人'],
        ['录像', recording ? recording.tracks.length + ' 路 · 缺段 ' + recording.missing : '未检查', recording?.tracks.length ?
            '按分段回执核对到 ' + time(recording.checkedUntil) : '请确认本场是否启用录像及回放权限'],
    ];
    content.append(table(['项目','当前结果','核对范围'], totals));
    if (cc.other) content.append(node('p', '另有 ' + cc.other + ' 条提交未匹配 CC 回执，其中可能包含浏览器和 Agent 的正常提交。'));
    if (cc.pending) content.append(node('p', '请按原编号查收待确认的提交，避免重复交题。'));
    if (issues.length) {
        group('提交与计分', issues.length, true).append(table(['类别','队伍 ID','题目 ID','时间','待查原因'],
            issues.map(i => [i.area, i.team, i.pid, time(i.at), i.problem])));
    }
    if (print?.other) content.append(node('p', '另有 ' + print.other + ' 份打印任务未匹配 CC 回执，可能来自网页或旧版客户端。'));
    if (print?.pending.length) group('打印待查', print.pending.length).append(table(['任务编号','账号 ID','状态'],
        print.pending.map(i => [i.task || '—', i.uid, i.at ? time(i.at) + ' · ' + i.state : i.state])));
    if (recording?.tracks.length) {
        const tracks = [...recording.tracks].sort((a, b) => b.missingMs - a.missingMs);
        const part = group('录像覆盖与补传', tracks.length);
        part.append(node('p', '用当前录制设置检查首尾和内部空缺。补传按已覆盖的上报中断时长计算，未读取视频原片。'),
            table(['队伍 ID','来源','首段开始','尾段结束','缺失','已补回','缺段时段'], tracks.map(t => [
                t.teamUid, t.stream === 'screen' ? '屏幕' : '摄像头', time(t.firstStart), time(t.lastEnd),
                lengthOf(t.missingMs), lengthOf(t.restoredMs), t.gaps.map(g => time(g.from) + ' 至 ' + time(g.to)).join('，') || '—',
            ])));
    }
    if (activity?.length) {
        const events = activity.flatMap(a => a.recent.map(e => ({ ...e, team: a.team }))).sort((a,b) => b.at - a.at);
        const part = group('入场、监考与求助', activity.length + ' 队');
        const totals = Object.keys(eventNames).map(k => eventNames[k] + ' ' + activity.reduce((n,a) => n + (a.counts[k] || 0), 0));
        part.append(node('p', totals.join(' · ')), node('p', '每队显示最近 40 次事件。超过 45 秒后收到心跳才记录恢复，间隔从上次在线算起。'),
            table(['队伍 ID','时间','事件','说明','恢复用时'], events.map(e => [
                e.team, time(e.at), eventNames[e.kind], e.detail || '—', lengthOf(e.duration),
            ])));
    }
    if (reports) {
        const part = group('现场问题与复测', open.length + ' 项待处理', true);
        if (!reports.length) part.append(node('p','用「登记问题」记录选手、裁判或技术组的反馈。'));
        else {
            const filter = node('select');
            filter.className = 'select';
            filter.setAttribute('aria-label','按反馈来源筛选');
            for (const item of ['全部来源', '选手', '裁判', '技术组', '主办方']) filter.append(node('option', item));
            const list = node('div');
            const display = () => {
                const visible = reports.filter(x => filter.selectedIndex === 0 || x.source === filter.value);
                list.replaceChildren(visible.length ? table(['来源','状态','问题','负责人','操作'], visible.map(x => {
                    const button = node('button', '查看与复测');
                    button.type = 'button';
                    button.className = 'button';
                    button.disabled = !!editing;
                    button.onclick = () => edit(x);
                    return [x.source, x.closed ? '已关闭' : x.severity, x.title, x.owner, button];
                })) : node('p','这个来源暂时没有反馈。'));
            };
            filter.onchange = display;
            part.append(filter, list);
            display();
        }
    }
    create.hidden = !reports;
}

async function load() {
    if (refresh.disabled) return;
    refresh.disabled = download.disabled = true;
    status.textContent = '正在核对本场回执和成绩…';
    try {
        const response = await fetch(panel.dataset.base, { headers: { Accept: 'application/json' }, cache: 'no-store' });
        if (!response.ok) throw Error();
        const data = await response.json();
        show(data);
        report = data;
        download.disabled = false;
        status.textContent = time(data.at) + ' · ' + data.teams + ' 队 · 时间按本机显示。报告含队伍编号和有权查看的现场记录，请妥善保管。';
    } catch {
        status.textContent = '未完成核对，请检查网络和权限后重试。' + (report ? '下方保留上次结果。' : '');
    } finally { refresh.disabled = false; }
}
function edit(issue) {
    if (editing) return;
    editing = issue || {};
    form.reset();
    for (const input of form.elements) if (input.name && issue) {
        if (input.type === 'checkbox') input.checked = issue.closed;
        else input.value = issue[input.name];
    }
    $('issue-error').textContent = '';
    form.hidden = false;
    create.disabled = true;
    content.querySelectorAll('button').forEach(button => { button.disabled = true; });
    form.elements.namedItem('title').focus();
}
function cancel() {
    editing = null;
    form.hidden = true;
    create.disabled = false;
    content.querySelectorAll('button').forEach(button => { button.disabled = false; });
    create.focus();
}
form.onsubmit = async event => {
    event.preventDefault();
    const submit = form.querySelector('[type=submit]');
    if (!editing || submit.disabled) return;
    const fields = Object.fromEntries(new FormData(form));
    const closed = fields.closed === 'on';
    if (closed && !fields.retest.trim()) {
        $('issue-error').textContent = '请先填写复测结果。';
        form.elements.namedItem('retest').focus();
        return;
    }
    submit.disabled = $('issue-cancel').disabled = true;
    try {
        const response = await fetch(panel.dataset.base, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ ...fields, closed, id: editing.id, version: editing.version, action: 'report' }) });
        if (!response.ok || !(await response.json()).saved) throw Error();
        cancel();
        await load();
    } catch {
        $('issue-error').textContent = '未保存，输入已保留。请检查内容和网络，若问题已被他人修改，请复制输入后重新核对。';
    } finally { submit.disabled = $('issue-cancel').disabled = false; }
};
$('issue-cancel').onclick = cancel;
create.onclick = () => edit();
refresh.onclick = load;
download.onclick = () => {
    if (!report) return;
    const file = node('a');
    file.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
    file.download = 'HCB-核对-' + report.contest + '-' + report.at + '.json';
    file.click();
    setTimeout(() => URL.revokeObjectURL(file.href), 10000);
};
document.addEventListener('xcpcio:sectionchange', e => {
    if (e.detail.key === 'reconcile' && !report) void load();
});
if (!panel.hidden) void load();
