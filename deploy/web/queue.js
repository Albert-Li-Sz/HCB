import {
    $, $$, esc, text, button, smallButton, icon, option, tag, dot, empty,
    bytes, when, transferPlan, progress, meter, modes, stateTag, deviceStates, phases, streamStates,
    networks, batchLabel, inactive, issue, validInvite, inviteState, findImage, serverTime, maxTargets,
} from './ui.js';

const groups = [
    ['全部设备', 'queue', ''], ['待编组', 'clock', ''], ['已编组', 'stack', 'purple'],
    ['安装中', 'download', 'accent'], ['已就绪', 'ready', 'good'], ['需处理', 'alert', 'bad'],
];
const groupOf = { pending: 1, staged: 2, approved: 3, installing: 3, done: 4 };
const details = {
    '': '全部状态', ...Object.fromEntries(Object.entries(deviceStates).map(([key, value]) => [key, value[0]])),
    stale: '超过 2 分钟无更新', issue: '自检未通过', nodisk: '无可选磁盘',
    ram: '内存不足', waiting: '等待确认 IP', missing: '缺少 Agent 邀请',
};
const isTransfer = ({ state, report }) => state === 'approved' && report?.total > 0;
const hasDisk = m => Boolean(m.disks?.some(d => d.serial && d.size > 0 && [512, 4096].includes(d.sector)));

function matchesDetail(m, key, now) {
    switch (key) {
    case 'stale': return inactive(m, now);
    case 'issue': return issue(m);
    case 'ram': return m.ramShortfall > 0;
    case 'nodisk': return !hasDisk(m);
    case 'waiting': return Boolean(m.requestedIP);
    case 'missing': return m.state === 'staged' && !validInvite(m, now);
    default: return !key || m.state === key;
    }
}

function matchesQuery(m, batch, query) {
    return [m.machineId, m.mac, m.serial, m.hostname, m.source, m.seat, m.requestedSeat, m.requestedIP, m.report?.ip,
        m.network?.address, m.disk?.serial, batch?.name, batch?.siteId, batch?.area, ...(m.disks || []).map(d => d.serial)]
        .some(value => value?.toLowerCase().includes(query));
}

function summary(items, current) {
    const total = items[0];
    return groups.map(([label, symbol, tone], index) => `<button type="button" data-do="group" data-id="${index}"
        class="stat ${tone}" aria-pressed="${current === index}">
        ${icon(symbol)}<span>${label}</span><strong>${items[index]}</strong>
        ${meter(items[index], total, label + '占比')}</button>`).join('');
}

function stageStatus(batch, machines, now) {
    const invites = machines.filter(m => validInvite(m, now)).length;
    const missing = machines.length - invites;
    const needsKey = batch.pool.mode === 'seat-dynamic' && missing > 0;
    const expired = machines.some(m => m.enrollment === 'pending' && !validInvite(m, now));
    const stale = machines.some(m => inactive(m, now));
    const insufficient = machines.filter(m => m.ramShortfall > 0).length;
    const reason = insufficient ? `${insufficient} 台内存不足，请按「内存不足」筛选并核对。`
        : expired ? '存在过期邀请，请先在 Desktop 重新发送或撤回。'
        : needsKey ? '请在 Desktop 中为全部设备下发有效邀请后再授权。'
        : stale ? '有设备超过 2 分钟未更新，请先检查连接。' : '';
    return `<div class="row">
        <span class="${needsKey ? 'warn' : ''}">Agent 邀请 ${invites} / ${machines.length}</span>
        ${button('pair', '配对 Desktop', { id: batch.id, symbol: 'link', write: true })}
        ${button('add', machines.length >= maxTargets ? '批次已满' : '添加设备', {
            id: batch.id, symbol: 'plus', disabled: machines.length >= maxTargets,
        })}
        ${button('start', '审核并授权', {
            id: batch.id, symbol: 'shield', style: 'primary', write: true, disabled: Boolean(reason) || !machines.length,
            tip: reason,
        })}
        </div>${reason ? `<p class="warn">${reason}</p>` : ''}`;
}

