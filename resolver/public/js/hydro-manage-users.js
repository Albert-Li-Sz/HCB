import { detailTable, fieldCells } from './hydro-workspace-table.js';
// /manage user configuration: accounts and Hydro 5.1 teams, edit and (batch) delete; seats and IP login.
import {
    $, adminPassword, el, formatTime, get, input, notify, openDialog, post, section, randomPassword, runtime,
} from './hydro-manage-common.js';
import { createSeatsPanel } from './hydro-manage-seats.js';

const hashTabs = { '#teams': 'teams', '#seats': 'seats' };
const state = { tab: hashTabs[location.hash] || 'users', q: '', page: 1, total: 0, pageSize: 50, rows: [], selected: new Map() };
const labels = { users: '用户', teams: '队伍', seats: '座位与 IP' };

const status = el('p', { class: 'resolver-muted', role: 'status', hidden: true });
const search = input({ type: 'search', placeholder: '账号、显示名、邮箱、学校、学号或 UID', 'aria-label': '搜索' });
const deleteButton = el('button', { class: 'button manage-danger', type: 'button', text: '删除', disabled: true });
const tabs = el('div', { class: 'manage-tabs', role: 'tablist', 'aria-label': '用户、队伍与座位分类' });
const table = el('table', { class: 'data-table' });
const pager = el('div', { class: 'manage-pager' });

for (const [tab, label] of Object.entries(labels)) {
    tabs.append(el('a', { class: 'button', href: '#' + tab, role: 'tab', text: label, 'data-tab': tab }));
}

const registration = runtime.registration;
if (registration) {
    $('manage-registration').hidden = false;
    tabs.classList.add('manage-account-tabs');
}

let loadId = 0;
addEventListener('hashchange', () => {
    const tab = hashTabs[location.hash] || 'users';
    if (tab === state.tab) return;
    state.tab = tab;
    state.page = 1;
    state.q = '';
    search.value = '';
    state.selected.clear();
    table.replaceChildren();
    pager.replaceChildren();
    updateSelection();
    notify(status, '');
    load();
});

// Results follow the search box as it is typed in.
let searchTimer = 0;
search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
        if (state.q === search.value.trim()) return;
        notify(status, '');
        state.q = search.value.trim();
        state.page = 1;
        load();
    }, 300);
});

const root = $('manage-root');
const accounts = section('账号列表', detailTable([fieldCells('搜索', search)], '账号筛选'), status, el('div', { class: 'manage-scroll' }, table), pager,
    el('div', { class: 'resolver-actions' }, deleteButton));
const seats = createSeatsPanel();
$('manage-overview').replaceChildren(registration
    ? el('div', { class: 'manage-toolbar' }, tabs, $('manage-registration')) : tabs);
root.replaceChildren(accounts, seats.node);

function updateSelection() {
    const count = state.selected.size;
    deleteButton.disabled = !count;
    deleteButton.textContent = count ? `删除 ${count} ${state.tab === 'teams' ? '支队伍' : '个用户'}` : '删除';
    const boxes = [...table.querySelectorAll('tbody input[type=checkbox]:not(:disabled)')];
    for (const box of boxes) {
        const row = box.closest('tr');
        box.checked = state.selected.has(Number(row.dataset.id));
        row.classList.toggle('is-selected', box.checked);
    }
    const all = table.querySelector('thead input[type=checkbox]');
    if (all) {
        all.disabled = !boxes.length;
        all.checked = boxes.length > 0 && boxes.every((box) => box.checked);
        all.indeterminate = !all.checked && boxes.some((box) => box.checked);
    }
}

function setSelected(row, checked) {
    if (checked) state.selected.set(row._id, row);
    else state.selected.delete(row._id);
}

function checkbox(row, disabledReason) {
    const box = el('input', { type: 'checkbox', 'aria-label': `选择 ${row.uname}`, disabled: !!disabledReason, title: disabledReason || undefined });
    box.addEventListener('change', () => {
        setSelected(row, box.checked);
        updateSelection();
    });
    return el('td', { class: 'col-check' }, box);
}

function headCheckbox(selectableRows) {
    const all = el('input', { type: 'checkbox', 'aria-label': '选择本页全部' });
    all.addEventListener('change', () => {
        const checked = all.checked;
        for (const row of selectableRows) setSelected(row, checked);
        updateSelection();
    });
    return el('th', { class: 'col-check' }, all);
}

const person = (member) => member.uname
    ? `${member.displayName || member.uname}${member.displayName && member.displayName !== member.uname ? `（${member.uname}）` : ''}`
    : `UID ${member._id}（已删除）`;

