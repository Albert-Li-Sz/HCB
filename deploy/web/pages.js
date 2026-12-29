import {
    esc, text, code, button, dot, tag, stateTag, empty, note, warn, fact, bytes, when,
    progress, meter, modes, deviceStates, phases, streamStates, networks, imageKind,
    batchLabel, inviteState, inactive, inBatch, findBatch, findImage, retryPossible, transferPlan,
} from './ui.js';

export const tabs = {
    queue: ['设备队列', 'queue', '设备'], batches: ['安装批次', 'stack', '批次'],
    images: ['镜像库', 'disk', '镜像'], pairings: ['Desktop 配对', 'link', '配对'], activity: ['操作记录', 'log', '记录'],
};

export const createButton = () => button('create', '新建批次', { symbol: 'plus', style: 'primary', write: true });
export const pairButton = () => button('pair', '新建配对', { symbol: 'link', style: 'primary', write: true });
export const exportButton = () => button('export', '导出 CSV', { symbol: 'download', tip: '导出全部设备清单' });

function batches(data) {
    if (!data.batches.length) return empty('stack', '创建第一个安装批次', '按赛点和分区设置镜像、网络与授权时长。草稿可以分次添加设备。', createButton());
    const totals = new Map();
    for (const m of data.machines) {
        if (!m.batchId) continue;
        if (!totals.has(m.batchId)) totals.set(m.batchId, { count: 0, done: 0, failed: 0 });
        const t = totals.get(m.batchId);
        t.count++;
        if (m.state === 'done') t.done++;
        if (m.state === 'failed') t.failed++;
    }
    return data.batches.map(b => {
        const { count, done, failed } = totals.get(b.id) || { count: 0, done: 0, failed: 0 };
        const image = findImage(data, b.imageId);
        return `<article class="entry batch-entry">
          <div class="entry-title"><div class="row">${stateTag(b)}<h2>${esc(b.name)}</h2></div>
            <p>${esc(b.siteId)} / ${esc(b.area)} 区 · ${when(b.createdAt)} 创建</p>
          </div>
          <div><strong>${text(image?.name || b.imageId)}</strong>
            <p>${b.group ? '多播' : 'HTTP 单播'} · ${text(modes[b.pool.mode])}</p>
            ${b.httpPlan?.atRisk ? tag('可能超时', 'warn') : ''}
          </div>
          <div class="entry-progress"><span>已就绪 ${done} / ${count}</span>
            ${failed ? tag(`失败 ${failed}`, 'bad') : ''}${meter(done, count, '就绪比例')}
          </div>
          <div class="row">
            ${button('batchInfo', '查看参数', { style: 'link', id: b.id })}
            ${button('view', '管理批次', { id: b.id })}
          </div>
        </article>`;
    }).join('');
}

export function imageDescription(image) {
    return `${imageKind(image)} · ${bytes(image.size)}${image.kind === 'clone'
        ? ` · 源盘 ${bytes(image.diskBytes)} · 扇区 ${image.sector} B` : ''}`;
}

function images(data) {
    const registry = data.images.map((i, index) => `<article class="entry image-entry">
        <div class="entry-title"><div class="row">${tag(imageKind(i), 'accent')}<h2>${esc(i.name)}</h2></div>
          <p>${imageDescription(i)} · 镜像 ID ${code(i.id)}</p>
        </div>
        <div class="checksum">
          <div class="row"><strong>SHA-256</strong>${button('copy', '复制摘要', { id: `sha-${index}`, symbol: 'copy', only: true, style: 'bare' })}</div>
          <code id="sha-${index}">${esc(i.sha256)}</code>
        </div>
      </article>`).join('');
    return (registry || empty('disk', '镜像库为空', '请先在部署服务端注册镜像并刷新控制台。'))
        + `<aside class="guide">
          <h2>在部署服务端注册镜像</h2>
          <p>将镜像放在部署主机本地。在现有 <code>hcb-deploy serve</code> 命令中为每个文件增加一个 <code>--image</code> 参数，确保没有进行中的任务再重启服务。</p>
          <pre><code>--image ./contest.iso --image ./reference.hcbimg</code></pre>
          <p>启动后核对镜像名称、大小与 SHA-256。整盘克隆还需要核对目标磁盘容量与扇区大小。</p>
        </aside>`;
}