function selectedBatch(batch, machines, image, now) {
    const draft = batch.state === 'draft';
    const active = batch.state === 'active';
    const paused = batch.state === 'paused';
    const controls = (action, label, symbol) => button(action, label, { id: batch.id, symbol, write: true });
    const joined = machines.filter(m => m.report?.phase === 'joined').length;
    const stream = batch.group && !draft
        ? `<span>${text(streamStates[batch.stream] || '等待发送')} · ${batch.stream === 'waiting'
            ? `已加入 ${joined} 台` : bytes(batch.streamBytes)}</span>` : '';
    return `<section class="section batch-head">
      <div class="split">
        <div class="row">${stateTag(batch)}<h2>${esc(batch.name)}</h2>
        ${button('batchInfo', '参数详情', { style: 'link', id: batch.id })}</div>
        <div class="row">
          ${button('batches', '全部批次', { style: 'link' })}
          ${draft || paused || active ? button('httpBudget', '批次限速', { id: batch.id, write: true }) : ''}
          ${(draft || paused || active) ? button('cancel', '取消批次', { id: batch.id, style: 'link bad', write: true }) : ''}
        </div>
      </div>
      <div class="split">
        <div class="batch-meta">
          <span>${esc(batch.siteId)} / ${esc(batch.area)} 区</span><span>${text(image?.name)}</span>
          <span>${text(modes[batch.pool.mode])}</span>
          <span>${batch.group ? '多播' : 'HTTP 单播'}</span>${stream}
          ${batch.expiresAt ? `<span>授权截至 ${when(batch.expiresAt)}</span>` : ''}
        </div>
        <div class="batch-actions">
          ${draft ? stageStatus(batch, machines, now) : ''}
          ${active ? controls('pause', '暂停', 'pause') : paused ? controls('resume', '恢复', 'play') : ''}
          ${active && batch.group && batch.stream === 'waiting' && joined ? controls('send', '立即多播', 'broadcast') : ''}
        </div>
      </div>
      ${transferPlan(batch, now)}
      ${batch.streamError ? `<p class="warn">${esc(batch.streamError)}</p>` : ''}
    </section>`;
}

function stateCell(m, batch) {
    const [label, tone] = deviceStates[m.state] || ['未知', ''];
    if (m.state === 'staged' && m.ramShortfall > 0) return dot('内存不足', 'bad');
    if (m.state === 'pending' && !hasDisk(m)) return dot('无可选磁盘', 'warn');
    if (m.state === 'approved' && batch?.state === 'paused') return dot('已暂停', 'warn');
    if (m.state === 'approved' || m.state === 'installing') return dot(phases[m.report?.phase] || label, tone);
    return dot(label, tone);
}

function rowStatic(m, batch, selectable, checked, now) {
    const id = esc(m.machineId);
    const addr = m.requestedIP || m.network?.address || m.report?.ip || m.source;
    const network = m.requestedIP ? '等待确认 IP'
        : m.network?.address || m.report?.ip ? networks[m.network?.mode] || '已安装' : 'PXE 临时地址';
    const serial = m.disk?.serial;
    const batchName = batch ? batch.name : m.disks?.length ? `${m.disks.length} 块磁盘` : '未分配';
    const subtitle = m.seat || m.requestedSeat || serial || (batch ? `${batch.siteId} · ${batch.area} 区` : m.availableRam == null ? `总内存 ${bytes(m.ram)}` : `可用 ${bytes(m.availableRam)}`);
    const agent = issue(m) ? dot('自检异常', 'bad')
        : m.report?.checks?.length ? dot('自检通过', 'good') : inviteState(m, now);
    return `<td class="select-col">
        ${selectable ? `<input type="checkbox" class="pick" data-id="${id}" aria-label="选择 ${id}" ${checked ? 'checked' : ''}>` : ''}
      </td>
      <td class="order-col">${esc(m.order)}</td>
      <td class="machine-col">
        <button type="button" class="link name mono" data-do="machine" data-id="${id}" title="${id}">${esc(m.hostname || m.machineId)}</button>
        <small class="mono">${text(m.mac)}</small>
      </td>
      <td class="batch-col"><span title="${esc(batchName)}">${esc(batchName)}</span><small title="${esc(subtitle)}">${text(subtitle)}</small></td>
      <td class="ip-col"><span class="mono">${text(addr)}</span><small>${esc(network)}</small></td>
      <td class="state-col">
        <div class="state-text">${stateCell(m, batch)}${isTransfer(m) ? '<span class="pct"></span>' : ''}</div>
        ${isTransfer(m) ? meter(0, 1, '镜像接收') : m.state === 'failed' && m.report?.message
            ? `<small title="${esc(m.report.message)}">${esc(m.report.message)}</small>` : ''}
      </td>
      <td class="agent-col">${agent}</td>
      <td class="seen-col"><time></time></td>
      <td class="open-col">${icon('next')}</td>`;
}

