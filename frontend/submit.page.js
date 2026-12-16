import { addPage, NamedPage } from '@hydrooj/ui-default';

addPage(new NamedPage('contest_detail', () => {
    const url = window.UiContext?.hcbContestCenter;
    const body = document.querySelector('.section__body');
    if (!url || !body || document.getElementById('hcb-cc-entry')) return;
    const entry = document.createElement('p');
    entry.id = 'hcb-cc-entry';
    const link = document.createElement('a');
    link.href = url;
    link.textContent = '查看比赛地址和授权方法';
    entry.append('本场使用 HCB CC 选手端，请在客户端读题和提交。', link);
    body.prepend(entry);
}));

addPage(new NamedPage('contest_problemlist', () => {
    const url = window.UiContext?.xcpcioSubmitClient;
    if (!url || document.getElementById('xcpcio-submit-entry')) return;
    const menu = document.querySelector('.section.side a[href$="/problems"]')?.closest('ul');
    const target = menu || document.querySelector('.section__body');
    if (!target) return;
    const entry = document.createElement(menu ? 'li' : 'p');
    entry.id = 'xcpcio-submit-entry';
    if (menu) entry.className = 'menu__item';
    const link = document.createElement('a');
    if (menu) link.className = 'menu__link';
    link.href = url;
    link.textContent = 'HCB Agent 与 Submit';
    entry.append(link);
    target.append(entry);
}));