function renderUsers() {
    table.replaceChildren(
        el('thead', {}, el('tr', {}, headCheckbox(state.rows.filter(row => !row.undeletable)), ...['UID', '账号', registration ? '姓名' : '显示名', '邮箱', '学校', '学号', ...(registration ? ['注册资料'] : []), '最近登录'].map((text) => el('th', { text })), el('th', { class: 'col-actions', text: '操作' }))),
        el('tbody', {}, ...state.rows.length ? state.rows.map((row) => el('tr', { 'data-id': row._id },
            checkbox(row, row.undeletable),
            el('td', { class: 'manage-nowrap', text: row._id }),
            el('td', {}, row.uname, row.judge ? el('span', { class: 'problem__tag-item manage-tag', text: '评测机' }) : null, row.locked ? el('span', { class: 'problem__tag-item manage-tag', text: '受保护', title: row.locked }) : null),
            el('td', { text: row.displayName || '—' }),
            el('td', { text: row.mail }),
            el('td', { text: row.school || '—' }),
            el('td', { text: row.studentId || '—' }),
            !!registration && el('td', { class: 'manage-nowrap' }, row.profile ? el('div', {},
                el('div', { class: 'manage-small', text: row.profile.locked ? '已核验锁定' : '完成度 ' + row.profile.percent + '%' }),
                el('button', { class: 'button', type: 'button', text: row.profile.locked ? '解除锁定' : '核验锁定',
                    disabled: !!row.locked, title: row.locked || undefined, onclick: () => confirmLock(row) })) : '—'),
            el('td', { class: 'manage-nowrap manage-small', text: formatTime(row.loginat) }),
            el('td', { class: 'col-actions' }, el('button', { class: 'button', type: 'button', text: '编辑', disabled: !!row.locked, title: row.locked || undefined, onclick: () => editUser(row) })),
        )) : [el('tr', {}, el('td', { class: 'manage-empty', colspan: registration ? 10 : 9, text: state.q ? '没有匹配的用户' : '暂无用户' }))]),
    );
}

function renderTeams() {
    table.replaceChildren(
        el('thead', {}, el('tr', {}, headCheckbox(state.rows), ...['ID', '队名', '队员', '待接受邀请', '报名比赛', '创建时间'].map((text) => el('th', { text })), el('th', { class: 'col-actions', text: '操作' }))),
        el('tbody', {}, ...state.rows.length ? state.rows.map((row) => el('tr', { 'data-id': row._id },
            checkbox(row, null),
            el('td', { class: 'manage-nowrap', text: row._id }),
            el('td', {}, row.displayName || row.uname, el('div', { class: 'manage-dim manage-small', text: row.uname })),
            el('td', {}, ...row.members.length ? row.members.map((member) => el('span', { class: 'problem__tag-item manage-tag', text: person(member) })) : [el('span', { class: 'manage-dim', text: '无' })]),
            el('td', {}, ...row.invite.length ? row.invite.map((member) => el('span', { class: 'problem__tag-item manage-tag', text: person(member) })) : [el('span', { class: 'manage-dim', text: '—' })]),
            el('td', { text: row.contests }),
            el('td', { class: 'manage-nowrap manage-small', text: formatTime(row.regat) }),
            el('td', { class: 'col-actions' }, el('button', { class: 'button', type: 'button', text: '编辑', onclick: () => editTeam(row) })),
        )) : [el('tr', {}, el('td', { class: 'manage-empty', colspan: 8, text: state.q ? '没有匹配的队伍' : '暂无队伍' }))]),
    );
}

function renderPager() {
    const pages = Math.max(1, Math.ceil(state.total / state.pageSize));
    const go = (page) => { state.page = page; load(); };
    pager.replaceChildren(
        el('span', { class: 'resolver-muted', text: `共 ${state.total} ${state.tab === 'teams' ? '支队伍' : '个用户'} · 第 ${state.page} / ${pages} 页` }),
        el('span', { class: 'manage-toolbar' },
            el('button', { class: 'button', type: 'button', text: '上一页', disabled: state.page <= 1, onclick: () => go(state.page - 1) }),
            el('button', { class: 'button', type: 'button', text: '下一页', disabled: state.page >= pages, onclick: () => go(state.page + 1) })),
    );
}