// Keep intact controls (including focus) when only progress or last-seen changes.
// The server intentionally does not increment machine revisions on every report.
function populate(row, m, batch, selectable, checked, now) {
    const signature = JSON.stringify([m.machineId, m.revision, m.state, m.network?.address, m.seat, m.hostname,
        bytes(m.availableRam), m.ramShortfall, m.requestedIP, m.requestedSeat, m.report?.phase, m.report?.ip, m.report?.checks?.length, issue(m),
        m.state === 'failed' && m.report?.message, m.enrollment, validInvite(m, now), batch?.state, selectable, isTransfer(m)]);
    if (row.signature !== signature) {
        row.el.dataset.machine = m.machineId;
        row.el.innerHTML = rowStatic(m, batch, selectable, checked, now);
        row.signature = signature;
        row.input = $('.pick', row.el);
        row.bar = $('progress', row.el);
        row.pct = $('.pct', row.el);
        row.seen = $('time', row.el);
        row.seenAt = null;
        row.percent = -1;
    }
    if (row.input) row.input.checked = checked;
    row.el.classList.toggle('checked', checked);
    if (row.bar) {
        const percent = progress(m.report.bytes, m.report.total);
        if (row.percent !== percent) {
            row.bar.value = percent;
            row.pct.textContent = percent + '%';
            row.percent = percent;
        }
    }
    const stale = inactive(m, now);
    if (row.seenAt !== m.seenAt || row.stale !== stale) {
        row.seen.classList.toggle('warn', stale);
        row.seen.textContent = stale ? '超过 2 分钟' : when(m.seenAt, true);
        row.seen.title = when(m.seenAt);
        row.seenAt = m.seenAt;
        row.stale = stale;
    }
}

export class Queue {
    constructor(root, toast, batchId = '', addTo = '') {
        this.root = root;
        this.toast = toast;
        this.batchId = batchId;
        this.addTo = addTo;
        this.group = 0;
        this.page = 1;
        this.picks = new Map();
        this.rows = new Map();
        this.html = new Map();
        root.innerHTML = `<div id="scope"></div>
          <div class="section overview" aria-label="按状态筛选"></div>
          <section class="section queue">
            <div class="filter">
              <label class="search">${icon('search')}<input type="search" placeholder="搜索主机、MAC、IP、座位或序列号" aria-label="搜索设备" maxlength="128" autocomplete="off"></label>
              <select id="filter-batch" aria-label="按批次筛选"></select>
              <select id="filter-state" aria-label="按状态筛选">${Object.entries(details).map(([key, label]) => option(key, label)).join('')}</select>
              <label class="mobile-pick"><input type="checkbox" aria-label="选择本页可选设备">本页</label>
              <div id="top-page" class="pager"></div>
            </div>
            <div class="selection" hidden></div>
            <div class="table-wrap">
              <table class="stations">
                <thead><tr>
                  <th class="select-col"><input type="checkbox" id="page-pick" aria-label="选择本页可选设备"></th>
                  <th class="order-col">顺序</th><th class="machine-col">设备 / MAC</th>
                  <th class="batch-col">批次 / 座位</th><th class="ip-col">IP 地址</th>
                  <th class="state-col">安装状态</th><th class="agent-col">Agent / 自检</th>
                  <th class="seen-col">最近更新</th><th class="open-col" aria-label="详情"></th>
                </tr></thead>
                <tbody></tbody>
              </table>
              <div id="no-devices"></div>
            </div>
            <div id="bottom-page" class="pager"></div>
          </section>`;
        this.search = $('input[type="search"]', root);
        this.batch = $('#filter-batch', root);
        this.detail = $('#filter-state', root);
        this.tbody = $('tbody', root);
        this.selectPage = $('#page-pick', root);
        this.mobilePick = $('.mobile-pick input', root);
        this.search.oninput = () => this.filter();
        this.batch.onchange = () => {
            this.batchId = this.batch.value;
            this.addTo = '';
            this.search.value = this.detail.value = '';
            this.group = 0;
            this.filter();
        };
        this.detail.onchange = () => {
            this.group = 0;
            this.filter();
        };
        this.selectPage.onchange = this.mobilePick.onchange = event => {
            this.pick(this.visible, event.target.checked && this.picks.size < this.capacity);
        };
        this.tbody.onchange = e => {
            if (e.target.matches('.pick')) this.pick(this.visible.filter(m => m.machineId === e.target.dataset.id), e.target.checked);
        };
        this.tbody.onclick = e => {
            if (e.target.closest('button, input') || window.getSelection()?.toString()) return;
            const row = e.target.closest('tr');
            if (!row) return;
            if (e.target.closest('.select-col')) $('.pick', row)?.click();
            else $('.name', row).click();
        };
    }

