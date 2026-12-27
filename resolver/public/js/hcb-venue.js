import { bindCopyCode } from './short-code.js';
const get = (id) => document.getElementById('hv-' + id);
const root = document.getElementById('hcb-venue');
const showCode = bindCopyCode(get('code'), get('copy'), get('copied'));
const url = root.dataset.base + '/workstations/data';
const site = get('site');
const scope = () => saved?.siteId ? '本考点' : '全场';
const remote = () => !!saved?.siteId && saved.sections?.length === 0;
const ccOnly = () => !!saved?.sections?.length && saved.sections.every(section => section.policy === 'cc');
const policies = {
    manual: '仅使用选手登录的账号。',
    ip: '每台电脑需要唯一的 IP，无法匹配时提示联系管理员。',
    mixed: '匹配唯一 IP 时自动登录。手动选择的账号优先，共用出口 IP 时请手动登录。',
};
let saved,
    busy = false;
const managed = () => saved?.labPublished === true;
function status(message = '', error = false) {
    get('status').textContent = message;
    get('status').dataset.error = String(error);
    if (error) get('status').scrollIntoView({ block: 'nearest' });
}
const selected = () => root.querySelector('input[name=policy]:checked')?.value || 'manual';
const mode = () => {
    get('mode').textContent = policies[selected()];
};
const count = () => {
    get('total').textContent =
        get('rows')
            .value.split(/\r?\n/)
            .filter((v, i) => v.trim() && (i !== 0 || !/^(?:uid|账号编号)\s*[,\t]/i.test(v.trim()))).length + ' 个机位';
};
function filterMembers() {
    const query = get('search').value.toLowerCase().trim();
    const members = get('members').children;
    let visible = 0;
    for (const item of members) {
        item.hidden = !item.dataset.account.includes(query);
        if (!item.hidden) visible++;
    }
    get('empty').hidden = !members.length || visible > 0;
    get('count').textContent = (query ? visible + ' / ' : '') + members.length + ' 个账号';
}
function countJobs() {
    get('selected').textContent = '已选 ' + get('jobs').querySelectorAll('input:checked').length + ' 项';
}
const grantDraft = () => JSON.stringify([get('uid').value, ...Array.from(get('jobs').querySelectorAll('input:checked'), check => check.value)]);
let savedGrant;
function edit(row) {
    get('uid').value = row?.uid || '';
    get('uid').readOnly = !!row;
    get('heading').textContent = row ? '编辑 ' + row.name + ' 的岗位' : '分配岗位';
    get('revoke').hidden = !row;
    for (const check of get('jobs').querySelectorAll('input')) check.checked = !!row?.jobs.includes(check.value);
    savedGrant = grantDraft();
    countJobs();
    for (const item of get('members').children) item.setAttribute('aria-pressed', String(item.dataset.uid === String(row?.uid)));
}
const modes = { manual: '手动登录', ip: '仅 IP', mixed: '混合登录' };
const fields = ['uid', 'room', 'zone', 'seat', 'ip', 'host', 'login'];
const publishedFields = ['room', 'zone', 'seat'];
const toCsv = (seats) =>
    seats
        .map((s) =>
            fields
                .slice(0, s.login ? 7 : 6)
                .map((f) => s[f])
                .join(','),
        )
        .join('\n');
const revoke = '旧电脑将失去本场访问与 Submit、Agent 授权，需重新确认机位。';
const seatDirty = () => fields.some((field) => get('one-' + field).value !== String(original?.[field] ?? ''));
function seatReady() {
    if (!seatDirty()) return true;
    status('单台机位还有未保存的改动，请先保存或取消编辑。', true);
    return false;
}
let original,
    page = 0;
