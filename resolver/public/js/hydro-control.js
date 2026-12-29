// Quick settings save through their owning modules. The recording editor shares its explicit save
// action with the capture page so staff can review both sources and their combined bandwidth.
import { openManagementPanel } from './management-panel.js';
import { incidentPanel } from './hydro-incident.js';
import { sitePrinting } from './hydro-control-print.js';
import { copyPanel } from './hydro-control-copy.js';
import { checks, historyPanel, auditPanel, stageOf, balloonFreezePolicies } from './hydro-control-review.js';
import { venueClock } from './venue-time.js';
import { listTable } from './hydro-workspace-table.js';
import { helpTip } from './hydro-ui.js';
import { setupSidebar } from './hydro-sidebar.js';
import { mountRecordingSettings } from './hydro-recordings.js';
import { $, el, foldable, formatTime, get, notify, openDialog, post, runtime } from './hydro-manage-common.js';

const status = $('control-status');
const focusLabel = node => node?.getAttribute('aria-label') || node?.closest('label')?.textContent;
const root = $('manage-root');
const nav = $('control-nav');
const positionSidebar = setupSidebar(nav);
const recording = $('control-recording');
let recordingMounted = '';
let initialFocus = true;
recording.addEventListener('xcpcio-recording-saved', event => {
    if (event.detail && data.versions.capture) data.versions.capture.recording = event.detail;
});
const phases = { before: ['未开始', ''], running: ['进行中', 'manage-tag--ok'], frozen: ['封榜中', 'manage-tag--warn'], sealed: ['已结束 · 封榜中', 'manage-tag--warn'], ended: ['已结束', ''] };
let data = null;
// A draft belongs to this page and revision only. Never persist a contest configuration in the browser.
let featureDraft = null;
function showDraft() {
    const badge = $('control-draft');
    badge.hidden = !(featureDraft || entryDraft) || location.hash === '#features';
}

const retry = $('control-retry'), reload = $('control-reload');
const savebar = $('control-savebar');
let failed = null, saving = false, loading = 0, entryDraft = null;
// A number's change event starts saving before the browser focuses the next
// field. The destination is still available on focusout, even when inert.
let nextFocus;
root.addEventListener('focusout', ({ relatedTarget }) => {
    if (saving && relatedTarget instanceof Element && root.contains(relatedTarget) && relatedTarget.matches('input, select')) {
        nextFocus = focusLabel(relatedTarget);
    }
});
$('control-back').href = runtime.base.split('?')[0].replace(/\/control$/, '');
for (const link of [$('control-sites'), $('control-workstations')]) {
    if (link) link.onclick = event => openManagementPanel(event, { onClose: () => {
        if (!saving && !failed) void load();
    } });
}

async function load(message = '') {
    const request = ++loading;
    try {
        const state = await get();
        if (request !== loading) return;
        data = constrain(state);
        const { features } = state.services.current;
        const mode = state.participation?.bySite ? 'sites' : state.participation?.mode;
        const detail = { base: runtime.base, mode, features: mode === 'cc' ? { ...features, submit: false } : features };
        window.dispatchEvent(new CustomEvent('hcb:features', { detail }));
        if (focusedSetup) window.parent.postMessage({ type: 'hcb:features', ...detail }, location.origin);
        if (featureDraft && featureDraft.revision !== state.services.current.revision) {
            featureDraft = null;
            message = '本场功能已由其他工作站更新，请重新核对设置。';
        }
        if (entryDraft && (state.participation?.bySite || state.participation?.locked || entryDraft.revision !== state.participation?.revision)) {
            entryDraft = null;
            message = '参赛方式已更新或锁定，请核对当前入口。';
        }
        failed = null;
        root.inert = false;
        retry.hidden = reload.hidden = true;
        notify(status, message);
        render();
        if (initialFocus && pendingSetup) requestAnimationFrame(() => focusService(pendingSetup));
        initialFocus = false;
    } catch (error) {
        if (request !== loading) return;
        savebar.hidden = reload.hidden = false;
        notify(status, (message ? message + '，但刷新失败。' : '加载失败。') + error.message, true);
    }
}

async function save(operation, payload, message = '已保存') {
    if (saving || failed) return;
    ++loading;
    const previous = focusLabel(document.activeElement);
    nextFocus = null;
    saving = root.inert = true;
    root.setAttribute('aria-busy', 'true');
    retry.hidden = reload.hidden = true;
    savebar.hidden = false;
    notify(status, '保存中…');
    try {
        const result = await post(operation, { ...payload, _versions: data.versions });
        if (result.warning) message = result.warning;
        if (operation === 'features' || operation === 'feature_preset') featureDraft = null;
        if (operation === 'participation') entryDraft = null;
        await load(message);
    } catch (error) {
        failed = { operation, payload, message };
        retry.hidden = reload.hidden = false;
        notify(status, '保存失败，输入已保留。' + error.message, true);
    } finally {
        saving = false;
        root.inert = !!failed;
        root.removeAttribute('aria-busy');
        if (failed) retry.focus({ preventScroll: true });
        else if ((nextFocus || previous) && document.activeElement === document.body) {
            const target = [...root.querySelectorAll('input:enabled, select:enabled')].find(node => focusLabel(node) === (nextFocus || previous));
            target?.focus({ preventScroll: !nextFocus });
        }
    }
}
retry.onclick = () => {
    if (!failed) return;
    const { operation, payload, message } = failed;
    failed = null;
    save(operation, payload, message);
};
reload.onclick = () => {
    if (!failed || confirm('重新加载会丢弃本次未保存的输入，确认继续？')) load('已重新加载');
};
addEventListener('beforeunload', event => { if (failed || saving || featureDraft || entryDraft) event.preventDefault(); });

const check = (text, checked, onchange, attrs = {}) => {
    const box = el('input', { type: 'checkbox', checked, ...attrs });
    box.indeterminate = checked === null;
    box.addEventListener('change', () => onchange(box.checked, box));
    return el('label', { class: 'control-check' }, box, el('span', { text }));
};
const choose = (label, value, options, onchange, attrs = {}) => {
    const select = el('select', { class: 'select', 'aria-label': label, ...attrs }, ...options.map(([key, text]) => new Option(text, key, false, key === value)));
    select.addEventListener('change', () => onchange(select.value));
    return el('label', { class: 'control-field' }, label, select);
};
const number = (label, value, onchange, attrs = {}) => {
    const input = el('input', { class: 'textbox', type: 'number', step: 1, min: 0, required: true, value, 'aria-label': label, ...attrs });
    input.addEventListener('change', () => {
        if (!input.validity.valid) {
            input.setAttribute('aria-invalid', 'true');
            input.setAttribute('aria-describedby', status.id);
            const range = input.max ? ' ' + input.min + ' 至 ' + input.max + ' 之间' : '不小于 ' + input.min + ' ';
            notify(status, '「' + label + '」未保存，请填写' + range + '的整数' + (input.required ? '。' : '，或留空关闭。'), true);
            return;
        }
        input.removeAttribute('aria-invalid');
        input.removeAttribute('aria-describedby');
        onchange(input.value === '' ? null : input.valueAsNumber);
    });
    return el('label', { class: 'control-field control-field--short' }, label, input);
};
const link = (label, href) => href ? el('a', { class: 'button', href, text: label }) : null;
function setupUrl(feature, section) {
    const url = new URL(runtime.base, location.href);
    url.searchParams.set('setup', feature);
    url.hash = section;
    return url.href;
}
function checkSetup(label, name, setup, href, remember) {
    const a = settingsLink(label, setup ? setupUrl(...setup) : href, remember);
    a.className = '';
    a.setAttribute('aria-label', label + name);
    a.setAttribute('data-panel-title', name);
    return a;
}
function settingsLink(label, href, beforeReload) {
    const a = link(label, href);
    if (!a) return null;
    a.setAttribute('data-no-instant', '');
    a.setAttribute('aria-haspopup', 'dialog');
    a.onclick = event => openManagementPanel(event, { onClose: async () => {
        if (saving || failed) return;
        const incident = !!a.closest('#control-incident');
        beforeReload?.();
        if (!recording.querySelector('form[data-dirty]')) recordingMounted = '';
        await load();
        const scope = incident ? $('control-incident') : root;
        const next = [...scope.querySelectorAll('a')].find(item => a.dataset.task
            ? item.dataset.task === a.dataset.task : item.href === a.href && item.textContent === label);
        if (document.activeElement === document.body) next?.focus();
    } });
    return a;
}
function taskLink(key, section, label, href) {
    if (data.services.unavailable?.[key]) return null;
    const a = !data.manager || data.services.current.features[key] ? link(label, href)
        : settingsLink('开启' + featureName(key), setupUrl(key, section));
    if (a) a.dataset.task = key;
    return a;
}
const related = (...links) => links.some(Boolean) ? el('footer', { class: 'section__footer control-links' }, ...links) : null;
function group(title, ...children) {
    const footer = children.at(-1)?.tagName === 'FOOTER' ? children.pop() : null;
    const fields = children.filter(Boolean);
    if (!fields.length && !footer) return null;
    return foldable(el('section', { class: 'section visible' },
        el('div', { class: 'section__header' }, el('h2', { class: 'section__title', text: title })),
        fields.length ? el('div', { class: 'section__body' }, ...fields) : null, footer), title);
}
const row = (...children) => el('div', { class: 'control-row' }, ...children);

