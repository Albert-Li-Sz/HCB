import { coveragePanel } from './hydro-capture-coverage.js';
import { detailTable, fieldCells } from './hydro-workspace-table.js';
// Contest configuration and device health. Live pictures require an authorized Desktop.
import {
    $, copyText, el, formatTime, get, input, notify, openDialog, post, runtime,
} from './hydro-manage-common.js';
import { mediaSection } from './hydro-media-section.js';
import { installRecordingTabs } from './hydro-recordings.js';
import { setupServiceLink } from './hydro-service-links.js';

const state = { devices: [], teams: [], settings: null, screenNow: false, contest: null, selected: new Set(), filter: 'all', seat: '', loadFailed: false };
const filterKey = `xcpcio-capture-filter:${runtime.base}`;
try { Object.assign(state, JSON.parse(localStorage.getItem(filterKey)) || {}); } catch { /* per-browser convenience only */ }

$('contest-title').textContent = runtime.title;
$('back-link').href = runtime.contestUrl;

const status = el('p', { class: 'resolver-muted', role: 'status', hidden: true });
const switchBox = el('div', { class: 'capture-switch', role: 'status' });
const settingsBox = el('div');
const coverage = coveragePanel(el);
const quickBox = el('div', { class: 'capture-presets' });
const table = el('table', { class: 'data-table', 'aria-label': '采集设备列表' });
// The status counts are the filter: each says how many devices it shows.
const filters = el('div', { class: 'manage-segments', role: 'group', 'aria-label': '按状态筛选' });
const zones = el('datalist', { id: 'capture-zones' });
const seat = input({ type: 'search', placeholder: '座位前缀', list: 'capture-zones', value: state.seat, 'aria-label': '按座位前缀筛选', style: 'flex:0 1 140px' });
seat.addEventListener('input', () => { state.seat = seat.value.trim(); remember(); renderTable(); });
const deleteButton = el('button', { class: 'button manage-danger', type: 'button', onclick: () => removeSelected() });
const exportButton = el('button', { class: 'button', type: 'button', text: '导出链接', onclick: () => exportLinks() });

$('manage-root').replaceChildren(
    ...window.isSecureContext ? [] : [el('p', { class: 'manage-alert manage-alert--error', role: 'alert',
        text: '当前地址不是 HTTPS，选手机无法采集。请用 HTTPS 打开比赛后再分发链接。' })],
    mediaSection('采集开关', [switchBox, quickBox]),
    mediaSection('实时监考', [coverage.root,
        el('p', { text: '请在已授权的 HCB Desktop 中使用摄像头、屏幕监看和自动轮巡。' })]),
    mediaSection('设备列表', [
        el('div', { class: 'manage-toolbar' },
            el('button', { class: 'button primary', type: 'button', text: '按座位添加', onclick: () => createFromSeats() }),
            el('button', { class: 'button', type: 'button', text: '添加', onclick: () => deviceDialog(null) }),
            el('span', { class: 'manage-spacer' }), exportButton, deleteButton),
        el('div', { class: 'manage-toolbar' }, filters, seat, zones), status,
        el('div', { class: 'manage-scroll' }, table),
    ]),
    mediaSection('画质与网络', [el('details', { id: 'capture-network' }, el('summary', { text: '采集设置' }), settingsBox)]),
);

const absolute = (path) => new URL(path, location.href).href;
const tag = (text, tone = '') => el('span', { class: `problem__tag-item manage-tag ${tone}`, text });
const streamName = { screen: '屏幕', webcam: '摄像头' };
const remember = () => { try { localStorage.setItem(filterKey, JSON.stringify({ filter: state.filter, seat: state.seat })); } catch { /* ignore */ } };
/** The zone of a seat, as the floor screen groups them: `A-01` → `A`, `B1-12` → `B1`. */
const zoneOf = (value) => (value ? value.replace(/[\s_-]*\d+$/, '') : '');
const statusTests = {
    all: () => true,
    online: (device) => device.online,
    offline: (device) => !device.online,
    unbound: (device) => !device.team,
};
const statusLabels = { all: '全部', online: '在线', offline: '离线', unbound: '未对应队伍' };

function inSeat(device) {
    const prefix = state.seat.toLowerCase();
    return !prefix || (device.seat || '').toLowerCase().startsWith(prefix);
}

