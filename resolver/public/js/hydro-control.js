// Quick settings save through their owning modules. The recording editor shares its explicit save
// action with the capture page so staff can review both sources and their combined bandwidth.
import { incidentPanel } from './hydro-incident.js';
import { copyPanel } from './hydro-control-copy.js';
import { checks, historyPanel, auditPanel, stageOf } from './hydro-control-review.js';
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
let recordingMounted = false;
recording.addEventListener('xcpcio-recording-saved', event => {
    if (event.detail && data.versions.capture) data.versions.capture.recording = event.detail;
});
const phases = { before: ['未开始', ''], running: ['进行中', 'manage-tag--ok'], frozen: ['封榜中', 'manage-tag--warn'], sealed: ['已结束 · 封榜中', 'manage-tag--warn'], ended: ['已结束', ''] };
let data = null;
// A draft belongs to this page and revision only. Never persist a contest configuration in the browser.
let featureDraft = null;
function featureProfile({ services, contest, balloons }) {
    const current = services.current;
    return current.revision ? current : { ...current, features: {
        ...current.features, print: contest.allowPrint, balloons: balloons.enabled,
    } };
}
function showDraft() {
    const badge = $('control-draft');
    badge.hidden = !(featureDraft || entryDraft) || location.hash === '#features';
}

const retry = $('control-retry'), reload = $('control-reload');
const savebar = $('control-savebar');
let failed = null, saving = false, loading = 0, entryDraft = null;
$('control-back').href = runtime.base.split('?')[0].replace(/\/control$/, '');