const action = (text, onclick, primary = false) => el('button', { class: primary ? 'button primary' : 'button', type: 'button', text, onclick });

// The feature flag grants access to a service. Allowing new jobs and making data
// public are separate choices. Never apply the whole preset from one service.
const serviceHints = {
    print: '允许选手申请打印，查看打印设备和排队情况。',
    balloons: '设置小票、配色、一血气球和封榜后的配送方式。',
    presence: '查看队伍登录和在线状态。分配机位不需要开启监控。',
    submit: '允许网页参赛的选手使用 HCB Agent 执行 submit。',
    desk: '分配答疑工作，设置公告和封榜提醒。',
    jury: '暂缓公布判定、核对裁判操作。改判仍需相应权限。',
    monitor: '查看评测队列，检查评测机状态。',
    capture: '连接采集设备，设置摄像头和 Relay。',
    recording: '设置全程留档、画质和存储用量。',
    reactions: '选择录制哪些提交、片段时长和视频版式。',
    live: '设置直播场景和 OBS 输出。',
    get board() { return pointsRule() ? '查看 Hydro 当前可见的排名、各题得分和总分。' : '配置榜单、奖项和公开范围。'; },
    resolver: '预演滚榜，配置颁奖和播放顺序。',
    screens: '配对场馆设备，选择投屏画面和现场通知。',
    get results() { return pointsRule() ? '查看 Hydro 当前成绩并导出 CSV。' : '保存成绩快照，比较并导出成绩。'; },
    archive: '选择要归档的队伍和提交范围，下载仍需源码权限。',
    overview: '查看比赛进度、提交量和解题情况。',
    perspective: '检查指定队伍实际看到的比赛内容。',
};
const featureName = key => data.services.names[key];
const pointsRule = () => ['ioi', 'strictioi'].includes(data?.rule || data?.contest?.rule);
const excluded = key => data?.services?.excluded?.includes(key);
const pendingSetup = new URLSearchParams(location.search).get('setup');
const focusedSetup = window.parent === window ? null : pendingSetup;
function focusService(key) {
    if (!Object.hasOwn(serviceHints, key)) return;
    const target = root.querySelector('[data-service~="' + key + '"]');
    if (!target) return;
    target.closest('section')?.dispatchEvent(new Event('hcb:expand'));
    const control = target.querySelector('h2, h3, [data-enable-feature], button, a, input') || target;
    if (!control.matches('button, a, input')) control.tabIndex = -1;
    control.focus({ preventScroll: true });
    target.scrollIntoView({ block: target.clientHeight > innerHeight * .7 ? 'start' : 'center' });
}
function enableOptions(key) {
    const { current, prerequisites } = data.services;
    const name = featureName(key);
    const parent = prerequisites[key];
    const dependency = parent && !current.features[parent] ? parent : null;
    const media = ['recording', 'reactions', 'live', 'capture'].includes(key);
    const start = { print: '同时允许选手申请打印', balloons: '同时开始配送气球' }[key];
    const toggle = start && check(start, true, () => {});
    const body = [
        el('p', { text: serviceHints[key] }),
        dependency && el('p', { text: '需要同时开启「' + featureName(dependency) + '」。' }),
        key === 'board' ? el('p', { text: '原有榜单和公开范围将重新生效，请核对访问权限。' })
            : media
                ? el('p', { text: '原有设置会重新生效，请核对采集、录制和公开范围。' }) : null,
        toggle, start && note('取消勾选可以先配置，准备好后再开始服务。'),
        featureDraft && note('本次只应用所选功能及其依赖，其他未应用的修改会保留。'),
    ];
    const submit = async () => {
        if (saving) throw new Error('正在保存，请稍后再试。');
        saving = true;
        root.setAttribute('aria-busy', 'true');
        if (toggle) toggle.querySelector('input').disabled = true;
        ++loading;
        try {
            const result = await post('enable_feature', {
                feature: key, revision: current.revision, _versions: data.versions, _reason: '开启' + name,
                ...(start ? { start: toggle.querySelector('input').checked } : {}),
            });
            if (featureDraft && featureDraft.revision === current.revision) {
                featureDraft.revision = result.revision;
                featureDraft.features[key] = true;
                if (parent) featureDraft.features[parent] = true;
            }
            const preparing = toggle && !toggle.querySelector('input').checked;
            const enabled = name + (dependency ? '和' + featureName(dependency) : '');
            await load(preparing
                ? (key === 'print' ? '已开启文档打印，暂不接受新申请。' : '已开启气球配置，暂不配送。')
                : '已开启' + enabled + (media ? '功能，请核对原有授权。' : ''));
            requestAnimationFrame(() => focusService(key));
        } catch (error) {
            if (error.status !== 409) throw error;
            await load('配置刚刚有变动，已重新加载。请核对后再操作。');
            requestAnimationFrame(() => focusService(key));
        } finally {
            saving = false;
            root.removeAttribute('aria-busy');
            if (toggle) toggle.querySelector('input').disabled = false;
        }
    };
    return { title: '开启' + name, confirm: '确认开启', body, submit };
}
function enableHere(key) {
    if (!data.manager || saving || failed) return;
    if (['recording', 'reactions'].includes(key) && recording.querySelector('form[data-dirty]')) {
        notify(status, '请先保存或还原未保存的录制设置，再开启其他录制方式。', true);
        savebar.hidden = false;
        status.scrollIntoView({ block: 'center' });
        return;
    }
    const { dialog } = openDialog(enableOptions(key));
    dialog.classList.add('control-enable');
}
// In the focused editor the parent already provides a dialog and a Back action.
// Keep one explicit confirmation, without stacking a second modal over the first.
function inlineEnable(key) {
    const { title, body, confirm, submit } = enableOptions(key);
    const error = el('p', { class: 'manage-error', role: 'alert', hidden: true });
    const button = action(confirm, async () => {
        if (saving || failed) return;
        error.hidden = true;
        button.disabled = true;
        button.textContent = '正在开启…';
        try {
            await submit();
        } catch (reason) {
            error.textContent = reason.message;
            error.hidden = false;
        } finally {
            button.disabled = false;
            button.textContent = confirm;
        }
    }, true);
    button.dataset.enableFeature = key;
    return tagged(key, el('div', { class: 'control-inline' }, el('h2', { class: 'section__title', text: title }),
        ...body, error, button));
}
function tagged(keys, node) {
    if (node) node.dataset.service = keys;
    return node;
}
function inactive(key) {
    if (excluded(key)) return null;
    const reason = data.services.unavailable?.[key];
    if (!data.manager || (!reason && data.services.current.features[key])) return null;
    if (!reason && focusedSetup === key) return inlineEnable(key);
    const name = featureName(key);
    const { links } = data;
    const prepare = key === 'presence' ? settingsLink('分配机位', links.seats)
        : key === 'monitor' ? settingsLink('评测机与调度', links.judges)
            : key === 'print' ? settingsLink('打印设备与队列', links.printers) : null;
    return tagged(key, el('div', { class: 'control-inactive' },
        el('div', {}, el('strong', { text: name }), el('span', { class: 'manage-tag', text: reason ? '站点未提供' : '未开启' }),
            note(reason ? reason + '，请联系站点管理员。' : serviceHints[key])),
        prepare,
        !reason && el('button', { type: 'button', class: 'button', text: '开启' + name,
            'data-enable-feature': key, onclick: () => enableHere(key) })));
}
function service(key, section) {
    const off = inactive(key);
    if (off) return el('section', { class: 'section visible' }, el('div', { class: 'section__body' }, off));
    return data.services.current.features[key] && !data.services.unavailable?.[key] ? tagged(key, section) : null;
}
function missing(...keys) {
    const items = keys.map(inactive).filter(Boolean);
    return items.length ? el('section', { class: 'section visible' }, el('div', { class: 'section__body' }, ...items)) : null;
}

