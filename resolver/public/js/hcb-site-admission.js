// Only the current form keeps the candidate and its version. Every write goes
// through the same revision and permission checks as other roster operations.
export function renderAdmission(host, data, { el, box, sub, button, label, options, localMinute, inspect, submit }) {
    const holds = data.reservations || [];
    const open = host.querySelector('details')?.open;
    host.replaceChildren();
    if (!data.scope.contest || !data.enabled || (!data.admissionUntil && !holds.length)) return;
    const panel = el('details', { open: !!open }, el('summary', {}, '队伍补录与考点预留' +
        (holds.length ? ' · 已预留 ' + holds.length + ' 队' : '')));
    host.append(panel);
    const result = el('div', { 'role': 'status' });
    const uid = el('input', { type: 'text', name: 'admissionUid', placeholder: '例如 -102', maxLength: 17,
        oninput: () => result.replaceChildren() });
    const invited = el('datalist', { id: 'hs-invited-teams' });
    for (const id of data.invitedTeams || []) invited.append(new Option(String(id), String(id)));
    uid.setAttribute('list', invited.id);
    const error = text => result.replaceChildren(el('p', { className: 'hs-danger' }, text));
    const canAdd = data.allowTeam && data.admissionUntil > Date.now();
    if (canAdd) {
        panel.append(sub('请填写已有的 Hydro 队伍 ID，也可从邀请名单选择。直接补录会替队伍报名。仅预留名额时，队伍还需在到期前自行报名。'),
            box('hs-batch', label('Hydro 队伍 ID', uid), button('核对队伍', lookup)), invited, result);
    }
    const enrolled = new Set(holds.length ? data.roster.map(row => row.uid) : []);
    for (const hold of holds) {
        const site = data.sites.find(site => site.id === hold.siteId);
        const description = hold.name + '（' + hold.uid + '） · ' + (site?.name || hold.siteId);
        const registered = enrolled.has(hold.uid);
        panel.append(box('hs-row hs-between hs-hold',
            el('div', {}, description, sub('预留至 ' + new Date(hold.expires).toLocaleString() +
                (registered ? ' · Hydro 已报名，请在名单中分配到预留考点。' : ''))),
            box('hs-row', canAdd && !registered && button('办理补录', () => { uid.value = String(hold.uid); lookup(); }),
                button('取消预留', () => {
                    if (confirm('确认取消 ' + description + ' 的考点预留？将释放一个名额，原邀请名单保持不变。'))
                        submit({ action: 'cancel-reservation', id: hold.id, confirm: true }, '已取消考点预留。');
                }, 'hs-danger'))));
    }

    async function lookup() {
        const text = uid.value.trim();
        if (!/^-[1-9]\d*$/.test(text) || !Number.isSafeInteger(Number(text))) return error('请填写 Hydro 队伍的负数 ID。');
        result.replaceChildren(sub('正在核对队伍、参赛资格和名额…'));
        try {
            const response = await inspect({ action: 'preview-admission', uid: Number(text) });
            const team = response?.admission;
            if (!result.isConnected || uid.value.trim() !== text) return;
            if (!response?.scope?.contest || response.revision !== data.revision || !team?.sites?.length ||
                team.uid !== Number(text) || !team.version) return error('未能核对这支队伍，请刷新名单后重试。');
            showChoices(team);
        } catch (e) {
            error(e.message + (e.status === 409 ? '，请先刷新名单。' : ''));
        }
    }

    function showChoices(team) {
        const hold = holds.find(item => item.uid === team.uid);
        const title = team.name + '（' + team.uid + '） · ' + team.memberCount + ' 人';
        const targets = options([['', '请选择考点'], ...team.sites.map(site => [site.id,
            site.name + (hold ? ' · 已预留' : ' · 余 ' + site.remaining + ' 个名额')])],
        team.sites.length === 1 ? team.sites[0].id : '', refresh);
        targets.name = 'admissionSite';
        const mode = options([['admit-team', '直接补录'], ...(!hold ? [['reserve-team', '仅预留名额']] : [])], 'admit-team', refresh);
        mode.name = 'admissionAction';
        const reason = el('input', { type: 'text', name: 'admissionReason', maxLength: 160, placeholder: '填写原因，记入操作记录' });
        const expires = el('input', { type: 'datetime-local', name: 'reservationExpires', max: localMinute(data.admissionUntil) });
        const expiry = label('预留到期时间（本地）', expires);
        const send = button('确认补录', apply, 'hs-primary');
        const note = sub('');
        const feedback = el('p', { className: 'hs-danger', role: 'alert' });
        const target = () => team.sites.find(site => site.id === targets.value);
        function refresh() {
            feedback.textContent = '';
            expiry.hidden = mode.value !== 'reserve-team';
            send.textContent = expiry.hidden ? '确认补录' : '确认预留';
            send.disabled = !target();
            note.textContent = !expiry.hidden ? '预留期间该队可在截止后报名，需使用指定考点。到期未报名会自动释放名额。'
                : target()?.section ? '报名后分入 ' + target().section + ' 区。' : '多分区考点补录后，还需在本页安排分区。';
        }
        function apply() {
            const site = target();
            if (!site || uid.value.trim() !== String(team.uid)) return;
            const reserve = mode.value === 'reserve-team';
            if (!reason.value.replace(/[\s\u200b-\u200f\u202a-\u202e\u2060-\u206f]/g, '')) {
                feedback.textContent = '请填写办理原因。';
                reason.focus();
                return;
            }
            const until = new Date(expires.value).getTime();
            if (reserve && (!Number.isSafeInteger(until) || until <= Date.now() || until > data.admissionUntil)) {
                feedback.textContent = '请选择晚于当前时间且不晚于比赛结束的到期时间。';
                expires.focus();
                return;
            }
            const message = reserve ? '在' + site.name + '为本队预留一个名额至 ' + new Date(until).toLocaleString() + '，仍需队伍自行报名。'
                : '将替本队在 Hydro 正式报名并分配至' + site.name + '。' + note.textContent;
            if (!confirm(title + '\n' + message + '\n原因 · ' + reason.value.trim())) return;
            submit({ action: mode.value, uid: team.uid, siteId: site.id, version: team.version, confirm: true,
                reason: reason.value.trim(), ...(reserve ? { expires: until } : {}) },
            reserve ? '已为' + team.name + '预留' + site.name + '名额。请通知队伍在到期前报名。'
                : '已将' + team.name + '补录至' + site.name + '。' + note.textContent);
        }
        refresh();
        result.replaceChildren(box('hs-preview', el('strong', {}, title),
            box('hs-fields', label('目标考点', targets), label('办理方式', mode)),
            box('hs-fields', label('办理原因', reason), expiry), note, feedback, send));
        targets.focus();
    }
}
