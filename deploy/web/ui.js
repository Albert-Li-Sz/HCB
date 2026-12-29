// Offline UI primitives. Server-provided labels and identifiers are always text.
export const $ = (selector, node = document) => node.querySelector(selector);
export const $$ = (selector, node = document) => [...node.querySelectorAll(selector)];
// Mirrors the controller's limit per batch, independent of dashboard pagination.
export const maxTargets = 1000;
// Venue machines and staff tablets may be offline from NTP. Advisory deadlines
// follow the controller's clock. The controller rechecks them on every write.
let offset = 0;
export function calibrate(date) {
    const difference = Date.parse(date) - Date.now();
    offset = Number.isFinite(difference) && Math.abs(difference) > 5000 ? difference : 0;
}
export const serverTime = () => Date.now() + offset;
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = value => String(value ?? '').replace(/[&<>"']/g, char => entities[char]);
export const text = value => esc(value || '—');
export const code = value => `<span class="mono">${text(value)}</span>`;

const paths = {
    queue: 'M3 4h18v13H3zM12 17v4m-5 0h10M7 8h4m-4 4h8',
    stack: 'M12 2 2 7l10 5 10-5ZM2 12l10 5 10-5M2 17l10 5 10-5',
    disk: 'M2 13h20v7H2zM2 13l3-9h14l3 9M6 16.5h.1m4 0h.1',
    link: 'M10 14l4-4m-5 0L5 14a3.54 3.54 0 0 0 5 5l4-4m1-1 4-4a3.54 3.54 0 0 0-5-5l-4 4',
    log: 'M3 5v5h5M3 10a9 9 0 1 1 2.5 8M12 7v5l3 2',
    refresh: 'M3 4v6h6M3 10a9 9 0 0 1 16-4m2 14v-6h-6m6 0a9 9 0 0 1-16 4',
    moon: 'M21 13a9.5 9.5 0 1 1-10-10 8 8 0 0 0 10 10Z',
    sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5m13 13L20 20M4 20l1.5-1.5m13-13L20 4',
    auto: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 2v20m3-18v16m3-15v14m3-11v8',
    exit: 'M10 3H4v18h6m-1-9h12m-4-4 4 4-4 4',
    close: 'M6 6l12 12M6 18 18 6',
    plus: 'M12 4v16m-8-8h16',
    download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
    search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
    prev: 'm15 6-6 6 6 6',
    next: 'm9 6 6 6-6 6',
    check: 'M5 12l4 4 10-10',
    ready: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM7 12l3 3 6-6',
    clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 6v6l4 2',
    alert: 'M12 3 1 21h22ZM12 10v4m0 3v.2',
    play: 'M6 3l14 9-14 9Z',
    pause: 'M6 4h4v16H6zm8 0h4v16h-4z',
    copy: 'M8 8h12v13H8zM4 16H3V3h12v1',
    info: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM11 11h1v6m0-11v.2',
    broadcast: 'M9 12a3 3 0 1 1 6 0 3 3 0 1 1-6 0ZM6.4 6a8 8 0 0 0 0 12M17.6 6a8 8 0 0 1 0 12M4 3a12 12 0 0 0 0 18M20 3a12 12 0 0 1 0 18',
    shield: 'M12 2l9 4v6q0 6-9 10-9-4-9-10V6zm-4 10 3 3 5-6',
};
export const icon = name => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;

export function button(action, label, { id, style = '', symbol, disabled, tip, only, write } = {}) {
    return `<button type="button" class="${style}${only ? ' square' : ''}" data-do="${action}"
        ${id ? `data-id="${esc(id)}"` : ''} ${write ? 'data-write' : ''}
        ${only ? `aria-label="${esc(label)}"` : ''} ${disabled ? 'disabled' : ''}
        ${tip || only ? `title="${esc(tip || label)}"` : ''}>${symbol ? icon(symbol) : ''}${only ? '' : esc(label)}</button>`;
}

export const smallButton = (action, label, symbol, disabled = false) =>
    button(action, label, { symbol, style: 'bare', disabled, only: true });

export function option(value, label, selected = false) {
    return `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;
}

export const tag = (label, tone = '') => `<span class="tag ${tone}">${esc(label)}</span>`;
export const dot = (label, tone = '') => `<span class="status ${tone}"><i></i>${esc(label)}</span>`;
export const warn = html => `<div class="alert warn">${icon('alert')}<div>${html}</div></div>`;
export const note = html => `<div class="alert accent">${icon('info')}<div>${html}</div></div>`;
export const fact = (label, html) => `<div><dt>${esc(label)}</dt><dd>${html || '—'}</dd></div>`;

export function empty(symbol, title, description, action = '') {
    return `<div class="empty">${icon(symbol)}<h3>${esc(title)}</h3><p>${esc(description)}</p>${action}</div>`;
}

export const mib = 1024 * 1024;
export function bytes(value) {
    if (!value || value < 0) return '0 B';
    const i = Math.min(4, Math.floor(Math.log2(value) / 10));
    return `${Number((value / 1024 ** i).toFixed(1))} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]}`;
}

export function transferPlan(batch, now = serverTime()) {
    const p = batch.httpPlan;
    if (!p) return '';
    const duration = p.seconds >= 60 ? Math.ceil(p.seconds / 60) + ' 分钟' : p.seconds + ' 秒';
    const text = `${p.fallback ? '若剩余数据全走 HTTP' : 'HTTP 传输'}，${p.machines} 台还需 ${bytes(p.remainingBytes)}，按 ${bytes(p.bytesPerSecond)}/s 估算约 ${duration}。`;
    const limit = `${batch.state === 'draft' ? '现在授权，预计最早' : '最早'}于 ${when(p.expiresAt)} 到期（安装授权或 Agent 邀请）。估算未计入校验、写盘和重启。`;
    const risk = p.atRisk || batch.state !== 'draft' && now + p.seconds * 1000 >= p.expiresAt;
    const suggestion = p.suggestedMachines
        ? `按完整镜像估算，每批最多 ${p.suggestedMachines} 台，请分批并预留校验时间。`
        : '窗口不足以传完一台完整镜像，请核对邀请和授权时长或提高带宽。';
    if (risk) return warn(`<strong>可能超过授权期限。</strong> ${esc(text)} ${esc(limit)} ${esc(suggestion)}`);
    return `<p class="help">${esc(text)} ${esc(limit)}</p>`;
}

const two = value => String(value).padStart(2, '0');
export function when(timestamp, timeOnly = false) {
    if (!timestamp) return '—';
    const date = new Date(timestamp);
    const clock = `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
    return timeOnly ? clock : `${two(date.getMonth() + 1)}-${two(date.getDate())} ${clock}`;
}
export const progress = (current, total) => total > 0 ? Math.min(100, Math.max(0, Math.floor(current * 100 / total))) : 0;
export function meter(current, total, label = '进度') {
    return `<progress value="${progress(current, total)}" max="100" aria-label="${esc(label)}"></progress>`;
}