function entryEmergency(entry) {
    if (!entry.canSwitch) return note('本场入口已锁定。单队电脑故障请在机位分配中处理。');
    const mode = entry.mode === 'cc' ? 'web' : 'cc';
    const target = mode === 'cc' ? 'HCB CC' : '浏览器';
    const rear = el('input', { type: 'checkbox' });
    const extras = mode === 'cc' ? el('details', {},
        el('summary', { text: '重新选择 CC 采集权限' }),
        note('需开启画面采集。后置机位仅供实时监看。'),
        el('label', {}, rear, ' 本次允许后置机位')) : null;
    const button = action('预览全场切换', async () => {
        button.disabled = true;
        button.textContent = '正在核对机位与回执…';
        const reason = el('input', { required: true, class: 'textbox', maxlength: 160, placeholder: '例如 机房网络故障，CC 暂时无法入场' });
        const acknowledged = el('input', { required: true, type: 'checkbox' });
        const scope = el('p', { role: 'status' });
        const selected = mode === 'cc' ? { rear: rear.checked } : {};
        const risk = el('p', { class: 'entry-warning' });
        const refresh = action('重新预览', async () => {
            refresh.disabled = true;
            try { await preview(); } catch (error) { risk.textContent = error.message; }
            finally { refresh.disabled = false; }
        });
        let impact;
        async function preview() {
            impact = null;
            acknowledged.checked = false;
            const p = await post('emergency', { mode, revision: entry.revision, ...selected, preview: true });
            if (!p.version || p.mode !== mode || (mode === 'cc' && !!p.rear !== selected.rear))
                throw Error('请刷新后重新预览入口');
            impact = p;
            scope.textContent = '全场报名 ' + p.attend + ' 队，已绑定 ' + p.machines + ' 台。' +
                (p.agents ? 'Agent 授权 ' + p.agents + ' 个。' : '') + (p.cameras ? 'CC 共享机位 ' + p.cameras + ' 个。' : '');
            risk.classList.toggle('entry-warning', !!(p.pending || p.backlog));
            risk.textContent = '待核对回执 ' + p.pending + ' 份，待上传画面 ' + p.backlog + ' 个机位。' +
                (p.pending || p.backlog ? '请先核对提交和录像。马上切换可能中断上传，未确认的提交请勿重复发送。' : '请先通知选手在本机保存代码。');
        }
        try {
            await preview();
            openDialog({
                title: '全场改用' + target + '参赛', confirm: '确认切换到' + target, extra: [refresh],
                body: [el('div', { class: 'contest-impact' }, scope, risk,
                    note('队伍、座位、已有提交和成绩保留，计时继续。旧机位授权失效，切回也须重新入场。'),
                    note(mode === 'cc' ? '请确认选手已安装 CC。需重新登录并确认共享。' +
                        (selected.rear ? '本次允许后置机位。' : '本次后置机位关闭。')
                        : '请选手退出 CC 并打开比赛网页。CC 监考随之中断，使用 Agent 的队伍需重新登录。'),
                    el('label', {}, '切换原因（记入操作记录）', reason),
                    el('label', { class: 'impact-check' }, acknowledged, '已通知全场保存代码，已安排重新入场与监考'))],
                submit: async () => {
                    if (!impact || !reason.value.trim() || !acknowledged.checked) throw Error('请重新核对影响，填写原因并确认');
                    const p = impact;
                    refresh.disabled = true;
                    try {
                        const result = await post('emergency', { mode, ...selected, revision: p.revision, version: p.version,
                            expires: p.expires, _reason: reason.value.trim(), confirm: true });
                        if (!result.ok) throw Error('请刷新核对当前入口');
                        await load(result.warning || '已改用' + target + (mode === 'cc'
                            ? '。请核对首队重新入场、页面交题和共享。' : '。请核对首队重新入场和交题。'));
                    } catch (err) {
                        impact = null;
                        acknowledged.checked = false;
                        throw Error(err.message + '。请重新预览，若入口已变更请刷新页面。');
                    } finally { refresh.disabled = false; }
                },
            });
        } catch (error) {
            savebar.hidden = reload.hidden = false;
            notify(status, error.message, true);
        } finally {
            button.disabled = false;
            button.textContent = '预览全场切换';
        }
    });
    return el('footer', { class: 'section__footer control-links' },
        note('入口已锁定。单队故障请换机，全场无法入场时可改用' + target + '。'), extras, button);
}

function entryPanel(entry) {
    if (!entry) return null;
    if (entry.bySite) {
        const sites = data.siteAccess || [];
        return group('按分区参赛', note('已启用 ' + sites.length + ' 个考点。报名时选择考点，工作人员统一安排分区和答题方式。'),
            related(settingsLink('管理考点与分区', data.links.sites)));
    }
    const locked = entry.locked || ['ended', 'sealed'].includes(data.contest.phase);
    if (locked || entryDraft?.revision !== entry.revision) entryDraft = null;
    const editing = entryDraft || entry;
    let { mode } = editing;
    const modeChoice = choose('参赛方式', mode, [['web', '浏览器（可配 Agent）'], ['cc', 'HCB CC 选手端']], value => {
        mode = value;
        update();
    }, { disabled: locked });
    const explanation = note('');
    const options = (name, label, placeholder, type = 'text') => {
        const input = el('input', { class: 'textbox', type, 'aria-label': label, value: editing[name] || '', placeholder, disabled: locked });
        input.addEventListener('input', update);
        return input;
    };
    const warmup = options('warmup', '自测题数字编号', '选填，独立公开题', 'number');
    const retention = options('retention', '录像保存与删除安排', '例：赛后 7 天由组委会删除');
    const settings = row(...[warmup, retention].map(input =>
        el('label', { class: 'control-field' }, input.getAttribute('aria-label'), input)));
    const rearSetting = check('允许手机扫码作为后置机位', editing.rear === true, update, { disabled: locked, 'data-entry': 'rear' });
    const rear = rearSetting.querySelector('input');
    settings.append(rearSetting);
    const reminder = note('');
    const limits = note('');
    const preview = action('预览选手通知', () => openDialog({ title: '选手赛前通知', confirm: '知道了',
        body: [note(explanation.textContent), note(address), note(reminder.textContent)], submit: () => Promise.resolve() }));
    const address = new URL(runtime.base.split('?')[0].replace(/\/control$/, ''), location.origin).href;
    const url = el('input', { class: 'textbox', 'aria-label': '选手比赛地址', value: address, readonly: true });
    url.addEventListener('focus', () => url.select());
    const confirm = action('保存参赛方式', () => openDialog({
        title: '确认本场参赛方式', confirm: '确认保存',
        body: [note(mode === 'cc' ? '所有队伍须使用 HCB CC。网页和 Agent 不能交题。' : '全部选手改用网页参赛，CC 授权将失效。'),
            note('请重新通知选手。首支队伍正式入场后，参赛方式锁定。')],
        submit: () => save('participation', { mode, revision: entry.revision, rear: rear.checked, warmup: warmup.value ? Number(warmup.value) : null, retention: retention.value },
            featureDraft ? '参赛方式已保存。请核对下方功能，再点「应用到本场比赛」。' : '参赛方式已保存'),
    }), true);
    const restoreEntry = action('恢复参赛方式', () => {
        warmup.value = entry.warmup || '';
        retention.value = entry.retention || '';
        rear.checked = !!entry.rear;
        const select = modeChoice.querySelector('select');
        select.value = entry.mode;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        select.focus({ preventScroll: true });
    });
    function update() {
        explanation.textContent = mode === 'cc'
            ? '选手在 HCB CC 内查看题目和榜单。可在 Hydro 在线编程区直接编写、粘贴和修改代码，按题选择语言。编辑器不提供文件上传交题。打印时可粘贴文本或选择文件。'
            : '选手从网页答题。使用命令行等功能时按需安装 Agent。';
        const f = data.services.current.features;
        settings.hidden = mode !== 'cc';
        limits.hidden = mode !== 'cc' || !entry.sharedLimit;
        limits.textContent = limits.hidden ? '' : '机房提醒：当前 Hydro 按 IP 限制提交，同一出口每分钟最多 ' + entry.sharedLimit
            + ' 次。多人共用出口时，请站点管理员核对 limit.by_user 并在测试赛演练集中交题。';
        reminder.textContent = mode === 'cc' ? [
            rear.checked ? '请开启画面采集。独立后置机位仅供实时监考，不录音、不录像、不公开。' : '',
            warmup.value ? '确认入场前可用自测题连接评测机，不会计入正赛。' : '未配置独立自测题，仅支持本机试运行。',
            !f.presence ? '机位与在线状态已关闭，Desktop 无法查看自测报告。' : '',
            f.capture ? '请预览屏幕和本场要求的摄像头。' : '',
            f.recording ? '录制须接入 Relay。' + (retention.value || '请补充录像删除安排。') : '',
        ].join(' ') : f.submit ? '命令行交题需安装 HCB Agent，其他选手可直接使用浏览器。' : '直接使用浏览器，无需安装 Agent。';
        confirm.disabled = locked || (mode === entry.mode && (mode !== 'cc' ||
            (rear.checked === !!entry.rear && Number(warmup.value) === (entry.warmup || 0) && retention.value === (entry.retention || ''))));
        entryDraft = confirm.disabled ? null : { revision: entry.revision, mode,
            rear: rear.checked, warmup: warmup.value, retention: retention.value };
        restoreEntry.hidden = !entryDraft;
        showDraft();
    }
    update();
    return group('选手参赛方式', row(modeChoice, preview), explanation, settings, limits, reminder, url,
        locked ? entryEmergency(entry)
            : el('footer', { class: 'section__footer control-links' }, confirm, restoreEntry, note('只保存参赛方式，下方比赛功能需单独应用。')));
}