async function load(message = '') {
    const request = ++loading;
    try {
        const state = await get();
        if (request !== loading) return;
        data = constrain(state);
        if (featureDraft && featureDraft.revision !== state.services.current.revision) {
            featureDraft = null;
            message = '本场功能已由其他工作站更新，请重新核对设置。';
        }
        if (entryDraft && (state.participation?.locked || entryDraft.revision !== state.participation?.revision)) {
            entryDraft = null;
            message = '参赛方式已更新或锁定，请核对当前入口。';
        }
        failed = null;
        root.inert = false;
        retry.hidden = reload.hidden = true;
        notify(status, message);
        render();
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
        else if (previous && document.activeElement === document.body) {
            [...root.querySelectorAll('input, select')].find(node => focusLabel(node) === previous)?.focus({ preventScroll: true });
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
    const input = el('input', { class: 'textbox', type: 'number', step: 1, min: 0, value, 'aria-label': label, ...attrs });
    input.addEventListener('change', () => { if (input.checkValidity()) onchange(input.value === '' && attrs.placeholder ? null : Number(input.value)); else input.reportValidity(); });
    return el('label', { class: 'control-field control-field--short' }, label, input);
};
const link = (label, href) => href ? el('a', { class: 'button', href, text: label }) : null;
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

function entryEmergency(entry) {
    if (!entry.canSwitch) return note('本场入口已锁定。单队电脑故障请在机位分配中处理。');
    const mode = entry.mode === 'cc' ? 'web' : 'cc';
    const target = mode === 'cc' ? 'HCB CC' : '浏览器';
    const names = { cliSubmit: '终端交题', cliPrint: '终端打印', rear: '后置机位' };
    const choices = {};
    const extras = mode === 'cc' ? el('details', {},
        el('summary', { text: '重新选择 CC 权限（默认全关）' }),
        note('仅为本次重新入场选择。打印和画面采集需已启用相应功能，后置只供实时监看。'),
        row(...Object.entries(names).map(([key, value]) => {
            choices[key] = el('input', { type: 'checkbox' });
            return el('label', {}, choices[key], ' 本次允许' + value);
        }))) : null;
    const button = action('预览全场切换', async () => {
        button.disabled = true;
        button.textContent = '正在核对机位与回执…';
        const reason = el('input', { required: true, class: 'textbox', maxlength: 160, placeholder: '例如 机房网络故障，CC 暂时无法入场' });
        const acknowledged = el('input', { required: true, type: 'checkbox' });
        const scope = el('p', { role: 'status' });
        const selected = Object.fromEntries(Object.entries(choices).map(([key, value]) => [key, value.checked]));
        const allowed = Object.keys(selected).filter(key => selected[key]).map(key => names[key]);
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
            if (!p.version || p.mode !== mode || Object.keys(selected).some(key => p[key] !== selected[key]))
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
                        (allowed.length ? '本次额外允许' + allowed.join('、') + '。' : '终端交题、终端打印和后置机位均关闭。')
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
                        await load(result.warning || '已改用' + target + '。请核对首队重新入场、交题和共享。');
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
    const contact = options('contact', '断网求助方式', '例：举手或拨打赛场电话');
    const settings = row(...[warmup, contact, retention].map(input =>
        el('label', { class: 'control-field' }, input.getAttribute('aria-label'), input)));
    const command = (name, label) => {
        const input = el('input', { type: 'checkbox', disabled: locked });
        input.checked = editing[name] === true;
        input.addEventListener('change', update);
        input.dataset.entry = name;
        settings.append(el('label', { class: 'control-check' }, input, el('span', { text: label })));
        return input;
    };
    const rear = command('rear', '允许手机扫码作为后置机位');
    const cliSubmit = command('cliSubmit', '允许 CC 命令行交题');
    const cliPrint = command('cliPrint', '允许 CC 命令行打印');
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
        submit: () => save('participation', { mode, revision: entry.revision, cliSubmit: cliSubmit.checked, cliPrint: cliPrint.checked, rear: rear.checked, warmup: warmup.value ? Number(warmup.value) : null, retention: retention.value, contact: contact.value },
            featureDraft ? '参赛方式已保存。请核对下方功能，再点「应用到本场比赛」。' : '参赛方式已保存'),
    }), true);
    const restoreEntry = action('恢复参赛方式', () => {
        warmup.value = entry.warmup || '';
        contact.value = entry.contact || '';
        retention.value = entry.retention || '';
        for (const input of [cliSubmit, cliPrint, rear]) input.checked = entry[input.dataset.entry] === true;
        const select = modeChoice.querySelector('select');
        select.value = entry.mode;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        select.focus({ preventScroll: true });
    });
    function update() {
        explanation.textContent = mode === 'cc'
            ? '选手在 HCB CC 内查看题目和榜单。可在 Hydro 在线编程区直接编写、粘贴和修改代码，按题选择语言。编辑器不提供文件上传交题。打印时可粘贴文本或选择文件。'
            : '选手从网页答题。使用命令行等功能时按需安装 Agent。';
        const f = featureProfile(data).features;
        settings.hidden = mode !== 'cc';
        limits.hidden = mode !== 'cc' || !entry.sharedLimit;
        limits.textContent = limits.hidden ? '' : '机房提醒：当前 Hydro 按 IP 限制提交，同一出口每分钟最多 ' + entry.sharedLimit
            + ' 次。多人共用出口时，请站点管理员核对 limit.by_user 并在测试赛演练集中交题。';
        reminder.textContent = mode === 'cc' ? [
            rear.checked ? '请开启画面采集。独立后置机位仅供实时监考，不录音、不录像、不公开。' : '',
            cliSubmit.checked ? '可在 CC 登录后用 submit 提交本地源码。' : '',
            cliPrint.checked ? '命令行打印还需开启文档打印。' : '',
            warmup.value ? '确认入场前可用自测题连接评测机，不会计入正赛。' : '未配置独立自测题，仅支持本机试运行。',
            !f.presence ? '机位与在线状态已关闭，Desktop 无法查看自测报告。' : '',
            f.capture ? '请预览屏幕和本场要求的摄像头。' : '',
            f.recording ? '录制须接入 Relay。' + (retention.value || '请补充录像删除安排。') : '',
            contact.value ? '断网求助：' + contact.value : '建议预留断网求助方式。',
        ].join(' ') : f.submit ? '命令行交题需安装 HCB Agent，其他选手可直接使用浏览器。' : '直接使用浏览器，无需安装 Agent。';
        confirm.disabled = locked || (mode === entry.mode && (mode !== 'cc' ||
            (cliSubmit.checked === !!entry.cliSubmit && cliPrint.checked === !!entry.cliPrint && rear.checked === !!entry.rear && Number(warmup.value) === (entry.warmup || 0) && retention.value === (entry.retention || '') && contact.value === (entry.contact || ''))));
        entryDraft = confirm.disabled ? null : { revision: entry.revision, mode, cliSubmit: cliSubmit.checked, cliPrint: cliPrint.checked,
            rear: rear.checked, warmup: warmup.value, retention: retention.value, contact: contact.value };
        restoreEntry.hidden = !entryDraft;
        showDraft();
    }
    update();
    return group('选手参赛方式', row(modeChoice, preview), explanation, settings, limits, reminder, url,
        locked ? entryEmergency(entry)
            : el('footer', { class: 'section__footer control-links' }, confirm, restoreEntry, note('只保存参赛方式，下方比赛功能需单独应用。')));
}

function featurePanel({ services, contest, balloons, participation }) {
    const { presets, builtins, names, prerequisites, kinds, canManage } = services;
    const current = featureProfile({ services, contest, balloons });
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
        const changes = Object.keys(features).filter(k => features[k] !== current.features[k]
            || k === 'print' && features.print !== contest.allowPrint || k === 'balloons' && features.balloons !== balloons.enabled);
        openDialog({ title: '确认比赛功能', confirm: '确认应用', body: [
            note('将按' + kinds[kind] + '保存本场配置，打印和气球同步切换。已关闭功能的访问链接将停止服务。'),
            note(changes.map(k => names[k] + (features[k] ? ' 开启' : ' 关闭')).join('、') || '保留现有功能开关。')],
            submit: () => save('features', { kind, features, revision: current.revision }, '本场比赛功能已更新') });
    }, true);
    refresh();
    const entry = entryPanel(participation);
    if (entry) entry.id = 'control-entry';
    const suggest = () => {
        if (!entry || participation.locked || contest.phase === 'ended') return null;
        const mode = entry.querySelector('select');
        const rear = entry.querySelector('[data-entry=rear]');
        const initial = '先选接近本场的方案，检查参赛方式和功能。只有点保存并确认才会生效。';
        const guidance = el('p', { role: 'status', text: initial });
        const plans = [
            ['首次小赛', 'training', 'web', false, '选手使用浏览器。准备题目、评测机和两个测试账号。'],
            ['标准机房赛', 'onsite', 'web', false, '选手用浏览器和本地 IDE。先预装 Agent，再核对座位和登录方式。'],
            ['校赛监考', 'onsite', 'cc', false, '用 CC 监考。仅录屏时关闭摄像头和麦克风，先在一台电脑试录。'],
            ['线上监考', 'online', 'cc', true, '核对 Relay 和采集授权。正式入场后在 CC 底栏配对后置机位。'],
        ];
        const buttons = plans.map(([name, preset, target, phone, detail]) => action(name, () => {
            const model = choices.find(p => p.id === preset);
            if (!model) return;
            picker.querySelector('select').value = preset;
            selectPreset(preset);
            if (target === 'cc') {
                boxes.capture.checked = boxes.presence.checked = true;
                boxes.submit.checked = false;
                refresh();
            }
            mode.value = target;
            rear.checked = phone;
            mode.dispatchEvent(new Event('change'));
            buttons.forEach(b => {
                const selected = b.textContent === name;
                b.setAttribute('aria-pressed', String(selected));
                b.classList.toggle('primary', selected);
            });
            guidance.textContent = detail + ' ' + (entryDraft ? '先点「保存参赛方式」，再核对下方功能。' : '参赛方式已匹配，请核对下方功能。');
        }));
        const clearChoice = () => {
            for (const b of buttons) {
                b.setAttribute('aria-pressed', 'false');
                b.classList.remove('primary');
            }
            guidance.textContent = entryDraft ? '参赛方式尚未保存，核对后请点「保存参赛方式」。'
                : featureDraft ? '功能修改尚未应用，核对后请点「应用到本场比赛」。' : initial;
        };
        entry.addEventListener('change', clearChoice);
        picker.addEventListener('change', clearChoice);
        restore.addEventListener('click', clearChoice);
        for (const box of Object.values(boxes)) box.addEventListener('change', clearChoice);
        clearChoice();
        return group('这场比赛怎么参加', row(...buttons), guidance);
    };
    return [suggest(), entry, group('比赛类型与功能', row(picker, description),
        note('切换预设后可以逐项调整，标记的选项将在确认后变更。命令行 Submit 不影响网页提交。'),
        ...options, el('footer', { class: 'section__footer control-links control-apply' }, apply, restore,
            el('span', { class: 'supplementary', text: '录像、采集和公开直播须单独授权。' }))),
        canManage ? group('当前域的自定义预设', row(title, action('保存为新预设', () => manage('create', '保存预设')), overwrite, remove), nameError,
            note('预设只保存比赛类型与功能开关。赛制、奖项和名单在每场比赛独立设置。')) : null];
}

