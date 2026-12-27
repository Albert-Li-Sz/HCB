import { addPage, NamedPage, AutoloadPage, Notification, request, $ } from '@hydrooj/ui-default';

function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
}

addPage(new AutoloadPage('hcbQualification', () => {
    if (!window.UiContext?.hcbDQ || document.getElementById('hcb-dq')) return;
    const banner = element('div');
    banner.style.cssText = 'border-left:3px solid #e74c3c;padding:10px 14px;margin:10px 0;background:rgba(231,76,60,.07);line-height:1.65;white-space:normal';
    banner.append(element('strong', 'DQ · 已取消比赛资格'), element('br'), '仍可提交，记录保留，成绩不计入排名和奖项。');
    banner.id = 'hcb-dq';
    banner.setAttribute('role', 'status');
    const title = document.querySelector('.main .section__header');
    if (title) title.after(banner);
    else (document.querySelector('.main .row .columns, .main') || document.body).prepend(banner);
}));

addPage(new NamedPage('contest_user', () => {
    const url = window.UiContext?.hcbQualification;
    const points = window.UiContext?.hcbQualificationPoints === true;
    if (!url) return;

    function edit(uid, name, previous, revision) {
        const restore = !!previous;
        const verb = restore ? '恢复资格' : '取消资格';
        const dialog = element('dialog');
        dialog.style.cssText = 'border:none;padding:0;width:min(460px,94vw);max-height:90vh;color:inherit;background:transparent';
        dialog.setAttribute('aria-labelledby', 'hcb-dq-heading');
        // Hydro animates initial sections on page load. A dialog added later must start visible.
        const form = element('div', '', 'section');
        form.setAttribute('role', 'form');
        form.style.cssText = 'margin:0;padding:24px;overflow-wrap:anywhere;opacity:1;transform:none;line-height:1.65;display:flex;flex-direction:column;gap:12px';
        const heading = element('h2', verb, 'section__title');
        heading.id = 'hcb-dq-heading';
        const description = points
            ? (restore ? '恢复后按 Hydro 记录的得分重新排名。' : '选手仍可提交。得分榜和成绩导出显示 DQ，保留提交记录。')
            : (restore ? '恢复后按全部历史提交重新计算名次、奖牌、一血和题目统计。'
                : '本操作对整支队伍生效。选手仍可提交，所有记录保留。内外榜显示 DQ，滚榜和颁奖将排除该队。');
        form.append(heading, element('strong', `${name} · UID ${uid}`), element('p', description));
        const reason = element('textarea', '', 'textbox');
        reason.maxLength = 500;
        reason.rows = 4;
        reason.required = !restore;
        reason.readOnly = restore;
        reason.value = previous?.reason || '';
        reason.oninput = () => { error.textContent = ''; };
        reason.placeholder = '请填写原因，最多 500 字';
        reason.style.cssText = 'width:100%;min-height:94px;height:110px;margin:6px 0 0;resize:vertical';
        const label = element('label', '取消资格原因（仅管理员可见）');
        label.append(reason);
        const error = element('p');
        error.setAttribute('role', 'alert');
        const back = element('button', '返回', 'button');
        back.type = 'button';
        back.onclick = () => dialog.close();
        const submit = element('button', '确认' + verb, restore ? 'primary button' : 'danger button');
        submit.type = 'button';
        if (!restore) submit.style.cssText = 'background:#c0392b;color:white';
        submit.style.margin = back.style.margin = '0';
        const actions = element('div');
        actions.style.cssText = 'display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap';
        actions.append(back, submit);
        error.style.cssText = 'color:#c0392b;margin:0';
        form.append(label);
        if (!points) form.append(element('p', '变更后须重新创建滚榜会话，已连接的事件流需从头同步。'));
        form.append(error, actions);
        submit.onclick = async event => {
            event.preventDefault();
            if (submit.disabled) return;
            if (!restore && !reason.value.trim()) {
                error.textContent = '请填写取消资格原因';
                reason.focus();
                return;
            }
            back.disabled = submit.disabled = true;
            try {
                await request.post(url, { uid, revision, action: restore ? 'restore' : 'disqualify', reason: restore ? '' : reason.value.trim() });
                dialog.close();
                Notification.success('已' + verb);
                await refresh();
            } catch (err) {
                error.textContent = err.message || '操作失败，请刷新选手列表后重试';
                back.disabled = submit.disabled = false;
            }
        };
        dialog.oncancel = event => { if (submit.disabled) event.preventDefault(); };
        dialog.onclose = () => dialog.remove();
        dialog.append(form);
        document.body.append(dialog);
        dialog.showModal();
        (restore ? back : reason).focus();
    }

    let serial = 0;
    async function refresh() {
        const ticket = ++serial;
        try {
            const { revision, decisions } = await request.get(url);
            if (serial !== ticket) return;
            for (const row of document.querySelectorAll('tr[data-uid]')) {
                const uid = row.dataset.uid;
                const target = row.querySelector('.col--actions');
                if (!target || !/^-?\d+$/.test(uid)) continue;
                const previous = decisions[uid];
                const name = row.querySelector('.col--user')?.textContent.trim() || uid;
                const action = element('a', previous ? '恢复资格' : '取消资格');
                action.href = '#';
                action.onclick = event => { event.preventDefault(); edit(uid, name, previous, revision); };
                const slot = element('span');
                slot.dataset.hcbQualification = '';
                slot.append(' | ', action);
                target.querySelector('[data-hcb-qualification]')?.remove();
                target.append(slot);
                const rank = row.querySelector('.col--rank');
                if (rank) {
                    const normal = rank.dataset.normalRank ?? rank.textContent;
                    rank.dataset.normalRank = normal;
                    rank.textContent = previous ? '' : normal;
                }
                if (previous && rank) {
                    const detail = element('details');
                    detail.dataset.hcbDq = '';
                    detail.append(element('summary', 'DQ · 原因'), element('span', previous.reason));
                    detail.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;cursor:pointer';
                    rank.prepend(detail);
                }
            }
        } catch (err) { Notification.error(err.message || '读取参赛资格失败'); }
    }
    $(document).off('vjContentNew.hcbDQ').on('vjContentNew.hcbDQ', refresh);
    return refresh();
}));