async function load() {
    const id = ++loadId;
    for (const tab of tabs.children) {
        tab.classList.toggle('primary', tab.dataset.tab === state.tab);
        tab.setAttribute('aria-selected', String(tab.dataset.tab === state.tab));
    }
    accounts.hidden = state.tab === 'seats';
    if (state.tab === 'seats') { seats.show(); return; }
    accounts.querySelector('h2').textContent = state.tab === 'teams' ? '队伍列表' : '用户列表';
    seats.hide();
    search.placeholder = state.tab === 'teams' ? '搜索队名或队伍账号'
        : registration ? '搜索账号、邮箱、UID 或六项注册资料' : '搜索账号、显示名、邮箱、学校、学号或 UID';
    try {
        const data = await get({ tab: state.tab, q: state.q, page: state.page });
        if (id !== loadId) return;
        state.page = data.page;
        state.total = data.total;
        state.pageSize = data.pageSize;
        state.rows = state.tab === 'teams' ? data.teams : data.users;
        if (state.tab === 'teams') renderTeams(); else renderUsers();
        renderPager();
        updateSelection();
    } catch (error) { if (id === loadId) notify(status, error.message, true); }
}

function passwordInput(placeholder) {
    const box = input({ type: 'text', autocomplete: 'new-password', placeholder, minlength: 6, maxlength: 255 });
    const generate = el('button', { class: 'button', type: 'button', text: '随机生成', onclick: () => { box.value = randomPassword(); } });
    return { box, wrap: el('div', { class: 'manage-password' }, box, generate) };
}

const profileFields = { displayName: '姓名', gender: '性别', school: '学校', major: '专业', enrollmentYear: '入学年级', studentId: '学号' };
const profileActions = {
    'Profile edited': '修改资料', 'Profile locked': '核验锁定', 'Profile unlocked': '解除锁定', 'Admin edit': '管理员修改',
    'Completed profile': '补全资料', 'Approved profile change': '批准修改申请',
    'Removed orphan binding': '移除失效绑定', 'Removed duplicate binding': '移除重复绑定',
};

function showField(key, value) {
    if (value == null || value === '') return '—';
    if (key === 'gender') return ['男', '女'][value] || '—';
    return key === 'enrollmentYear' ? value + ' 级' : String(value);
}

function confirmLock(row) {
    const before = row.profile;
    const locked = !before.locked;
    const action = locked ? '核验并锁定' : '解除锁定';
    const { dialog } = openDialog({
        title: action + ' · ' + row.uname, confirm: action,
        body: [
            detailTable(Object.entries(profileFields).map(([key, name]) => [name, showField(key, before[key])]), '核对注册资料'),
            el('p', { text: locked ? '锁定后用户无法自行修改已核验的资料，仍可提交修改申请。' : '解除锁定后，用户可以自行修改资料。' }),
        ],
        submit: async () => {
            await post('profile_lock', { uid: row._id, locked, before });
            notify(status, locked ? '资料已核验并锁定' : '资料已解除锁定');
            await load();
        },
    });
    dialog.classList.add('manage-profile');
}

function profileHistory(uid) {
    const content = el('div', { 'aria-live': 'polite' });
    const history = el('details', { class: 'manage-profile-history' }, el('summary', { text: '本域资料修改记录' }), content);
    async function show(page) {
        content.textContent = '加载中…';
        try {
            const data = await get({ tab: 'profile-history', id: uid, page });
            const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
            const entries = data.history.map(entry => el('div', {},
                el('strong', { text: profileActions[entry.action] || entry.action }),
                el('span', { class: 'manage-small', text: ' · ' + formatTime(entry.at) + ' · 操作人 UID ' + entry.actor }),
                ...(entry.diff || []).map(({ field, before, after }) => el('div', {}, profileFields[field] || field, ' · ',
                    el('del', { text: showField(field, before) }), ' → ', showField(field, after)))));
            content.replaceChildren(...entries, !entries.length ? '暂无修改记录' : el('div', { class: 'manage-pager' },
                '共 ' + data.total + ' 条 · 第 ' + data.page + ' / ' + pages + ' 页',
                el('button', { type: 'button', class: 'button', disabled: data.page <= 1, text: '上一页', onclick: () => show(data.page - 1) }),
                el('button', { type: 'button', class: 'button', disabled: data.page >= pages, text: '下一页', onclick: () => show(data.page + 1) })));
        } catch (error) {
            content.replaceChildren(el('p', { class: 'manage-error', text: error.message }),
                el('button', { type: 'button', class: 'button', text: '重试', onclick: () => show(page) }));
        }
    }
    history.addEventListener('toggle', () => { if (history.open && !content.childNodes.length) show(1); });
    return history;
}