function constrain(state) {
    const flags = state.services.current.features;
    for (const [key, feature] of Object.entries({ ...Object.fromEntries(Object.keys(flags).map(k => [k, k])),
        audience: 'board', publicBoard: 'board', printers: 'print', seats: 'presence', judges: 'monitor' })) {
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
            related(link('完整榜单规则', links.settings + '#ranking'), link('题号显示规则', links.settings + '#board-mode'))),
        group('封榜与解封',
            number(fields.autoUnfreezeMinutes.label, board.autoUnfreezeMinutes ?? '', (v) => save('board', { autoUnfreezeMinutes: v }),
                { placeholder: '留空关闭', min: 0 }),
            el('p', { class: 'help-text', text: fields.autoUnfreezeMinutes.hint }),
            choose(fields.unfreezePolicy.label, board.unfreezePolicy, fields.unfreezePolicy.options, value => save('board', { unfreezePolicy: value })),
            el('p', { class: 'help-text', text: fields.unfreezePolicy.hint }),
            related(link('封榜与解封设置', links.settings + '#freeze'))),
    ];
}

function awards({ board, links, fields }) {
    const trophiesShared = board.podiumTie === 'shared';
    const tiesMixed = board.medalSameScore !== trophiesShared;
    return [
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
            related(link('奖牌与奖杯规则', links.settings + '#ranking'), link('各榜奖项', links.settings + '#board-awards'), link('特别奖', links.settings + '#special-awards'))),
        group('手动分榜', el('p', { text: '已建 ' + board.manualBoards + ' 个分榜。新增分榜默认不发奖，请逐榜设置奖项。' }),
            related(link('编辑手动分榜', links.settings + '#manual-boards'))),
    ];
}

