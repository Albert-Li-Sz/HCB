import { $, el, get, listen, notify, runtime } from './hydro-manage-common.js';

const labels = { idle: '就绪', printing: '打印中', error: '故障', paused: '已暂停', offline: '设备离线' };
const refreshButton = $('inventory-refresh');
let inventory = [], pending = null, running = false, requested = false, expiration, previous;

function printerRow(station, printer) {
    const status = station.paused ? 'paused' : printer.enabled ? printer.status : 'disabled';
    const tone = ['error', 'offline'].includes(status) ? 'manage-tag--bad' :
        ['idle', 'printing'].includes(status) ? 'inventory-ready' : 'manage-dim';
    const area = station.seatPrefixes.includes('*') ? '所有座位' : station.seatPrefixes.join('、') || '未划分座区';
    return el('tr', {},
        el('td', {}, el('strong', { text: printer.name })),
        el('td', {}, el('div', { text: station.name }), el('small', { class: 'supplementary', text: area })),
        el('td', { text: printer.kind === 'receipt' ? '气球小票' : '文档' }),
        el('td', { class: tone, text: status === 'disabled' ? '已停用' : labels[status] || '未知状态' }),
        el('td', { class: 'inventory-queue', text: printer.queue + ' 份' }));
}

function render() {
    clearTimeout(expiration);
    const now = Date.now();
    inventory = inventory.filter(s => s.until > now);
    if (inventory.length) expiration = setTimeout(render, Math.min(...inventory.map(s => s.until - now)) + 1);
    const snapshot = JSON.stringify([inventory, pending], (key, value) => key === 'until' ? undefined : value);
    if (snapshot === previous) return;
    previous = snapshot;
    const printers = inventory.flatMap(s => s.printers.map(p => printerRow(s, p)));
    $('manage-overview').replaceChildren(...[
        ['在线工作站', inventory.length], ['已报告设备', printers.length], ['待打印文档', pending ?? '—'],
    ].map(([text, count]) => el('div', {}, el('span', { class: 'supplementary', text }), el('strong', { text: count }))));
    $('inventory-rows').replaceChildren(...printers);
    $('inventory-empty').hidden = !!printers.length;
}

async function refresh() {
    if (document.hidden) return;
    if (running) { requested = true; return; }
    running = true;
    refreshButton.disabled = true;
    const start = Date.now();
    try {
        const { servers, queue } = await get({ view: 'inventory' });
        inventory = servers.map(({ expiresIn, ...s }) => ({ ...s, until: start + expiresIn }));
        pending = queue.pending;
        notify($('inventory-message'), '');
        $('inventory-time').textContent = new Date().toLocaleTimeString() + ' 更新';
        render();
    } catch (error) {
        notify($('inventory-message'), error.message + '，稍后自动重试。', true);
        pending = null;
        render();
    } finally {
        running = false;
        refreshButton.disabled = false;
        if (requested) { requested = false; refresh(); }
    }
}
listen(runtime.socket, refresh);
refreshButton.addEventListener('click', refresh);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); refresh(); } });
setInterval(refresh, 12000);
refresh();