function visibleDevices() {
    return state.devices.filter((device) => inSeat(device) && statusTests[state.filter](device));
}

function renderFilters() {
    filters.replaceChildren(...Object.keys(statusTests).flatMap((key) => {
        const count = state.devices.filter((device) => inSeat(device) && statusTests[key](device)).length;
        if (key === 'unbound' && !count && state.filter !== key) return [];
        return el('button', {
            class: `button${state.filter === key ? ' primary' : ''}`, type: 'button', 'aria-pressed': String(state.filter === key),
            onclick: () => { state.filter = key; remember(); renderTable(); },
        }, `${statusLabels[key]} `, el('strong', { text: count }));
    }));
    const known = [...new Set(state.devices.map((device) => zoneOf(device.seat)).filter(Boolean))].sort();
    zones.replaceChildren(...known.map((zone) => new Option(zone)));
}

/** Actions act on what the table shows: the ticked rows among the visible ones. */
function linkDevices() {
    return visibleDevices().filter(device => !device.rear && device.url);
}

function selectedVisible() {
    return linkDevices().filter((device) => state.selected.has(device.id));
}

function renderActions() {
    const count = selectedVisible().length;
    deleteButton.textContent = count ? `删除 ${count} 台` : '删除';
    deleteButton.disabled = !count;
    exportButton.disabled = !linkDevices().length;
}