function access({ board, capture, links, reactions, fields }) {
    return [
        group('榜单与接口', ...['publicAccess', 'showIdentity', 'ccsApi'].map(key =>
            row(check(fields[key].label, board[key], value => save('board', { [key]: value })), helpTip(fields[key].label, fields[key].hint))),
            related(link('公开榜单地址', links.publicBoard), link('访问地址与最终结果', links.settings + '#board-access'))),
        capture || reactions ? group('画面与视频',
            capture && links.live ? row(check('比赛中公开选手屏幕', capture.screenDuringContest, (v) => save('capture', { screenDuringContest: v }), { disabled: !capture.enabled }),
                helpTip('公开选手屏幕', '启用后，导播可在比赛期间播出选手屏幕。')) : null,
            reactions ? row(check('公开反应视频', reactions.publicEnabled, (enabled) => save('reactions', { enabled }))) : null,
            reactions ? related(link('视频公开与下载权限', links.reactions && links.reactions + '#public')) : null) : null,
    ];
}

function venue({ balloons, contest, links }) {
    return [
        links.balloons && group('气球与小票',
            row(check('气球配送', balloons.enabled, (enabled) => save('balloons', { enabled })),
                check('小票', balloons.tickets, (enabled) => save('balloons', { tickets: { enabled } }), { disabled: !balloons.enabled }),
                check('每队各自配色', balloons.teamColors, (teamColors) => save('balloons', { teamColors }), { disabled: !balloons.enabled })),
            row(choose('一血气球', balloons.first.style, [['problem', '题目颜色，标记一血'], ['uniform', '统一的一血气球'], ['sequence', '统一，按全场顺序编号']],
                (style) => save('balloons', { first: { style } }), { disabled: !balloons.enabled }),
                choose('封榜后的气球', balloons.afterFreeze, [['stop', '封榜即停发（含积压）'], ['hold', '仅暂缓封榜后通过的气球'], ['continue', '继续发放'], ['encourage', '只给气球较少的队伍']], (afterFreeze) => save('balloons', { afterFreeze })),
                balloons.afterFreeze === 'encourage' ? number('不足几个时继续发', balloons.encourageCount ?? 3, (encourageCount) => save('balloons', { encourageCount }), { min: 1, max: 20 }) : null),
            related(link('气球颜色与小票分单', links.balloons && links.balloons + '#settings'))),
        data.services.current.features.print && group('选手打印', row(check('允许选手打印', contest.allowPrint, (allowPrint) => save('print', { allowPrint }))), related(link('打印设备与队列', links.printers))),
        links.presence && group('机位与登录', links.seats ? null : note('机位表和岗位权限由域比赛管理员维护。'), related(link('机位监控', links.presence), link('工作站与机位', links.seats))),
    ];
}

