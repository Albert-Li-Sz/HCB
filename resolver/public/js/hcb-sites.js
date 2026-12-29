// SiteData and SiteAction are defined by lib/contest-site-types.ts. Edit a copy until
// the organizer saves. Roster operations always use the last committed plan.
import { openManagementPanel } from './management-panel.js';
import { renderAdmission } from './hcb-site-admission.js';

const root = document.getElementById('hcb-sites');
const $ = key => document.getElementById('hs-' + key);
const endpoint = root.dataset.base + '/sites';
const kinds = { onsite: '线下', online: '线上' };
const policies = { web: 'Web', agent: 'Web ＋ Agent', cc: '现场 CC' };
const mode = section => section.kind === 'online' ? '网络 CC' : policies[section.policy];
const siteId = () => 's' + Array.from(crypto.getRandomValues(new Uint8Array(6)), n => n.toString(16).padStart(2, '0')).join('');
const current = () => draft.sites.find(site => site.id === active);
const ordinary = desks => desks.count - desks.reserved.length - desks.disabled.length;
const minimum = s => s.kind === 'onsite' && s.desks ? 0 : 1;
const limit = s => s.kind === 'onsite' && s.desks ? ordinary(s.desks) : 5000;
const availableSeats = s => Math.max(0, Math.min(limit(s), Number(s.capacity) || 0));
const sum = sections => sections.reduce((n, s) => n + availableSeats(s), 0);
const ccKeys = ['warmup', 'retention'];
const ccDiffers = (a, b) => ccKeys.some(key => a?.[key] !== b?.[key]);
const mixedMode = site => site.sections.some(s => s.kind !== site.sections[0].kind || s.policy !== site.sections[0].policy);
let saved, draft, active, dirty = false, busy = false, conflict = false;
const checked = new Set();
// Draft codes can temporarily collide. Only the original section owns its roster.
const originalCodes = new WeakMap();
let page = 0, query = '', filterSite = '', filterState = '';

function el(tag, attrs, ...children) {
    const node = Object.assign(document.createElement(tag), attrs);
    if (tag === 'button') {
        node.classList.add('button', 'rounded', 'compact');
        if (node.classList.contains('hs-primary')) node.classList.add('primary');
    }
    if (tag === 'select') node.classList.add('select');
    if (tag === 'textarea' || tag === 'input' && node.type !== 'checkbox') node.classList.add('textbox');
    node.append(...children.filter(child => child !== undefined && child !== null && child !== false));
    return node;
}
const box = (className, ...children) => el('div', { className }, ...children);
const sub = text => el('p', { className: 'hs-sub' }, text);
const button = (text, onclick, className = '') => el('button', { type: 'button', onclick, className }, text);
const label = (text, input, note) => el('label', {}, text, input, note && sub(note));
const options = (items, value, onchange) => {
    const select = el('select', { onchange: () => onchange(select.value) });
    for (const [id, name] of items) select.add(new Option(name, id));
    select.value = value;
    return select;
};
const field = (value, update, attrs = {}) => el('input', {
    type: 'text', ...attrs, value,
    oninput(event) {
        event.target.removeAttribute('aria-invalid');
        event.target.removeAttribute('aria-errormessage');
        update(event.target.value);
        changed();
    },
});
const check = (text, value, toggle, disabled) => {
    const input = el('input', { type: 'checkbox', checked: value, disabled: !!disabled, onchange: () => toggle(input.checked) });
    return el('label', { className: 'hs-check' }, input, text);
};

function status(message, error = false) {
    $('status').textContent = message;
    $('status').dataset.error = String(error);
    if (error) $('status').scrollIntoView({ block: 'nearest' });
}

function syncSidebar(features, mode) {
    if (window.frameElement?.closest('.hcb-settings-panel') && saved.scope.contest && features) {
        window.parent.postMessage({ type: 'hcb:features', base: endpoint, mode, features }, location.origin);
    }
}

function renderTeamRegistration(data) {
    const { allowTeam, scope } = data;
    $('team-registration').hidden = typeof allowTeam !== 'boolean';
    $('team-state').textContent = allowTeam ? 'Hydro 团队报名已开启' : 'Hydro 团队报名未开启';
    $('enable-team').hidden = !scope.contest || allowTeam !== false;
    $('enable-team').disabled = conflict;
    $('team-note').textContent = allowTeam ? '选手可以使用 Hydro 队伍报名，也可以个人报名。'
        : scope.contest ? '开启后立即生效，无法撤销。' : '如需开启，请联系比赛管理员。';
}

function enableTeam() {
    if (busy || conflict || !saved.scope.contest || saved.allowTeam !== false) return;
    const message = '确认在“' + saved.title + '”开启 Hydro 团队报名？\n'
        + '开启后立即对整场比赛生效，无法关闭。个人报名仍然可用。'
        + (dirty ? '\n本次只开启团队报名，考点草稿会保留，需另行保存。' : '');
    if (!confirm(message)) return;
    request({ action: 'enableTeam' }, dirty ? '团队报名已开启。考点草稿已保留，请另行保存。' : '团队报名已开启。', dirty);
}

function renderServices(sections) {
    const row = $('services');
    row.replaceChildren();
    const { services, scope } = saved;
    if (!services) return;
    const policies = new Set(sections.map(section => section.policy));
    const missing = [];
    function offer(key, label, setup, configure, section) {
        if (typeof services[key] !== 'boolean') return;
        // Keep an ordinary contest quiet while its suggested site plan is
        // untouched. Services already in use must remain configurable.
        if (!saved.enabled && !dirty && !services[key]) return;
        if (!scope.contest) {
            if (!services[key]) missing.push(label);
            return;
        }
        const action = services[key] ? configure : setup;
        const link = el('a', { href: root.dataset.base + '/control?setup=' + key + '#' + section }, action);
        link.className = 'menu__link';
        link.dataset.service = key;
        link.title = label + (services[key] ? '已开启，可调整配置' : '未开启，可在这里配置');
        link.dataset.noInstant = '';
        link.setAttribute('aria-haspopup', 'dialog');
        link.onclick = event => openManagementPanel(event, {
            onFeatures(flags, mode) {
                for (const name of Object.keys(services)) {
                    if (typeof flags?.[name] === 'boolean') services[name] = flags[name];
                }
                syncSidebar(flags, saved.enabled ? 'sites' : mode);
            },
            onClose() {
                summary();
                if (current() && !$('editor').hidden) {
                    renderSiteActions(current());
                    printNote(current());
                }
            },
        });
        row.append(link);
    }
    if (policies.has('agent')) {
        offer('presence', '机房管理', '启用机房管理', '机房设置', 'venue');
        offer('submit', '命令行交题', '启用命令行交题', '交题设置', 'venue');
    }
    if (policies.has('cc') || policies.has('agent')) offer('capture', '监考', '配置监考', '监考设置', 'media');
    offer('print', '打印', '启用打印', '打印设置', 'venue');
    if (missing.length) row.append(sub(missing.join('、') + '未开启。如需使用，请联系比赛管理员。'));
    $('service-panel').hidden = !row.childElementCount;
}

