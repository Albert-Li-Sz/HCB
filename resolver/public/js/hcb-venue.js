const get = (id) => document.getElementById('hv-' + id);
const root = document.getElementById('hcb-venue');
const url = root.dataset.base + '/workstations/data';
const policies = {
    manual: '仅使用选手登录的账号。',
    ip: '每台电脑需要唯一的 IP，无法匹配时提示联系管理员。',
    mixed: '匹配唯一 IP 时自动登录。手动选择的账号优先，共用出口 IP 时请手动登录。',
};
let saved,
    busy = false;
function status(message = '', error = false) {
    get('status').textContent = message;
    get('status').dataset.error = String(error);
}
const selected = () => root.querySelector('input[name=policy]:checked')?.value || 'manual';
const mode = () => {
    get('mode').textContent = policies[selected()];
};
const count = () => {
    get('total').textContent =
        get('rows').value.split(/\r?\n/)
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
function edit(row) {
    get('uid').value = row?.uid || '';
    get('uid').readOnly = !!row;
    get('heading').textContent = row ? '编辑 ' + row.name + ' 的岗位' : '分配岗位';
    get('revoke').hidden = !row;
    for (const check of get('jobs').querySelectorAll('input')) check.checked = !!row?.jobs.includes(check.value);
    countJobs();
    for (const item of get('members').children) item.setAttribute('aria-pressed', String(item.dataset.uid === String(row?.uid)));
}
function show(data, section) {
    saved = data;
    if (section !== 'venue') {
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
    if (section !== 'grant') {
        root.querySelector('input[value="' + data.policy + '"]').checked = true;
        get('rows').value = data.seats.map((s) => [s.uid, s.room, s.zone, s.seat, s.ip, s.host].join(',')).join('\n');
        mode();
        count();
    }
}
async function request(body) {
    if (busy || (body && !saved)) return;
    busy = true;
    get('retry').hidden = true;
    root.setAttribute('aria-busy', 'true');
    root.querySelectorAll('button').forEach((b) => {
        b.disabled = true;
    });
    const fetchJSON = async (opts) => {
        const res = await fetch(url, { headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, ...opts });
        const data = await res.json();
        if (!res.ok || data.error) throw new Error(data.error?.message || data.error || '请求失败，请刷新检查本场权限');
        return data;
    };
    try {
        if (body) {
            status('正在保存…');
            const res = await fetchJSON({ method: 'POST', body: JSON.stringify({ ...body, revision: saved.revision }) });
            if (res.code) {
                get('code').textContent = res.code;
                status('机位码已生成，仅可使用一次。');
                return;
            }
        }
        show(await fetchJSON({}), body?.action);
        status(body ? '已保存。变更仅应用到本场比赛。' : '');
    } catch (e) {
        get('retry').hidden = !!saved;
        status(e.message, true);
    } finally {
        busy = false;
        root.setAttribute('aria-busy', 'false');
        root.querySelectorAll('button').forEach((b) => {
            b.disabled = false;
        });
    }
}
for (const tab of root.querySelectorAll('[data-panel]'))
    tab.onclick = () => {
        for (const item of root.querySelectorAll('[data-panel]')) {
            item.setAttribute('aria-pressed', String(item === tab));
            get(item.dataset.panel).hidden = item !== tab;
        }
        if (saved) status();
    };
get('retry').onclick = () => request();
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
get('import').onsubmit = (e) => {
    e.preventDefault();
    if (saved?.seats.length && !confirm('将替换本场已保存的 ' + saved.seats.length + ' 个机位。确认继续？')) return;
    request({ action: 'venue', policy: selected(), seats: get('rows').value });
};
get('rows').oninput = count;
get('policies').onchange = mode;
get('codeuid').oninput = () => {
    get('code').textContent = '';
};
get('issue').onclick = () => request({ action: 'code', uid: Number(get('codeuid').value) });
get('file').onchange = async () => {
    const file = get('file').files[0];
    if (!file) return;
    if (file.size > 2000000) return status('请使用小于 2 MB 的机位表', true);
    try {
        get('rows').value = await file.text();
        count();
        status('已读取机位表，核对后请保存。');
    } catch {
        status('无法读取机位表，请重新选择文件。', true);
    } finally {
        get('file').value = '';
    }
};
void request();
