import { detailTable } from './hydro-workspace-table.js';
import { $, el, get, listen, runtime, section } from './hydro-manage-common.js';

let pending = false;
async function refresh() {
    if (pending || document.hidden) return;
    pending = true;
    try {
        const { servers, queue } = await get();
        $('manage-overview').replaceChildren(
            detailTable([
                ['在线工作站', servers.filter(s => s.online && s.enabled).length + ' / ' + servers.length],
                ['待打印文档', (queue.pending || 0) + ' 份'],
            ], '工作站状态'),
            el('p', { class: 'supplementary', text: '请在 HCB Desktop 的「现场服务」中管理打印机、气球小票与待核对任务。' }),
        );
        $('manage-root').replaceChildren(...servers.map(s => section(s.name,
            el('p', { text: (s.online && s.enabled ? '在线' : '离线') + '  ·  ' + (s.seatPrefixes.includes('*') ? '所有座位' : s.seatPrefixes.join('、') || '未划分座区') }),
            ...s.printers.map(p => el('p', { text: [p.name, p.preference.kind === 'receipt' ? '气球小票' : '文档', p.preference.enabled ? p.status : '已停用'].join('  ·  ') })))));
    } catch (error) { $('manage-overview').textContent = error.message; }
    finally { pending = false; }
}
listen(runtime.socket, refresh);
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, 30000);
refresh();