function profileEditor(profile) {
    const { majorOptions, yearOptions } = runtime.registration;
    function options(key, choices) {
        const value = String(profile[key] ?? '');
        const select = el('select', { name: key, class: 'select' }, el('option', { value: '', text: '未填写' }));
        for (const [id, label] of choices) {
            if (id === '') continue;
            const text = key === 'major' && label.includes(' · ') ? label : showField(key, id);
            select.append(el('option', { value: id, text }));
        }
        // Preserve legacy values outside the current catalogue on unrelated edits.
        select.value = value;
        if (select.selectedIndex < 0) select.add(new Option(showField(key, value), value, true, true));
        return select;
    }
    const schoolWrap = $('manage-school').content.firstElementChild.cloneNode(true);
    const school = schoolWrap.querySelector('input');
    school.className = 'textbox';
    schoolWrap.querySelector('label').replaceWith(school);
    school.value = profile.school || '';
    const controls = {
        displayName: input({ value: profile.displayName, maxlength: 64 }),
        gender: options('gender', [[0], [1]]), school, major: options('major', majorOptions),
        enrollmentYear: options('enrollmentYear', yearOptions),
        studentId: input({ value: profile.studentId, maxlength: 64 }),
    };
    const progress = el('span', { 'aria-live': 'polite' });
    const fields = Object.entries(controls);
    function refreshProgress() {
        const missing = fields.filter(([, control]) => !control.value.trim()).map(([key]) => profileFields[key]);
        const changed = fields.some(([key, control]) => control.value !== String(profile[key] ?? ''));
        progress.textContent = '已填 ' + (fields.length - missing.length) + ' / ' + fields.length + ' 项'
            + (missing.length ? '，还差' + missing.join('、') : '') + (changed ? '（未保存）' : '');
    }
    const rows = fields.map(([key, control]) => {
        control.name = key;
        control.disabled = profile.locked;
        control.required = !profile.locked && !!control.value;
        if (!profile.locked) control.addEventListener(control.tagName === 'SELECT' ? 'change' : 'input', refreshProgress);
        return fieldCells(profileFields[key], control, key === 'school' ? schoolWrap : control);
    });
    refreshProgress();
    return {
        rows: [['注册资料', profile.locked ? '已核验锁定，请先在用户列表解除锁定' : progress], ...rows],
        changes() {
            const edit = {};
            for (const [key, control] of Object.entries(controls)) {
                if (control.disabled || control.value === String(profile[key] ?? '')) continue;
                edit[key] = control.value.trim();
            }
            return edit;
        },
    };
}

function editUser(row) {
    if (registration && !row.profile) {
        notify(status, '注册资料加载不完整，请刷新后重试', true);
        return;
    }
    const profile = registration ? profileEditor(row.profile) : null;
    const displayName = input({ value: row.displayName, maxlength: 64 });
    const mail = input({ type: 'email', value: row.mail, required: true, maxlength: 254 });
    const school = input({ value: row.school, maxlength: 128 });
    const studentId = input({ value: row.studentId, maxlength: 64 });
    const password = passwordInput('留空则不修改');
    const operator = adminPassword();
    operator.required = false;
    const dialog = openDialog({
        extra: [deleteAction(row, false, () => dialog.close())],
        title: `编辑用户 ${row.uname}`,
        confirm: '保存',
        body: [detailTable([
            ['UID', row._id], ['账号', row.uname],
            ...(profile ? [...profile.rows, fieldCells('邮箱', mail)] : [
                fieldCells('显示名', displayName), fieldCells('邮箱', mail), fieldCells('学校', school), fieldCells('学号', studentId),
            ]), fieldCells('新密码', password.box, password.wrap),
            ...(row.admin ? [fieldCells('管理员密码', operator)] : []),
        ], '用户资料'), ...(profile ? [profileHistory(row._id)] : [])],
        submit: async () => {
            const edit = profile ? profile.changes() : { displayName: displayName.value, school: school.value, studentId: studentId.value };
            const before = profile && Object.keys(edit).length ? row.profile : undefined;
            const mailChanged = mail.value.trim().toLowerCase() !== String(row.mail).toLowerCase();
            if (!profile || mailChanged) edit.mail = mail.value;
            if (password.box.value) edit.password = password.box.value;
            if (!Object.keys(edit).length) return;
            const signIn = !!edit.password || mailChanged;
            if (row.admin && signIn && !operator.value) { operator.focus(); throw new Error('请输入管理员密码'); }
            await post('update_user', { uid: row._id, edit, before, ...row.admin && signIn ? { adminPassword: operator.value } : {} });
            notify(status, `已保存用户 ${row.uname}${edit.password ? '，新密码已生效' : ''}`);
            await load();
        },
    });
    if (profile) {
        dialog.dialog.classList.add('manage-profile');
        window.hcbRegistrationPickers?.(dialog.dialog, registration.majorAliases);
    }
}