function scenarioPanel(scenarios) {
    if (!scenarios) return null;
    const { current, canApply, version, presets } = scenarios;
    const cards = presets.map(preset => {
        const { id, name, participants, staff, media, changes, blockers, warnings } = preset;
        const applied = current === id;
        const ready = canApply && blockers.length === 0;
        const active = applied && changes.length === 0;
        const preview = () => {
            let expired = false;
            const submit = ready && !active ? async () => {
                if (expired) throw Error('请关闭此窗口，重新核对场景预览。');
                try {
                    const result = await post('contest_scenario', { id, version, _reason: '应用' + name });
                    featureDraft = entryDraft = null;
                    await load(result.warning || '已应用' + name);
                    requestAnimationFrame(() => root.querySelector('[data-scenario="' + id + '"] button')?.focus({ preventScroll: true }));
                } catch (error) {
                    if (error.status !== 409) throw error;
                    expired = true;
                    await load();
                    throw Error('比赛配置或入场状态已更新。请关闭此窗口，重新核对场景预览。');
                }
            } : undefined;
            const review = openDialog({ title: name + ' · 变更预览', confirm: submit ? '确认应用场景' : '知道了', submit,
                body: [
                    listTable(['设置', '当前', '应用后'], changes.map(({ label, before, after }) => [label, before, after]), '配置已匹配'),
                    ...blockers.map(text => el('p', { class: 'entry-warning', text })),
                    ...warnings.map(text => note(text)),
                    !ready && data.participation?.canSwitch && action('前往应急交接', () => {
                        review.close();
                        const entry = $('control-entry');
                        entry.dispatchEvent(new Event('hcb:expand'));
                        entry.querySelector('footer button')?.focus({ preventScroll: true });
                        entry.scrollIntoView({ block: 'start' });
                    }),
                    submit && (featureDraft || entryDraft) && note('应用场景后，当前未保存的功能与参赛方式修改将清除。'),
                ] });
            review.dialog.classList.add('control-enable');
        };
        return el('article', { class: 'control-scenario', 'data-scenario': id },
            el('div', { class: 'control-scenario-title' }, el('h3', { text: name }),
                applied && el('span', { class: 'manage-tag', text: '本场预设' })),
            el('dl', {},
                el('dt', { text: '选手' }), el('dd', { text: participants }),
                el('dt', { text: '工作人员' }), el('dd', { text: staff }),
                el('dt', { text: '机房与视频' }), el('dd', { text: media })),
            action('预览' + name, preview, ready && !active));
    });
    return group('这场比赛怎么办？', el('div', { class: 'control-scenarios' }, ...cards));
}

function featurePanel({ services, participation }) {
    const { current, presets, builtins, names, prerequisites, kinds, canManage } = services;
    const choices = [...builtins, ...presets];
    let kind = featureDraft?.kind || current.kind;
    let selected = choices.find(p => p.id === featureDraft?.preset);
    const boxes = {};
    const description = el('span', { class: 'supplementary', role: 'status', id: 'control-preview' });
    const title = el('input', { type: 'text', class: 'textbox', maxLength: 48, placeholder: '例如 校级程序设计赛', 'aria-label': '预设名称' });
    const nameError = el('p', { class: 'manage-error', id: 'control-name-error', role: 'alert', hidden: true });
    function clearNameError() {
        nameError.hidden = true;
        title.removeAttribute('aria-invalid');
        title.removeAttribute('aria-describedby');
    }
    const read = () => Object.fromEntries(Object.entries(boxes).map(([key, node]) => [key, node.checked]));
    const fields = [
        ['榜单与赛后', ['board', 'resolver', 'screens', 'results', 'archive']],
        ['赛事管理', ['overview', 'monitor', 'jury', 'desk', 'perspective']],
        ['现场服务', ['submit', 'print', 'balloons', 'presence']],
        ['视频服务', ['live', 'capture', 'reactions', 'recording']],
    ];
    function refresh() {
        const flags = read();
        const changes = Object.keys(flags).filter(k => flags[k] !== current.features[k]);
        const nameChanged = title.value !== (selected?.revision ? selected.name : '');
        const modified = changes.length || kind !== current.kind;
        featureDraft = modified || nameChanged ? {
            revision: current.revision, features: flags, preset: selected?.id, kind, title: title.value,
        } : null;
        showDraft();
        restore.hidden = !featureDraft && !selected;
        description.textContent = kinds[kind] + ' · 开启 ' + Object.values(flags).filter(Boolean).length + ' 项'
            + (modified ? ' · 尚未应用' : '');
        for (const [key, input] of Object.entries(boxes)) {
            input.closest('label').classList.toggle('changed', changes.includes(key));
        }
    }
    const options = fields.map(([title, keys]) => el('div', { class: 'control-category', role: 'group', 'aria-label': title },
        el('strong', { text: title }), el('div', { class: 'control-options' }, ...keys.map(key => {
            const label = check(names[key], (featureDraft || current).features[key], on => {
                const parent = prerequisites[key];
                if (on && parent) boxes[parent].checked = true;
                if (!on) for (const [child, base] of Object.entries(prerequisites)) if (base === key) boxes[child].checked = false;
                refresh();
            }, { 'data-feature': key });
            label.classList.add('checkbox');
            if (excluded(key) || (key === 'submit' && !participation?.bySite && participation?.mode === 'cc')) label.hidden = true;
            boxes[key] = label.querySelector('input');
            return label;
        }))));
    const manage = (action, label) => {
        const name = title.value.trim();
        if (!name && action !== 'delete') {
            notify(nameError, '请填写预设名称', true);
            title.setAttribute('aria-invalid', 'true');
            title.setAttribute('aria-describedby', nameError.id);
            title.focus();
            return;
        }
        const payload = { action, name, kind, features: read() };
        if (action !== 'create') Object.assign(payload, { id: selected.id, revision: selected.revision });
        openDialog({ title: label, confirm: label, body: [note('只修改当前域的预设库。已经套用预设的比赛保持原配置。')],
            submit: () => save('feature_preset', payload, '域内预设已更新') });
    };
    const overwrite = action('覆盖预设', () => manage('update', '覆盖预设'));
    const remove = action('删除预设', () => manage('delete', '删除预设'));
    overwrite.hidden = remove.hidden = !selected?.revision;
    title.value = featureDraft?.title ?? '';
    title.addEventListener('input', () => {
        if (title.value.trim()) clearNameError();
        refresh();
    });
    function selectPreset(id) {
        clearNameError();
        selected = choices.find(p => p.id === id);
        const model = selected || current;
        kind = model.kind;
        for (const [key, box] of Object.entries(boxes)) box.checked = model.features[key];
        overwrite.hidden = remove.hidden = !selected?.revision;
        title.value = selected?.revision ? selected.name : '';
        refresh();
    }
    const picker = choose('套用预设', selected?.id || '', [
        ['', '当前配置'], ...choices.map(p => [p.id, (p.revision ? '域内 · ' : '') + p.name]),
    ], selectPreset);
    const restore = action('恢复当前功能', () => {
        const select = picker.querySelector('select');
        select.value = '';
        selectPreset('');
        select.focus({ preventScroll: true });
    });
    picker.classList.add('control-preset-picker');
    title.classList.add('control-preset-name');
    const apply = action('应用到本场比赛', () => {
        const features = read();
        const changes = Object.keys(features).filter(k => features[k] !== current.features[k]);
        const paused = changes.filter(k => features[k] && (k === 'print' || k === 'balloons')).map(k => names[k]);
        openDialog({ title: '确认比赛功能', confirm: '确认应用', body: [
            note('将按' + kinds[kind] + '保存本场配置。已关闭功能的访问链接将停止服务。'),
            note(changes.map(k => names[k] + (features[k] ? ' 开启' : ' 关闭')).join('、') || '保留现有功能开关。'),
            ...(paused.length ? [note(paused.join('、') + '开启后暂不接单，可在「现场服务」开启接单。')] : [])],
            submit: () => save('features', { kind, features, revision: current.revision }, '本场比赛功能已更新') });
    }, true);
    refresh();
    const entry = entryPanel(participation);
    if (entry) entry.id = 'control-entry';
    return [!participation?.bySite && scenarioPanel(services.scenarios), entry, group('单项功能设置', row(picker, description),
        note('标记的功能在确认后变更。录像、采集和公开直播须单独授权。'),
        ...options, el('footer', { class: 'section__footer control-links control-apply' }, apply, restore)),
        canManage ? group('当前域的自定义预设', row(title, action('保存为新预设', () => manage('create', '保存预设')), overwrite, remove), nameError,
            note('预设只保存比赛类型与功能开关。赛制、奖项和名单在每场比赛独立设置。')) : null];
}