/** The contest's on/off switch: off by default, so nothing is captured until a manager decides to. */
function renderSwitch() {
    const enabled = state.settings.enabled;
    const toggle = el('button', { class: `button${enabled ? ' manage-danger' : ' primary'}`, type: 'button', text: enabled ? '停用' : '启用' });
    toggle.addEventListener('click', () => {
        const apply = async () => {
            await post('settings', { settings: { enabled: !enabled }, versions: state.versions });
            notify(status, enabled ? '已停用，采集页已断开' : '已启用，打开的采集页将在半分钟内连接');
            await load();
        };
        if (!enabled) { apply().catch((error) => notify(status, error.message, true)); return; }
        openDialog({
            title: '停用画面采集',
            confirm: '停用',
            body: [el('p', { text: '采集页立即断开，导播台和直播中的队伍画面随之停止。设备和链接保留。' })],
            submit: apply,
        });
    });
    const link = state.relay;
    const details = [['采集状态', enabled ? '已启用 ' : '未启用 ', toggle],
        ['使用范围', state.settings.monitorOnly ? '仅监考 · 禁止录像和公开画面'
            : !state.allowLive ? '直播未开启' : state.settings.allowBroadcast === false ? '禁止公开画面' : '按本场直播与录像授权'],
        ['视频链路', !link?.enabled ? 'WebRTC 直连 · 录制需接入 HCB Relay' : link.missing ? tag('缺少中转配置 · 本场禁止直连', 'bad') : link.online ? '视频中转在线' : tag('中转离线 · 等待重连', 'bad')]];
    if (link?.nodes?.length || link?.plan?.standby) {
        const current = link.nodes.find(n => n.id === link.selected);
        const change = el('button', { type: 'button', class: 'button', text: '切换节点' });
        change.addEventListener('click', () => {
            const select = el('select', { class: 'select', 'aria-label': '目标节点' });
            for (const node of link.nodes) if (node.id !== link.selected && (!link.plan?.standby
                || [link.plan.primary, link.plan.standby].includes(node.id))) select.add(new Option(node.name, node.id));
            openDialog({
                title: '选择本场比赛的中转节点', confirm: '切换节点',
                body: [select, el('p', { text: '仅本场采集和观看会短暂重连。已录制的视频保留在原节点。目标离线或无法满足本场录像要求时保留当前线路。' })],
                submit: async () => {
                    await post('relay', { previous: link.selected, id: select.value, revision: link.plan?.revision });
                    await load();
                    notify(status, '已切换本场比赛的中转节点');
                },
            });
        });
        const plan = link.plan;
        const canSwitch = link.nodes.some(n => n.id !== link.selected && (!plan?.standby || [plan.primary, plan.standby].includes(n.id)));
        details.push(['本场节点', (current?.name || '原节点不可用') + ' ', !link.ended && canSwitch ? change : '']);
        if (plan && (plan.standby || link.nodes.length > 1)) {
            const edit = el('button', { type: 'button', class: 'button', text: '主备设置' });
            edit.addEventListener('click', () => {
                const primary = el('select', { class: 'select', 'aria-label': '主节点' });
                const standby = el('select', { class: 'select', 'aria-label': '备用节点' }, new Option('不设置备用', ''));
                for (const node of link.nodes) {
                    primary.add(new Option(node.name, node.id));
                    standby.add(new Option(node.name, node.id));
                }
                // Keep the previous assignment selected even after a node was
                // disabled. Saving a manual policy must not switch any stream.
                for (const [field, id, label] of [[primary, plan.primary, '主'], [standby, plan.standby, '备用']]) {
                    if (id && !link.nodes.some(node => node.id === id)) field.add(new Option(label + '节点不可用', id));
                }
                primary.value = plan.primary;
                standby.value = plan.standby;
                const automatic = el('input', { type:'checkbox', checked:plan.automatic });
                const sync = () => {
                    automatic.disabled = !standby.value;
                    if (automatic.disabled) automatic.checked = false;
                };
                standby.addEventListener('change',sync);
                sync();
                openDialog({
                    title: '本场主备中转', confirm: '保存主备设置',
                    body: [el('label', {}, '主节点', primary), el('label', {}, '备用节点', standby),
                        el('label', {class:'checkbox'}, automatic, ' 允许备用节点自动接管'),
                        el('p', {class:'supplementary',text:'赛中每 10 秒检查一次。主节点连续三次不可用且备用可用时自动接管。仅监考检查在线状态，录像或片段采集还要检查磁盘可写。主节点恢复后手动切回，原录像留在原节点。'})],
                    submit: async () => {
                        if (!primary.value || primary.value === standby.value) throw Error('请选择不同的主备节点');
                        const id = primary.value === plan.primary && link.selected === standby.value ? link.selected : primary.value;
                        await post('relay', { previous:link.selected,id,revision:plan.revision,
                            plan:{primary:primary.value,standby:standby.value,automatic:automatic.checked} });
                        await load();
                        notify(status, '已更新本场主备设置');
                    },
                });
            });
            const backup = link.nodes.find(n => n.id === plan.standby);
            const label = plan.standby ? (backup?.name || '节点不可用') + (plan.automatic ? ' · 自动接管' : ' · 手动接管') : '未设置备用';
            details.push(['备用节点', label + ' ', !link.ended ? edit : '']);
        }
        if (plan?.warning) details.push(['中转提醒', tag(plan.warning, 'bad')]);
    }
    if (link?.online) {
        const space = Number.isFinite(link.free) && Number.isFinite(link.reserve) && link.recordingIssue !== 'disk'
            ? (Math.max(0, link.free - link.reserve - (link.reserved || 0)) / 2 ** 30).toFixed(1) + ' GiB' : '未知';
        details.push(['节点负载', `上行 ${link.publishers} 路 · 观看 ${link.viewers} 路 · 可用 ${space}`]);
        details.push(['录像备份', link.remote ? `已校验 ${link.replicated} 份 · 待处理 ${link.pending} 份 · 失败待重试 ${link.failed} 份` : '中转本地保存']);
    }
    switchBox.replaceChildren(detailTable(details, '采集开关'));
}

