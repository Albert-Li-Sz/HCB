import { detailTable, fieldCells } from './hydro-workspace-table.js';
import { $, el, field as labeled, formatTime, get, input, notify, openDialog, post, runtime } from './hydro-manage-common.js';

import { openManagementPanel } from './management-panel.js';
import { mediaSection } from './hydro-media-section.js';
import { helpTip, ratioMeter } from './hydro-ui.js';

function field(label, control) {
    control.setAttribute('aria-label', label);
    return labeled(label, control);
}

const names = { clipScreen: '片段 · 屏幕', clipWebcam: '片段 · 摄像头', archiveScreen: '留档 · 屏幕', archiveWebcam: '留档 · 摄像头' };
const streams = { screen: '屏幕', webcam: '摄像头' };
const kinds = { clip: '提交片段', archive: '全程留档', reaction: '反应视频' };
const clipStates = { requested: '等待上传', uploading: '上传中', ready: '已就绪', partial: '部分缺失', missing: '缺失' };
const reasons = { offline: '设备离线', evicted: '超出缓存', failed: '上传失败', closed: '窗口已关闭' };
const grades = { pass: '达标', marginal: '勉强', unknown: '数据不足', fail: '未达标' };
const presets = { low: '低', standard: '标准', high: '高', archiveHd: '高清留档', custom: '自定义' };
const verdicts = ['等待', 'AC', 'WA', 'TLE', 'MLE', 'OLE', 'RE', 'CE', 'SE', '已取消'];
const recordings = runtime.base + '/recordings';
const tests = runtime.base + '/tests';
const bytes = (n) => !Number.isFinite(n) ? '—' : n < 1e6 ? (n / 1000).toFixed(1) + ' kB' : n < 1e9 ? (n / 1e6).toFixed(1) + ' MB' : (n / 1e9).toFixed(2) + ' GB';
const num = (n) => Number.isFinite(n) ? n.toFixed(2) : '—';
const percent = (n) => Number.isFinite(n) ? (n * 100).toFixed(1) + '%' : '—';
const button = (label, click, style = '') => el('button', { type: 'button', class: 'button ' + style, text: label, onclick: click });
const select = (rows, selected) => el('select', { class: 'select' }, ...rows.map(([v, label]) => new Option(label, v, false, String(selected) === String(v))));
const options = (obj) => Object.entries(obj);
const labelCheck = (label, checked) => { const c = el('input', { type: 'checkbox', checked }); return [el('label', { class: 'checkbox' }, c, label), c]; };
const status = () => el('p', { class: 'resolver-muted', role: 'status', hidden: true });
const group = (title, ...children) => mediaSection(title, children);
const toolbar = (...children) => el('div', { class: 'record-toolbar' }, ...children);
const table = (labels, rows, empty) => el('div', { class: 'manage-scroll' }, el('table', { class: 'data-table' },
    el('thead', {}, el('tr', {}, ...labels.map((label) => el('th', { text: label })))),
    el('tbody', {}, ...(rows.length ? rows.map((row) => el('tr', {}, ...row.map((cell) => el('td', {}, cell))))
        : [el('tr', {}, el('td', { class: 'manage-empty', colspan: labels.length, text: empty }))]))));
async function operate(path, operation, payload) {
    const response = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation, payload: JSON.stringify(payload) }) });
    let body = {};
    try { body = await response.json(); } catch { /* Proxy or gateway error pages may not be JSON. */ }
    if (!response.ok || body.error) throw new Error(body.error?.message || (typeof body.error === 'string' ? body.error : '') || `操作失败（HTTP ${response.status}）`);
    return body;
}
const time = (s) => new Date(s).getTime();
const teamName = (state, uid) => state.teams.find((t) => t.uid === Number(uid))?.name || ('UID ' + uid);
const teamChoices = (state, extra = []) => [...new Set([...state.teams.map((t) => t.uid), ...extra])].map((uid) => [String(uid), teamName(state, uid)]);

const codecLabels = { hevc: 'H.265', av1: 'AV1', h264: 'H.264', vp9: 'VP9', vp8: 'VP8' };
function segmentDescription(segment) {
    const q = segment.quality;
    if (!q) return '';
    return [codecLabels[q.codec], q.width && q.height ? q.width + ' × ' + q.height : ''].filter(Boolean).join(' · ');
}

function player(rows) {
    return el('p', { text: rows.length ? rows.length + ' 段 · 请在 HCB Desktop 的录像回放中查看' : '没有可用的录像' });
}