function constrain(state) {
    const flags = state.services.current.features;
    // Staff assignments, seat allocation and the site inventories use their own
    // permissions. Administrators can prepare them before activating services.
    if (state.links.seats) {
        const base = state.links.seats.split('#')[0];
        if (state.canGrant) state.links.staff = base;
        state.links.seats = base + '#seats';
    }
    for (const [key, feature] of Object.entries({ ...Object.fromEntries(Object.keys(flags).map(k => [k, k])),
        audience: 'board', publicBoard: 'board' })) {
        if (!flags[feature] && key in state.links) state.links[key] = null;
    }
    if (!flags.capture) state.capture = null;
    if (!flags.reactions) state.reactions = null;
    if (state.capture) {
        state.capture.archive &&= flags.recording;
        state.capture.clips &&= flags.reactions;
    }
    return state;
}

function presetBar() {
    const bar = el('div', { class: 'manage-tabs', role: 'radiogroup', 'aria-label': '赛制' });
    for (const preset of data.presets) {
        bar.append(el('button', {
            type: 'button', class: data.preset === preset.id ? 'button primary' : 'button', role: 'radio', 'aria-checked': data.preset === preset.id ? 'true' : 'false', 'data-active': data.preset === preset.id ? '' : undefined,
            text: preset.name, onclick: () => {
                if (data.preset === preset.id) return;
                openDialog({ title: `改用 ${preset.name} 赛制`, confirm: '改用',
                    body: [el('p', { text: preset.id === 'ccpc' ? '将按有提交的正式队数累计向上取整，封榜时停止派送全部气球。保留分榜独立奖项。' : '确认后同时更新榜单与气球设置。奖牌名额、分榜和公开设置保持不变。' }),
                        listTable(['设置', '当前', '改用后'], preset.changes.map(({ label, before, after }) => [label, before, after]), '设置相同')],
                    submit: () => save('preset', { id: preset.id }, '已改用 ' + preset.name + ' 赛制') });
            },
        }));
    }
    return bar;
}

const sameDay = (a, b) => new Date(a).toLocaleDateString('zh-CN', { timeZone: runtime.timeZone }) === new Date(b).toLocaleDateString('zh-CN', { timeZone: runtime.timeZone });
const clock = venueClock(runtime.timeZone, {});
const datedClock = venueClock(runtime.timeZone, { month: 'numeric', day: 'numeric' });
const shortTime = (value, withDate) => withDate ? datedClock(value) : clock(value);

function adjustClock(schedule, key) {
    const delay = key === 'delayMinutes', freeze = key === 'freezeMinutes';
    const name = delay ? '整体顺延' : freeze ? '调整封榜' : '延长比赛';
    const minutes = el('input', { class: 'textbox', type: 'number', min: freeze ? 0 : 1, step: 1, value: freeze ? 30 : 10, required: true });
    const reason = el('input', { class: 'textbox', required: true, maxlength: 160, placeholder: '只写入操作记录，不随公告发布' });
    const preview = el('p', { role: 'status' });
    const ack = el('input', { type: 'checkbox' });
    const risk = el('label', { class: 'manage-error impact-check' }, ack, '我已核对将提前公开的成绩范围');
    const announce = el('input', { type: 'checkbox' });
    const update = () => {
        const start = Date.parse(schedule.beginAt), end = Date.parse(schedule.endAt);
        const offset = minutes.valueAsNumber * 60000;
        const lock = Date.parse(schedule.lockAt);
        const next = freeze ? (offset ? end - offset : null) : delay ? lock + offset : lock;
        const exposing = freeze && schedule.frozen && (!next || next > lock);
        ack.checked = false;
        risk.hidden = !exposing;
        ack.required = exposing;
        const when = next ? '封榜 ' + formatTime(next) : '不封榜';
        const valid = minutes.validity.valid && Number.isFinite(+new Date(end + offset)) && (!freeze || !next || next > start);
        const change = delay ? '开赛 ' + formatTime(start + offset) + '，结束 ' + formatTime(end + offset) + '，' + when
            : freeze ? '原安排为' + (lock ? formatTime(lock) + ' 封榜' : '不封榜') + '，调整后' + when
            : '截止时间从 ' + formatTime(end) + ' 延至 ' + formatTime(end + offset) + '。封榜时刻不变，按结束时间解封的计划顺延';
        preview.textContent = valid ? '影响已报名的 ' + schedule.entrants + ' 队。' + change + '。' +
            (exposing ? '部分原来封榜的成绩将立即公开。' : freeze && next && next < Date.now() ? '将立即封榜，已经展示过的成绩无法收回。' : '')
            : freeze ? '封榜时长应小于比赛时长，填 0 取消封榜。' : '请用正整数填写分钟数。';
    };
    minutes.oninput = update;
    update();
    openDialog({ title: name, confirm: '确认' + name, body: [el('div', { class: 'contest-impact' },
        el('label', { class: 'control-field' }, freeze ? '最后几分钟封榜（0 表示取消）' : delay ? '顺延分钟数' : '延长分钟数', minutes),
        preview, risk, el('label', { class: 'control-field' }, '调整原因', reason),
        schedule.canAnnounce ? el('label', { class: 'impact-check' }, announce, '同时发全场公告，仅公布开赛、结束和封榜安排')
            : note('请联系答疑与公告负责人通知全场。'),
        note('请为离线机位安排现场通知。调整后核对选手倒计时与榜单。')),
    ], submit: () => {
        if (!reason.value.trim()) throw Error('请填写调整原因');
        return save('schedule', { version: schedule.version, [key]: minutes.valueAsNumber, _reason: reason.value.trim(),
            confirmExposure: ack.checked, announce: announce.checked },
        '赛程已保存。' + (announce.checked ? '已发公告，请人工通知离线机位。' : '请通知全场并核对倒计时。'));
    } });
}