/** Settings apply as they change; the text box of servers when it loses focus. */
let unsavedCapture = false;
window.addEventListener('beforeunload', event => { if (unsavedCapture) event.preventDefault(); });
function renderSettings(message = '', preset = false) {
    let versions = state.versions;
    let failed;
    const retry = el('button', { type: 'button', class: 'button', text: '重试保存', hidden: true, onclick: () => save(failed) });
    const reload = el('button', { type: 'button', class: 'button', text: '重新加载', hidden: true, onclick: async () => {
        if (!confirm('放弃本次未保存的采集设置并重新加载？')) return;
        await load();
        if (!state.loadFailed) { unsavedCapture = false; $('manage-root').removeAttribute('data-dirty'); renderSettings(); }
    } });
    const saved = el('span', { class: 'resolver-muted manage-small', role: 'status', text: message });
    const feedback = el('div', { class: 'manage-toolbar', hidden: !message }, saved, retry, reload);
    const save = async (patch) => {
        const quick = 'enabled' in patch;
        const permissions = Object.values(patch).some(value => typeof value === 'boolean');
        (permissions ? quickBox : settingsBox).append(feedback);
        feedback.hidden = false;
        unsavedCapture = true;
        $('manage-root').setAttribute('aria-busy', 'true');
        quickBox.inert = settingsBox.inert = true;
        retry.hidden = reload.hidden = true;
        saved.textContent = '正在保存…';
        saved.classList.remove('manage-error');
        try {
            const result = await post('settings', { settings: patch, versions });
            state.versions = versions = result.versions;
            unsavedCapture = false;
            state.settings = result.settings;
            if (quick) {
                const active = patch.monitorOnly ? '只看屏幕' : '只录屏幕';
                renderSettings('已应用「' + active + '」。请让选手核对共享范围，并检查机位画面。', true);
            } else if ('monitorOnly' in patch || 'allowBroadcast' in patch || 'webcam' in patch) renderSettings('已保存', true);
            else saved.textContent = '已保存';
            await load();
        } catch (error) {
            failed = patch;
            saved.textContent = '保存失败，输入已保留。' + error.message;
            saved.classList.add('manage-error');
            retry.hidden = reload.hidden = false;
        } finally {
            $('manage-root').removeAttribute('aria-busy');
            $('manage-root').toggleAttribute('data-dirty', unsavedCapture);
            quickBox.inert = settingsBox.inert = false;
            for (const button of quickBox.querySelectorAll('.capture-profile')) {
                button.disabled = unsavedCapture;
                if (quick && !unsavedCapture && !document.activeElement?.closest('dialog') && button.textContent === (patch.monitorOnly ? '只看屏幕' : '只录屏幕'))
                    button.focus({ preventScroll: true });
            }
            for (const area of [settingsBox, quickBox]) for (const input of area.querySelectorAll('input,select,textarea'))
                input.disabled = unsavedCapture && !(input === ice && failed?.iceServers !== undefined);
        }
    };
    const checkDraft = () => {
        if (!recordingTabs.hasDraft()) return true;
        saved.textContent = '录制设置还有未保存的修改。请先保存或放弃修改，再切换采集方案。';
        saved.classList.add('manage-error');
        feedback.hidden = false;
        return false;
    };
    const box = (key, label) => {
        const node = el('input', { type: 'checkbox', checked: state.settings[key] });
        node.addEventListener('change', () => {
            if (key === 'monitorOnly' && !checkDraft()) {
                quickBox.append(feedback);
                node.checked = !node.checked;
                return;
            }
            if (key === 'monitorOnly' && node.checked && !confirm('切换为仅监考会立即停止公开画面、全程录像和 Reaction 采集。退出后需重新授权。')) {
                node.checked = false; return;
            }
            save(key === 'webcam' && !node.checked ? { webcam: false, webcamAudio: false } : { [key]: node.checked });
        });
        return el('label', { class: 'checkbox' }, node, label);
    };
    const choice = (key, options) => {
        const node = el('select', { class: 'select' }, ...options.map(([value, label]) => new Option(label, String(value), false, state.settings[key] === value)));
        node.addEventListener('change', () => save({ [key]: Number(node.value) }));
        return node;
    };
    const ice = el('textarea', { class: 'textbox', rows: 3, placeholder: 'stun:192.168.1.10:3478\nturn:192.168.1.10:3478 用户名 密码', spellcheck: 'false' });
    ice.value = state.settings.iceServers.map((server) => [server.urls[0], server.username, server.credential].filter(Boolean).join(' ')).join('\n');
    ice.addEventListener('input', () => $('manage-root').setAttribute('data-dirty', ''));
    ice.addEventListener('change', () => save({ iceServers: ice.value }));
    const screenProfile = (archive) => el('button', { type: 'button', class: 'button capture-profile', text: archive ? '只录屏幕' : '只看屏幕',
        onclick: () => {
            if (!checkDraft()) {
                quickBox.append(feedback);
                return;
            }
            const changes = archive
                ? '启用全程屏幕录像，关闭正面摄像头、麦克风、提交片段和公开直播。需有可用 Relay。'
                : '启用屏幕监考，关闭正面摄像头、麦克风、录像、提交片段和公开直播。';
            const rear = state.rear ? '本场仍要求独立后置机位，仅用于监考。' : '';
            if (!confirm(changes + rear + '选手需重新核对共享范围。确认应用到本场？')) return;
            save({ enabled: true, monitorOnly: !archive, webcam: false, webcamAudio: false,
                allowBroadcast: false, screenDuringContest: false, recording: { clips: { enabled: false }, archive: { enabled: archive } } });
        } });
    const configure = (text, service, section) => {
        const link = el('a', { class: 'button', text, 'data-hcb-service': service,
            href: runtime.base.replace(/\/live\/capture$/, '/control') + '?setup=' + service + '#' + section,
            onclick: event => {
                if (!unsavedCapture && checkDraft()) return;
                event.preventDefault();
                if (!unsavedCapture) quickBox.append(feedback);
            } });
        setupServiceLink(link, () => load());
        return link;
    };
    const broadcast = [];
    if (!state.allowLive && state.canManageFeatures) {
        broadcast.push(configure('开启直播导播', 'live', 'media'));
    } else if (state.allowLive && !state.settings.monitorOnly) {
        broadcast.push(box('allowBroadcast', '允许导播台和 OBS 使用采集画面'));
        if (state.settings.allowBroadcast !== false) broadcast.push(box('screenDuringContest', '比赛中直播可用屏幕（选手能看到直播时请关闭）'));
    }
    quickBox.replaceChildren(
        el('div', { class: 'manage-toolbar', role: 'group', 'aria-label': '快速设置' },
            screenProfile(false), state.allowArchive ? screenProfile(true)
                : state.canManageFeatures && configure('开启全程录制', 'recording', 'recording'),
            el('a', { class: 'button', href: '#settings', text: '估算带宽与空间' })),
        detailTable([
            ['监考', box('monitorOnly', '仅监考，不录像、不公开直播')],
            ['采集选项', box('prompt', '选手进入比赛时提示开启'), box('webcam', '采集摄像头'),
                ...(state.settings.webcam ? [box('webcamAudio', '摄像头采集声音')] : [])],
            ...(broadcast.length ? [['直播授权', ...broadcast]] : []),
        ], '采集与直播授权'),
        ...(state.rear ? [el('p', { text: '独立后置监考仍按参赛设置执行。' })] : []),
        ...(preset ? [feedback] : []),
    );
    settingsBox.replaceChildren(
        detailTable([
            fieldCells('屏幕', choice('screenHeight', [[720, '720p'], [1080, '1080p']])),
            fieldCells('屏幕帧率', choice('screenFps', [[5, '5 帧'], [10, '10 帧'], [15, '15 帧'], [30, '30 帧']])),
            fieldCells('摄像头', choice('webcamHeight', [[360, '360p'], [480, '480p'], [720, '720p'], [1080, '1080p']])),
            fieldCells('摄像头帧率', choice('webcamFps', [[5, '5 帧'], [10, '10 帧'], [15, '15 帧'], [30, '30 帧']])),
            fieldCells('STUN / TURN（每行一个）', ice),
        ], '采集设置'),
        el('a', { class: 'button', href: 'https://github.com/Albert-Li-Sz/HCB/blob/main/docs/usage.md#部署和验证-stun', target: '_blank', rel: 'noopener noreferrer', text: 'STUN 部署教程' }),
        ...(!preset ? [feedback] : []),
    );
}