function integrityPanel(data, state) {
    const duration = ms => ms > 0 ? (ms / 1000).toLocaleString('zh-CN', { maximumFractionDigits: 3 }) + ' 秒' : '—';
    const message = status();
    const download = button('导出全场报告', async () => {
        download.disabled = true;
        message.hidden = true;
        try {
            const csv = ['队伍 UID,来源,收到段数,字节数,缺段数,缺失毫秒,已补齐毫秒,最后回执 UTC,缺失区间 UTC,已补齐区间 UTC'];
            const ranges = rows => rows.map(r => new Date(r.from).toISOString() + ' ~ ' + new Date(r.to).toISOString()).join(' | ');
            let after;
            do {
                const batch = await get({ view: 'integrity', after }, recordings + '/data');
                if (!batch.ended || !Array.isArray(batch.integrity)) throw new Error('请在赛后使用新版插件导出');
                const bySource = new Map();
                for (const gap of batch.gaps) {
                    const key = gap.teamUid + '/' + gap.stream;
                    if (!bySource.has(key)) bySource.set(key, []);
                    bySource.get(key).push(gap);
                }
                for (const row of batch.integrity) {
                    const holes = bySource.get(row.teamUid + '/' + row.stream) || [];
                    csv.push([row.teamUid, streams[row.stream], row.count, row.bytes, row.missingCount, row.missingMs, row.restoredMs,
                        row.lastReceipt ? new Date(row.lastReceipt).toISOString() : '', ranges(holes), ranges(row.restored)].join(','));
                }
                if (batch.next !== null && (!Number.isSafeInteger(batch.next) || batch.next <= after)) throw new Error('报告分页失败，请刷新后重试');
                after = batch.next;
            } while (after !== null);
            if (csv.length === 1) throw new Error('本场没有可核对的留档');
            const file = new Blob(['\ufeff' + csv.join('\r\n')], { type: 'text/csv;charset=utf-8' });
            const href = URL.createObjectURL(file);
            const a = document.createElement('a');
            a.href = href;
            a.download = 'HCB-录像完整性-' + new Date().toISOString().slice(0, 10) + '.csv';
            a.click();
            setTimeout(() => URL.revokeObjectURL(href), 10000);
            notify(message, '已导出 ' + (csv.length - 1) + ' 路录像记录');
        } catch (error) { notify(message, error.message, true); }
        finally { download.disabled = false; }
    });
    download.disabled = !data.ended;
    const rows = data.integrity.map(r => [
        teamName(state, r.teamUid), streams[r.stream], String(r.count),
        el('span', { class: r.missingMs ? 'record-warn' : 'record-ok',
            text: r.missingMs ? r.missingCount + ' 处 · ' + duration(r.missingMs) : r.count ? '未发现缺段' : '等待回执' }),
        duration(r.restoredMs), r.lastReceipt ? formatTime(r.lastReceipt) : '—',
    ]);
    return group('录像完整性', el('div', { class: 'record-toolbar record-report' }, download, el('span', { class: 'resolver-muted',
        text: data.ended ? '报告包含全场所有队伍，时间按 UTC 导出。' : '核对至 ' + formatTime(data.checkedUntil) + '，为在途分段预留 90 秒。赛后可导出。' })),
    el('p', { class: 'resolver-muted', text: '按当前留档设置核对比赛时段。中途启停、换机或清理过录像时，请对照时间轴复核。已补齐时长按曾报告缺段、现已收到录像的时段计算。' }),
    message, table(['队伍', '来源', '已收段数', '缺段', '已补齐', '最后回执'], rows, '当前没有留档记录'));
}