function summary() {
    const sections = draft.sites.flatMap(site => site.sections);
    renderServices(sections);
    root.toggleAttribute('data-dirty', dirty);
    if ($('eligibility')) {
        const mixed = new Set(sections.map(s => s.kind)).size > 1;
        const selected = !!(draft.onlineGroups.length || draft.online.ids.length || draft.online.error);
        $('eligibility').hidden = !mixed && !selected && !$('eligibility').querySelector('details[open]');
        $('warning').hidden = !mixed || selected;
        $('eligibility-note').textContent = mixed
            ? '成员属于任一线上资格组或在 UID 名单中，即有线上资格。全队都有资格才能报线上，都没有则报线下。资格不同的队员需先核对名单。'
            : '当前只有一种参赛类别。以下资格仅在线上线下并行时生效。';
    }
    $('summary').textContent = draft.sites.length + ' 个考点 · ' + sections.length + ' 个分区 · ' + sum(sections) + ' 个名额';
    if ($('quota') && current()) renderQuota(current());
    const missing = saved.roster.filter(r => !r.siteId).length;
    $('jump').textContent = '已报名 ' + saved.roster.length + (missing ? ' · 待定考点 ' + missing : '')
        + ' · 待分区 ' + saved.roster.filter(r => r.siteId && !r.section).length + ' ↓';
    $('undo').hidden = !dirty;
    $('save').disabled = conflict || (!dirty && saved.enabled);
    $('save').hidden = !saved.enabled && saved.locked;
    $('save').textContent = saved.enabled ? '保存设置' : '启用考点与分区';
}
function changed() {
    if (!dirty) {
        dirty = true;
        checked.clear();
        renderTeams();
    }
    summary();
    if (!conflict) status(saved.enabled ? '有未保存的设置。' : '启用后按分区报名和入场。');
}

const splitIds = text => text.trim().split(/[\s,，、;；]+/).filter(Boolean);
function admins(title, owner) {
    const input = field(owner.admins.join('，'), value => {
        owner.admins = splitIds(value);
    }, { name: 'admins', inputMode: 'text', placeholder: '多个 Hydro UID 用逗号分隔' });
    return label(title, input);
}
function groups(title, selected, hint) {
    // Include old group names so operators can still clear a retired group.
    const choices = [...new Set([...saved.groups, ...selected])];
    const heading = el('summary', {});
    function count() { heading.textContent = title + (selected.length ? ' · 已选 ' + selected.length + ' 组' : ''); }
    count();
    const list = box('hs-groups', ...choices.map(name => check(name, selected.includes(name), yes => {
        if (yes) selected.push(name);
        else selected.splice(selected.indexOf(name), 1);
        count();
        changed();
    })));
    return el('details', {}, heading, sub(hint), choices.length ? list : sub('当前域暂无可选用户组。'));
}

function readOnlineList(raw) {
    const unique = new Set();
    let repeats = 0, error = '';
    for (const word of raw.split(/[\s,，、;；。]+/)) {
        if (!word) continue;
        const uid = Number(word);
        if (!/^\d+$/.test(word) || !Number.isSafeInteger(uid) || uid < 2) {
            error = '“' + word.slice(0, 30) + '”不是有效的 Hydro UID，请填写不小于 2 的整数。';
            break;
        }
        if (unique.has(uid)) repeats++;
        unique.add(uid);
        if (unique.size > 50000) {
            error = '线上名单去重后最多 50000 人，请缩短名单或使用用户组。';
            break;
        }
    }
    return { raw, ids: [...unique], repeats, error };
}

function onlineList() {
    const heading = el('summary', {});
    const input = el('textarea', {
        name: 'onlineUids', rows: 4, spellcheck: false, value: draft.online.raw ?? draft.online.ids.join('，'),
        placeholder: '例如 102，105，206，也可直接粘贴一列 UID',
    });
    const feedback = el('span', { id: 'hs-uid-feedback', className: 'hs-sub' });
    feedback.setAttribute('aria-live', 'polite');
    input.setAttribute('aria-describedby', feedback.id);
    const clear = button('清空名单', () => {
        input.value = '';
        input.dispatchEvent(new Event('input'));
        input.focus();
    }, 'hs-link');
    function report() {
        const { ids, repeats, error } = draft.online;
        clear.hidden = !input.value;
        input.setAttribute('aria-invalid', String(!!error));
        heading.textContent = '线上 UID 名单' + (error ? ' · 请核对' : ids.length ? ' · ' + ids.length + ' 人' : '');
        feedback.classList.toggle('hs-danger', !!error);
        feedback.textContent = error || '共 ' + ids.length + ' 人' + (repeats ? '，已去除 ' + repeats + ' 个重复项' : '');
    }
    input.oninput = () => {
        draft.online = readOnlineList(input.value);
        input.removeAttribute('aria-errormessage');
        report();
        changed();
    };
    report();
    return el('details', { open: draft.online.raw !== undefined }, heading,
        label('线上选手 Hydro UID', input, '每行一人，或用逗号、空格、分号分隔。最多 50000 人，保存时自动去重。'),
        box('hs-row hs-between', feedback, clear));
}

function ccSettings(site) {
    const key = site ? 'cc' : 'ccDefaults';
    const owner = site || draft;
    const settings = owner[key] || {};
    const prefix = site ? '本考点' : '全场';
    function update(name, value) {
        owner[key] = settings;
        if (value === '') delete settings[name];
        else settings[name] = value;
        if (!site) {
            const input = $('site').querySelector('[name="' + name + '"]');
            if (input) input.placeholder = inherited(name);
        }
    }
    const inherited = name => '继承全场' + (draft.ccDefaults?.[name] ? ' · ' + draft.ccDefaults[name] : '（未设置）');
    const warmup = field(settings.warmup ?? '', value => update('warmup', value), {
        name: 'warmup', inputMode: 'numeric', placeholder: site ? inherited('warmup') : '公开题目的数字编号',
    });
    const retention = field(settings.retention ?? '', value => update('retention', value), {
        name: 'retention', maxLength: 160, placeholder: site ? inherited('retention') : '例如，赛后保留 30 天',
    });
    const locked = site && saved.roster.some(r => r.siteId === site.id && r.entered
        && site.sections.some(s => s.code === r.section && s.policy === 'cc'));
    warmup.disabled = retention.disabled = !!locked;
    const note = locked ? '已有队伍使用 CC 入场，生效的设置已锁定。'
        : site ? '只需填写与全场不同的项目。留空或清除后继承全场设置。'
            : '适用于未单独设置的 CC 考点。自测题须公开且不在正赛题单中。已有队伍入场的考点不能改变生效值。';
    return el('details', { className: 'hs-cc', open: !!site && !!(settings.retention || settings.warmup) },
        el('summary', {}, site ? '本考点 CC 设置' : '全场 CC 默认设置'), sub(note),
        box('hs-fields', label(prefix + '赛前自测题编号', warmup), label(prefix + '录像保留期限说明', retention)));
}

