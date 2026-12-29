import { addPage, NamedPage } from '@hydrooj/ui-default';

// Run before Hydro moves the native attendance form into its ActionDialog.
// Keep Hydro's own team chooser, invitation code, submission and error handling.
addPage(new NamedPage(['contest_detail', 'contest_print', 'discussion_node'], undefined, () => {
    const view = window.UiContext?.hcbSiteRegistration;
    if (!view || document.getElementById('hcb-registration-site')) return;
    const field = document.createElement('div');
    field.id = 'hcb-registration-site';
    field.setAttribute('aria-live', 'polite');
    field.style.cssText = 'margin:.75rem 0;overflow-wrap:anywhere;line-height:1.5';
    if (view.current) {
        const { name, section, mode, pending } = view.current;
        const label = mode === 'cc' ? 'CC 参赛' : mode === 'web' ? '网页参赛' : '';
        const waiting = pending ? '报名已记录，正在确认考点，请稍后刷新。'
            : name ? '等待分区，如需帮助请联系比赛管理员' : '已报名，尚未确认考点。请勿重复报名，请联系比赛管理员核对考点。';
        field.textContent = [name, section, label || waiting].filter(Boolean).join(' · ');
        const summary = document.querySelector('.main .problem__tag-item.icon-user--multiple')?.parentElement;
        (summary || document.querySelector('.main .section__body'))?.append(field);
        return;
    }

    const form = document.querySelector('form[data-contest-attend-form]');
    const hasSites = Array.isArray(view.sites);
    const profile = view.profile;
    if (!form || (!hasSites && !profile)) return;
    const url = new URL(form.action, location.href);
    if (url.origin !== location.origin) return;
    const body = document.querySelector('.dialog__body--contest-attend > div');
    const dialog = body && form.hasAttribute('data-contest-needs-dialog');
    if (dialog) {
        const row = document.createElement('div');
        row.className = 'row';
        field.className = 'columns';
        row.append(field);
        const code = body.querySelector('[name=contest_attend_code]')?.closest('.row');
        if (code) code.before(row);
        else body.append(row);
    } else {
        // A personal contest without an invitation code needs no extra dialog.
        field.style.paddingInline = '1rem';
        form.prepend(field);
    }
    const team = body?.querySelector('[name=contest_attend_vuid]');
    const mode = body?.querySelector('[name=contest_attend_mode]');
    // The native handler builds its own JSON payload and reads form.action
    // after confirmation. Keep the selection local to this specific form.
    function setSite(id, blocked = false) {
        if (hasSites) {
            if (id) url.searchParams.set('hcbSite', id);
            else url.searchParams.delete('hcbSite');
            form.action = url.pathname + url.search;
        }
        const disabled = blocked || (hasSites && !id);
        const submit = dialog
            ? body.closest('.dialog')?.querySelector('[data-action=ok]')
            : form.querySelector('[data-contest-attend]');
        if (submit) {
            submit.disabled = disabled;
            submit.classList.toggle('disabled', disabled);
        }
    }
    function show(asTeam) {
        const message = asTeam ? profile?.teamMessages?.[team?.value] : profile?.message;
        field.replaceChildren();
        field.hidden = !hasSites && !message;
        if (message) {
            field.textContent = message;
            const link = document.createElement('a');
            link.className = 'typo-a';
            link.style.whiteSpace = 'nowrap';
            link.textContent = profile.message ? '去完善资料' : '查看我的资料';
            link.href = profile.url;
            if (link.origin === location.origin && link.protocol === location.protocol) field.append(' ', link);
            setSite('', true);
            return;
        }
        if (!hasSites) {
            setSite('');
            return;
        }
        const deadline = view.registrationDeadline
            ? (asTeam && view.invited?.includes(Number(team?.value)) ? '已受邀 · 不受报名截止限制'
                : '报名截止 ' + new Date(view.registrationDeadline).toLocaleString()) : '';
        const sites = asTeam ? view.teams?.[team?.value] || [] : view.sites;
        if (sites.length < 2) {
            field.textContent = sites.length
                ? '报名考点 · ' + sites[0].name
                : (asTeam ? view.teamMessages?.[team?.value] : view.message) || '暂无可报名的考点，请联系比赛管理员核对资格或名额。';
            if (asTeam && sites[0]?.reservedUntil) {
                field.append(document.createElement('br'), '已为本队预留名额至 ' + new Date(sites[0].reservedUntil).toLocaleString());
            } else if (sites.length && deadline) field.append(document.createElement('br'), deadline);
            setSite(sites[0]?.id);
            return;
        }
        if (deadline) field.append(deadline);
        const label = document.createElement('label');
        label.textContent = '报名考点';
        const select = document.createElement('select');
        select.className = 'select';
        select.required = true;
        select.add(new Option('请选择考点', ''));
        for (const site of sites) select.add(new Option(site.name + '（余 ' + site.remaining + ' 个名额）', site.id));
        select.addEventListener('change', () => setSite(select.value));
        label.append(select);
        field.append(label);
        setSite('');
    }
    if (dialog) {
        // Hydro resets the mode to personal every time the dialog reopens.
        form.addEventListener('submit', () => {
            // Constrain just this dialog. Hydro's fixed minimum otherwise
            // clips both sides on phones, and a short screen hides the action.
            const content = body.closest('.dialog__content');
            if (content) Object.assign(content.style, {
                minWidth: 'min(31.25rem, 100vw - 1rem)', maxWidth: 'min(56.25rem, 100vw - 1rem)',
                maxHeight: 'calc(100dvh - 1rem)', overflowY: 'auto',
            });
            show(false);
        }, true);
        for (const button of body.querySelectorAll('[data-contest-attend-mode]')) {
            button.addEventListener('click', () => show(button.dataset.contestAttendMode === 'team'));
        }
        team?.addEventListener('change', () => show(mode?.value === 'team'));
    } else show(false);
}));