function showRecordings(panel, state, data, query, reload) {
    const { clips = [], segments = [], gaps = [], usage = [] } = data;
    const byId = new Map(segments.map((s) => [s.id || s._id, s]));
    const team = select([['', '全部队伍'], ...teamChoices(state, clips.map((c) => c.teamUid))], query.teamUid || '');
    const pid = select([['', '全部题目'], ...[...new Set(clips.map((c) => c.pid))].map((p) => [p, p])]);
    const verdict = select([['', '全部结果'], ...[...new Set(clips.map((c) => c.status))].map((s) => [s, verdicts[s] || s])]);
    const phase = select([['', '全部状态'], ...options(clipStates)]);
    const list = el('div');
    const update = () => {
        const items = clips.filter((c) => (!team.value || c.teamUid === +team.value) && (!pid.value || c.pid === +pid.value)
            && (!verdict.value || c.status === +verdict.value) && (!phase.value || c.state === phase.value));
        list.replaceChildren(table(['提交时间', '队伍', '题目', '结果', '录像状态', '回看'], items.map((c) => [
            formatTime(c.submittedAt), teamName(state, c.teamUid), String(c.pid), (c.firstSolve ? '一血 · ' : '') + (verdicts[c.status] || c.status), clipStates[c.state] || c.state,
            el('button', { type: 'button', class: 'button', text: '查看', 'data-rid': c.rid, onclick: () => openDialog({ title: '提交片段 · ' + teamName(state, c.teamUid), confirm: '完成', body: [
                el('p', { text: formatTime(c.windowStart) + ' 至 ' + formatTime(c.windowEnd) + (c.reason ? ' · ' + (reasons[c.reason] || c.reason) : '') }),
                ...Object.entries(c.streams || {}).map(([stream, track]) => group(streams[stream], player(track.segments.map((id) => byId.get(id)).filter(Boolean), time(c.windowStart), time(c.windowEnd)),
                    ...(track.missing || []).map((g) => el('p', { class: 'resolver-muted', text: '缺段 ' + formatTime(g.from) + ' 至 ' + formatTime(g.to) })))),
            ] }) }),
        ]), '没有符合条件的提交片段'));
    };
    team.onchange = () => reload({ teamPage: 1, teamUid: team.value });
    for (const control of [pid, verdict, phase]) control.onchange = update;
    update();
    const archive = segments.filter((s) => s.kind === 'archive');
    const startAt = time(state.contest?.beginAt), endAt = time(state.contest?.endAt);
    const timeline = el('div', { class: 'record-timeline' });
    const archiveTeams = [...new Set([...archive, ...gaps].map((s) => s.teamUid))];
    for (const uid of archiveTeams) {
        const tracks = Object.fromEntries(Object.keys(streams).map((stream) => [stream,
            archive.filter((s) => s.teamUid === uid && s.stream === stream).sort((a, b) => time(a.startAt) - time(b.startAt))]));
        for (const stream of Object.keys(streams)) {
            const rows = tracks[stream];
            const holes = gaps.filter((s) => s.teamUid === uid && s.stream === stream);
            if (!rows.length && !holes.length) continue;
            const starts = [...rows.map((r) => time(r.startAt)), ...holes.map((g) => time(g.from))];
            const ends = [...rows.map((r) => time(r.endAt)), ...holes.map((g) => time(g.to))];
            const from = Math.min(...starts, Number.isFinite(startAt) ? startAt : Infinity);
            const to = Math.max(...ends, Number.isFinite(endAt) ? endAt : -Infinity);
            const strip = el('div', { class: 'record-lane' });
            const band = (a, b, title, isGap, click) => {
                const range = Math.max(1, to - from);
                strip.append(el(isGap ? 'span' : 'button', { type: isGap ? null : 'button', class: isGap ? 'record-gap' : 'record-segment', title, 'aria-label': title,
                    style: 'left:' + (a - from) * 100 / range + '%;width:' + (b - a) * 100 / range + '%', onclick: click }));
            };
            rows.forEach((r) => band(time(r.startAt), time(r.endAt), [formatTime(r.startAt), bytes(r.bytes), segmentDescription(r)].filter(Boolean).join(' · '), false, (e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const pos = e.detail && rect.width ? Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) : 0;
                const at = Math.min(time(r.endAt) - 1, time(r.startAt) + (time(r.endAt) - time(r.startAt)) * pos);
                const panels = Object.entries(tracks).filter(([, entries]) => entries.length).map(([name, entries]) => {
                    const index = entries.findIndex((s) => time(s.startAt) <= at && time(s.endAt) > at);
                    return group(streams[name], index < 0 ? el('p', { text: '此时没有该路录像' }) : player(entries.slice(index), at));
                });
                openDialog({ title: '留档 · ' + teamName(state, uid), confirm: '完成', body: panels });
            }));
            holes.forEach((g) => band(time(g.from), time(g.to), formatTime(g.from) + ' 至 ' + formatTime(g.to) + ' · ' + (reasons[g.reason] || '缺段'), true));
            const source = data.integrity?.find(row => row.teamUid === uid && row.stream === stream);
            for (const r of source?.restored || []) {
                const range = Math.max(1, to - from);
                strip.append(el('span', { class: 'record-restored', title: formatTime(r.from) + ' 至 ' + formatTime(r.to) + ' · 已补齐',
                    style: 'left:' + (r.from - from) * 100 / range + '%;width:' + (r.to - r.from) * 100 / range + '%' }));
            }
            timeline.append(el('div', {}, el('strong', { text: teamName(state, uid) + ' · ' + streams[stream] }), strip));
        }
    }
    if (!archiveTeams.length) timeline.append(el('p', { class: 'manage-empty', text: '暂无留档' }));
    const cleanKind = select([['', '全部类型'], ...options(kinds)]), cleanTeam = select([['', '全部队伍'], ...teamChoices(state, usage.map((u) => u.teamUid))]);
    const from = input({ type: 'datetime-local' }), to = input({ type: 'datetime-local' }), message = status();
    async function clean(all) {
        const payload = all ? { all: true } : { ...(cleanKind.value ? { kind: cleanKind.value } : {}), ...(cleanTeam.value ? { teamUid: +cleanTeam.value } : {}),
            ...(from.value ? { from: time(from.value) } : {}), ...(to.value ? { to: time(to.value) } : {}) };
        if (!all && !Object.keys(payload).length) { notify(message, '请先选定清理范围，或使用删除本场全部录像。', true); return; }
        try {
            const review = await operate(recordings, 'preview_delete', payload);
            const title = input({ required: true, autocomplete: 'off' });
            openDialog({ title: all ? '删除本场全部录像' : '确认删除选定录像', confirm: '永久删除',
                body: [el('p', { text: '将永久删除 ' + review.count + ' 个文件（' + bytes(review.bytes) + '）。' }),
                    ...(all ? [detailTable([fieldCells('输入比赛名称确认：' + runtime.title, title)], '清理确认')] : [])],
                submit: async () => {
                    if (all && title.value !== runtime.title) throw new Error('比赛名称不匹配');
                    const result = await operate(recordings, 'delete', { ...payload, confirmation: review.confirmation, ...(all ? { title: title.value } : {}) });
                    await reload();
                    const summary = `已删除 ${result.deleted} 个文件，跳过 ${result.skipped || 0} 个，删除未确认 ${result.failed || 0} 个。`;
                    if (result.skipped || result.failed) throw new Error(summary + '请重新预览后重试。');
                    notify(message, summary);
                } });
        } catch (error) { notify(message, error.message, true); }
    }
    const currentPage = data.teamPage || 1, totalPages = data.teamPages || 1;
    const previous = button('上一页队伍', () => reload({ teamPage: currentPage - 1 }));
    const next = button('下一页队伍', () => reload({ teamPage: currentPage + 1 }));
    previous.disabled = currentPage <= 1; next.disabled = currentPage >= totalPages;
    const page = !query.teamUid && totalPages > 1 ? toolbar(previous, el('span', { text: currentPage + ' / ' + totalPages + ' 页' }), next) : null;
    panel.replaceChildren(group('提交片段', detailTable([fieldCells('队伍', team), fieldCells('题目', pid), fieldCells('结果', verdict), fieldCells('状态', phase)], '录像筛选'),
        button('刷新', () => reload()), page, list),
        ...(data.integrity?.length ? [integrityPanel(data, state)] : []),
        group('留档时间轴', toolbar(el('span', { class: 'record-key record-key--restored' }, '已补齐'), el('span', { class: 'record-key' }, '有录像'), el('span', { class: 'record-key record-key--gap' }, '缺段'), helpTip('留档回看', '选择时间段可检查片段覆盖，回放请使用 HCB Desktop。')), timeline),
        group('存储用量', el('p', { text: '已用 ' + bytes(usage.reduce((s, r) => s + r.bytes, 0)) + (Number.isFinite(data.freeBytes) ? ' · 磁盘可用 ' + bytes(data.freeBytes) : '') }),
            table(['队伍', '类型', '文件数', '用量'], usage.map((r) => [teamName(state, r.teamUid), kinds[r.kind] || r.kind, String(r.count), bytes(r.bytes)]), '尚无录像文件')),
        ...(data.canClean ? [group('清理录像', detailTable([fieldCells('类型', cleanKind), fieldCells('队伍', cleanTeam), fieldCells('起始时间', from), fieldCells('结束时间', to)], '清理范围'),
            toolbar(button('预览删除范围', () => clean(false)), button('删除本场全部录像', () => clean(true), 'manage-danger')), message)] : []));
}