    setHTML(selector, html) {
        if (this.html.get(selector) === html) return;
        this.html.set(selector, html);
        const el = $(selector, this.root);
        const focused = el.contains(document.activeElement) ? document.activeElement.dataset : null;
        el.innerHTML = html;
        el.hidden = !html;
        if (focused?.do) {
            $$('button', el).find(b => b.dataset.do === focused.do && b.dataset.id === focused.id)?.focus({ preventScroll: true });
        }
    }

    filter() {
        this.picks.clear();
        this.page = 1;
        this.render(this.data);
    }

    pick(machines, checked) {
        for (const m of machines) {
            if (!this.selectable(m)) continue;
            if (checked && this.picks.size === this.capacity) break;
            if (checked) this.picks.set(m.machineId, m.revision);
            else this.picks.delete(m.machineId);
        }
        this.updateSelection();
    }

    selected() {
        return this.filtered.filter(m => this.picks.get(m.machineId) === m.revision);
    }

    updateSelection() {
        const count = this.picks.size;
        const full = count >= this.capacity;
        const visible = this.visible.filter(this.selectable);
        const checked = visible.filter(m => this.picks.has(m.machineId)).length;
        this.selectPage.hidden = this.mobilePick.parentElement.hidden = !this.canSelect || !visible.length;
        this.mobilePick.disabled = this.selectPage.disabled = !visible.length || full && !checked;
        this.mobilePick.checked = this.selectPage.checked = Boolean(checked && checked === visible.length);
        this.mobilePick.indeterminate = this.selectPage.indeterminate = Boolean(checked && checked < visible.length);
        for (const [id, row] of this.rows) {
            if (!row.input) continue;
            row.input.checked = this.picks.has(id);
            row.input.disabled = full && !row.input.checked;
            row.el.classList.toggle('checked', row.input.checked);
        }
        const total = this.filtered.filter(this.selectable).length;
        const unstage = Boolean(this.batchId);
        const message = unstage ? '已编组' : '待编组';
        const bulkLabel = total > this.capacity ? (count ? `补选至 ${this.capacity} 台` : `选择前 ${this.capacity} 台`) : `选择全部 ${total} 台`;
        this.setHTML('.selection', total ? `<div class="row">
            ${count ? `<span>已选 <strong>${count}</strong> 台</span>` : `<span class="available">可选${message}设备 ${total} 台</span>`}
            ${count < total && !full ? button('pickAll', bulkLabel, { style: 'link' }) : ''}
            ${total > this.capacity ? `<span class="help">${this.addTo ? '本批次还可添加' : '单个批次上限'} ${this.capacity} 台</span>` : ''}
            ${count ? button('clear', '清空', { style: 'link' }) : ''}
          </div>
          ${button(unstage ? 'unstage' : 'stage', unstage ? '移出批次' : '加入批次', {
              symbol: unstage ? '' : 'stack', style: count ? 'primary' : '', write: true, disabled: !count,
          })}` : '');
    }

    action(action, id) {
        switch (action) {
        case 'group':
            this.group = Number(id);
            this.detail.value = '';
            this.filter();
            break;
        case 'prev':
        case 'next':
            this.page += action === 'prev' ? -1 : 1;
            this.render(this.data);
            $('.queue', this.root).scrollIntoView({ block: 'start' });
            break;
        case 'clear': this.picks.clear(); this.updateSelection(); break;
        case 'pickAll': this.pick(this.filtered, true); break;
        case 'clearFilters':
            this.search.value = this.detail.value = '';
            this.group = 0;
            this.filter();
            break;
        }
    }