function media({ capture, reactions, links }) {
    const recording = capture && (data.services.current.features.recording || reactions);
    return [
        capture ? group('屏幕与摄像头',
            row(check('画面采集', capture.enabled, (enabled, box) => {
                if (enabled) return save('capture', { enabled });
                box.checked = true;
                openDialog({
                    title: '停用画面采集', confirm: '确认停用',
                    body: [el('p', { text: '采集页立即断开，导播台和直播中的队伍画面随之停止。设备和链接保留。' })],
                    submit: () => save('capture', { enabled: false }, '画面采集已停用'),
                });
            }),
                check('摄像头', capture.webcam, (webcam) => save('capture', { webcam }), { disabled: !capture.enabled })),
            related(link('选择 Relay 与管理设备', links.capture && links.capture + '#capture'), link('采集设备与网络', links.capture && links.capture + '#network'), link('试录与压力测试', recording && links.capture && links.capture + '#tests'))) : null,
        reactions ? group('反应视频', related(link('视频版式', links.reactions && links.reactions + '#layouts'), link('渲染队列', links.reactions && links.reactions + '#queue'))) : null,
        (links.live || recording) && group('直播与录像', related(link('直播设置与 OBS', links.live), link('录像状态', recording && links.capture && links.capture + '#recordings'),
            link('录制与存储', recording && '#recording'))),
    ];
}

const note = text => el('p', { class: 'help-text', text });
function work(state) {
    const { links, contest } = state;
    const stage = stageOf(contest.phase);
    const actions = [
        () => [link('编辑比赛', links.edit), link('赛制与计分', '#rules'), link('机位监控', links.presence), link('观众视角', links.audience)],
        () => [link('评测监控', links.monitor), link('答疑与公告', links.desk), link('气球配送', links.balloons && links.balloons + '#deliver'), link('大屏管理', links.screens && '#screens')],
        () => [link('裁判操作', links.jury), link('成绩快照与导出', links.results), link('奖项核对', '#awards'), link('滚榜预演与播放', links.resolver)],
    ];
    return [
        group(['赛前准备', '赛中常用操作', '赛后常用操作'][stage], related(...actions[stage]())),
        group('赛事检查', checks(state, () => load())),
        group('比赛视图', related(link('赛况总览', links.overview), link('比赛榜单', links.board), link('观众视角', stage && links.audience),
            link('选手视角', links.perspective), link('编辑比赛', stage && links.edit))),
    ];
}