export async function mountRecordingSettings(panel, captureBase) {
    panel.replaceChildren(el('p', { class: 'resolver-muted', text: '加载中…' }));
    try {
        const state = await get({}, captureBase + '/data');
        const data = state.settings.monitorOnly || state.allowRecordings === false
            ? await post('capacity', {}, captureBase) : await get({ view: 'settings' }, captureBase + '/recordings/data');
        showSettings(panel, state, data, captureBase, (title, ...nodes) => el('section', { class: 'manage-group' }, el('h3', { text: title }), ...nodes));
    } catch (error) {
        panel.replaceChildren(el('p', { role: 'alert', text: error.message }), button('重试', () => mountRecordingSettings(panel, captureBase)));
    }
}

function recordingAccess(state, reload, dirty) {
    const content = el('div', {}, el('p', { text: '未开启的录制方式可以在这里单独开启并配置。' }));
    for (const [flag, key, name] of [['allowArchive', 'recording', '全程录制'], ['allowClips', 'reactions', '反应视频']]) {
        if (state[flag] !== false) continue;
        const href = runtime.base.replace(/\/live\/capture$/, '/control') + '?setup=' + key + '#recording';
        content.append(el('a', { class: 'button', href, 'aria-haspopup': 'dialog', 'data-no-instant': true,
            text: '开启' + name, onclick: event => {
                if (!dirty()) return openManagementPanel(event, { onClose: reload });
                event.preventDefault();
                message.textContent = '请先保存或放弃未保存的录制设置。';
            } }));
    }
    const message = el('p', { role: 'status' });
    content.append(message);
    return content;
}