function pairings(data, now) {
    const list = data.pairings.map(p => `<article class="entry pair-entry">
        <div class="entry-title"><div class="row">${p.expiresAt > now ? tag('生效中', 'good') : tag('已过期')}<h2>${esc(p.siteId)}</h2></div>
          <p>${esc(p.server)} · 比赛 ${code(p.tid)}</p>
        </div>
        <div><strong>${when(p.expiresAt)} 到期</strong><p>配对 ID ${code(p.id)}</p></div>
        ${button('unpair', '撤销配对', { style: 'bad', id: p.id, write: true })}
      </article>`).join('');
    return (list || empty('link', '还没有 Desktop 配对', '将邀请权限限定到指定的 Hydro 域、比赛和赛点。', pairButton()))
        + `<aside class="guide">
          <h2>从编组到 Agent 首次启动</h2>
          <ol>
            <li>在安装批次中添加设备并核对磁盘，保留草稿。</li>
            <li>为同一比赛和赛点创建配对，将部署服务地址与临时密钥交给 Desktop 操作员。请勿分享管理密钥。</li>
            <li>从 Desktop 向本批设备发送 Agent 邀请。回到装机控制台核对邀请数量与有效期，再审核并授权安装。</li>
          </ol>
        </aside>`;
}

const actions = {
    'http-budget': 'HTTP 限速', create: '创建批次', stage: '加入批次', unstage: '移出批次', start: '授权安装', pause: '暂停批次',
    resume: '恢复批次', send: '开始多播', cancel: '取消批次', reset: '重置设备', release: '释放设备',
    retry: '重试下载', pair: '创建配对', unpair: '撤销配对', enroll: '下发邀请', revoke: '撤回邀请',
    register: '设备登记', claim: '领取写盘授权', abandon: '标记安装失败',
    seat: '申请座位地址', 'seat-confirm': '确认座位地址', ready: '首次启动就绪', failed: '安装失败',
    rebooting: '等待重启', completed: '批次完成', fallback: '回退 HTTP', sent: '多播发送完成',
};
function activity(data) {
    if (!data.activity.length) return empty('log', '还没有操作记录', '登记、编组、授权等事件将在这里显示。');
    const batches = new Map(data.batches.map(b => [b.id, b.name]));
    return data.activity.map(a => `<article class="entry activity-entry">
        <time>${when(a.at)}</time><strong>${text(actions[a.action] || a.action)}</strong>
        <span>${text(a.detail)}</span>
        ${batches.has(a.batchId) ? button('view', batches.get(a.batchId), { id: a.batchId, style: 'link' }) : ''}
      </article>`).join('');
}

export function pageHTML(page, data, now) {
    return `<section class="section list">${({ images, batches, activity, pairings })[page](data, now)}</section>`;
}

export function batchInfo(data, b) {
    const p = b.pool;
    const image = findImage(data, b.imageId);
    return {
        title: '批次参数',
        body: `<div class="row">${stateTag(b)}<h3>${esc(batchLabel(b))}</h3></div>
          <dl class="facts">
            ${fact('批次 ID', code(b.id))}
            ${fact('全场 HTTP 限速', bytes(data.httpBytesPerSecond) + '/s')}
            ${fact('批次 HTTP 限速', b.httpBytesPerSecond ? bytes(b.httpBytesPerSecond) + '/s' : '继承全场')}
            ${fact('单机 HTTP 限速', bytes(b.bytesPerSecond || 50 * 1024 ** 2) + '/s')}
            ${fact('设备数', inBatch(data, b.id).length + ' 台')}
            ${fact('创建时间', when(b.createdAt))}
            ${fact('授权时长', b.minutes + ' 分钟')}
            ${fact('授权截止', b.expiresAt ? when(b.expiresAt) : '授权后开始计时')}
          </dl>${transferPlan(b)}<h3>比赛与镜像</h3><dl class="facts">
            ${fact('Hydro 域', text(b.server))}${fact('比赛 ID', code(b.tid))}
            ${fact('赛点 / 分区', text(b.siteId) + ' / ' + text(b.area))}
            ${fact('镜像', image ? esc(image.name) + ' · ' + imageDescription(image) : text(b.imageId))}
            ${image ? fact('SHA-256', code(image.sha256)) : ''}
            ${fact('分发方式', b.group ? '多播 ' + code(b.group) : 'HTTP 单播')}
            ${b.group ? fact('发送速率', bytes(b.bytesPerSecond || 50 * 1024 ** 2) + '/s') + fact('组播等待', (b.joinSeconds || 60) + ' 秒')
                + fact('发送状态', text(streamStates[b.stream] || '未开始') + ' · ' + bytes(b.streamBytes)) : ''}
          </dl><h3>网络规划</h3><dl class="facts">
            ${fact('分配方式', text(modes[p.mode]))}
            ${p.start ? fact('地址池', code(p.start) + ' – ' + code(p.end) + ' /' + p.prefix)
                + fact('网关', code(p.gateway)) + fact('DNS', code(p.dns?.join('，')))
                + fact('排除地址', code(p.exclude?.join('，'))) : ''}
            ${fact('主机名前缀', code(p.hostPrefix || `HCB-${b.area}`))}
            ${fact('hcb 解析地址', code(p.hostIP))}
          </dl>`,
    };
}

function checks(m) {
    if (!m.report?.checks?.length) return '';
    return `<h3>首次启动自检</h3><ul class="checks">${m.report.checks.map(c => `<li>
        ${dot(c.ok ? '通过' : '异常', c.ok ? 'good' : 'bad')}<span>${esc(c.name)}</span>
        ${c.detail ? `<p>${esc(c.detail)}</p>` : ''}
      </li>`).join('')}</ul>`;
}