function renderTable() {
    const rows = visibleDevices();
    renderFilters();
    const links = linkDevices();
    const all = el('input', { type: 'checkbox', 'aria-label': '全选', disabled: !links.length,
        checked: links.length > 0 && links.every((device) => state.selected.has(device.id)) });
    all.addEventListener('change', () => {
        for (const device of links) if (all.checked) state.selected.add(device.id); else state.selected.delete(device.id);
        renderTable();
    });
    table.replaceChildren(
        el('thead', {}, el('tr', {}, el('th', { class: 'col-check' }, all),
            ...['设备', '队伍', '状态', '最近联系', '客户端'].map((text) => el('th', { text })), el('th', { class: 'col-actions', text: '' }))),
        el('tbody', {}, ...rows.length ? rows.map((device) => {
            const box = el('input', { type: 'checkbox', checked: state.selected.has(device.id), 'aria-label': `选择 ${device.name}` });
            const row = el('tr', { class: state.selected.has(device.id) ? 'is-selected' : undefined });
            box.addEventListener('change', () => {
                if (box.checked) state.selected.add(device.id); else state.selected.delete(device.id);
                row.classList.toggle('is-selected', box.checked);
                renderActions();
            });
            row.append(
                el('td', { class: 'col-check' }, device.rear || !device.url ? null : box),
                el('td', { class: 'manage-nowrap' }, device.seat || device.name,
                    device.seat && device.name !== device.seat ? el('span', { class: 'manage-dim', text: ` ${device.name}` }) : null),
                el('td', {}, device.team ? device.team.name : el('span', { class: 'manage-dim', text: '—' }),
                    device.teamUid !== null ? tag('手动') : null),
                el('td', {}, ...device.online
                    ? (device.streams.length ? device.streams.map((stream) => tag(device.rear ? '后置' : stream === 'webcam' ? '前摄' : streamName[stream], 'manage-tag--ok')) : [tag('在线', 'manage-tag--ok')])
                    : [tag(device.lastSeen ? '离线' : '未打开', device.lastSeen ? 'manage-tag--bad' : '')],
                    device.online && device.recordingStatus?.backlogBytes > 0 ? tag(`待传 ${(device.recordingStatus.backlogBytes / 1048576).toFixed(1)} MB · ${device.recordingStatus.backlogSeconds || 0} 秒`) : null,
                    device.online && device.recordingStatus?.failures > 0 ? tag(`上传失败 ${device.recordingStatus.failures} 次`, 'manage-tag--bad') : null,
                    device.online && device.recordingStatus?.recordingError ? tag(device.recordingStatus.recordingError, 'manage-tag--bad') : null),
                el('td', { class: 'manage-nowrap manage-small', text: formatTime(device.lastSeen) }),
                el('td', { class: 'manage-small', text: device.client ? [device.client.ip, device.client.screen].filter(Boolean).join(' · ') : '—' }),
                device.rear || !device.url ? el('td', { class: 'manage-dim', text: device.rear ? '仅监看，在 CC 中配对' : '无采集链接' })
                    : el('td', { class: 'col-actions manage-nowrap' },
                    el('button', { class: 'button', type: 'button', text: '复制链接', onclick: () => copyLink(device) }),
                    el('button', { class: 'button', type: 'button', text: '设置', onclick: () => deviceDialog(device) })),
            );
            return row;
        }) : [el('tr', {}, el('td', { class: 'manage-empty', colspan: 7, text: state.devices.length ? '没有符合条件的设备' : '还没有采集设备' }))]),
    );
    renderActions();
}