function showSettings(panel, state, data, captureBase = runtime.base, settingsGroup = group, reload = () => mountRecordingSettings(panel, captureBase)) {
    const recording = structuredClone(state.settings.recording);
    const venue = recording.planning.venue;
    const watchOnly = state.settings.monitorOnly || state.allowRecordings === false;
    let savedRecording = structuredClone(recording);
    let versions = state.versions;
    const message = status(), estimate = el('div', { role: 'status', class: 'record-budget', 'aria-live': 'polite' });
    let pending = 0, revision = 0;
    function displayPlan(info, measured = data.measured, measuredPeak = data.measuredPeak, plan = data.venue, free = data.freeBytes) {
        const total = Object.values(info.sources).reduce((sum, n) => sum + n, 0);
        const pct = info.utilization;
        const utilization = el('span', { class: 'record-utilization' }, '峰值占上行 ',
            ratioMeter('峰值占上行', pct == null ? null : pct * 100, { tone: pct < .6 ? 'ok' : pct <= .8 ? 'warn' : 'bad' }),
            helpTip('峰值占上行', '预计峰值带宽除以赛场上行带宽。超过 100% 时可能出现上传积压。'));
        estimate.removeAttribute('aria-busy');
        const details = '比赛 ' + (data.stats.seconds / 3600).toFixed(1) + ' 小时' +
            (recording.clips.enabled ? ' · 提交片段' + (info.real ? '按实际提交速度推算' : '按每队提交数估算') : '');
        estimate.replaceChildren(el('h3', { text: '录像用量' }), el('p', { text: details }),
            toolbar(el('strong', { text: '录像平均 ' + num(info.averageMbps) + ' Mbps' }), el('strong', { text: '录像峰值 ' + num(info.peakMbps) + ' Mbps' + (measuredPeak ? ' · 实测峰值系数 ' + num(measuredPeak) : '') }), utilization,
                el('strong', { text: '预计存储 ' + bytes(info.storageBytes) })),
            Number.isFinite(free) ? el('p', { class: (plan?.diskBytes ?? info.storageBytes) > free ? 'manage-error' : '', text: '磁盘可用 ' + bytes(free) }) : document.createTextNode(''),
            table(['来源', '预计用量', '占比', '码率'], Object.entries(info.sources).map(([key, n]) => [names[key], bytes(n), ratioMeter(names[key] + '存储占比', total ? n / total * 100 : null),
                measured?.[key] ? num(measured[key]) + ' kbps · 按实测' : '按设置']), ''));
        if (watchOnly) estimate.replaceChildren();
        else if (!recording.archive.enabled && !recording.clips.enabled)
            estimate.replaceChildren(el('p', { text: '全程留档和提交片段都已关闭，本次估算只含实时画面。' }));
        if (!plan) return;
        const summary = (plan.people ? '预计 ' + plan.people + ' 人 · ' : '') + plan.teams + ' 队' +
            (plan.planned ? '（当前报名 ' + plan.registered + ' 队）' : '') + ' · ' + plan.stations + ' 台并发' +
            (plan.auto ? '（按队伍数估算）' : '') + ' · 同时监看 ' + plan.sources + ' 路 · 每路 ' + plan.viewers + ' 个观看端';
        const detailsBySource = (plan.feeds || []).filter(f => f.streams)
            .map(f => f.name + ' ' + f.streams + ' 路 × ' + f.kbps + ' kbps').join('，');
        const capacity = (label, ratio) => ratio == null ? null : el('span', { class: 'record-utilization' },
            label, ratioMeter(label, ratio * 100, { tone: ratio > 1 ? 'bad' : ratio > .8 ? 'warn' : 'ok' }));
        const network = toolbar(el('strong', { text: '建议上行 ' + num(plan.requiredMbps) + ' Mbps' }),
            el('strong', { text: plan.relay ? 'Relay 出口 ' + num(plan.relayOutMbps) + ' Mbps' : '实时画面直连' }),
            plan.diskBytes ? el('strong', { text: '建议可用空间 ' + bytes(plan.diskBytes) }) : null);
        estimate.prepend(el('h3', { text: '准备多少带宽和空间' }), el('p', { text: summary }), network,
            plan.utilization != null || plan.outputLoad != null ? toolbar(capacity('预计占用上行', plan.utilization),
                capacity('占用 Relay 出口', plan.outputLoad)) : '',
            el('p', { text: (detailsBySource ? detailsBySource + '。' : '') + '实时上行 ' + num(plan.liveMbps) + ' Mbps，加录像峰值后预留 ' + plan.reserve + '%。' +
                (plan.diskBytes ? '空间另含 2 GiB 停写保护。' : '') +
                (plan.rear ? '后置只供监考，不录制、不公开。' : '') }),
            plan.warnings.length ? el('ul', { class: 'record-budget-checks' },
                ...plan.warnings.map(text => el('li', { text }))) : '',
            Number.isFinite(free) && plan.diskBytes > free ? el('p', { class: 'manage-error', text: '当前节点空间不足，请调整码率或更换节点再试录。' }) : '');
        estimate.dataset.stations = String(plan.stations);
    }
    const warnOnLeave = (event) => event.preventDefault();
    function trackDraft() {
        const dirty = JSON.stringify(recording) !== JSON.stringify(savedRecording);
        form.toggleAttribute('data-dirty', dirty);
        if (dirty) window.addEventListener('beforeunload', warnOnLeave);
        else window.removeEventListener('beforeunload', warnOnLeave);
        return dirty;
    }
    function changed() {
        const dirty = trackDraft();
        notify(message, dirty ? '有未保存的录制设置' : '');
        const discard = form.querySelector('[data-recording-reload]');
        discard.hidden = !dirty;
        discard.textContent = '放弃修改';
        const index = ++revision;
        estimate.setAttribute('aria-busy', 'true');
        delete estimate.dataset.stations;
        clearTimeout(pending);
        pending = setTimeout(async () => {
            try {
                const result = watchOnly
                    ? await post('capacity', { recording: { planning: recording.planning } }, captureBase)
                    : await post('estimate', { recording }, captureBase + '/recordings');
                if (index === revision) displayPlan(result.estimate, result.measured, result.measuredPeak, result.venue, result.freeBytes);
            }
            catch (error) {
                if (index !== revision) return;
                estimate.removeAttribute('aria-busy');
                estimate.replaceChildren(el('p', { class: 'manage-error', text: error.message }));
            }
        }, 180);
    }
    const numberField = (label, obj, key, min, max, step = '1', nullable = false) => {
        const node = input({ type: 'number', value: obj[key] ?? '', min, max, step, required: !nullable });
        if (key === 'teams' || key === 'stations') node.placeholder = key === 'teams' ? '按报名数' : '按队伍数';
        node.oninput = () => { obj[key] = nullable && node.value === '' ? null : node.valueAsNumber; changed(); };
        return field(label, node);
    };
    const toggle = (label, obj, key) => {
        const [node, check] = labelCheck(label, obj[key]);
        check.onchange = () => { obj[key] = check.checked; changed(); };
        return node;
    };
    function qualityRow(kind, stream) {
        const obj = recording[kind], source = (kind === 'clips' ? 'clip' : kind) + (stream === 'screen' ? 'Screen' : 'Webcam');
        const choices = data.presets[source];
        const root = el('div', { class: 'record-quality' });
        const preset = select([...(stream === 'webcam' ? [['', '关闭']] : []), ...Object.keys(choices).map((key) => [key, presets[key] || key]), ['custom', presets.custom]], obj[stream]?.preset || '');
        const inputs = el('div', { class: 'record-toolbar' });
        const fields = () => {
            inputs.replaceChildren(); const q = obj[stream]; if (!q) return;
            if (q.preset === 'custom') inputs.append(numberField('高度 / px', q, 'height', 120, 2160), numberField('帧率 / fps', q, 'fps', 0.1, 60, '0.1'), numberField('码率 / kbps', q, 'kbps', 10, 20000));
            else inputs.append(el('span', { text: q.height + 'p · ' + q.fps + ' fps · ' + q.kbps + ' kbps' }));
            if (stream === 'webcam' && !state.settings.webcam) {
                inputs.append(el('small', { class: 'resolver-muted', text: '当前未采集摄像头。可在采集设备的采集设置中开启。' }));
                return;
            }
            if (q.preset === 'archiveHd') inputs.append(helpTip(names[source] + '编码', '依次尝试 H.265、AV1、H.264。首段最长 2 秒，之后每 60 秒分段。'));
        };
        preset.onchange = () => {
            const value = preset.value;
            if (!value) obj[stream] = null;
            else {
                const old = obj[stream];
                const [height, fps, kbps] = choices[value] || (old ? [old.height, old.fps, old.kbps] : choices.standard);
                obj[stream] = { preset: value, height, fps, kbps };
            }
            fields(); changed();
        };
        fields(); root.append(field(names[source], preset), inputs);
        return root;
    }
    const scope = select(options({ all: '所有判完的提交', accepted: '只录通过', first: '只录一血' }), recording.clips.scope);
    scope.onchange = () => { recording.clips.scope = scope.value; changed(); };
    const form = el('form');
    function settingsSection(title, rows, ...extra) {
        const fields = settingsGroup === group ? [detailTable(rows, title)] : rows.map(([, control]) => control);
        return settingsGroup(title, ...fields, ...extra);
    }
    if (settingsGroup === group && state.canManageFeatures && (state.allowClips === false || state.allowArchive === false)) {
        form.append(recordingAccess(state, reload, () => form.hasAttribute('data-dirty')));
    }
    if (state.settings.monitorOnly) form.append(el('p', { text: '当前处于仅监考模式。录制授权已关闭，仍可估算监看带宽。' }));
    if (!watchOnly && state.allowClips !== false) form.append(settingsSection('提交片段', [
        ['录制', toggle('录制提交片段', recording.clips, 'enabled')],
        ['片段范围', toolbar(field('录制范围', scope), numberField('提交前 / 秒', recording.clips, 'beforeSeconds', 0, 120),
            numberField('通过后 / 秒', recording.clips, 'afterAcceptedSeconds', 0, 120), numberField('其他结果后 / 秒', recording.clips, 'afterOtherSeconds', 0, 120))],
        ['屏幕', qualityRow('clips', 'screen')], ['摄像头', qualityRow('clips', 'webcam')],
    ]));
    if (!watchOnly && state.allowArchive !== false) form.append(settingsSection('全程留档', [
        ['录制', toggle('录制全程留档', recording.archive, 'enabled')],
        ['屏幕', qualityRow('archive', 'screen')], ['摄像头', qualityRow('archive', 'webcam')],
        ['上传', toggle('上传积压时自动降低画质', recording, 'autoDowngrade')],
    ]));
    const watch = (name, count, rate) => toolbar(numberField('同时监看' + name + '路数', venue, count, 0, 1000000, '1', true),
        numberField('每路' + name + ' / kbps', venue, rate, 1, 100000, 'any'));
    form.append(settingsSection('带宽与存储', [
        ...(venue ? [
            ['场地规模', toolbar(numberField('预计人数', venue, 'people', 1, 1000000, '1', true),
                numberField('预计队数', venue, 'teams', 1, 1000000, '1', true),
                numberField('并发机位', venue, 'stations', 1, 1000000, '1', true),
                helpTip('并发机位', '队数取预计和已报名中的较大值。填预计队数后，提交片段预算取预估和实测中的较高值。并发机位按同时答题的电脑数，一队共用一台只计 1 台，留空按队伍数。'))],
            ['监看屏幕', watch('屏幕', 'screens', 'screenKbps')],
            ...(data.venue?.webcam ? [['正面画面', watch('正面', 'fronts', 'frontKbps')]] : []),
            ...(data.venue?.rear ? [['后置画面', watch('后置', 'rears', 'rearKbps')]] : []),
            ['画面分发', toolbar(numberField('每路观看端数', venue, 'viewers', 1, 10000),
                numberField('Relay 出口 / Mbps', venue, 'relayOutMbps', .01, 1e6, 'any', true),
                numberField('预留 / %', venue, 'reserve', 0, 100, 'any'),
                helpTip('监看预算', '路数填正在看的不同来源，不看填 0。码率是预算，按现场测试调整。修改这些数字不会开启采集或调整编码器。'))],
        ] : []),
        ['估算参数', toolbar(numberField('上行 / Mbps', recording.planning, 'uplinkMbps', .01, 1e6, 'any', true),
            ...watchOnly ? [] : [numberField('每队提交数', recording.planning, 'submissionsPerTeam', 0, 10000),
            numberField('每队通过数', recording.planning, 'acceptedPerTeam', 0, 10000),
            numberField('峰值系数', recording.planning, 'peakFactor', 1, 100, 'any')])],
    ], estimate),
    el('div', { class: 'xc-savebar resolver-actions' },
        el('button', { type: 'submit', class: 'button primary', text: watchOnly ? '保存容量参数' : '保存录制设置' }), message,
        el('button', { type: 'button', class: 'button', text: '重新加载', 'data-recording-reload': '', hidden: true, onclick: () => {
            if (!confirm('重新加载会放弃未保存的录制设置，确认继续？')) return;
            window.removeEventListener('beforeunload', warnOnLeave);
            form.removeAttribute('data-dirty');
            clearTimeout(pending);
            reload();
        } })));
    displayPlan(data.estimate);
    form.onsubmit = async (event) => {
        event.preventDefault();
        const submitted = structuredClone(recording);
        const patch = {};
        for (const group of ['clips', 'archive', 'planning']) {
            const changed = Object.entries(submitted[group]).filter(([key, value]) =>
                JSON.stringify(value) !== JSON.stringify(savedRecording[group][key]));
            if (changed.length) patch[group] = Object.fromEntries(changed);
        }
        if (submitted.autoDowngrade !== savedRecording.autoDowngrade) patch.autoDowngrade = submitted.autoDowngrade;
        const submit = form.querySelector('[type="submit"]');
        if (submit.disabled) return;
        submit.disabled = true;
        const discard = form.querySelector('[data-recording-reload]');
        discard.disabled = true;
        try {
            if (Object.keys(patch).length) {
                const result = await post('settings', { settings: { recording: patch }, versions }, captureBase);
                state.versions = versions = result.versions;
                form.dispatchEvent(new CustomEvent('xcpcio-recording-saved', { bubbles: true, detail: versions?.recording }));
                state.settings = result.settings;
            }
            submit.textContent = watchOnly ? '保存容量参数' : '保存录制设置';
            savedRecording = submitted;
            const dirty = trackDraft();
            discard.hidden = !dirty;
            discard.textContent = '放弃修改';
            notify(message, dirty ? '仍有未保存的录制设置' : watchOnly ? '容量参数已保存' : '录制设置已保存');
        } catch (error) {
            notify(message, '保存失败，输入已保留。' + error.message, true);
            submit.textContent = '重试保存';
            discard.textContent = '重新加载';
            discard.hidden = false;
        } finally { submit.disabled = discard.disabled = false; }
    };
    panel.replaceChildren(form);
    return form;
}

