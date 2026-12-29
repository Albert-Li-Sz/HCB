import {
    esc, code, warn, note, when, modes, batchLabel, inBatch, findBatch, findImage,
    refs, transferPlan, validInvite, inactive, diskLabel, retryPossible, serverTime,
} from './ui.js';
import { changed, review } from './stage.js';

function confirmation(phrase) {
    return `<label class="confirmation">输入 <code>${esc(phrase)}</code> 确认
        <input class="mono" data-phrase="${esc(phrase)}" name="confirm" spellcheck="false" autocapitalize="off" autocomplete="off" required>
      </label>`;
}

export function approve(data, batch) {
    const machines = inBatch(data, batch.id);
    const image = findImage(data, batch.imageId);
    const targets = refs(machines);
    const count = targets.length;
    const now = serverTime();
    const stale = machines.filter(m => inactive(m, now)).length;
    const legacy = machines.filter(m => m.availableRam == null).length;
    const invites = machines.filter(m => validInvite(m, now)).length;
    const missing = machines.some(m => !m.disk?.serial || !m.disk?.name);
    const demo = data.demo ? '本地演练只模拟以下流程。' : '';
    return {
        title: '审核并授权安装',
        size: 'large-dialog',
        body: `<div class="row"><h3>${esc(batchLabel(batch))}</h3><strong>全部 ${count} 台</strong></div>
          <p>${esc(image?.name || batch.imageId)} · ${esc(modes[batch.pool.mode])} · 授权 ${batch.minutes} 分钟</p>
          <p class="help">比赛 ${code(batch.tid)} · ${esc(batch.server)} · 有效 Agent 邀请 ${invites} / ${count}</p>
          ${warn(`${demo}<strong>授权后，以下 ${count} 块目标盘上的全部数据将被清除。</strong> 请确认设备和磁盘序列号，确保已备份数据。暂停或取消批次无法中止已经开始的写盘。`)}
          ${transferPlan(batch, now)}
          ${legacy ? note(`${legacy} 台未上报可用内存，仅按总内存预检。终端会在下载前再次检查。`) : ''}
          ${stale ? warn(`有 ${stale} 台设备超过 2 分钟未更新，请现场确认。`) : ''}
          ${review(machines)}
          <label class="tick"><input type="checkbox" required data-ack>我已核对本批次所有目标盘，了解清盘不可撤销。</label>
          ${confirmation('ERASE ' + count)}`,
        destructive: true,
        submitLabel: `授权安装 ${count} 台`,
        check: current => !count || missing || !image ? '缺少镜像或目标盘，请重新检查批次。'
            : changed(current, targets, batch, 'staged', true),
        submit: form => ({
            endpoint: 'action',
            payload: { batchId: batch.id, action: 'start', targets, confirm: form.elements.confirm.value },
            message: `已授权 ${count} 台设备安装。`,
        }),
    };
}

const operations = {
    pause: ['暂停批次', '暂停传输及新写盘授权，授权计时继续。已经开始的写盘仍将继续。', '批次已暂停。'],
    resume: ['恢复批次', '恢复传输。已获授权且尚未写盘的设备可能继续安装并清空目标盘。', '批次已恢复。'],
    send: ['立即多播', '仅向已加入的接收端开始多播。晚到的设备会改用 HTTP 下载，可能增加网络负载。', '已请求开始多播。'],
    cancel: ['取消批次', '取消后无法恢复。已开始的写盘无法中止，未领取写盘授权的设备将无法开始安装。', '批次已取消。'],
};

export function batchAction(action, batch) {
    const [title, help, message] = operations[action];
    return {
        title,
        body: `<h3>${esc(batchLabel(batch))}</h3>${action === 'send' ? note(help) : warn(help)}`,
        destructive: action === 'cancel' || action === 'resume',
        submitLabel: title,
        check(data) {
            const current = findBatch(data, batch.id);
            if (current?.state !== batch.state || action === 'send' && current.stream !== 'waiting') return '批次状态已变更，请关闭窗口重新核对。';
            return '';
        },
        submit: () => ({ endpoint: 'action', payload: { batchId: batch.id, action }, message }),
    };
}

const recovery = {
    retry: ['重试下载', '仍使用原批次的写盘授权。重新下载并校验成功后，设备可继续清盘安装。请确认目标盘上的数据已备份。', '已重新授权下载。'],
    reset: ['重置引导', '撤销原有的引导授权，保留该机地址供重装。请让设备重新从网络启动，加入新批次并重新授权。', '已重置，等待重新引导。'],
    release: ['释放设备', '请先确认设备已断开网络。释放会移除设备记录及地址预留，原凭据将失效。仍在使用该地址的机器会引起 IP 冲突。', '已释放设备记录和预留地址。'],
    abandon: ['标记安装失败', '此操作无法停止安装。请先到现场确认设备已离线且安装失败，再更改记录。', '已标记为安装失败。'],
};

export function machineAction(action, m) {
    const [title, help, message] = recovery[action];
    return {
        title,
        body: `<h3>${code(m.machineId)}</h3>
          <p>${code(m.mac)} · ${code(m.network?.address || m.source)}</p>
          ${m.disk?.serial ? `<p>目标盘 ${code(diskLabel(m.disk))}</p>` : ''}
          ${warn(help)}
          ${action !== 'retry' ? confirmation(`${action.toUpperCase()} ${m.machineId}`) : ''}`,
        destructive: true,
        submitLabel: title,
        check(data) {
            const current = data.machines.find(row => row.machineId === m.machineId);
            if (current?.revision !== m.revision || current?.state !== m.state) return '设备状态已变更，请关闭窗口重新核对。';
            if (action === 'abandon' && serverTime() - current.seenAt <= 600_000) return '已收到设备的新上报，请先核对最新状态。';
            const batch = findBatch(data, m.batchId);
            if (action === 'retry' && !retryPossible(current, batch, serverTime())) {
                return '当前授权不允许重试，请检查批次。';
            }
            return '';
        },
        submit(form) {
            const payload = { machineId: m.machineId, revision: m.revision };
            if (action !== 'retry') payload.confirm = form.elements.confirm.value;
            return { endpoint: action, payload, message };
        },
    };
}

export function unpair(pair) {
    return {
        title: '撤销 Desktop 配对',
        body: `<h3>${esc(pair.siteId)} · ${code(pair.tid)}</h3>
          <p>${esc(pair.server)} · ${when(pair.expiresAt)} 到期</p>
          ${warn(`撤销后，配对 ${code(pair.id)} 的密钥会立即失效。请先确认操作员已完成邀请管理。`)}`,
        destructive: true,
        submitLabel: '撤销配对',
        submit: () => ({ endpoint: 'unpair', payload: { id: pair.id }, message: '已撤销配对。' }),
    };
}
