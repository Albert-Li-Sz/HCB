import { coverageChanges, coverageSummary, streamStatus, teamLocation } from './capture-coverage.js';

export function coveragePanel(el, details) {
    let current, timer;
    const summary = el('p', { role: 'status' });
    const change = el('p', { role: 'status', hidden: true });
    const missing = el('input', { type: 'checkbox', checked: true, onchange: render });
    const list = el('tbody');
    const toggle = el('summary', { text: '查看监考队伍' });
    const panel = el('details', { ontoggle: render }, toggle,
        el('label', { class: 'checkbox' }, missing, ' 只看画面缺失'),
        el('div', { class: 'section__table-container' }, el('table', { class: 'data-table', 'aria-label': '逐队画面状态' }, list)));
    const root = el('div', { hidden: true, style: 'overflow-wrap:anywhere' }, summary, change, panel);
    function render() {
        if (!panel.open || !current) { list.replaceChildren(); return; }
        const teams = missing.checked ? current.missing : current.teams;
        list.replaceChildren(...teams.map(team => el('tr', {},
            el('th', { scope: 'row', text: teamLocation(team) }),
            el('td', { class: team.missing.length ? 'record-status--text fail' : '', text: streamStatus(team) }),
            details && el('td', {}, el('button', { type: 'button', class: 'button', text: '查看机位', onclick: () => details(team.uid) })))));
        if (!teams.length) list.append(el('tr', {}, el('td', { text: '暂无画面缺失' })));
    }
    function clearChange() {
        clearTimeout(timer);
        change.hidden = true;
        change.textContent = '';
    }
    function update(data) {
        const event = coverageChanges(current, data);
        current = data;
        root.hidden = !data?.teams?.length;
        if (root.hidden) {
            current = undefined;
            clearChange();
            summary.textContent = '';
            panel.open = false;
            missing.checked = true;
            render();
            return;
        }
        const text = coverageSummary(data);
        if (summary.textContent !== text) summary.textContent = text;
        summary.className = data.missing.length ? 'record-status--text fail' : '';
        if (event.text) {
            clearChange();
            change.textContent = event.text;
            change.className = 'record-status--text ' + (event.warn ? 'fail' : 'pass');
            change.hidden = false;
            timer = setTimeout(clearChange, 20000);
        }
        render();
        return event.warn;
    }
    return { root, update };
}