export const modes = {
    sequential: '按登记顺序分配', seat: '按预设座位分配', 'seat-dynamic': 'Agent 选座后分配',
    imported: '指定或导入 IP', dhcp: '自动获取 DHCP', keep: '保留网络配置',
};
export const batchStates = {
    draft: ['草稿', ''], active: ['进行中', 'accent'], paused: ['已暂停', 'warn'],
    completed: ['已完成', 'good'], cancelled: ['已取消', ''],
};
export const deviceStates = {
    pending: ['待编组', ''], staged: ['已编组', 'purple'], approved: ['已授权', 'accent'],
    installing: ['正在写盘', 'accent'], done: ['已就绪', 'good'], failed: ['失败', 'bad'],
    cancelled: ['已取消', ''], reset: ['等待重新引导', 'warn'],
};
export const phases = {
    joined: '已加入多播', multicast: '多播接收', unicast: 'HTTP 单播', repair: 'HTTP 补传', verify: '校验镜像',
    installing: '正在写盘', rebooting: '等待首次启动', ready: '已就绪', failed: '失败',
};
export const streamStates = { waiting: '等待加入', sending: '发送中', sent: '发送完毕', fallback: '回退 HTTP' };
export const networks = { static: '静态 IP', dhcp: 'DHCP', keep: '保留配置' };
export const imageKind = image => image.kind === 'clone' ? '整盘克隆' : '安装 ISO';
export const diskLabel = d => `${d.name} · ${d.serial || '缺少序列号'} · ${bytes(d.size)}${d.model ? ` · ${d.model}` : ''}`;
export const batchLabel = b => `${b.name} · ${b.siteId} / ${b.area}`;
export function stateTag(batch) {
    const [label, tone] = batchStates[batch.state] || ['未知', ''];
    return tag(label, tone);
}

export function validInvite(machine, now) {
    return machine.enrollment === 'pending' && machine.enrollmentExpires > now;
}
export function inviteState(machine, now) {
    if (machine.enrollment === 'delivered') return dot('已下发', 'good');
    if (machine.enrollment === 'pending') return validInvite(machine, now) ? dot('待下发', 'purple') : dot('已过期', 'warn');
    return '—';
}
export const inactive = (machine, now) => !['done', 'failed', 'reset', 'cancelled'].includes(machine.state)
    && now - machine.seenAt > 120_000;
export const retryPossible = (m, batch, now) => m.state === 'failed' && m.report?.retryable
    && !m.claimedAt && m.retryUntil > now && now - m.seenAt < 120_000
    && batch?.state === 'active' && batch.expiresAt > now
    && (m.enrollment !== 'pending' && batch.pool.mode !== 'seat-dynamic' || validInvite(m, now));
export const issue = machine => Boolean(machine.report?.checks?.some(check => !check.ok));
export const inBatch = (data, id) => data.machines.filter(m => m.batchId === id);
export const refs = machines => machines.map(({ machineId, revision }) => ({ machineId, revision }));
export const findBatch = (data, id) => data.batches.find(b => b.id === id);
export const findImage = (data, id) => data.images.find(i => i.id === id);