function fillSeat(row) {
    original = row;
    for (const field of fields) get('one-' + field).value = row?.[field] || '';
    get('assignment').textContent = row ? '编辑机位 · UID ' + row.uid : '手动分配机位';
    get('save-seat').textContent = row ? '保存修改' : '分配机位';
    get('cancel').textContent = row ? '取消编辑' : '清空';
    get('one-ip').required = !ccOnly() && (row?.login || saved.policy) === 'ip';
    if (row) {
        get('assignment').scrollIntoView({ block: 'start' });
        get('one-uid').focus({ preventScroll: true });
    }
}
function showSeats() {
    if (!saved) return;
    const q = get('find').value.trim().toLowerCase();
    const searchFields = managed() ? publishedFields : fields;
    const seats = saved.seats.filter(
        (s) =>
            !q ||
            searchFields.some((f) =>
                String(s[f] || '')
                    .toLowerCase()
                    .includes(q),
            ),
    );
    const pages = Math.ceil(seats.length / 20);
    page = Math.max(0, Math.min(page, pages - 1));
    get('prev').hidden = page === 0;
    get('next').hidden = page + 1 >= pages;
    get('pages').hidden = pages <= 1;
    get('page').textContent = page + 1 + ' / ' + pages;
    get('matches').textContent = (q ? seats.length + ' / ' : '共 ') + saved.seats.length + (managed() ? ' 个座位' : ' 台');
    const list = get('list');
    list.replaceChildren();
    if (!seats.length) list.textContent = q ? '没有匹配的机位'
        : managed() ? '已发布座位表中暂无已分配机位。' : '暂无机位，可手动分配或从下方批量导入。';
    for (const row of seats.slice(20 * page, 20 * page + 20)) {
        const line = document.createElement('div');
        line.className = 'hv-row';
        const name = document.createElement('span');
        const detail = document.createElement('small');
        detail.className = 'supplementary';
        if (managed()) {
            name.textContent = row.seat;
            detail.textContent = [row.room, row.zone].filter(Boolean).join(' · ');
            name.append(detail);
            line.append(name);
            list.append(line);
            continue;
        }
        name.textContent = ['UID ' + row.uid, row.room, row.zone, row.seat].filter(Boolean).join(' · ');
        detail.textContent = [
            row.ip || '未填 IP',
            row.host,
            (row.login ? '单独设置 · ' : scope() + ' · ') + modes[row.login || saved.policy],
        ]
            .filter(Boolean)
            .join('　');
        name.append(detail);
        line.append(name);
        for (const label of ['编辑', '移除']) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'hv-link' + (label === '移除' ? ' hv-danger' : '');
            b.textContent = label;
            b.onclick = () => {
                if (managed() || busy || !seatReady()) return;
                if (label === '编辑') return fillSeat(row);
                if (selected() !== saved.policy) return status('请先保存' + scope() + '登录方式或恢复原选项。', true);
                if (ready() && confirm('移除 ' + row.room + ' ' + row.seat + '（UID ' + row.uid + '）？' + revoke))
                    request({ action: 'unassign', originalUid: row.uid });
            };
            line.append(b);
        }
        list.append(line);
    }
}
function ready() {
    if (!saved || managed() || busy) return false;
    if (get('rows').value !== toCsv(saved.seats)) {
        status('批量表格还有未保存的改动，请先保存或还原。', true);
        return false;
    }
    return true;
}
function showSeatAccess() {
    const published = managed();
    get('managed').hidden = !published || remote();
    get('remote').hidden = !remote();
    get('assigned').hidden = remote();
    for (const id of ['assign', 'import']) get(id).hidden = published || remote();
    get('seat-controls').hidden = published || remote() || ccOnly();
    get('assign').classList.toggle('hv-wide', ccOnly());
    get('one-login').closest('label').hidden = ccOnly();
    if (published) {
        get('rows').value = '';
        get('codeuid').value = '';
    }
    get('seat-list-heading').textContent = published ? '已发布机位' : '已分配机位';
    get('find').placeholder = published ? '按机房、座区或完整座位号查找' : '按 UID、机房、座位、IP 或计算机名查找';
}
function show(data, section) {
    const seatModeChanged = managed() !== (data.labPublished === true);
    const switched = saved && saved.siteId !== data.siteId;
    saved = data;
    if (data.siteId) {
        get('switch').hidden = false;
        site.replaceChildren(...data.sites.map(row => new Option(row.name, row.id)));
        site.value = data.siteId;
        site.title = data.siteName;
        get('one-zone').placeholder = '留空沿用已分配的分区';
        for (const label of root.querySelectorAll('[data-hv-scope]')) label.textContent = scope();
        root.querySelector('[data-panel=staff]').textContent = '全场工作人员权限';
        get('back').textContent = data.siteOnly ? '考点与分区' : '返回比赛工作台';
        get('back').href = root.dataset.base + (data.siteOnly ? '/sites' : '/control');
        const onsite = data.sections || [];
        const cc = onsite.filter(row => row.policy === 'cc');
        const sectionModes = { web: '网页', agent: '网页 + Agent', cc: '现场 CC' };
        const sections = onsite.slice(0, 4).map(row => row.code + ' · ' + row.name + '（' + sectionModes[row.policy] + '）').join('　');
        get('site-note').textContent = remote() ? ''
            : sections + (onsite.length > 4 ? ' 等 ' + onsite.length + ' 个分区' : '') + (cc.length ? '。现场 CC 机位自动设为手动登录，无需填写 IP。' : '');
        if (switched) {
            get('find').value = '';
            get('codeuid').value = '';
            get('search').value = '';
            page = 0;
            if (window === window.top) {
                const location = new URL(window.location.href);
                location.searchParams.set('siteId', data.siteId);
                history.replaceState(history.state, '', location);
            }
        }
    }
    showSeatAccess();
    root.querySelector('[data-panel=staff]').hidden = data.canGrant === false;
    if (data.canGrant === false) {
        get('members').replaceChildren();
        get('jobs').replaceChildren();
        edit(null);
        selectTab(root.querySelector('[data-panel=seats]'));
    } else if (!section || section === 'grant') {
        get('search').hidden = !data.staff.length;
        if (!data.staff.length) get('search').value = '';
        get('members').replaceChildren(
            ...data.staff.map((row) => {
                const item = document.createElement('button');
                item.type = 'button';
                item.dataset.uid = row.uid;
                item.dataset.account = (row.name + ' ' + row.uid).toLowerCase();
                const sub = document.createElement('small');
                sub.textContent = row.jobs.map((job) => data.jobs[job]).join(' · ');
                item.append(row.name + '  ·  UID ' + row.uid, sub);
                item.onclick = () => {
                    edit(row);
                    get('uid').focus();
                };
                return item;
            }),
        );
        if (!data.staff.length) get('members').textContent = '暂无功能账号。填写 UID 并选择岗位后保存。';
        filterMembers();
        get('jobs').replaceChildren(
            ...Object.entries(data.jobs).map(([key, name]) => {
                const label = document.createElement('label');
                const input = document.createElement('input');
                input.type = 'checkbox';
                input.value = key;
                label.append(input, name);
                return label;
            }),
        );
        edit(null);
    }
    if (section !== 'grant' || seatModeChanged) {
        root.querySelector('input[value="' + data.policy + '"]').checked = true;
        if (!managed()) get('rows').value = toCsv(data.seats);
        get('current').textContent = ccOnly() ? '现场 CC · 手动登录' : scope() + '默认 · ' + modes[data.policy];
        showCode('');
        fillSeat();
        showSeats();
        mode();
        count();
    }
}
async function request(body) {
    if (busy || (body && !saved)) return;
    if (body && managed() && body.action !== 'grant') return;
    busy = true;
    get('retry').hidden = true;
    root.setAttribute('aria-busy', 'true');
    root.toggleAttribute('data-saving', !!body);
    const locked = root.querySelectorAll('button:enabled, input:enabled, select:enabled, textarea:enabled');
    locked.forEach((el) => { el.disabled = true; });
    const siteId = body ? saved.siteId : site.value || new URLSearchParams(location.search).get('siteId') || undefined;
    const separateStaff = body?.action === 'grant' && saved.staffRevision !== undefined;
    const fetchJSON = async (opts) => {
        const endpoint = opts.method && separateStaff ? root.dataset.base + '/workstations/staff'
            : !opts.method && siteId ? url + '?siteId=' + encodeURIComponent(siteId) : url;
        const res = await fetch(endpoint, { headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, ...opts });
        const data = await res.json();
        if (!res.ok || data.error) throw new Error(data.error?.message || data.error || '请求失败，请刷新检查本场权限');
        return data;
    };
    try {
        if (body) {
            status('正在保存…');
            const target = separateStaff ? { revision: saved.staffRevision } : { siteId, revision: saved.revision };
            const res = await fetchJSON({ method: 'POST', body: JSON.stringify({ ...body, ...target }) });
            if (res.code) {
                showCode(res.code);
                status('机位码已生成，仅可使用一次。');
                return;
            }
        }
        const latest = await fetchJSON({});
        const legacyMain = !saved?.siteId && siteId === 'main' && latest.siteId === undefined;
        if (!legacyMain && (siteId || saved) && latest.siteId !== siteId) throw new Error('考点配置已变化，请刷新页面后核对。');
        if (body && (latest.revision !== saved.revision + (separateStaff ? 0 : 1)
            || saved.staffRevision !== undefined && latest.staffRevision !== saved.staffRevision + (separateStaff ? 1 : 0))) {
            if (latest.labPublished === true && !managed()) {
                saved = { ...saved, seats: latest.seats, labPublished: true };
                showSeatAccess();
                showCode('');
                showSeats();
            }
            get('retry').hidden = false;
            status('本次操作已保存，其他工作站也修改了设置。请保留未保存的内容，再重新读取。', true);
            return;
        }
        show(latest, body?.action);
        status(body ? (body.action !== 'grant' && latest.siteName ? '已保存到' + latest.siteName + '。' : '已保存。变更仅应用到本场比赛。') : '');
    } catch (e) {
        if (saved?.siteId) site.value = saved.siteId;
        get('retry').hidden = false;
        status(e.message, true);
    } finally {
        busy = false;
        root.setAttribute('aria-busy', 'false');
        root.removeAttribute('data-saving');
        locked.forEach((el) => { el.disabled = false; });
    }
}
function selectTab(tab) {
    for (const item of root.querySelectorAll('[data-panel]')) {
        item.setAttribute('aria-pressed', String(item === tab));
        get(item.dataset.panel).hidden = item !== tab;
    }
    if (saved) status();
}
for (const tab of root.querySelectorAll('[data-panel]')) tab.onclick = () => selectTab(tab);
if (location.hash === '#seats') selectTab(root.querySelector('[data-panel=seats]'));
const dirty = () => saved && ((!managed() && (seatDirty() || selected() !== saved.policy || get('rows').value !== toCsv(saved.seats)))
    || (saved.canGrant !== false && grantDraft() !== savedGrant));
