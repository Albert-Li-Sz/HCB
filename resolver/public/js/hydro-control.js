// Quick settings save through their owning modules. The recording editor shares its explicit save
// action with the capture page so staff can review both sources and their combined bandwidth.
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
    badge.hidden = !featureDraft || location.hash === '#features';
}

const retry = $('control-retry'), reload = $('control-reload');
const savebar = $('control-savebar');
let failed = null, saving = false, loading = 0;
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
        await post(operation, { ...payload, _versions: data.versions });
        if (operation === 'features' || operation === 'feature_preset') featureDraft = null;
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
addEventListener('beforeunload', event => { if (failed || saving || featureDraft) event.preventDefault(); });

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

function entryPanel(entry) {
    if (!entry) return null;
    let { mode } = entry;
    const locked = entry.locked || data.contest.phase === 'ended';
    const modeChoice = choose('参赛方式', mode, [['web', 'Web + Agent'], ['cc', 'HCB CC 选手端']], value => {
        mode = value;
        update();
    }, { disabled: locked });
    const explanation = note('');
    const options = (name, label, placeholder, type = 'text') => {
        const input = el('input', { class: 'textbox', type, 'aria-label': label, value: entry[name] || '', placeholder, disabled: locked });
        input.addEventListener('input', update);
        return input;
    };
    const warmup = options('warmup', '自测题数字编号', '选填，独立公开题', 'number');
    const retention = options('retention', '录像保存与删除安排', '例：赛后 7 天由组委会删除');
    const contact = options('contact', '断网求助方式', '例：举手或拨打赛场电话');
    const settings = row(...[warmup, contact, retention].map(input =>
        el('label', { class: 'control-field' }, input.getAttribute('aria-label'), input)));
    const reminder = note('');
    const limits = note('');
    const preview = action('预览选手通知', () => openDialog({ title: '选手赛前通知', confirm: '知道了',
        body: [note(explanation.textContent), note(address), note(reminder.textContent)], submit: () => Promise.resolve() }));
    const address = new URL(runtime.base.split('?')[0].replace(/\/control$/, ''), location.origin).href;
    const url = el('input', { class: 'textbox', 'aria-label': '选手比赛地址', value: address, readonly: true });
    url.addEventListener('focus', () => url.select());
    const confirm = action('保存参赛方式', () => openDialog({
        title: '确认本场参赛方式', confirm: '确认保存',
        body: [note(mode === 'cc' ? '所有队伍须使用 HCB CC。网页和独立 Submit 不能交题。' : '全部选手改用网页参赛，CC 授权将失效。'),
            note('请重新通知选手。首支队伍正式入场后，参赛方式锁定。')],
        submit: () => save('participation', { mode, revision: entry.revision, warmup: warmup.value ? Number(warmup.value) : null, retention: retention.value, contact: contact.value }, '参赛方式已保存'),
    }), true);
    function update() {
        explanation.textContent = mode === 'cc'
            ? '选手在 HCB CC 内查看题目和榜单。可在 Hydro 在线编程区直接编写、粘贴和修改代码，按题选择语言，不能上传文件交题。打印时可粘贴文本或选择文件。'
            : '选手从网页答题。使用命令行等功能时按需安装 Agent。';
        const f = featureProfile(data).features;
        settings.hidden = mode !== 'cc';
        limits.hidden = mode !== 'cc' || !entry.sharedLimit;
        limits.textContent = limits.hidden ? '' : '机房提醒：当前 Hydro 按 IP 限制提交，同一出口每分钟最多 ' + entry.sharedLimit
            + ' 次。多人共用出口时，请站点管理员核对 limit.by_user 并在测试赛演练集中交题。';
        reminder.textContent = mode === 'cc' ? [
            warmup.value ? '确认入场前可用自测题连接评测机，不会计入正赛。' : '未配置独立自测题，仅支持本机试运行。',
            !f.presence ? '机位与在线状态已关闭，Desktop 无法查看自测报告。' : '',
            f.capture ? '请预览屏幕和本场要求的摄像头。' : '',
            f.recording ? '录制须接入 Relay。' + (retention.value || '请补充录像删除安排。') : '',
            contact.value ? '断网求助：' + contact.value : '建议预留断网求助方式。',
        ].join(' ') : f.submit ? '命令行交题需安装 HCB Agent，其他选手可直接使用浏览器。' : '直接使用浏览器，无需安装 Agent。';
        confirm.disabled = locked || (mode === entry.mode && (mode !== 'cc' ||
            (Number(warmup.value) === (entry.warmup || 0) && retention.value === (entry.retention || '') && contact.value === (entry.contact || ''))));
    }
    update();
    return group('选手参赛方式', row(modeChoice, preview), explanation, settings, limits, reminder, url,
        locked ? note('本场入口已锁定。管理员仍可在机位分配中调整登录方式。')
            : el('footer', { class: 'section__footer control-links' }, confirm, note('独立保存，套用预设不会更改入口。')));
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
    const restore = action('恢复当前配置', () => {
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
    return [entryPanel(participation), group('比赛类型与功能', row(picker, description),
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
    $('control-phase').replaceChildren(contestBlock());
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
