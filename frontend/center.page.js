import { addPage, NamedPage } from '@hydrooj/ui-default';

// Use Hydro's contest sidebar. Keep the existing create form and team links
// where the host placed them, including after a partial page navigation.
addPage(new NamedPage('contest_main', () => {
    const url = window.UiContext?.hcbCenterListUrl;
    if (!url || document.getElementById('hcb-center-entry')) return;
    const target = document.querySelector('.section.side .section__body :is(a[href$="/contest/create"], a[href$="/contest/team"])')
        ?.closest('.section__body');
    if (!target) return;
    const row = document.createElement('p');
    const link = document.createElement('a');
    link.id = 'hcb-center-entry';
    link.className = 'expanded button';
    link.href = url;
    link.setAttribute('data-no-instant', '');
    link.textContent = '办赛中心';
    row.append(link);
    target.prepend(row);
}));