document.addEventListener('hcb:check-clean', event => { if (dirty()) event.preventDefault(); });
site.onchange = () => {
    if (busy || (dirty() && !confirm('切换考点将放弃本页未保存的改动，继续吗？'))) {
        if (saved) site.value = saved.siteId;
        return;
    }
    status('正在读取考点机位…');
    void request();
};
get('retry').onclick = () => {
    if (!saved || confirm('重新读取将放弃当前页面未保存的改动，继续吗？')) void request();
};
get('search').oninput = filterMembers;
get('jobs').onchange = countJobs;
get('edit').onreset = () => edit(null);
get('clear').onclick = () => {
    get('jobs')
        .querySelectorAll('input')
        .forEach((el) => {
            el.checked = false;
        });
    countJobs();
};
get('edit').onsubmit = (e) => {
    e.preventDefault();
    const jobs = Array.from(get('jobs').querySelectorAll('input:checked'), (el) => el.value);
    if (!jobs.length) return status('请至少选择一项功能，或点击撤销权限。', true);
    request({ action: 'grant', jobs, uid: Number(get('uid').value) });
};
get('revoke').onclick = () => {
    if (confirm('撤销 UID ' + get('uid').value + ' 在本场所有工作站的权限？'))
        request({ action: 'grant', jobs: [], uid: Number(get('uid').value) });
};
get('cancel').onclick = () => { if (saved && !managed()) fillSeat(); };
get('prev').onclick = () => {
    page--;
    showSeats();
};
get('next').onclick = () => {
    page++;
    showSeats();
};
get('find').oninput = () => {
    page = 0;
    showSeats();
};
get('one-login').onchange = () => {
    get('one-ip').required = (get('one-login').value || saved?.policy) === 'ip';
};
get('one-seat').onchange = () => {
    const code = get('one-seat').value.trim().toUpperCase().split('-')[0];
    const section = saved?.sections?.find(row => row.code === code);
    if (!section) return;
    if (!get('one-room').value.trim()) get('one-room').value = section.name;
    if (!get('one-zone').value.trim()) get('one-zone').value = section.code;
    if (section.policy === 'cc' && !get('one-login').value) {
        get('one-login').value = 'manual';
        get('one-ip').required = false;
    }
};
get('policy').onclick = () => {
    if (!ready() || !seatReady()) return;
    if (saved.policy === selected()) return status('当前已使用此登录方式。');
    if (confirm(scope() + '默认改为' + modes[selected()] + '？单独指定的机位保留原设置。其余机位的' + revoke))
        request({ action: 'policy', policy: selected() });
};
get('assign').onsubmit = (e) => {
    e.preventDefault();
    if (!ready()) return;
    if (selected() !== saved.policy) return status('请先保存' + scope() + '登录方式或恢复原选项。', true);
    const row = Object.fromEntries(fields.map((f) => [f, get('one-' + f).value.trim()]));
    row.uid = Number(row.uid);
    const changed =
        original &&
        (row.uid !== original.uid || row.ip !== original.ip || (row.login || saved.policy) !== (original.login || saved.policy));
    if (
        changed &&
        !confirm('确认将 UID ' + original.uid + ' 的机位改派给 UID ' + row.uid + '（' + (row.ip || '无 IP') + '）？' + revoke)
    )
        return;
    request({ ...row, originalUid: original?.uid, action: 'assign' });
};
get('restore').onclick = () => {
    if (saved && !managed()) {
        get('rows').value = toCsv(saved.seats);
        count();
    }
};
get('import').onsubmit = (e) => {
    e.preventDefault();
    if (!saved || managed() || busy || !seatReady()) return;
    if (
        (saved.seats.length || selected() !== saved.policy) &&
        !confirm('将替换' + (saved.siteName || '本场') + '已保存的 ' + saved.seats.length + ' 个机位，' + scope() + '默认使用' + modes[selected()] + '。账号、IP 或登录方式变化时，' + revoke)
    )
        return;
    request({ action: 'venue', policy: selected(), seats: get('rows').value });
};
get('rows').oninput = count;
get('policies').onchange = mode;
get('codeuid').oninput = () => {
    showCode('');
};
get('issue').onclick = () => {
    if (managed()) return;
    const input = get('codeuid');
    const uid = Number(input.value);
    if (!/^[1-9]\d*$/.test(input.value.trim()) || !saved?.seats.some(seat => seat.uid === uid)) {
        status('请输入' + scope() + '已导入的选手账号 UID。', true);
        input.focus();
        return;
    }
    showCode('');
    void request({ action: 'code', uid });
};
get('file').onchange = async () => {
    const file = get('file').files[0];
    if (!file || managed()) return;
    if (file.size > 2000000) return status('请使用小于 2 MB 的机位表', true);
    try {
        const before = saved;
        const text = await file.text();
        if (before !== saved || managed() || busy) return;
        get('rows').value = text;
        count();
        status('已读取机位表，核对后请保存。');
    } catch {
        status('无法读取机位表，请重新选择文件。', true);
    } finally {
        get('file').value = '';
    }
};
void request();
