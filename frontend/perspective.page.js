import { addPage, AutoloadPage } from '@hydrooj/ui-default';

// 选手视角 (lib/perspective.ts sets UiContext.xcpcioPerspective while a manager views a contest as a team).
addPage(new AutoloadPage('xcpcioPerspective', () => {
    const info = window.UiContext?.xcpcioPerspective;
    if (!info || document.getElementById('xcpcio-perspective')) return;
    const bar = document.createElement('div');
    bar.id = 'xcpcio-perspective';
    bar.setAttribute('role', 'status');
    bar.className = 'notification';
    bar.style.cssText = 'display:flex;align-items:center;gap:.75rem';
    const label = document.createElement('span');
    label.textContent = `选手视角 · ${info.name}`;
    const back = document.createElement('button');
    back.type = 'button';
    back.textContent = '返回管理视角';
    back.className = 'button';
    back.style.margin = '0';
    back.onclick = async () => {
        back.disabled = true;
        try { await fetch(info.exit, { method: 'POST', headers: { Accept: 'application/json' } }); } finally { location.href = info.back; }
    };
    bar.append(label, back);
    document.body.append(bar);
}));