function contestBlock() {
    const { contest } = data;
    const [phase, tone] = phases[contest.phase];
    const unlock = contest.phase === 'sealed' ? el('button', { class: 'button primary', type: 'button', text: '解除封榜', onclick: () => openDialog({
        title: '解除封榜', confirm: '解除封榜',
        body: [el('p', { text: '所有观众立即看到最终榜单，公开的选手屏幕和暂缓的气球随之放行。' })],
        submit: () => save('unlock', {}, '已解除封榜'),
    }) }) : null;
    return el('div', { class: 'control-status' },
        el('span', { class: `problem__tag-item manage-tag ${tone}`, text: phase }),
        el('span', { title: formatTime(contest.beginAt) + ' – ' + formatTime(contest.endAt),
            text: shortTime(contest.beginAt, true) + ' – ' + shortTime(contest.endAt, !sameDay(contest.beginAt, contest.endAt)) }),
        contest.lockAt ? el('span', { class: 'resolver-muted', title: formatTime(contest.lockAt), text: '封榜 ' + shortTime(contest.lockAt, !sameDay(contest.beginAt, contest.lockAt)) }) : null,
        contest.lockAt && !contest.unlocked && data.board.autoUnfreezeMinutes != null ? el('span', {
            text: (data.board.unfreezePolicy === 'scheduled' ? '定时解封 ' : '开始检查解封条件 ') + shortTime(new Date(contest.endAt).getTime() + data.board.autoUnfreezeMinutes * 60_000, false),
            title: formatTime(new Date(contest.endAt).getTime() + data.board.autoUnfreezeMinutes * 60_000),
        }) : null,
        data.schedule?.delay ? action('整体顺延', () => adjustClock(data.schedule, 'delayMinutes')) : null,
        data.schedule?.extension && !data.schedule.extension.blocked ? action('延长比赛', () => adjustClock(data.schedule, 'extendMinutes')) : null,
        data.schedule?.freeze ? action('调整封榜', () => adjustClock(data.schedule, 'freezeMinutes')) : null,
        data.schedule?.extension?.blocked ? link('在 Hydro 核对赛程', data.links.edit) : null,
        unlock);
}


function medalEditor(board) {
    const tiers = [['gold', '金牌'], ['silver', '银牌'], ['bronze', '铜牌']];
    if (board.medalBasis === 'count') {
        return row(...tiers.map(([key, name]) => number(name + '数量', board.medalCounts[key],
            (value) => save('board', { medals: { [key]: value } }), { required: true, max: 100000 })));
    }
    const basis = board.medalBasis === 'ratio' ? '按比例' : '按金牌倍数';
    const counts = tiers.map(([key, label]) => label + ' ' + board.medalCounts[key]).join('、');
    return row(el('span', { text: '当前' + basis + '折算为' + counts }),
        el('button', { class: 'button', type: 'button', text: '改为固定数量', onclick: () => openDialog({
            title: '改为固定数量', confirm: '确认转换',
            body: [el('p', { text: '将三档名额固定为' + counts + '。此后名额不会随参赛队伍数或成绩变化。' })],
            submit: () => save('board', { medalBasis: 'count', medals: board.medalCounts }, '奖牌名额已改为固定数量'),
        }) }));
}

function rules({ board, links, fields }) {
    return [
        missing('board'),
        group('赛制与同分规则', presetBar(),
            row(choose(fields.tieBreak.label, board.tieBreak, fields.tieBreak.options, value => save('board', { tieBreak: value })),
                helpTip('同分计分', fields.tieBreak.hint)),
            row(check('封榜前隐藏题号', board.ccpcBoard.enabled, (enabled) => save('board', { ccpcBoard: { enabled } })),
                check(fields.ignoreAfterAccept.label, board.ignoreAfterAccept, (value) => save('board', { ignoreAfterAccept: value })), helpTip('忽略提交', fields.ignoreAfterAccept.hint)),
            board.ccpcBoard.enabled ? row(number('过题达到', board.ccpcBoard.reveal, (reveal) => save('board', { ccpcBoard: { reveal } }),
                { min: 1, max: board.ccpcBoard.revealBasis === 'percent' ? 100 : 100000 }),
                choose('单位', board.ccpcBoard.revealBasis, [['count', '队'], ['percent', '% 队伍'], ['min', '队或比例，取较小']],
                    (value) => save('board', { ccpcBoard: { revealBasis: value, reveal: value === 'percent' ? 20 : 50 } })),
                board.ccpcBoard.revealBasis === 'min' ? number('比例 %', board.ccpcBoard.revealPercent ?? 20,
                    (revealPercent) => save('board', { ccpcBoard: { revealPercent } }), { min: 1, max: 100 }) : null,
                el('span', { class: 'resolver-muted', text: '显示题号' })) : null,
            related(settingsLink('完整榜单规则', links.settings + '#ranking'), settingsLink('题号显示规则', links.settings + '#board-mode'))),
        group('封榜与解封',
            number(fields.autoUnfreezeMinutes.label, board.autoUnfreezeMinutes ?? '', (v) => save('board', { autoUnfreezeMinutes: v }),
                { placeholder: '留空关闭', min: 0, required: false }),
            el('p', { class: 'help-text', text: fields.autoUnfreezeMinutes.hint }),
            choose(fields.unfreezePolicy.label, board.unfreezePolicy, fields.unfreezePolicy.options, value => save('board', { unfreezePolicy: value })),
            el('p', { class: 'help-text', text: fields.unfreezePolicy.hint }),
            related(settingsLink('封榜与解封设置', links.settings + '#freeze'))),
    ];
}

function awards({ board, links, fields }) {
    const trophiesShared = board.podiumTie === 'shared';
    const tiesMixed = board.medalSameScore !== trophiesShared;
    return [
        missing('board'),
        group('奖牌与奖杯',
            medalEditor(board),
            row(check('冠亚季军奖杯', board.podiumEnabled, (value) => save('board', { podiumEnabled: value }))),
            board.podiumEnabled ? row(...board.podiumNames.map((name, index) => number(name + '奖杯数量', board.podiumCounts[index], (value) =>
                save('board', { podiumCounts: board.podiumCounts.map((count, i) => i === index ? value : count) }),
                { required: true, max: 100000 }))) : null,
            row(check('并列同奖', tiesMixed ? null : trophiesShared,
                (value) => save('board', { medalSameScore: value, podiumTie: value ? 'shared' : 'lastAccept' }),
                { 'aria-describedby': tiesMixed ? 'control-award-ties' : null }),
                check(fields.firstSolve.label, board.firstSolve, (value) => save('board', { firstSolve: value })),
                check(fields.unofficialFirstSolve.label, board.unofficialFirstSolve, (value) => save('board', { unofficialFirstSolve: value }), { disabled: !board.firstSolve })),
            tiesMixed ? el('p', { class: 'help-text', id: 'control-award-ties', text: board.medalSameScore
                ? '当前奖牌并列同奖，奖杯优先给最后一题通过较早的队伍。勾选可让两者均并列同奖。'
                : '当前奖牌按名额颁发，奖杯并列同奖。勾选可让两者均并列同奖。' }) : null,
            related(settingsLink('奖牌与奖杯规则', links.settings + '#ranking'), settingsLink('各榜奖项', links.settings + '#board-awards'), settingsLink('特别奖', links.settings + '#special-awards'))),
        group('手动分榜', el('p', { text: '已建 ' + board.manualBoards + ' 个分榜。新增分榜默认不发奖，请逐榜设置奖项。' }),
            related(settingsLink('编辑手动分榜', links.settings + '#manual-boards'))),
    ];
}

function broadcastAccess(capture, links) {
    if (!links.live) return null;
    if (!capture) return data.manager && !data.services.unavailable?.capture
        ? settingsLink('设置画面采集', setupUrl('capture', 'media')) : null;
    const reason = capture.monitorOnly ? '仅监考模式下无法公开画面。'
        : !capture.enabled ? '采集已暂停。' : capture.allowBroadcast === false ? '本场还没有授权导播台使用采集画面。' : '';
    return row(check('比赛中公开选手屏幕', !reason && capture.screenDuringContest,
        screenDuringContest => save('capture', { screenDuringContest }), { disabled: !!reason }),
        helpTip('公开选手屏幕', '启用后，导播可在比赛期间播出选手屏幕。'),
        reason && note(reason), reason && settingsLink('调整采集与直播授权', links.capture + '#capture'));
}
function access({ board, capture, links, reactions, fields }) {
    return [
        missing('board'),
        group('榜单与接口', ...['publicAccess', 'showIdentity', 'ccsApi'].map(key =>
            row(check(fields[key].label, board[key], value => save('board', { [key]: value })), helpTip(fields[key].label, fields[key].hint))),
            related(link('公开榜单地址', links.publicBoard), settingsLink('访问地址与最终结果', links.settings + '#board-access'))),
        missing('capture', 'live', 'reactions'),
        capture || reactions ? group('画面与视频',
            capture && broadcastAccess(capture, links),
            reactions ? row(check('公开反应视频', reactions.publicEnabled, (enabled) => save('reactions', { enabled }))) : null,
            reactions ? related(settingsLink('视频公开与下载权限', links.reactions && links.reactions + '#public')) : null) : null,
    ];
}