function localMinute(timestamp) {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    return new Date(timestamp - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function registrationControls() {
    const form = $('registration');
    form.replaceChildren();
    if (!saved.scope.contest || $('editor').hidden) return;
    const deadline = field(draft.deadline, value => { draft.deadline = value; },
        { type: 'datetime-local', name: 'registrationDeadline' });
    form.append(label('报名截止时间', deadline, '使用本地时间，留空不限。'));
    if (saved.allowTeam) {
        const teams = el('textarea', { name: 'invitedTeams', rows: 2, placeholder: '例如 -102, -108',
            value: draft.invites, oninput() {
                teams.removeAttribute('aria-invalid');
                draft.invites = teams.value;
                changed();
            } });
        form.append(label('邀请队伍', teams, '填 Hydro 队伍的负数 ID，用逗号分隔。截止后仍可报名，名额和资格限制不变。'
            + (saved.admissionUntil ? '如需预留名额或直接补录，请在「报名与分区」办理。' : '')));
    }
}

function renderGeneral() {
    registrationControls();
    $('general').hidden = !saved.scope.contest;
    $('access').replaceChildren();
    $('presets').replaceChildren();
    if (!saved.scope.contest) return;
    const template = el('details', {}, el('summary', {}, '常用考点模板'));
    const name = el('input', { type: 'text', maxLength: 48, placeholder: '例如，校赛两机房' });
    const store = button('保存为模板', () => {
        if (!committed()) return;
        if (!name.value.trim()) { name.focus(); return status('请先填写模板名称。', true); }
        request({ action: 'save-template', name: name.value.trim() }, '已保存常用考点模板。');
    });
    const rows = saved.templates.map(item => box('hs-row hs-between',
        el('span', {}, item.name + ' · ' + item.sites.length + ' 个考点'),
        box('hs-row', button('使用模板', () => applyTemplate(item)), saved.enabled && item.canRemove !== false && button('删除', () => {
            if (committed() && confirm('删除模板“' + item.name + '”？已使用它的比赛不受影响。'))
                request({ action: 'remove-template', id: item.id }, '已删除模板。');
        }, 'hs-danger'))));
    template.append(sub('复用考点、分区、座位编号和备用、停用设置。管理员、报名组和队伍名单均不复制。'), ...rows,
        saved.enabled ? box('hs-batch', label('保存当前设置为模板', name), store) : sub('启用考点后可以保存模板。'));
    $('presets').replaceChildren(template);
    const choices = groups('线上资格组', draft.onlineGroups, '选择已有的 Hydro 用户组，符合任意一组即可。');
    const uids = onlineList();
    const open = (text, details, selector) => button(text, () => {
        details.open = true;
        details.querySelector(selector).focus();
    }, 'hs-link');
    const warning = box('hs-row hs-between', '未设置线上资格，所有队伍只能报名线下。',
        box('hs-row', saved.groups.length > 0 && open('选择线上资格组', choices, 'summary'), open('粘贴 UID 名单', uids, 'textarea')));
    warning.id = 'hs-warning';
    const note = sub('');
    note.id = 'hs-eligibility-note';
    const eligibility = box('hs-eligibility', note, box('hs-fields', choices, uids), warning);
    eligibility.id = 'hs-eligibility';
    $('access').append(box('hs-fields', admins('比赛管理员 UID', draft),
        sub('比赛管理员可以管理整场比赛。只负责某个考点的人员，请在下方对应考点授权。')), ccSettings(), eligibility);
}

function uniqueName(name) {
    name = name.trim().slice(0, 76);
    let candidate = name;
    for (let i = 2; draft.sites.some(s => s.name.trim() === candidate); i++) candidate = name + ' ' + i;
    return candidate;
}
function applyTemplate(template) {
    const replace = !saved.enabled && !dirty;
    if (replace) draft.sites = [];
    let first;
    for (const site of template.sites) {
        const id = draft.sites.length ? siteId() : 'main';
        first ||= id;
        const sections = structuredClone(site.sections);
        for (const section of sections) section.capacity = availableSeats(section);
        draft.sites.push({ id, name: uniqueName(site.name), sections, groups: [], admins: [] });
    }
    changed();
    renderSite(first);
    status('已加入 ' + template.sites.length + ' 个考点。请核对报名组和权限后保存。');
}
function addSite(copy) {
    const site = {
        id: draft.sites.length ? siteId() : 'main',
        name: uniqueName(copy ? copy.name + ' 副本' : '新考点'), admins: [], groups: [],
        ...(copy?.recording && { recording: copy.recording }),
        ...(copy?.cc && { cc: structuredClone(copy.cc) }),
        ...(copy?.printEnabled === false && { printEnabled: false }),
        sections: copy ? structuredClone(copy.sections) : [{ code: 'A', name: 'A 机房', kind: 'onsite', policy: 'web', capacity: 50 }],
    };
    draft.sites.push(site);
    changed();
    renderSite(site.id);
    $('site').querySelector('input').select();
}
function addSection(source) {
    const { sections } = current();
    let code;
    for (let i = 0; ; i++) {
        code = i < 26 ? String.fromCharCode(65 + i) : 'Z' + (i - 25);
        if (!sections.some(s => s.code.toUpperCase() === code)) break;
    }
    const model = source || sections.at(-1);
    sections.push({ ...model, code, name: code + (model.kind === 'online' ? ' 线上区' : ' 机房') });
    changed();
    renderSite(active);
    $('sections').lastElementChild.querySelector('input').select();
}
function renderTabs() {
    if (draft.sites.length > 8) {
        const items = draft.sites.map(site => [site.id, site.name || '未命名考点']);
        $('sites').replaceChildren(label('切换考点（共 ' + items.length + ' 个）', options(items, active, renderSite)));
        return;
    }
    $('sites').replaceChildren(...draft.sites.map(site => {
        const tab = button(site.name || '未命名考点', () => renderSite(site.id));
        tab.setAttribute('aria-pressed', String(active === site.id));
        tab.setAttribute('aria-controls', 'hs-site hs-sections');
        return tab;
    }));
}
function renderSiteActions(site) {
    const actions = $('site-actions');
    actions.replaceChildren();
    const local = box('hs-row');
    const target = saved.enabled ? '?siteId=' + encodeURIComponent(site.id) : '';
    function shortcut(path, title, label) {
        const link = el('a', { href: root.dataset.base + path }, label);
        link.dataset.noInstant = '';
        link.dataset.panelTitle = site.name + ' · ' + title;
        link.setAttribute('aria-haspopup', 'dialog');
        link.onclick = event => {
            if ((dirty || conflict) && !committed()) return event.preventDefault();
            openManagementPanel(event);
        };
        local.append(link);
    }
    if (site.sections.some(section => section.kind === 'onsite')) {
        shortcut('/workstations' + target + '#seats', '机位管理', '管理本考点机位');
    }
    const committedSite = saved.enabled && saved.sites.find(s => s.id === site.id);
    if (committedSite) {
        if (saved.services?.presence) shortcut('/presence' + target, '机位监控', '本考点机位监控');
        if (saved.rule === 'acm' && saved.services?.balloons && committedSite.sections.some(s => s.kind === 'onsite'))
            shortcut('/balloons' + target, '气球配送', '本考点气球配送');
        const count = saved.roster.filter(row => row.siteId === site.id).length;
        local.append(button('本点名单 · ' + count + ' 队', () => {
            filterSite = site.id;
            query = filterState = '';
            checked.clear();
            page = 0;
            renderTeams();
            $('jump').click();
        }, 'hs-link'));
    }
    if (local.childElementCount) actions.append(local);
    if (saved.scope.contest) {
        const controls = box('hs-row', button('复制考点', () => addSite(site)));
        if (draft.sites.length > 1 && !saved.roster.some(row => row.siteId === site.id)
            && !saved.reserved?.some(row => row.siteId === site.id)) {
            controls.append(button('移除考点', () => {
                if (!confirm('移除“' + site.name + '”及其分区？保存后生效。')) return;
                draft.sites.splice(draft.sites.indexOf(site), 1);
                changed();
                renderSite(draft.sites[0].id);
            }, 'hs-danger'));
        }
        actions.append(controls);
    }
}
function renderSite(id) {
    closeProfiles();
    active = id;
    const site = current();
    renderTabs();
    $('add-site').hidden = !saved.scope.contest;
    $('add-section').disabled = mixedMode(site);
    $('site').replaceChildren(box('hs-fields',
        label('考点名称', field(site.name, name => { site.name = name; renderTabs(); }, { name: 'site', maxLength: 80 })),
        saved.scope.contest && admins('考点管理员 UID', site),
        groups('限制报名组', site.groups, '留空时所有符合本场资格的队伍均可选择这个考点。')), siteMode(site));
    const recording = options([['inherit', '沿用全场设置'], ['off', '不录像'], ['accepted', '仅通过片段'],
        ['archive', '仅全程录像'], ['both', '全程录像和通过片段']], site.recording || 'inherit', value => {
        site.recording = value;
        changed();
    });
    recording.name = 'recording';
    recording.disabled = saved.roster.some(row => row.siteId === site.id && row.entered);
    $('site').append(box('hs-fields hs-recording', label('本考点录像范围', recording),
        sub(recording.disabled ? '已有队伍入场，录像范围已锁定。' : '需在全场开启相应录像功能并接入 Relay。关闭录像后仍可实时监考。')));
    renderQuota(site);
    printNote(site);
    $('sections').replaceChildren(...site.sections.map(section => renderSection(site, section)));
    renderSiteActions(site);
}

function renderQuota(site) {
    const count = saved.roster.filter(row => row.siteId === site.id).length;
    const held = (saved.reserved || []).filter(row => row.siteId === site.id).reduce((n, row) => n + row.count, 0);
    const quota = sum(site.sections), free = quota - count - held;
    $('quota').textContent = '本考点已报名 ' + count + ' / ' + quota + ' 队 · ' + (held ? '预留 ' + held + ' 队 · ' : '')
        + (free > 0 ? '剩余 ' + free + ' 个名额' : free === 0 ? '已满，停止报名' : '名额不足，请调整');
    $('quota').classList.toggle('hs-danger', free < 0);
}

function printNote(site) {
    if (!$('print-note')) return;
    $('print-note').textContent = site.printEnabled === false ? '本考点打印已关闭，可在此重新开启。'
        : saved.services?.print === false ? '全场打印未开启，开启后本考点才可打印。' : '跟随全场打印服务。';
}

function siteMode(site) {
    const sections = site.sections;
    const first = sections[0];
    const rows = saved.roster.filter(r => r.siteId === site.id);
    const entered = rows.filter(r => r.entered);
    const mixed = mixedMode(site);
    const differentKinds = sections.some(s => s.kind !== first.kind);
    const online = !differentKinds && first.kind === 'online';
    function apply(kind, policy, focus) {
        for (const section of sections) {
            section.kind = kind;
            section.policy = policy;
            if (policy !== 'cc') delete section.rear;
        }
        changed();
        renderSite(site.id);
        $('site').querySelector('[name="' + focus + '"]').focus();
    }
    const kind = options(Object.entries(kinds), first.kind, value => apply(value, value === 'online' ? 'cc' : 'web', 'kind'));
    kind.name = 'kind';
    kind.disabled = !!rows.length || !!saved.reserved?.some(row => row.siteId === site.id);
    const policy = options(online ? [['cc', '网络 CC']] : Object.entries(policies),
        first.policy, value => apply(first.kind, value, 'policy'));
    policy.name = 'policy';
    policy.disabled = !!entered.length || online || differentKinds;
    const block = box('hs-mode');
    if (mixed) {
        for (const input of differentKinds ? [kind, policy] : [policy]) {
            const placeholder = new Option('旧设置不一致，请统一', '');
            placeholder.disabled = true;
            input.add(placeholder, 0);
            input.value = '';
        }
        const message = el('p', { className: 'hs-danger' }, '旧考点混用了多种参赛方式。保存前请统一，或将不同方式的队伍移至其他考点。');
        block.append(message, sub(sections.map(s => s.code + ' 区 · ' + mode(s)).join('，')));
        const locked = sections.filter(s => entered.some(r => r.section === originalCodes.get(s)));
        const target = locked[0] || sections.find(s => s.kind === rows[0]?.kind);
        if (target && (entered.length || differentKinds) && rows.every(r => r.kind === target.kind)
            && locked.every(s => s.policy === target.policy)) {
            block.append(button('统一为' + kinds[target.kind] + ' · ' + mode(target), () => apply(target.kind, target.policy, 'policy')));
        }
    }
    const quota = el('strong', { id: 'hs-quota' });
    block.append(box('hs-fields', label('考点性质', kind), label('参赛方式（全部分区）', policy), quota));
    if (entered.length) block.append(sub('已有队伍入场，考点性质和参赛方式已锁定。'));
    else if (saved.reserved?.some(row => row.siteId === site.id)) block.append(sub('本考点已有邀请预留，调整线上或线下性质前须先取消预留。'));
    else if (rows.length) block.append(sub('调整线上或线下性质前，请先移出本考点已报名的队伍。'));
    if (!online) {
        const note = sub('');
        note.id = 'hs-print-note';
        block.append(box('hs-row', check('允许本考点打印', site.printEnabled !== false, yes => {
            site.printEnabled = yes;
            printNote(site);
            changed();
        }), note));
    }
    if (sections.some(s => s.policy === 'cc')) block.append(ccSettings(site));
    return block;
}

function renderSection(site, section) {
    const original = originalCodes.get(section);
    const occupants = original ? saved.roster.filter(row => row.siteId === site.id && row.section === original) : [];
    const occupied = occupants.length > 0;
    const locked = occupants.some(row => row.entered);
    const online = section.kind === 'online';
    const panel = box('hs-section');
    const code = field(section.code, value => { section.code = value.trim().toUpperCase(); }, {
        name: 'code', maxLength: 64, spellcheck: false, disabled: occupied,
        onchange(event) { event.target.value = section.code; },
    });
    const name = field(section.name, value => { section.name = value; }, { name: 'section', maxLength: 80 });
    const discrepancy = el('span', { className: 'hs-danger' });
    function compare() {
        discrepancy.textContent = section.capacity > limit(section) ? '名额超过普通机位数，实际最多可报 ' + limit(section) + ' 队。请核对机位。' : '';
    }
    const capacity = field(section.capacity, value => { section.capacity = value === '' ? '' : Number(value); compare(); },
        { name: 'capacity', type: 'number', min: Math.max(minimum(section), occupants.length), max: limit(section), step: 1 });
    panel.append(box('hs-section-fields', label('分区代号', code), label('分区名称', name), label('报名名额', capacity)));
    if (!online && section.desks) {
        const d = section.desks;
        compare();
        panel.append(box('hs-row', sub('机位共 ' + d.count + ' · 备用 ' + d.reserved.length + ' · 停用 ' + d.disabled.length
            + ' · 普通机位 ' + ordinary(d) + '（名额填 0 可关闭本区报名）'), discrepancy));
    }
    const note = online ? '网络 CC，无实体座位' : section.policy === 'agent' ? '浏览器答题，Agent 管理机房与候赛'
        : section.policy === 'cc' ? '现场座位，CC 页面答题' : '使用浏览器答题';
    const actions = box('hs-row', el('span', { className: 'hs-sub' }, '已分配 ' + occupants.length + ' · ' + note));
    if (section.policy === 'cc') actions.append(check('后置机位', section.rear, enabled => {
        if (enabled) section.rear = true;
        else delete section.rear;
        changed();
    }, locked));
    const copy = button('复制分区', () => addSection(section));
    copy.disabled = $('add-section').disabled;
    const buttons = box('hs-row', copy);
    if (!occupied && site.sections.length > 1) buttons.append(button('移除分区', () => {
        site.sections.splice(site.sections.indexOf(section), 1);
        changed();
        renderSite(site.id);
    }, 'hs-danger'));
    panel.append(box('hs-row hs-between', actions, buttons));
    if (locked) panel.append(sub('已有队伍入场，分区代号和参赛方式已锁定。'));
    else if (occupied) panel.append(sub('调整代号或性质前，请先移出本区队伍。'));
    return panel;
}

function cleanIds(ids, title) {
    const result = ids.map(Number);
    if (ids.some((id, i) => !/^[1-9]\d*$/.test(String(id)) || !Number.isSafeInteger(result[i]) || result[i] < 2))
        throw new Error(title + '请填写有效的 Hydro UID。');
    if (new Set(result).size !== result.length) throw new Error(title + '有重复的 UID。');
    return result;
}
function saveSettings() {
    if (conflict || (!saved.enabled && saved.locked)) return;
    const names = new Set();
    const sites = structuredClone(draft.sites);
    const change = { action: 'save', sites };
    if (saved.settingsKey) change.settingsKey = saved.settingsKey;
    let targetSite, targetIndex, target = 'admins';
    function cleanCC(settings) {
        const result = {};
        if (settings.warmup !== undefined) {
            target = 'warmup';
            if (!/^\d+$/.test(settings.warmup) || !Number.isSafeInteger(Number(settings.warmup)) || Number(settings.warmup) < 1)
                throw new Error('请填写赛前自测题的正整数编号，或留空。');
            result.warmup = Number(settings.warmup);
        }
        if (settings.retention?.trim()) result.retention = settings.retention.trim();
        return result;
    }
    try {
        if (saved.scope.contest) {
            if (draft.deadline !== localMinute(saved.registrationDeadline)) {
                target = 'registrationDeadline';
                change.registrationDeadline = draft.deadline ? new Date(draft.deadline).getTime() : 0;
                if (!Number.isSafeInteger(change.registrationDeadline)) throw new Error('报名截止时间无效。');
            }
            if (saved.allowTeam && draft.invites !== (saved.invitedTeams || []).join(', ')) {
                target = 'invitedTeams';
                const ids = splitIds(draft.invites);
                if (ids.some(id => !/^-[1-9][0-9]*$/.test(id) || !Number.isSafeInteger(Number(id))))
                    throw new Error('请填写 Hydro 队伍的负数 ID。');
                change.invitedTeams = [...new Set(ids.map(Number))];
            }
            target = 'admins';
            change.admins = cleanIds(draft.admins, '比赛管理员');
            change.onlineGroups = draft.onlineGroups;
            if (draft.ccDefaults) {
                const defaults = cleanCC(draft.ccDefaults);
                if (ccDiffers(defaults, saved.ccDefaults)) change.ccDefaults = defaults;
            }
            target = 'onlineUids';
            if (draft.online.error) throw new Error(draft.online.error);
            if (draft.online.raw !== undefined) change.onlineUids = draft.online.ids;
        }
        for (const site of sites) {
            targetSite = site.id;
            targetIndex = undefined;
            target = 'site';
            site.name = site.name.trim();
            const key = site.name.toLowerCase();
            if (!key || names.has(key)) throw new Error('请填写不重复的考点名称。');
            names.add(key);
            target = 'admins';
            site.admins = cleanIds(site.admins, site.name + '的管理员');
            target = 'policy';
            if (mixedMode(site)) throw new Error(site.name + ' 的参赛方式不一致，请先统一或拆分考点。');
            if (site.cc && site.sections[0].policy === 'cc') site.cc = cleanCC(site.cc);
            else delete site.cc;
            if (site.sections[0].kind === 'online') delete site.printEnabled;
            const codes = new Set();
            let seats = 0;
            for (const [index, section] of site.sections.entries()) {
                targetIndex = index;
                target = 'code';
                section.name = section.name.trim();
                if (!/^[A-Z0-9]{1,64}$/.test(section.code))
                    throw new Error(site.name + '的分区代号只能使用英文字母或数字。');
                if (codes.has(section.code)) throw new Error(site.name + '的分区代号 ' + section.code + ' 重复。');
                codes.add(section.code);
                target = 'section';
                if (!section.name) throw new Error('请填写 ' + site.name + ' 分区 ' + section.code + ' 的名称。');
                if (section.kind === 'onsite' && section.name.includes(','))
                    throw new Error('机房名称中请使用中文逗号，以免与机位表的分隔符冲突。');
                target = 'capacity';
                if (!Number.isInteger(section.capacity) || section.capacity < minimum(section) || section.capacity > 5000)
                    throw new Error(site.name + ' ' + section.code + ' 的名额应为 ' + minimum(section) + ' 至 5000 的整数。');
                if (section.capacity > limit(section)) {
                    const previous = saved.sites.find(s => s.id === site.id)?.sections.find(s => s.code === section.code);
                    if (!previous || previous.capacity !== section.capacity || availableSeats(previous) !== availableSeats(section))
                        throw new Error(site.name + ' ' + section.code + ' 只有 ' + limit(section) + ' 个普通机位，请减少名额或调整机位。');
                }
                if (section.kind === 'online') delete section.desks;
                else seats += section.capacity;
                if (seats > 5000) throw new Error(site.name + ' 的线下名额总计不能超过 5000。');
            }
        }
    } catch (error) {
        // An invalid field may be in a different campus tab.
        if (targetSite && targetSite !== active) renderSite(targetSite);
        const fields = !targetSite ? root : targetIndex === undefined ? $('site') : $('sections').children[targetIndex];
        const input = fields?.querySelector('[name="' + target + '"]');
        status(error.message, true);
        if (input) {
            const container = input.closest('details');
            if (container) container.open = true;
            input.setAttribute('aria-invalid', 'true');
            input.setAttribute('aria-errormessage', 'hs-status');
            input.focus({ preventScroll: true });
            input.scrollIntoView({ block: 'center' });
        }
        return;
    }
    const changedCC = new Set(sites.filter(site => {
        const before = saved.sites.find(s => s.id === site.id);
        return before && ccDiffers({ ...saved.ccDefaults, ...before.cc },
            { ...(change.ccDefaults ?? saved.ccDefaults), ...site.cc });
    }).map(site => site.id));
    const affected = saved.roster.filter(row => {
        if (!row.siteId || !row.section) return false;
        const find = list => list.find(site => site.id === row.siteId)?.sections.find(s => s.code === row.section);
        const previous = find(saved.sites), next = find(sites);
        return previous && (!next || next.policy !== previous.policy || !!next.rear !== !!previous.rear
            || next.policy === 'cc' && changedCC.has(row.siteId));
    });
    if (!saved.enabled && saved.roster.length && !confirm('已有 ' + saved.roster.length
        + ' 支队伍报名。启用后，请在本页为这些队伍安排分区，未安排的队伍暂时不能入场。确认启用？')) return;
    if (affected.some(row => row.entered)) return status('已有队伍入场，不能修改其参赛方式、机位要求或生效的 CC 设置。', true);
    if (affected.length && !confirm('将调整 ' + affected.length + ' 支已分区队伍的参赛方式、机位要求或 CC 设置，原授权将失效。确认保存？')) return;
    request(change, '已保存，本场报名和入场按分区执行。');
}

function committed() {
    if (conflict) status('配置已有变化，请重新读取。', true);
    else if (dirty) status('请先保存考点设置或撤销修改。', true);
    else if (!saved.enabled) status('请先启用考点与分区。', true);
    else return true;
    return false;
}
function automatic() {
    if (!committed()) return;
    const pending = saved.roster.filter(row => !row.section && row.siteId && (!filterSite || filterSite === row.siteId));
    if (!pending.length) return status('没有已选考点、等待排区的队伍。', true);
    const counts = new Map();
    for (const row of pending) counts.set(row.siteId, (counts.get(row.siteId) || 0) + 1);
    const lines = saved.sites.filter(site => counts.has(site.id)).map(site => site.name + ' · ' + counts.get(site.id) + ' 队');
    const preview = lines.slice(0, 8).join('、') + (lines.length > 8 ? '等 ' + lines.length + ' 个考点' : '');
    if (confirm(preview + '。共 ' + pending.length + ' 队，按报名考点和资格自动安排。保留已分区队伍。确认排区？'))
        request({ action: 'auto', ...(filterSite ? { siteId: filterSite } : {}) }, '已自动排区。');
}

function pageFilter(nextPage = 0) {
    checked.clear();
    page = nextPage;
    renderRows();
}
function renderAdmissionControls() {
    if (dirty || conflict) return $('admission').replaceChildren();
    renderAdmission($('admission'), saved, {
        el, box, sub, button, label, options, localMinute,
        async inspect(body) {
            if (busy || !committed()) return;
            waiting(true);
            try { return await fetchSites(body); } finally { waiting(false); }
        },
        async submit(body, message) {
            if (busy || !committed()) return;
            await request(body, message);
            $('status').scrollIntoView({ block: 'nearest' });
        },
    });
}
function renderTeams() {
    $('registry').hidden = $('jump').hidden = !saved.enabled;
    if (!saved.enabled) return;
    $('team-actions').replaceChildren(button('刷新名单', () => request(null, '', dirty)));
    renderAdmissionControls();
    $('filters').replaceChildren();
    if (!saved.roster.length) {
        $('roster').replaceChildren(sub('暂无报名。选手在 Hydro 报名后，会出现在这里。'));
        $('batch').replaceChildren();
        $('pages').replaceChildren();
        return;
    }
    if (!saved.sites.some(site => site.id === filterSite)) filterSite = '';
    const search = el('input', { type: 'search', value: query, placeholder: '队名或 UID', oninput: e => {
        query = e.target.value;
        pageFilter();
    } });
    const areas = options([['', '全部考点'], ...saved.sites.map(site => [site.id, site.name])],
        filterSite, value => { filterSite = value; pageFilter(); });
    const state = options([['', '全部'], ['missing', '待定考点'], ['pending', '待分区'], ['assigned', '已分区'], ['entered', '已入场']],
        filterState, value => { filterState = value; pageFilter(); });
    $('filters').append(box('hs-filters', label('查找队伍', search), label('报名考点', areas), label('分区状态', state)));
    renderRows();
}

// Keep private fields out of the reusable roster, draft and transfer preview.
let profilePanel;
function closeProfiles() {
    if (!profilePanel) return;
    const { controller, toggle, panel } = profilePanel;
    profilePanel = null;
    controller.abort();
    toggle.textContent = '队员资料';
    toggle.setAttribute('aria-expanded', 'false');
    panel.remove();
}
function revokeProfiles() {
    closeProfiles();
    if (saved?.canViewProfiles === true) saved.canViewProfiles = false;
    for (const toggle of root.querySelectorAll('.hs-profile-toggle')) toggle.remove();
}
function profileFields(member) {
    const gender = member.gender === 0 ? '男' : member.gender === 1 ? '女' : null;
    const fields = [['姓名', member.displayName], ['性别', gender], ['学校', member.school],
        ['专业', member.major], ['入学年份', member.enrollmentYear], ['学号', member.studentId]];
    return box('hs-member', el('strong', {}, String(member.uname || '').trim() || '未填写', ' · UID ', member.uid),
        el('dl', {}, ...fields.map(([key, value]) => el('div', {}, el('dt', {}, key),
            el('dd', {}, String(value ?? '').trim() || '未填写')))));
}
async function toggleProfiles(uid, toggle) {
    const collapse = profilePanel?.toggle === toggle;
    closeProfiles();
    if (collapse || busy || saved?.canViewProfiles !== true || !toggle.isConnected) return;
    const controller = new AbortController();
    const panel = el('div', { className: 'hs-profiles', role: 'status' }, '正在读取队员资料…');
    profilePanel = { controller, toggle, panel };
    toggle.textContent = '收起资料';
    toggle.setAttribute('aria-expanded', 'true');
    toggle.closest('.hs-team').append(panel);
    try {
        const response = await fetch(endpoint + '/data?profile=' + encodeURIComponent(uid), {
            credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' },
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
        });
        if (controller.signal.aborted) return;
        if ([401, 403].includes(response.status) || response.redirected) {
            revokeProfiles();
            status('报名名单或权限已变化，请刷新名单后再查看。', true);
            return;
        }
        const data = response.ok && await response.json();
        if (controller.signal.aborted) return;
        if (!Array.isArray(data?.profiles) || data.error) throw new Error();
        panel.replaceChildren(...(data.profiles.length ? data.profiles.map(profileFields) : ['未填写']));
    } catch {
        if (!controller.signal.aborted) panel.replaceChildren('未能读取队员资料。', button('重试', () => {
            closeProfiles();
            toggle.focus();
            toggleProfiles(uid, toggle);
        }, 'hs-link'));
    }
}
window.addEventListener('pagehide', closeProfiles);

function renderRows() {
    closeProfiles();
    const needle = query.trim().toLowerCase();
    const rows = saved.roster.filter(row => (!filterSite || row.siteId === filterSite)
        && (!filterState || filterState === (!row.siteId ? 'missing' : !row.section ? 'pending' : row.entered ? 'entered' : 'assigned'))
        && (!needle || (row.name + ' ' + row.uid).toLowerCase().includes(needle)));
    const pages = Math.ceil(rows.length / 20);
    page = Math.max(0, Math.min(page, pages - 1));
    const visible = rows.slice(page * 20, (page + 1) * 20);
    const available = visible.filter(row => !dirty && !row.entered);
    const all = check('选择本页 · 共 ' + rows.length + ' 队', !!available.length && available.every(row => checked.has(row.uid)), yes => {
        for (const row of available) {
            if (yes) checked.add(row.uid);
            else checked.delete(row.uid);
        }
        renderRows();
    }, !available.length);
    all.querySelector('input').indeterminate = checked.size > 0 && checked.size < available.length;
    const roster = $('roster');
    const auto = button(filterSite || saved.sites.length === 1 ? '本考点自动排区' : '全部考点自动排区', automatic);
    auto.disabled = dirty;
    roster.replaceChildren(box('hs-row hs-between', all, auto));
    if (!visible.length) roster.append(sub('没有符合条件的队伍。'));
    for (const row of visible) {
        const site = saved.sites.find(s => s.id === row.siteId);
        const section = site?.sections.find(s => s.code === row.section);
        const location = site ? site.name + (section ? ' · ' + section.code + ' ' + section.name : '') : '未选考点';
        const detail = [kinds[row.kind], section && mode(section)].filter(Boolean).join(' · ');
        const title = el('span', {}, row.name, el('small', {}, 'UID ' + row.uid));
        const selected = check(title, checked.has(row.uid), yes => {
            closeProfiles();
            if (yes) checked.add(row.uid);
            else checked.delete(row.uid);
            all.querySelector('input').checked = available.every(r => checked.has(r.uid));
            all.querySelector('input').indeterminate = checked.size > 0 && checked.size < available.length;
            renderBatch();
        }, dirty || row.entered);
        const state = el('span', { className: row.section ? 'hs-sub' : 'hs-label' },
            row.entered ? '已入场' : row.section ? '已分区' : row.siteId ? '待分区' : '待定考点');
        const actions = box('hs-team-state', state);
        if (saved.canViewProfiles === true) {
            const toggle = button('队员资料', () => toggleProfiles(row.uid, toggle), 'hs-link hs-profile-toggle');
            toggle.setAttribute('aria-expanded', 'false');
            actions.append(toggle);
        }
        if (row.entered && section) {
            const move = button('应急调区', () => openTransfer(row), 'hs-link');
            move.disabled = dirty || conflict;
            move.setAttribute('aria-haspopup', 'dialog');
            move.title = '调整已入场的' + row.name;
            actions.append(move);
        }
        roster.append(box('hs-team', selected, el('div', {}, location, el('small', {}, detail)), actions));
    }
    const paging = $('pages');
    paging.replaceChildren();
    if (pages > 1) {
        if (page) paging.append(button('上一页', () => pageFilter(page - 1)));
        paging.append(el('span', {}, (page + 1) + ' / ' + pages));
        if (page + 1 < pages) paging.append(button('下一页', () => pageFilter(page + 1)));
    }
    renderBatch();
}

function destinations(selected) {
    const moving = new Set(selected.map(row => row.uid));
    const holds = (saved.reservations || []).filter(row => moving.has(row.uid));
    const taken = new Map();
    for (const row of saved.reserved || []) taken.set(row.siteId + ':' + row.kind, row.count);
    for (const row of saved.roster) {
        if (!row.siteId || moving.has(row.uid)) continue;
        for (const key of [row.siteId + '/' + row.section, row.siteId + ':' + row.kind])
            taken.set(key, (taken.get(key) || 0) + 1);
    }
    const targets = [];
    for (const site of saved.sites) {
        if (!saved.scope.contest && (!saved.scope.siteIds.includes(site.id) || selected.some(row => row.siteId !== site.id))) continue;
        const free = {};
        for (const kind of Object.keys(kinds))
            free[kind] = sum(site.sections.filter(s => s.kind === kind)) - (taken.get(site.id + ':' + kind) || 0);
        for (const section of site.sections) {
            if (holds.some(row => row.siteId !== site.id || row.kind !== section.kind)) continue;
            if (selected.some(row => row.kind && row.kind !== section.kind)) continue;
            const count = taken.get(site.id + '/' + section.code) || 0;
            if (Math.min(free[section.kind] + holds.length, availableSeats(section) - count) < selected.length) continue;
            if (selected.every(row => row.siteId === site.id && row.section === section.code)) continue;
            targets.push({ siteId: site.id, section: section.code, title: site.name + ' · ' + section.code + ' ' + section.name + ' · ' + mode(section) });
        }
        if (selected.every(row => !row.entered && row.siteId === site.id && row.section))
            targets.push({ siteId: site.id, section: '', title: '撤销排区，保留' + site.name + '报名' });
    }
    return targets;
}

// An entered team needs a fresh server preview for each move. Keep its
// authorization inside the dialog, never in the DOM, the draft or the roster.
function openTransfer(row) {
    closeProfiles();
    if (busy || $('transfer') || !committed() || !row.entered) return;
    root.append($('transfer-template').content.cloneNode(true));
    const dialog = $('transfer'), zone = $('transfer-zone'), reason = $('transfer-reason');
    const preview = $('transfer-preview'), apply = $('transfer-confirm'), cancel = $('transfer-cancel');
    const impact = $('transfer-impact'), note = $('transfer-note');
    const uid = row.uid;
    const expired = '影响预览已过期，请重新预览。';
    let permit, timer, targets;
    const destination = () => targets.find(t => t.siteId + '/' + t.section === zone.value);
    const fingerprint = () => JSON.stringify([uid, saved.revision, zone.value, reason.value]);
    const validReason = () => !!reason.value.trim() && reason.value.trim().length <= 160 && !/[\x00-\x1f\x7f]/.test(reason.value);
    function message(text, warning = false) {
        note.textContent = text;
        note.classList.toggle('hs-danger', warning);
    }
    function reset(text = '', warning = false) {
        clearTimeout(timer);
        permit = null;
        apply.hidden = true;
        preview.hidden = false;
        preview.disabled = !destination() || !validReason();
        impact.hidden = true;
        impact.replaceChildren();
        message(text, warning);
    }
    function populate() {
        const site = saved.sites.find(s => s.id === row.siteId);
        const section = site?.sections.find(s => s.code === row.section);
        const current = saved.roster.find(r => r.uid === uid);
        if (!section || !current?.entered || current.siteId !== row.siteId || current.section !== row.section) return false;
        $('transfer-team').textContent = current.name + ' · UID ' + uid;
        $('transfer-from').textContent = '当前在' + site.name + ' · ' + section.code + ' ' + section.name + ' · ' + mode(section);
        const selected = zone.value;
        targets = destinations([{ ...current, kind: section.kind }]);
        zone.replaceChildren(new Option('选择其他' + kinds[section.kind] + '分区', ''),
            ...targets.map(t => new Option(t.title, t.siteId + '/' + t.section)));
        zone.value = selected;
        if (!zone.value) zone.value = '';
        reason.disabled = zone.disabled = !targets.length;
        reset(targets.length ? '' : '没有同类且有余位的其他分区。请先安排空位或联系比赛管理员。');
        return true;
    }
    function showImpact(info, key) {
        const target = destination();
        if (!info || !target || info.uid !== uid || info.siteId !== target.siteId || info.section !== target.section
            || !info.from || !info.to || ![info.pending, info.machines, info.agents, info.cameras, info.backlog]
                .every(n => Number.isSafeInteger(n) && n >= 0)) return reset('预览与所选队伍或分区不符，请重新预览。', true);
        preview.textContent = '重新预览';
        impact.hidden = false;
        impact.append(el('strong', {}, info.from + ' → ' + info.to),
            sub('涉及机位 ' + info.machines + ' 台 · Agent ' + info.agents + ' 个 · 摄像头 ' + info.cameras + ' 个'),
            el('p', {}, '原入场授权将失效。调区后请核对机位，让队伍重新入场。'));
        if (info.backlog) impact.append(el('p', { className: 'hs-danger' },
            info.backlog + ' 个机位仍有录像待上传，请保留原机位并核对上传进度。'));
        if (info.pending) {
            message('还有 ' + info.pending + ' 个提交回执未确认，暂不能调区。请等待回执后重新预览。', true);
            return;
        }
        if (!Number.isSafeInteger(info.expires) || info.expires <= Date.now()) return reset(expired, true);
        if (typeof info.version !== 'string' || !info.version) return reset('未收到有效预览，请重新预览。', true);
        permit = { key, expires: info.expires, version: info.version };
        timer = setTimeout(() => reset(expired, true), info.expires - Date.now());
        message('预览有效至 ' + new Date(info.expires).toLocaleTimeString('zh-CN') + '。');
        preview.hidden = true;
        apply.hidden = false;
    }
    function block(text) {
        dialog.close();
        conflict = true;
        $('reload').hidden = false;
        $('save').disabled = $('enable-team').disabled = true;
        status(text, true);
    }
    async function submit(confirm) {
        const target = destination();
        if (busy || !dialog.open || !target || !validReason()) return;
        const key = fingerprint();
        if (confirm && (!permit || key !== permit.key || Date.now() >= permit.expires)) return reset(expired, true);
        const body = { uid, siteId: target.siteId, section: target.section, action: confirm ? 'transfer' : 'preview-transfer' };
        if (confirm) Object.assign(body, { reason: reason.value.trim(), expires: permit.expires, version: permit.version, confirm: true });
        reset(confirm ? '正在调区…' : '正在核对入场授权、回执与机位…');
        waiting(true, true);
        dialog.inert = true;
        try {
            const data = await fetchSites(body);
            if (confirm) {
                dialog.close();
                display(data);
                status(row.name + ' 已调至' + target.title + '。原授权已失效，请核对机位并让队伍重新入场。'
                    + (data.warning || ''), !!data.warning);
                $('status').scrollIntoView({ block: 'center' });
            } else if (key === fingerprint() && saved.revision === data.revision) {
                showImpact(data.transfer, key);
            } else reset('名单或目标已变更，请重新预览。', true);
        } catch (error) {
            if (error.status === 409) {
                // Refresh the roster and available destinations, but never
                // replay a confirmation or approve a changed source team.
                try {
                    display(await fetchSites());
                    preview.textContent = '重新预览';
                    if (!populate()) {
                        dialog.close();
                        status('队伍的入场状态或分区已变化，请核对最新名单。', true);
                    } else if (targets.length) {
                        message(error.message.includes('重新预览') ? error.message : error.message + '。请重新预览。', true);
                    }
                } catch {
                    block('名单已变化，刷新失败。请重新读取并核对队伍后再操作。');
                }
            } else if ([401, 403].includes(error.status)) block(error.message);
            else if (confirm && (!error.status || error.status >= 500 || error.status < 400)) {
                block('无法确认调区结果，请先重新读取名单并核对机位。');
            } else reset(error.name === 'TimeoutError' ? '读取超时，请重新预览。' : error.message, true);
        } finally {
            waiting(false);
            dialog.inert = false;
            if (dialog.open && !impact.hidden) impact.focus({ preventScroll: true });
        }
    }
    zone.onchange = reason.oninput = () => reset(permit ? '内容已变更，请重新预览。' : '');
    preview.onclick = () => submit(false);
    apply.onclick = () => submit(true);
    cancel.onclick = () => { if (!busy) dialog.close(); };
    dialog.oncancel = event => { if (busy) event.preventDefault(); };
    dialog.onclose = () => { clearTimeout(timer); permit = null; dialog.remove(); };
    if (!populate()) return dialog.remove();
    dialog.showModal();
}

function renderBatch() {
    const batch = $('batch');
    batch.replaceChildren();
    if (dirty) return batch.append(sub('这里显示已生效的安排。请先保存设置，再调整名单。'));
    if (!checked.size) {
        batch.append(sub('勾选队伍后可手动分配。自动排区只处理已选考点的待分区队伍。'));
        return;
    }
    const selected = saved.roster.filter(row => checked.has(row.uid) && !row.entered);
    const targets = destinations(selected);
    const select = options([['', '选择分区'], ...targets.map((target, i) => [String(i), target.title])], '', value => {
        apply.disabled = value === '';
    });
    const apply = button('确认分配', () => {
        if (!committed() || select.value === '') return;
        const { siteId, section, title } = targets[Number(select.value)];
        const count = selected.filter(row => row.section && (row.siteId !== siteId || row.section !== section)).length;
        const warning = count ? '其中 ' + count + ' 队将失去原分区的入场授权。' : '';
        if (confirm('将 ' + selected.length + ' 支队伍调整为“' + title + '”。' + warning + '确认继续？'))
            request({ action: 'assign', uids: selected.map(row => row.uid), siteId, section }, section ? '已分配到' + title + '。' : '已撤销排区，保留报名考点。');
    }, 'hs-primary');
    apply.disabled = true;
    batch.append(box('hs-preview', targets.length
        ? box('hs-batch', label('已选 ' + checked.size + ' 队 · 目标分区', select), apply)
        : '已选队伍没有共同可用的分区，请核对线上线下资格、考点和剩余名额。'));
}

function display(data, review = false, teamUpdate = false) {
    closeProfiles();
    if (!data.sites?.length) throw new Error('当前没有可管理的考点，请核对权限。');
    if (teamUpdate && data.allowTeam !== true) throw new Error('未能确认团队报名状态，请重新读取。');
    // Registrations also bump revision. Keep a pending edit only when the
    // committed layout, eligibility and permissions are completely unchanged.
    const changed = (review || teamUpdate) && ['enabled', 'locked', 'scope', 'sites', 'ccDefaults', 'onlineGroups', 'onlineUids', 'registrationDeadline', 'invitedTeams', 'admins', 'groups'].some(
        key => JSON.stringify(saved[key]) !== JSON.stringify(data[key]));
    if (review && changed) {
        conflict = true;
        renderTeamRegistration(data);
        throw new Error((teamUpdate ? '团队报名已开启。' : '') + '已有管理员调整考点或权限。请保留手头的修改，再重新读取。');
    }
    // Enabling team registration is independent of saving the plan. Leave
    // partially typed values, expanded settings and roster selections intact.
    if (teamUpdate && !changed && JSON.stringify(saved.roster) === JSON.stringify(data.roster)) {
        const gainedProfiles = saved.canViewProfiles !== true && data.canViewProfiles === true;
        saved = data;
        if (gainedProfiles && saved.enabled && saved.roster.length) renderRows();
        $('reload').hidden = true;
        renderTeamRegistration(data);
        registrationControls();
        renderAdmissionControls();
        summary();
        return;
    }
    if (!review) {
        draft = structuredClone({ sites: data.sites, ccDefaults: data.ccDefaults, onlineGroups: data.onlineGroups,
            deadline: localMinute(data.registrationDeadline), invites: (data.invitedTeams || []).join(', '),
            online: { ids: data.onlineUids || [] }, admins: data.admins });
        for (const site of draft.sites) for (const section of site.sections) originalCodes.set(section, section.code);
    }
    saved = data;
    if (data.enabled) syncSidebar(data.services, 'sites');
    checked.clear();
    dirty = review;
    conflict = false;
    $('editor').hidden = !data.enabled && data.locked;
    $('review').hidden = $('reload').hidden = true;
    $('role').textContent = (data.scope.contest ? '整场比赛' : '仅限授权考点') + ' · '
        + ({ acm: 'ACM', ioi: 'IOI', strictioi: '严格 IOI' }[data.rule] || data.rule);
    renderTeamRegistration(data);
    renderGeneral();
    summary();
    renderTeams();
    if ($('editor').hidden) return status('已有队伍入场，当前参赛方式已锁定。', true);
    renderSite(current() ? active : draft.sites[0].id);
    if (review) return status('最新报名共 ' + data.roster.length + ' 队。已保留修改，请核对后再次保存。');
    status(!data.enabled ? '当前沿用原有参赛方式。单一入口比赛可保持原设置。'
        : '当前设置已生效。修改后请保存。');
}

async function fetchSites(body) {
    closeProfiles();
    const response = await fetch(endpoint + (body ? '' : '/data'), {
        method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
        signal: AbortSignal.timeout(30000),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify({ ...body, revision: saved.revision }) } : {}),
    });
    const latest = await response.json().catch(() => null);
    if ([401, 403].includes(response.status) || response.redirected || (response.ok && latest?.canViewProfiles !== true)) revokeProfiles();
    if (response.ok && body?.action === 'save' && latest?.accessEnded === true && !latest.error
        && Number.isSafeInteger(latest.revision) && latest.revision > saved.revision) return latest;
    if (!response.ok || !latest?.scope || latest.error) {
        const info = latest?.error?.message || latest?.error;
        const error = new Error(typeof info === 'string' ? info : '读取失败，请检查登录状态和管理权限。');
        error.status = response.status;
        throw error;
    }
    return latest;
}