function reportView(state, test) {
    const deviceName = (id) => state.devices.find((d) => d.id === id)?.name || id;
    const summary = test.summary;
    const body = el('div');
    const recommended = summary?.recommended === 'archiveHd' ? '已启用的留档通道选高清留档，提交片段选高档' : presets[summary?.recommended];
    if (summary) body.append(el('p', { text: '峰值 ' + num(summary.peakMbps) + ' Mbps · P95 ' + num(summary.p95Mbps) + ' Mbps · 最大积压 ' + bytes(summary.maxBacklog) + ' · 失败率 ' + percent(summary.failureRate) }),
        el('p', { text: (summary.passed ? '本次测试达标' : '本次测试未达标') + (summary.recommended ? ' · 建议画质 ' + recommended : '')
            + (summary.failedDevices?.length ? ' · 待检查设备 ' + summary.failedDevices.map(deviceName).join('、') : '') }));
    if (test.storage) body.append(el('p', { text: '存储实测 · 写入 ' + num(test.storage.writeMBps) + ' MB/s · 读回 ' + num(test.storage.readMBps) + ' MB/s' }));
    if (test.storageError) body.append(el('p', { class: 'manage-error', text: '存储测试失败：' + test.storageError }));
    const series = test.series || [];
    if (series.length) {
        const plot = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        plot.setAttribute('viewBox', '0 0 600 110'); plot.setAttribute('role', 'img'); plot.setAttribute('aria-label', '每秒接收带宽曲线');
        const max = Math.max(1, ...series.map((s) => s.mbps));
        const line = document.createElementNS(plot.namespaceURI, 'polyline');
        line.setAttribute('points', series.map((p, i) => (i * 600 / Math.max(1, series.length - 1)) + ',' + (106 - 102 * p.mbps / max)).join(' '));
        line.setAttribute('fill', 'none'); line.setAttribute('stroke', 'currentColor'); line.setAttribute('stroke-width', '2');
        plot.append(line); body.append(el('figure', { class: 'record-chart' }, plot,
            el('figcaption', { text: '每秒接收带宽 · 纵轴 0–' + num(max) + ' Mbps · 最近一秒写入 ' + num(series.at(-1).writeMBps) + ' MB/s' })));
    }
    body.append(table(['设备', '已上传', '积压', '失败', '掉帧', 'CPU 压力', '吞吐 / Mbps', '实际码率 / kbps', '判定与建议'],
        (test.targets || []).map((id) => {
            const d = test.devices[id] || {};
            const rates = Object.entries(d.bitrates || {}).map(([k, v]) => names[k] + ' ' + num(v)).join('、');
            return [deviceName(id), bytes(d.bytes), bytes(d.backlogBytes), String(d.failures ?? '—'), ratioMeter('丢帧率', d.dropRate == null ? null : d.dropRate * 100), d.pressure || '—',
                num(d.throughputMbps), [rates, codecLabels[d.archiveScreenCodec] && '留档屏幕 ' + codecLabels[d.archiveScreenCodec],
                    codecLabels[d.archiveWebcamCodec] && '留档摄像头 ' + codecLabels[d.archiveWebcamCodec]].filter(Boolean).join(' · ') || '—', d.recordingError || (grades[d.grade] || '等待上报') + (d.recommendation === 'low' ? ' · 建议低档' : '')];
        }), '没有设备报告'));
    return body;
}