let requestNumber = 0, loading = false;
async function load() {
    const current = ++requestNumber;
    loading = true;
    try {
        const data = await get();
        if (current !== requestNumber) return;
        coverage.update(data.coverage);
        const wasArchive = state.allowArchive, wasRear = state.rear, wasLive = state.allowLive;
        state.allowLive = data.allowLive !== false;
        state.allowRecordings = data.allowRecordings !== false;
        state.allowArchive = data.allowArchive !== false && state.allowRecordings;
        state.allowClips = data.allowClips !== false && state.allowRecordings;
        state.canManageFeatures = !!data.canManageFeatures;
        state.rear = !!data.rear;
        const capacityTab = $('record-tab-settings');
        if (capacityTab) capacityTab.textContent = state.allowRecordings && !data.settings.monitorOnly ? '录制设置' : '容量估算';
        for (const k of ['recordings', 'tests']) {
            const item = $('record-tab-' + k);
            if (item) item.parentElement.hidden = !state.allowRecordings && !state.canManageFeatures;
        }
        Object.assign(state, { relay: data.relay, devices: data.devices, teams: data.teams, screenNow: data.screenNow, contest: data.contest });
        const fresh = !state.settings || wasArchive !== state.allowArchive || wasRear !== state.rear || wasLive !== state.allowLive
            || data.settings.monitorOnly !== state.settings.monitorOnly
            || data.settings.allowBroadcast !== state.settings.allowBroadcast;
        state.settings = data.settings;
        state.versions = data.versions;
        for (const id of [...state.selected]) if (!state.devices.some((device) => device.id === id)) state.selected.delete(id);
        if (state.loadFailed) { notify(status, ''); state.loadFailed = false; }
        renderSwitch();
        if (fresh) renderSettings();
        renderTable();
    } catch (error) {
        if (current !== requestNumber) return;
        coverage.update();
        notify(status, error.message, true);
        status.dispatchEvent(new Event('hcb:expand', { bubbles: true }));
        state.loadFailed = true;
    } finally { if (current === requestNumber) loading = false; }
}