function waiting(active, saving) {
    busy = active;
    root.setAttribute('aria-busy', String(active));
    root.toggleAttribute('data-saving', active && !!saving);
    root.inert = active;
}

async function request(body, message, review = false) {
    if (busy || (body && conflict)) return;
    waiting(true, body);
    status(body ? '正在保存…' : '正在读取考点…');
    try {
        const latest = await fetchSites(body);
        if (body?.action === 'save' && latest.accessEnded === true) {
            saved = draft = active = null;
            dirty = conflict = false;
            checked.clear();
            query = filterSite = filterState = '';
            root.removeAttribute('data-dirty');
            root.replaceChildren($('status'), $('return'));
            status('保存成功，你已不再管理本场比赛。');
            return;
        }
        display(latest, review, body?.action === 'enableTeam');
        if (message) status(message + (latest.warning || ''), !!latest.warning);
    } catch (error) {
        if ([401, 403, 409].includes(error.status)) conflict = true;
        $('review').hidden = error.status !== 409 || !dirty;
        $('reload').hidden = false;
        if (conflict) $('save').disabled = $('enable-team').disabled = true;
        status(error.name === 'TimeoutError' ? '连接超时，请重新读取并核对保存结果。' : error.message, true);
    } finally {
        waiting(false);
    }
}

$('return').hidden = window.parent !== window;
$('enable-team').onclick = enableTeam;
$('save').onclick = saveSettings;
$('undo').onclick = () => {
    if (!confirm('撤销尚未保存的考点设置？')) return;
    if (conflict) request();
    else display(saved);
};
$('reload').onclick = () => {
    if (!dirty || confirm('重新读取将放弃未保存的修改，继续吗？')) request();
};
$('review').onclick = () => request(null, '', true);
$('add-site').onclick = () => addSite();
$('add-section').onclick = () => addSection();
$('jump').onclick = () => {
    $('teams-heading').focus({ preventScroll: true });
    $('teams-heading').scrollIntoView({ block: 'start' });
};
document.addEventListener('hcb:check-clean', event => {
    if (dirty || busy || $('transfer-reason')?.value.trim()) event.preventDefault();
});
if (window.parent === window) window.addEventListener('beforeunload', event => {
    if (dirty || root.hasAttribute('data-saving') || $('transfer-reason')?.value.trim()) event.preventDefault();
});
request();