function venue({ balloons, contest, links, participation }) {
    const cc = !participation?.bySite && participation?.mode === 'cc';
    return [
        participation?.bySite && group('考点与机房', related(settingsLink('分配队伍和设置参赛方式', links.sites))),
        service('print', group('文档打印',
            row(check('允许选手打印', contest.allowPrint, allowPrint => save('print', { allowPrint })),
                !contest.allowPrint && note('选手暂时不能申请打印，可以先检查设备。')),
            cc && note('选手在 CC 页面选择文件或粘贴内容后申请打印。'),
            participation?.bySite && (data.manager || data.siteManager) && data.services.current.features.print && sitePrinting(),
            !participation?.bySite && !links.printers && note('打印机和座区由打印工作站管理，设备清单仅站点管理员可见。'),
            related(settingsLink('打印设备与队列', links.printers)))),
        service('balloons', links.balloons && group('气球与小票',
            row(check('气球配送', balloons.enabled, enabled => save('balloons', { enabled })),
                check('小票', balloons.tickets, enabled => save('balloons', { tickets: { enabled } })),
                check('每队各自配色', balloons.teamColors, teamColors => save('balloons', { teamColors }))),
            !balloons.enabled && note('已暂停配送，可先设置小票和配色。'),
            row(choose('一血气球', balloons.first.style, [['problem', '题目颜色，标记一血'], ['uniform', '统一的一血气球'], ['sequence', '统一，按全场顺序编号']],
                style => save('balloons', { first: { style } })),
                choose('封榜后的气球', balloons.afterFreeze, balloonFreezePolicies, afterFreeze => save('balloons', { afterFreeze })),
                balloons.afterFreeze === 'encourage' ? number('不足几个时继续发', balloons.encourageCount ?? 3, encourageCount => save('balloons', { encourageCount }), { min: 1, max: 20 }) : null),
            related(settingsLink('气球颜色与小票分单', links.balloons + '#settings'), link('配送队列', links.balloons + '#deliver')))),
        service('presence', links.presence && group('机位与登录', links.seats ? null : note('机位表和岗位权限由域比赛管理员维护。'),
            related(settingsLink('工作站与机位', links.seats), link('机位监控', links.presence)))),
        !cc && service('submit', group('Agent 命令行提交',
                note(participation?.bySite ? '仅 Web + Agent 分区可以使用命令行交题。' : '本场允许使用 Agent 交题，选手也可以直接在网页交题。'),
                related(settingsLink('下载 Agent 与查看常用命令', links.submit)))),
    ];
}

function captureToggle(capture) {
    return check('画面采集', capture.enabled, (enabled, box) => {
        if (enabled) return save('capture', { enabled });
        box.checked = true;
        openDialog({
            title: '停用画面采集', confirm: '确认停用',
            body: [el('p', { text: '采集页立即断开，导播台和直播中的队伍画面随之停止。设备和链接保留。' })],
            submit: () => save('capture', { enabled: false }, '画面采集已停用'),
        });
    });
}

function media({ capture, reactions, links }) {
    const canRecord = capture && (data.services.current.features.recording || reactions);
    return [
        service('capture', capture && group('屏幕与摄像头',
            row(captureToggle(capture), check('摄像头', capture.webcam, webcam => save('capture', { webcam }))),
            !capture.enabled && note('采集已暂停，检查设备和摄像头设置后再启用。'),
            related(settingsLink('选择 Relay 与管理设备', links.capture && links.capture + '#capture'),
                settingsLink('采集设备与网络', links.capture && links.capture + '#network'), link('试录与压力测试', canRecord && links.capture && links.capture + '#tests')))),
        service('live', links.live && group('直播与导播',
            broadcastAccess(capture, links),
            related(settingsLink('直播设置与 OBS', links.live)))),
        service('reactions', reactions && group('反应视频',
            row(check('公开反应视频', reactions.publicEnabled, enabled => save('reactions', { enabled }))),
            !capture?.clips && note('尚未授权录制提交片段，可先设置片段范围和时长。'),
            related(settingsLink('提交片段录制设置', capture && setupUrl('reactions', 'recording')),
                settingsLink('视频版式', links.reactions && links.reactions + '#layouts'), settingsLink('渲染队列', links.reactions && links.reactions + '#queue')))),
        missing('recording'),
        canRecord && tagged('recording', group('录制与存储',
            related(settingsLink('设置录制、画质与存储', links.capture && links.capture + '#settings'),
                link('录像状态', links.capture && links.capture + '#recordings'), link('录制与存储', '#recording')))),
    ];
}

function recordingOptions({ capture, links, services }) {
    const { recording, reactions } = services.current.features;
    return [
        missing('recording', 'reactions'),
        !recording && !reactions && missing('capture'),
        capture && (recording || reactions) && tagged([recording && 'recording', reactions && 'reactions'].filter(Boolean).join(' '),
            group('录制设置', row(captureToggle(capture)),
                note(capture.monitorOnly ? '当前仅监考。如需录像，请先关闭仅监考模式，再单独授权录制。'
                    : (capture.enabled ? '' : '画面采集尚未启动。') + '下方参数在点击「保存录制设置」后生效。'),
                related(capture.monitorOnly && settingsLink('调整仅监考模式', links.capture + '#capture'),
                    settingsLink('采集设备与网络', links.capture && links.capture + '#network')))),
    ];
}

const note = text => el('p', { class: 'help-text', text });
function work(state) {
    const { links, contest } = state;
    const stage = stageOf(contest.phase);
    const actions = [
        () => [link('编辑比赛', links.edit), settingsLink('考点与分区', links.sites), link('赛制与计分', '#rules'), taskLink('presence', 'venue', '机位监控', links.presence), link('观众视角', links.audience)],
        () => [taskLink('monitor', 'jury', '评测监控', links.monitor), taskLink('desk', 'jury', '答疑与公告', links.desk),
            taskLink('balloons', 'venue', '气球配送', links.balloons && links.balloons + '#deliver'),
            taskLink('screens', 'screens', '大屏管理', links.screens && '#screens')],
        () => [taskLink('jury', 'jury', '裁判操作', links.jury), taskLink('results', 'results', pointsRule() ? '成绩与导出' : '成绩快照与导出', links.results),
            !pointsRule() && link('奖项核对', '#awards'), taskLink('resolver', 'results', '滚榜设置与播放', links.resolver)],
    ];
    return [
        group(['赛前准备', '赛中常用操作', '赛后常用操作'][stage], related(...actions[stage]())),
        group('赛事检查', checks(state, () => load(), checkSetup)),
        missing('overview', 'perspective', 'board'),
        tagged('overview perspective board', group('比赛视图', related(link('赛况总览', links.overview), link('比赛榜单', links.board), link('观众视角', stage && links.audience),
            link('选手视角', links.perspective), link('编辑比赛', !focusedSetup && stage && links.edit)))),
    ];
}