    render(data, now = serverTime()) {
        this.data = data;
        const batchMap = new Map(data.batches.map(b => [b.id, b]));
        const batch = batchMap.get(this.batchId);
        const dest = batchMap.get(this.addTo);
        if (this.batchId && !batch || this.addTo && dest?.state !== 'draft') {
            this.batchId = this.addTo = '';
            this.picks.clear();
            this.toast('批次已变更，请重新选择设备。');
        }
        this.canSelect = !this.batchId || batch?.state === 'draft';
        this.capacity = maxTargets - (this.addTo ? data.machines.filter(m => m.batchId === this.addTo).length : 0);
        this.selectable = this.batchId ? m => this.canSelect && m.state === 'staged'
            : m => m.state === 'pending' && hasDisk(m);
        const scope = this.addTo ? data.machines.filter(m => m.state === 'pending')
            : batch ? data.machines.filter(m => m.batchId === this.batchId) : data.machines;
        this.setHTML('#scope', this.addTo ? `<section class="section split add-to">
            <h2>为「${esc(dest.name)}」选择设备</h2>${button('view', '返回批次', { id: dest.id, symbol: 'prev' })}
          </section>` : batch ? selectedBatch(batch, scope, findImage(data, batch.imageId), now) : '');
        this.setHTML('#filter-batch', option('', '全部批次') + data.batches.map(b => option(b.id, batchLabel(b), b.id === this.batchId)).join(''));
        this.batch.hidden = Boolean(this.addTo);
        const counts = groups.map(() => 0);
        const query = this.search.value.trim().toLowerCase();
        counts[0] = scope.length;
        this.filtered = scope.filter(m => {
            const group = issue(m) || inactive(m, now) || m.state === 'pending' && !hasDisk(m) ? 5 : groupOf[m.state] || 5;
            counts[group]++;
            return (!this.group || this.group === group) && matchesDetail(m, this.detail.value, now)
                && (!query || matchesQuery(m, batchMap.get(m.batchId), query));
        });
        this.setHTML('.overview', summary(counts, this.group));
        if (this.picks.size && (this.picks.size > this.capacity || this.selected().length !== this.picks.size)) {
            this.picks.clear();
            this.toast('设备信息已更新，请重新选择。');
        }
        const size = 50;
        const total = this.filtered.length;
        this.page = Math.max(1, Math.min(this.page, Math.ceil(total / size)));
        const offset = (this.page - 1) * size;
        this.visible = this.filtered.slice(offset, offset + size);
        const pagination = total ? `<span>${offset + 1}–${Math.min(offset + size, total)} / ${total}</span>
            ${smallButton('prev', '上一页', 'prev', !offset)}${smallButton('next', '下一页', 'next', offset + size >= total)}` : '';
        this.setHTML('#top-page', pagination);
        this.setHTML('#bottom-page', total > size ? pagination : '');
        this.setHTML('#no-devices', total ? '' : query || this.group || this.detail.value
            ? empty('search', '没有匹配的设备', '尝试其他关键词或放宽筛选条件。', button('clearFilters', '重置筛选'))
            : batch ? empty('stack', '批次中暂无设备', batch.state === 'draft' ? '点击上方「添加设备」，选择已完成网络引导的机器。' : '设备记录已移出。')
            : empty('queue', this.addTo ? '暂无待编组的设备' : '等待设备登记', '让比赛机从装机网启动。完成硬件登记后，设备会自动出现在这里。'));
        const nextRows = new Map();
        for (const [index, m] of this.visible.entries()) {
            const row = this.rows.get(m.machineId) || { el: document.createElement('tr') };
            populate(row, m, batchMap.get(m.batchId), this.selectable(m), this.picks.has(m.machineId), now);
            nextRows.set(m.machineId, row);
            const existing = this.tbody.children[index];
            if (row.el !== existing) this.tbody.insertBefore(row.el, existing || null);
        }
        for (const [id, row] of this.rows) if (!nextRows.has(id)) row.el.remove();
        this.rows = nextRows;
        this.updateSelection();
    }
}