const splitNames = (value) => value.split(/[\s,，;；]+/).map((item) => item.trim()).filter(Boolean);
const accountName = (member) => member.uname || String(member._id);

function editTeam(row) {
    const displayName = input({ value: row.displayName, required: true, maxlength: 64 });
    const members = el('textarea', { class: 'textbox', rows: 2 });
    members.value = row.members.filter((member) => member.uname).map(accountName).join(', ');
    const invite = el('textarea', { class: 'textbox', rows: 2 });
    invite.value = row.invite.filter((member) => member.uname).map(accountName).join(', ');
    const password = passwordInput('留空则不修改');
    const sync = el('input', { type: 'checkbox', checked: true });
    const dialog = openDialog({
        extra: [deleteAction(row, true, () => dialog.close())],
        title: `编辑队伍 ${row.displayName || row.uname}`,
        confirm: '保存',
        body: [detailTable([
            ['ID', row._id], ['队伍账号', row.uname], fieldCells('队名', displayName),
            fieldCells('队员（账号名或 UID）', members), fieldCells('待接受邀请', invite),
            fieldCells('重置全体队员密码', password.box, password.wrap),
            ['比赛', el('label', { class: 'checkbox' }, sync, '同步队名与队员到该队已报名的比赛')],
        ], '队伍资料')],
        submit: async () => {
            const edit = { displayName: displayName.value, members: splitNames(members.value), invite: splitNames(invite.value) };
            if (password.box.value) edit.memberPassword = password.box.value;
            const result = await post('update_team', { uid: row._id, edit, sync: sync.checked });
            const notes = [];
            if (result.synced) notes.push(`已同步 ${result.synced} 场比赛`);
            if (result.passwords) notes.push(`已重置 ${result.passwords} 名队员的密码`);
            notify(status, `已保存队伍 ${edit.displayName}${notes.length ? `，${notes.join('，')}` : ''}`);
            await load();
        },
    });
}

/** Deletes the given rows after the administrator's password: the batch button and each edit dialog. */
function confirmDelete(rows, teams) {
    const password = adminPassword();
    const extra = el('input', { type: 'checkbox' });
    const names = rows.slice(0, 20).map((row) => el('li', { text: teams ? `${row.displayName || row.uname}（${row._id}）` : `${row.uname}${row.displayName ? `（${row.displayName}）` : ''}` }));
    if (rows.length > 20) names.push(el('li', { text: `……共 ${rows.length} 项` }));
    openDialog({
        title: rows.length === 1 ? `删除${teams ? '队伍' : '用户'} ${teams ? rows[0].displayName || rows[0].uname : rows[0].uname}` : `删除 ${rows.length} ${teams ? '支队伍' : '个用户'}`,
        confirm: '确认删除',
        body: [
            el('p', { text: teams ? '队伍删除后队员账号保留，无法恢复。' : '账号删除后无法恢复，其登录会话、域成员身份、用户组和队伍成员身份会一并移除。' }),
            el('ul', { class: 'manage-list' }, ...names),
            detailTable([['关联记录', el('label', { class: 'checkbox' }, extra,
                teams ? '同时取消这些队伍的比赛报名（从榜单中移除）' : '同时删除其提交记录与比赛报名')],
                fieldCells('管理员密码', password)], '删除选项'),
        ],
        submit: async () => {
            const payload = { uids: rows.map((row) => row._id), password: password.value };
            if (teams) payload.withStatus = extra.checked; else payload.purge = extra.checked;
            const result = await post(teams ? 'delete_teams' : 'delete_users', payload);
            for (const row of rows) state.selected.delete(row._id);
            const skipped = result.skipped?.length ? `；跳过 ${result.skipped.length} 项：${result.skipped.join('；')}` : '';
            notify(status, `已删除 ${result.deleted.length} ${teams ? '支队伍' : '个用户'}${skipped}`, !!result.skipped?.length);
            await load();
        },
    });
    password.focus();
}

/** The edit dialog's own delete button: closes the edit, then asks for the password. */
function deleteAction(row, teams, close) {
    const reason = teams ? null : row.undeletable;
    return el('button', {
        class: 'button manage-danger', type: 'button', text: teams ? '删除队伍' : '删除用户', disabled: !!reason, title: reason || undefined,
        onclick: () => { close(); confirmDelete([row], teams); },
    });
}

deleteButton.addEventListener('click', () => confirmDelete([...state.selected.values()], state.tab === 'teams'));

load();