export function machineDetail(data, m, now) {
    const report = m.report || {};
    const network = m.network || {};
    const batch = findBatch(data, m.batchId);
    const [label, tone] = deviceStates[m.state] || ['未知', ''];
    const buttons = [];
    const action = (name, label, style = '') => buttons.push(button(name, label, { style, id: m.machineId, write: true }));
    const retryable = retryPossible(m, batch, now);
    if (retryable) action('retry', '重试下载', 'primary');
    if (['failed', 'cancelled', 'done', 'pending'].includes(m.state)) action('reset', '重置引导');
    if (['failed', 'cancelled', 'done', 'reset'].includes(m.state)) action('release', '释放设备', 'bad');
    if (m.state === 'installing' && now - m.seenAt > 600_000) action('abandon', '标记安装失败', 'bad');
    if (batch) buttons.push(button('view', '查看批次', { id: batch.id, style: 'link' }));
    return {
        title: m.machineId,
        size: 'sheet',
        body: `<div class="row">${tag(label, tone)}<h3>${text(m.hostname || m.mac)}</h3>
            ${inactive(m, now) ? tag('超过 2 分钟无更新', 'warn') : ''}</div>
          <p class="help">登记顺序 #${m.order} · 最近更新 ${when(m.seenAt)}</p>
          ${m.state === 'reset' ? note('重置已完成。请让设备重新从装机网引导，再加入新的草稿批次。') : ''}
          ${report.message ? `<p class="alert ${m.state === 'failed' ? 'bad' : ''}">${esc(report.message)}</p>` : ''}
          ${m.state === 'failed' ? `<p class="help">${retryable
                ? `请在 ${when(m.retryUntil)} 前重试。校验通过后会继续安装。`
                : '当前无法重试下载。请先排查故障，再重置引导并重新编组。'}</p>` : ''}
          ${report.total ? `<div class="transfer">
              ${meter(report.bytes, report.total, '镜像接收进度')}
              <div class="split"><span>${bytes(report.bytes)} / ${bytes(report.total)}</span><strong>${progress(report.bytes, report.total)}%</strong></div>
            </div>` : ''}
          <dl class="facts">
            ${fact('安装批次', batch ? esc(batchLabel(batch)) : '未分配')}
            ${fact('最近阶段', text(phases[report.phase] || report.phase))}
            ${fact('授权已领取', m.claimedAt ? when(m.claimedAt) : '否')}
            ${fact('Agent 邀请', inviteState(m, now))}
            ${m.enrollBatchId ? fact('邀请批次 ID', code(m.enrollBatchId)) : ''}
            ${m.enrollmentExpires ? fact('邀请截止', when(m.enrollmentExpires)) : ''}
          </dl>
          ${checks(m)}
          <h3>地址与座位</h3>
          ${m.requestedIP ? note(`等待确认 ${code(m.requestedSeat)} 对应的地址 ${code(m.requestedIP)}。`) : ''}
          <dl class="facts">
            ${fact('座位', text(m.seat))}${fact('PXE 地址', code(m.source))}
            ${fact('网络模式', text(networks[network.mode]))}
            ${fact('分配地址', code(network.address))}
            ${fact('上报地址', code(report.ip))}
            ${fact('网关', code(network.gateway))}${fact('DNS', code(network.dns?.join('，')))}
            ${fact('hcb 解析地址', code(network.hostIP))}
          </dl>
          <h3>硬件清单</h3>
          <dl class="facts">
            ${fact('MAC', code(m.mac))}${fact('网卡', code(m.nic))}
            ${fact('整机序列号', code(m.serial))}${fact('UUID', code(m.uuid))}
            ${fact('CPU', text(m.cpu))}${fact('总内存', bytes(m.ram))}
            ${fact('授权前可用内存', m.availableRam == null ? '未上报，按总内存预检' : bytes(m.availableRam))}
            ${m.requiredRam ? fact('镜像所需可用内存', bytes(m.requiredRam)) : ''}
            ${m.ramShortfall ? fact('内存缺口', tag(bytes(m.ramShortfall), 'bad')) : ''}
            ${fact('固件', text(m.firmware))}
          </dl>
          <h3>磁盘</h3>
          ${m.disks?.map(d => `<div class="disk-detail">
            <div class="row">${code(d.name)}
              ${m.disk?.serial === d.serial && m.disk?.name === d.name ? tag('目标盘', 'accent') : ''}
              <strong>${bytes(d.size)}</strong>
            </div>
            <p>${text(d.model)} · 序列号 ${code(d.serial)} · 扇区 ${d.sector || '—'} B</p>
          </div>`).join('') || warn('未上报可用磁盘。请检查硬件、挂载状态和序列号。')}`,
        footer: buttons.join(''),
    };
}