function showTests(panel, state, data) {
    const online = state.devices.filter((d) => d.online);
    const selected = online.map((d) => [d.id, ...labelCheck(d.name, false)]);
    const minutes = input({ type: 'number', min: 3, max: 15, value: 3 });
    const interval = input({ type: 'number', min: 5, max: 3600, value: 180 });
    const mode = select([['normal', '按比赛设置'], ['peak', '模拟峰值']]);
    const message = status(), reports = el('div');
    async function run(operation, payload) {
        try {
            const result = await operate(tests, operation, payload);
            notify(message, result.storage ? '50 MB 写入 ' + num(result.storage.writeMBps) + ' MB/s · 读回 ' + num(result.storage.readMBps) + ' MB/s' : '测试已发起');
            await refresh();
        } catch (error) { notify(message, error.message, true); }
    }
    const renderReports = ({ tests: rows }) => {
        const open = new Set([...reports.querySelectorAll('details[open]')].map((n) => n.dataset.report));
        reports.replaceChildren(...rows.map((t, i) => el('details', { class: 'manage-group', 'data-report': t._id, open: open.has(t._id) || i === 0 },
            el('summary', { text: formatTime(t.startedAt) + ' · ' + (t.kind === 'venue' ? '全场压力测试' : t.kind === 'storage' ? '存储测试' : '设备自检') + ' · ' + (t.endedAt ? '已结束' : '进行中') + (t.currentRoute === false ? ' · 历史线路' : '') }), reportView(state, t))));
        if (!rows.length) reports.append(el('p', { class: 'manage-empty', text: '尚无测试报告' }));
    };
    const refresh = async () => { try { renderReports(await get({}, tests)); } catch (error) { notify(message, error.message, true); } };
    renderReports(data);
    if (!state.relay?.online) {
        panel.replaceChildren(group('录像测试', detailTable([
            ['HCB Relay', state.relay?.enabled ? '连接异常，等待重连' : '未接入，实时观看可直连'],
            ['试录和存储测试', '请联系系统管理员连接视频中转，然后刷新本页。'],
        ], '录像测试条件')), message, group('测试报告', button('刷新报告', refresh), reports));
        return refresh;
    }
    panel.replaceChildren(group('设备自检', helpTip('设备自检', '按当前画质试录并上传各路视频，约 30 秒。留空时测试全部在线设备。'),
        toolbar(...selected.map(([, label]) => label)), button('开始设备自检', () => run('start', { kind: 'device', deviceIds: selected.filter(([, , check]) => check.checked).map(([id]) => id) }))),
    group('全场压力测试', detailTable([fieldCells('测试时长 / 分钟', minutes), fieldCells('每队模拟提交间隔 / 秒', interval), fieldCells('方式', mode)], '压力测试参数'),
        toolbar(button('开始全场压力测试', () => run('start', { kind: 'venue', durationSeconds: minutes.valueAsNumber * 60, intervalSeconds: interval.valueAsNumber, mode: mode.value }), 'primary'),
            button('测试存储写入与读回', () => run('storage', {})))), message, group('测试报告', button('刷新报告', refresh), reports));
    return refresh;
}