function jury({ links, canVerdict }) {
    return [
        group('答疑与判定', !canVerdict ? note('人工改判需要相应裁判权限。') : null,
            related(link('答疑与公告', links.desk), link('答疑分工与封榜提醒', links.desk && links.desk + '#settings'),
                link('暂缓公布', links.jury && links.jury + '#holds'), link('人工改判', canVerdict && links.jury && links.jury + '#verdicts'))),
        group('评测监控', related(link('评测队列与监控', links.monitor), link('评测机与调度', links.judges))),
    ];
}
function screens({ links }) {
    return [
        group('大屏设备', note('在设备列表中查看在线状态、当前画面和投屏反馈。'),
            related(link('设备与投屏状态', links.screens && links.screens + '#screen-devices'), link('打开配对页', '/xcpcio-screen'))),
        group('画面与链接', related(link('大屏画面与链接', links.screens), link('现场通知', links.screens && links.screens + '#screen-message'),
            link('倒计时', links.screens && links.screens + '#screen-countdown'), link('滚榜画面', links.resolver && links.screens && links.screens + '#screen-resolver'))),
    ];
}
function results({ links }) {
    return [
        links.results && group('成绩快照与导出', note('按当前全部队伍直接下载，或在成绩页选择分榜和历史快照。CDP 包含封榜后的真实判定，请勿公开。'),
            related(link('保存快照', links.results && links.results + '#snapshot'), link('成绩比较与 CSV', links.results && links.results + '#standings'),
                link('下载 CDP 滚榜包（ZIP）', links.results && links.results + '/export/cdp?source=current&board=all'))),
        group('颁奖与滚榜', related(link('核对奖项', '#awards'), link('特别奖', links.settings + '#special-awards'),
            link('滚榜预演与播放', links.resolver), link('滚榜画面', links.resolver && links.screens && links.screens + '#screen-resolver'))),
    ];
}
const sections = [
    ['work', '赛事总览', work], ['features', '比赛类型与功能', featurePanel], ['rules', '赛制与计分', rules], ['awards', '榜单与奖项', awards], ['access', '公开与访问', access],
    ['venue', '现场服务', venue], ['jury', '裁判工作', jury], ['media', '直播与录制', media], ['recording', '录制与存储'],
    ['screens', '大屏管理', screens], ['results', '成绩与颁奖', results],
    ['copy', '复制比赛', () => [group('复制比赛', copyPanel())]],
    ['history', '操作记录', ({ links }) => [group('操作审计', auditPanel()), group('配置变更明细', historyPanel(), related(link('裁判操作记录', links.jury && links.jury + '#log')))]],
];
function render() {
    if (!data) return;
    const flags = data.services.current.features;
    const show = { copy: data.manager, recording: !!data.links.capture && (flags.recording || flags.reactions), media: !!(data.links.live || data.reactions || data.links.capture),
        venue: flags.print || flags.balloons || flags.presence, jury: flags.jury || flags.desk || flags.monitor,
        screens: flags.screens, results: flags.results || flags.resolver };
    const available = sections.filter(([key]) => show[key] !== false);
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
    const incident = incidentPanel(data, () => load(), () => {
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
    if (reopen) incident.toggle(true);
    const { kinds } = data.services;
    const profile = featureProfile(data);
    showDraft();
    $('control-kind').textContent = kinds[profile.kind] + ' · 已启用 ' + Object.values(profile.features).filter(Boolean).length + ' 项功能';
    const quick = ['rules', 'awards', 'access', 'venue', 'media'].includes(key);
    $('control-save-hint').hidden = !quick;
    savebar.hidden = !quick && status.hidden;
    root.hidden = key === 'recording';
    recording.hidden = !root.hidden;
    if (root.hidden) {
        if (!recordingMounted) {
            recordingMounted = true;
            mountRecordingSettings(recording.firstElementChild, data.links.capture);
        }
    } else {
        root.replaceChildren(...content(data).filter(Boolean));
    }
    const current = nav.querySelector('[aria-current]');
    if (previous !== current) positionSidebar(current, root.hidden ? recording : root);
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