async function copyLink(device) {
    const url = absolute(device.url);
    notify(status, (await copyText(url)) ? `已复制 ${device.name} 的采集链接` : `请手动复制：${url}`);
}

function exportLinks() {
    const lines = ['座位,名称,队伍,采集链接', ...linkDevices().map((device) => [device.seat, device.name, device.team?.name || '', absolute(device.url)]
        .map((value) => `"${String(value).replace(/"/g, '""')}"`).join(','))];
    const blob = new Blob([`\ufeff${lines.join('\n')}\n`], { type: 'text/csv;charset=utf-8' });
    const link = el('a', { href: URL.createObjectURL(blob), download: `${runtime.title}-采集链接${state.seat ? `-${state.seat}` : ''}.csv` });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function createFromSeats() {
    try {
        const result = await post('create_from_seats', {});
        notify(status, result.created ? `已添加 ${result.created} 台（共 ${result.seats} 个座位）` : `${result.seats} 个座位都已有设备`);
        await load();
    } catch (error) { notify(status, error.message, true); }
}

function deviceDialog(device) {
    const seatBox = input({ value: device?.seat || '', maxlength: 32, placeholder: 'A-01' });
    const name = input({ value: device?.name || '', maxlength: 40, placeholder: '默认同座位号' });
    const team = el('select', { class: 'select' }, new Option('按座位', ''),
        ...state.teams.map((item) => new Option(`${item.name}${item.seat ? `（${item.seat}）` : ''}`, String(item.uid), false, device?.teamUid === item.uid)));
    const dialog = openDialog({
        title: device ? device.name : '添加采集设备',
        confirm: device ? '保存' : '添加',
        body: [detailTable([fieldCells('座位号', seatBox), fieldCells('名称', name), fieldCells('队伍', team)], '机位设置')],
        extra: device ? [el('button', { class: 'button manage-danger', type: 'button', text: '重新生成链接', onclick: () => { dialog.close(); regenerate(device); } })] : [],
        submit: async () => {
            const payload = { seat: seatBox.value, name: name.value, teamUid: team.value ? Number(team.value) : null };
            if (device) await post('update', { id: device.id, device: payload });
            else await post('create', payload);
            notify(status, `${device ? '已保存' : '已添加'} ${payload.name || payload.seat}`);
            await load();
        },
    });
    seatBox.focus();
}

function regenerate(device) {
    openDialog({
        title: `重新生成 ${device.name} 的链接`,
        confirm: '重新生成',
        body: [el('p', { text: device.online ? '这台选手机在线，采集页会立即断开，需要打开新链接。' : '原链接将失效。' })],
        submit: async () => {
            const result = await post('regenerate', { id: device.id });
            notify(status, (await copyText(absolute(result.url))) ? `已复制 ${device.name} 的新链接` : `新链接：${absolute(result.url)}`);
            await load();
        },
    });
}

function removeSelected() {
    const ids = selectedVisible().map((device) => device.id);
    if (!ids.length) return;
    openDialog({
        title: `删除 ${ids.length} 台采集设备`,
        confirm: '删除',
        body: [el('p', { text: '这些选手机的采集页立即断开，链接失效。' })],
        submit: async () => {
            const result = await post('delete', { ids });
            for (const id of ids) { state.selected.delete(id); }
            notify(status, `已删除 ${result.deleted} 台`);
            await load();
        },
    });
}

const refresh = () => {
    if (loading || unsavedCapture || document.hidden || document.querySelector('dialog[open]') ||
        table.contains(document.activeElement) || switchBox.contains(document.activeElement)) return;
    load();
};
// A tab coming back reloads at once instead of waiting for the next poll.
document.addEventListener('visibilitychange', refresh);
const recordingTabs = installRecordingTabs(state, load);
$('record-panel').addEventListener('xcpcio-recording-saved', () => {
    // Quick presets update recording flags too. Follow the operator's own
    // revision from this tab without accepting an unrelated remote overwrite.
    if (!unsavedCapture) queueMicrotask(() => renderSettings());
});
setInterval(refresh, 20000);