function jury({ links, canVerdict }) {
    return [
        service('desk', links.desk && group('答疑与公告',
            related(settingsLink('答疑分工与封榜提醒', links.desk + '#settings'), link('答疑与公告', links.desk)))),
        service('jury', links.jury && group('裁判操作', !canVerdict ? note('人工改判需要相应裁判权限。') : null,
            related(link('暂缓公布', links.jury + '#holds'), link('人工改判', canVerdict && links.jury + '#verdicts')))),
        service('monitor', links.monitor && group('评测监控',
            related(link('评测队列与监控', links.monitor), settingsLink('评测机与调度', links.judges)))),
    ];
}
function screens({ links }) {
    return [
        service('screens', links.screens && group('大屏设备', note('在设备列表中查看在线状态、当前画面和投屏反馈。'),
            related(settingsLink('设备与投屏状态', links.screens + '#screen-devices'), link('打开配对页', '/xcpcio-screen')))),
        links.screens && group('画面与链接', related(settingsLink('大屏画面与链接', links.screens), settingsLink('现场通知', links.screens + '#screen-message'),
            settingsLink('倒计时', links.screens + '#screen-countdown'), settingsLink('滚榜画面', links.resolver && links.screens + '#screen-resolver'))),
        links.screens && missing('resolver'),
    ];
}
function results({ links }) {
    if (pointsRule()) return [service('results', links.results && group('成绩与导出',
        note('按 Hydro 当前判定统计，重判后重新导出即可。'),
        related(settingsLink('查看成绩与导出', links.results), link('查看得分榜', links.board))))];
    return [
        service('results', links.results && group('成绩快照与导出', note('按当前全部队伍直接下载，或在成绩页选择分榜和历史快照。CDP 包含封榜后的真实判定，请勿公开。'),
            related(settingsLink('保存快照', links.results + '#snapshot'), settingsLink('成绩比较与 CSV', links.results + '#standings'),
                link('下载 CDP 滚榜包（ZIP）', links.results + '/export/cdp?source=current&board=all')))),
        service('archive', links.results && data.services.current.features.archive && group('比赛代码归档',
            note('导出代码需具备查看本场提交源码的权限。'),
            related(settingsLink('核对归档范围', links.results + '#standings')))),
        missing('resolver'),
        tagged('resolver', group('颁奖与滚榜', related(focusedSetup ? settingsLink('核对奖项', setupUrl('board', 'awards')) : link('核对奖项', '#awards'),
            settingsLink('特别奖', links.settings + '#special-awards'),
            settingsLink('滚榜设置与播放', links.resolver), settingsLink('滚榜画面', links.resolver && links.screens && links.screens + '#screen-resolver')))),
    ];
}
function pointRules({ contest, links }) {
    const strict = contest.rule === 'strictioi';
    return [
        group(strict ? '严格 IOI 计分' : 'IOI 计分', note(strict
            ? '每题合并各子任务历次最高分，再按题目权重计算总分。'
            : 'Hydro 取每题的单次最高分，再按题目权重计算总分。'),
        note('所有考点共用 Hydro 的题目、评测和重测流程。提交反馈和榜单可见时间沿用 Hydro。'),
        related(link('编辑比赛规则', links.edit))),
        service('board', links.board && group('Hydro 得分榜', related(link('查看得分榜', links.board), settingsLink('成绩与导出', links.results)))),
    ];
}
const sections = [
    ['work', '赛事总览', work], ['features', '比赛场景与功能', featurePanel], ['rules', '赛制与计分', rules], ['awards', '榜单与奖项', awards], ['access', '公开与访问', access],
    ['venue', '现场服务', venue], ['jury', '裁判工作', jury], ['media', '直播与录制', media], ['recording', '录制与存储', recordingOptions],
    ['screens', '大屏管理', screens], ['results', '成绩与颁奖', results],
    ['copy', '复制比赛', () => [group('复制比赛', copyPanel())]],
    ['history', '操作记录', ({ links }) => [group('操作审计', auditPanel()), group('配置变更明细', historyPanel(), related(link('裁判操作记录', links.jury && links.jury + '#log')))]],
];
function render() {
    if (!data) return;
    const flags = data.services.current.features;
    const show = { features: data.manager, copy: data.manager, recording: !!data.links.capture && (flags.recording || flags.reactions), media: !!(data.links.live || data.reactions || data.links.capture),
        venue: flags.print || flags.balloons || flags.presence || (data.participation?.mode !== 'cc' && flags.submit), jury: flags.jury || flags.desk || flags.monitor,
        screens: flags.screens, results: flags.results || flags.resolver };
    const available = sections.filter(([key]) => (data.manager || show[key] !== false)
        && !(pointsRule() && ['awards', 'access', 'screens'].includes(key))).map(([id, label, renderSection]) => {
        if (!pointsRule()) return [id, label, renderSection];
        if (id === 'rules') return [id, '赛制与计分', pointRules];
        return [id, ({ results: '成绩与导出', media: '监考与录制', jury: '答疑与评测' })[id] || label, renderSection];
    });
    const [key, , content] = available.find(([id]) => '#' + id === location.hash) || available[0];
    const previous = nav.querySelector('[aria-current]');
    if (nav.dataset.items !== available.map(s => s[0]).join(',')) {
        nav.dataset.items = available.map(s => s[0]).join(',');
        nav.replaceChildren(...available.map(([id, label]) => el('li', { class: 'menu__item' },
            el('a', { class: 'menu__link', href: '#' + id, text: label }))));
    }
    for (const a of nav.querySelectorAll('a')) {
        a.classList.toggle('active', a.hash === '#' + key);
        if (a.hash === '#' + key) a.setAttribute('aria-current', 'page');
        else a.removeAttribute('aria-current');
    }
    const phase = $('control-phase');
    const reopen = !$('control-incident')?.hidden && phase.dataset.key === key;
    const incident = incidentPanel(data, () => load(), { taskLink, settingsLink }, () => {
        const focusEntry = () => {
            const entry = $('control-entry');
            if (!entry || phase.dataset.key !== 'features') return;
            entry.dispatchEvent(new Event('hcb:expand'));
            const target = entry.querySelector('select:enabled, footer button:enabled') || entry.querySelector('[readonly]');
            target?.focus({ preventScroll: true });
            (target || entry).scrollIntoView({ block: 'center' });
        };
        if (key === 'features') {
            incident.toggle(false);
            focusEntry();
        }
        else {
            addEventListener('hashchange', () => requestAnimationFrame(focusEntry), { once: true });
            location.hash = 'features';
        }
    });
    const header = contestBlock();
    header.append(incident.button);
    phase.dataset.key = key;
    phase.replaceChildren(header, incident.panel);
    if (reopen || location.hash === '#incident') {
        incident.toggle(true);
        // Consume a deep link just once, so closing the panel survives refreshes.
        if (location.hash === '#incident') history.replaceState(history.state, '', '#work');
    }
    const { kinds, current: profile, scenarios } = data.services;
    $('control-draft').closest('a').hidden = !data.manager;
    showDraft();
    const scenarioName = scenarios?.presets.find(item => item.id === scenarios.current)?.name;
    $('control-kind').textContent = (scenarioName || kinds[profile.kind]) + ' · 已启用 ' + Object.values(profile.features).filter(Boolean).length + ' 项功能';
    const quick = ['rules', 'awards', 'access', 'venue', 'media'].includes(key);
    root.replaceChildren(...content(data).filter(Boolean));
    recording.hidden = key !== 'recording' || !show.recording;
    const tracks = [flags.recording, flags.reactions, data.capture?.monitorOnly].join('/');
    if (!recording.hidden && recordingMounted !== tracks) {
        recordingMounted = tracks;
        mountRecordingSettings(recording.firstElementChild, data.links.capture);
    }
    if (flags.board && ['rules', 'awards', 'access'].includes(key)) tagged('board', root.firstElementChild);
    if (key === 'screens' && flags.screens) tagged(flags.resolver ? 'screens resolver' : 'screens', root.children[1]);
    if (focusedSetup && data.manager && Object.hasOwn(serviceHints, pendingSetup)) {
        const target = root.querySelector('[data-service~="' + pendingSetup + '"]')?.closest('section');
        if (target) {
            const confirming = !!target.querySelector('.control-inline');
            for (const section of root.children) {
                const related = section.matches('[data-service~="' + pendingSetup + '"]')
                    || (pendingSetup === 'board' && flags.board && ['rules', 'awards'].includes(key));
                section.hidden = section !== target && (confirming || !related);
            }
            for (const item of target.querySelectorAll('.control-inactive')) item.hidden = item.dataset.service !== pendingSetup;
            if (!flags[pendingSetup]) recording.hidden = true;
            document.querySelector('.xcpcio-control').classList.add('control-focused');
        }
    }
    const editable = quick && !root.querySelector('.control-inline')
        && !!root.querySelector('section:not([hidden]) :is(input:enabled, select:enabled)');
    $('control-save-hint').hidden = !editable;
    savebar.hidden = !editable && status.hidden;
    const current = nav.querySelector('[aria-current]');
    if (previous !== current) positionSidebar(current, root);
}

addEventListener('hashchange', () => {
    if (failed || saving) {
        const active = nav.querySelector('[aria-current]');
        if (active) history.replaceState(null, '', active.href);
        if (failed) retry.focus();
        return;
    }
    notify(status, '');
    render();
});
load();