export function installRecordingTabs(state, loadCapture) {
    const root = $('manage-root');
    const extra = $('record-panel');
    const nav = $('record-tabs');
    let generation = 0, timer, settingsForm, captureRequest;
    const buttons = new Map();
    const query = { teamPage: 1, teamLimit: 12, teamUid: '' };
    async function open(key, reload = false) {
        const current = ++generation;
        clearInterval(timer);
        for (const [id, item] of buttons) {
            item.classList.toggle('active', id === key);
            item.tabIndex = id === key ? 0 : -1;
            if (id === key) item.setAttribute('aria-current', 'page');
            else item.removeAttribute('aria-current');
            item.setAttribute('aria-selected', String(id === key));
        }
        root.hidden = key !== 'capture';
        extra.hidden = key === 'capture';
        extra.setAttribute('aria-labelledby', 'record-tab-' + key);
        const draft = key === 'settings' && settingsForm?.hasAttribute('data-dirty');
        if (!extra.hidden && !draft) extra.replaceChildren(el('p', { class: 'resolver-muted', text: '加载中…' }));
        try {
            // A deep link and subsequent tab changes must wait for the same
            // device snapshot. A second startup load invalidates the first.
            if (!state.settings || reload || captureRequest) {
                captureRequest ??= loadCapture().finally(() => { captureRequest = null; });
                await captureRequest;
            }
            if (generation !== current || extra.hidden) return;
            if (!state.settings || state.loadFailed) throw Error('未能读取采集设置，请重试。');
            if (state.allowRecordings === false && key !== 'settings') {
                if (state.canManageFeatures) extra.replaceChildren(recordingAccess(state, () => open(key, true), () => settingsForm?.hasAttribute('data-dirty')));
                else location.hash = 'capture';
                return;
            }
            if (state.settings.monitorOnly && key === 'tests') {
                extra.replaceChildren(el('p', { text: '仅监考模式已禁止录制。需要录像时请先在采集设置中解除，再单独授权。' })); return;
            }
            if (draft) {
                extra.replaceChildren(settingsForm);
                return;
            }
            const params = key === 'settings' ? { view: 'settings' } : key === 'recordings' ? { ...query, view: 'archive' } : {};
            const values = key === 'settings' && (state.allowRecordings === false || state.settings.monitorOnly)
                ? await post('capacity', {}) : await get(params, key === 'tests' ? tests : recordings + '/data');
            if (generation !== current) return;
            if (key === 'recordings') showRecordings(extra, state, values, query, (filters) => { Object.assign(query, filters); return open(key); });
            else if (key === 'settings') settingsForm = showSettings(extra, state, values, runtime.base, group, () => open(key, true));
            else {
                const refresh = showTests(extra, state, values);
                timer = setInterval(() => { if (!document.hidden && !document.querySelector('dialog[open]')) refresh(); }, 5000);
            }
        } catch (error) {
            if (generation === current) extra.replaceChildren(el('p', { class: 'manage-error', role: 'alert', text: error.message }), button('重试', () => open(key, true)));
        }
    }
    for (const [key, name] of options({ capture: '采集设备', recordings: '录像', tests: '测试', settings: '录制设置' })) {
        const node = el('a', { class: 'menu__link', href: '#' + key, role: 'tab', id: 'record-tab-' + key,
            'aria-controls': key === 'capture' ? 'manage-root' : 'record-panel', text: name });
        buttons.set(key, node);
        nav.append(el('li', { class: 'menu__item', role: 'presentation' }, node));
    }
    nav.addEventListener('keydown', event => {
        const tabs = [...buttons.values()].filter(tab => !tab.parentElement.hidden);
        const position = tabs.indexOf(event.target);
        if (position < 0) return;
        const next = { ArrowDown: (position + 1) % tabs.length, ArrowUp: (position + tabs.length - 1) % tabs.length,
            Home: 0, End: tabs.length - 1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        tabs[next].focus();
        tabs[next].click();
    });
    const fromHash = () => { const key = location.hash.slice(1); open(buttons.has(key) ? key : 'capture');
        if (key === 'network') { const details = $('capture-network'); details.dispatchEvent(new Event('hcb:expand', { bubbles: true })); details.open = true; details.scrollIntoView({ block: 'start' }); } };
    window.addEventListener('hashchange', fromHash);
    fromHash();
    return { hasDraft: () => settingsForm?.hasAttribute('data-dirty') };
}
