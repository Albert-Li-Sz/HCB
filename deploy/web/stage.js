import {
    $, $$, esc, code, text, bytes, note, warn, option, button, tag, modes, networks,
    batchLabel, diskLabel, findImage, findBatch, refs, inBatch, validInvite, inactive, serverTime, maxTargets,
} from './ui.js';
import { createButton } from './pages.js';

export function chooseDraft(data, selectedCount) {
    const drafts = data.batches.filter(b => b.state === 'draft');
    const counts = new Map();
    for (const m of data.machines) {
        if (m.batchId) counts.set(m.batchId, (counts.get(m.batchId) || 0) + 1);
    }
    const free = b => maxTargets - (counts.get(b.id) || 0);
    return {
        title: '选择目标批次',
        body: drafts.length ? drafts.map(b => `<div class="split choice">
            <div><strong>${esc(batchLabel(b))}</strong><p class="help">${text(modes[b.pool.mode])} · ${text(findImage(data, b.imageId)?.name)} · 可添加 ${free(b)} 台</p></div>
            ${button('stage', '选择', { id: b.id, write: true, disabled: selectedCount > free(b) })}
          </div>`).join('') : note('目前没有批次草稿。请创建一个批次，已勾选的设备会保留。'),
        footer: button('close', '取消') + createButton(),
    };
}

export function changed(data, targets, batch, state, all = false) {
    if (findBatch(data, batch.id)?.state !== 'draft') return '批次已变更，请关闭窗口重新选择。';
    const image = findImage(data, batch.imageId);
    const machines = new Map(data.machines.map(m => [m.machineId, m]));
    const now = serverTime();
    if (state === 'pending' && inBatch(data, batch.id).length + targets.length > maxTargets) return '批次剩余容量不足，请减少选择或新建批次。';
    if (all && inBatch(data, batch.id).length !== targets.length) return '设备数量已变更，请重新审核。';
    for (const t of targets) {
        const m = machines.get(t.machineId);
        if (!m || m.state !== state || m.revision !== t.revision || state === 'staged' && m.batchId !== batch.id) {
            return '设备清单或邀请已变更，请关闭窗口重新核对。';
        }
        if (all || state === 'pending') {
            const reason = memoryIssue(m, image);
            if (reason) return `${m.machineId} ${reason}，请重新核对。`;
        }
        if (all && inactive(m, now)) return '设备超过 2 分钟未上报，请检查连接后再授权。';
        if (all && m.enrollment === 'pending' && !validInvite(m, now)) return '存在过期邀请，请先重新发送或撤回。';
        if (all && batch.pool.mode === 'seat-dynamic' && !validInvite(m, now)) {
            return '授权前需要每台设备的有效 Agent 邀请。';
        }
    }
    return '';
}

function importMapping(input, machines, imported) {
    const normalized = raw => raw.trim().toUpperCase().replace(/^PC-/, '').replace(/[:-]/g, '');
    const expected = new Map(machines.map(m => [normalized(m.mac), m.machineId]));
    const rows = new Map();
    const lines = input.trim().split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        if (!lines[i].trim()) continue;
        const cells = lines[i].split(/[,\t，]/).map(s => s.trim().replace(/^"([^"]*)"$/, '$1'));
        if (!i && /^(machineId|mac|机器编号)$/i.test(cells[0])) continue;
        const id = expected.get(normalized(cells[0]));
        if (!id || cells.length < 2 || cells.length > (imported ? 3 : 2) || !cells[1]) {
            throw Error(`第 ${i + 1} 行的设备不在当前选择中，或列数、内容不正确。`);
        }
        if (rows.has(id)) throw Error(`第 ${i + 1} 行重复指定设备 ${id}。`);
        rows.set(id, { seat: imported ? cells[2] || '' : cells[1], ip: imported ? cells[1] : '' });
    }
    if (rows.size !== machines.length) throw Error(`请提供全部 ${machines.length} 台设备的映射。当前识别 ${rows.size} 台。`);
    return rows;
}

function editorRow(m, mode, initial) {
    const disks = (m.disks || []).filter(d => d.serial && d.size > 0);
    const choices = disks.map((d, index) => option(String(index), diskLabel(d),
        initial?.disk?.serial === d.serial && initial?.disk?.name === d.name));
    return `<div class="edit-row">
        <div class="edit-id">${code(m.machineId)}<small>#${m.order} · ${text(m.source)}</small></div>
        <label class="disk">
          <span>目标盘</span>
          <select required class="disk-choice" aria-label="${esc(m.machineId)} 的目标盘">
            ${option('', '请选择磁盘')}${choices.join('')}
          </select>
        </label>
        ${mode === 'imported' ? `<label class="ip"><span>指定 IP</span>
            <input class="ip-choice mono" aria-label="${esc(m.machineId)} 的 IP" required maxlength="15" placeholder="IPv4" value="${esc(initial?.ip)}">
          </label>` : ''}
        ${mode === 'seat-dynamic' ? '' : `<label class="seat"><span>座位号</span>
            <input class="seat-choice mono" aria-label="${esc(m.machineId)} 的座位号" maxlength="81" ${mode === 'seat' ? 'required' : ''}
             placeholder="${mode === 'seat' ? '必填' : '可选'}" value="${esc(initial?.seat ?? m.seat)}">
          </label>`}
      </div>`;
}

function importControls(batch, machine) {
    const imported = batch.pool.mode === 'imported';
    const example = `${machine.mac},${imported ? batch.pool.start + ',' : ''}${batch.area}-01`;
    return `<details class="mapping">
        <summary>批量填写座位${imported ? '或导入 IP' : '或导入座位'}</summary>
        <div class="row">
          <label>起始座号<input type="number" id="start-at" value="1" min="1" max="65536"></label>
          <button type="button" id="auto-seat">按登记顺序填写座位</button>
        </div>
        <label>粘贴映射表或选择 CSV 文件
          <small>每行填写 MAC 或设备 ID、${imported ? 'IP 和可选座位号' : '座位号'}，使用逗号或制表符分隔。请覆盖所有已选设备。</small>
          <textarea id="mapping-text" class="mono" rows="3" placeholder="${esc(example)}" spellcheck="false"></textarea>
        </label>
        <div class="split">
          <input type="file" id="mapping-file" aria-label="选择 CSV 文件" accept=".csv,.tsv,.txt,text/csv,text/plain">
          <button type="button" id="apply-map">应用映射</button>
        </div>
        <p id="map-info" role="status"></p>
      </details>`;
}

function bindMapping(form, machines, batch) {
    const message = $('#map-info', form);
    const report = (text, ok = false) => {
        message.className = ok ? 'good' : 'bad';
        message.textContent = text;
    };
    const raw = $('#mapping-text', form);
    const file = $('#mapping-file', form);
    const seats = $$('.seat-choice', form);
    const ips = $$('.ip-choice', form);
    $('#auto-seat', form).onclick = () => {
        const input = $('#start-at', form);
        if (!input.value || !input.reportValidity()) return;
        seats.forEach((seat, index) => { seat.value = `${batch.area}-${String(Number(input.value) + index).padStart(2, '0')}`; });
        report(`已填写 ${seats.length} 个座位，请核对。`, true);
    };
    file.onchange = async () => {
        if (!file.files[0]) return;
        raw.value = '';
        if (file.files[0].size > 2 * 1024 * 1024) return report('请选择 2 MiB 以内的文本文件。');
        try {
            raw.value = await file.files[0].text();
            report('已读取文件，请核对后应用映射。', true);
        } catch {
            report('文件读取失败，请改用粘贴方式。');
        }
    };
    $('#apply-map', form).onclick = () => {
        try {
            const mapping = importMapping(raw.value, machines, Boolean(ips.length));
            machines.forEach((m, i) => {
                const value = mapping.get(m.machineId);
                seats[i].value = value.seat;
                if (ips.length) ips[i].value = value.ip;
            });
            report(`已填写 ${mapping.size} 台设备的映射，请核对。`, true);
        } catch (err) {
            report(err.message);
        }
    };
}

// Mirror only the hardware checks that staff can act on before submitting.
// The controller validates every inventory, address and grant independently.
function memoryIssue(m, image) {
    if (!image) return '目标镜像已不在镜像库中';
    const required = image.size + (image.kind === 'clone' ? 1 : 3) * 1024 ** 3;
    const gap = Math.max(required - (m.availableRam ?? m.ram), Math.ceil(image.size / 9) * 10 - m.ram);
    if (gap > 0) return `内存不足，需可用 ${bytes(required)} 且镜像不超过总内存的 90%，还差 ${bytes(gap)}`;
    return '';
}

function incompatible(m, disk, image) {
    const low = memoryIssue(m, image);
    if (low) return low;
    if (!disk?.serial || ![512, 4096].includes(disk.sector)) return '目标盘缺少序列号或有效扇区信息';
    if (image.kind === 'iso' && disk.size < 32 * 1024 ** 3) return '目标盘小于 32 GiB';
    if (image.kind === 'clone') {
        if (m.firmware?.toLowerCase() !== 'uefi') return '整盘克隆需要以 UEFI 启动';
        if (disk.size !== image.diskBytes || disk.sector !== image.sector) return '目标盘容量与扇区大小必须匹配母盘';
    }
    return '';
}

export function diskEditor(data, batch, machines, open, after, prefill = []) {
    const mode = batch.pool.mode;
    const image = findImage(data, batch.imageId);
    const blocked = machines.filter(m => m.disks.every(d => incompatible(m, d, image)));
    if (blocked.length) {
        return {
            title: '部分设备与镜像不兼容',
            body: `${warn(`共 ${blocked.length} 台设备无法使用所选镜像。请检查硬件、更换镜像，或返回队列调整勾选。`)}
                <h3>${text(image?.name || batch.imageId)}</h3>
                <ul class="checks">${blocked.map(m => `<li>${code(m.machineId)}
                    <span>${esc(incompatible(m, m.disks[0], image))}</span></li>`).join('')}</ul>`,
            footer: button('close', '返回队列'),
        };
    }
    const choices = new Map(prefill.map(t => [t.machineId, t]));
    const pinned = refs(machines);
    const single = machines.filter(m => m.disks?.length === 1 && m.disks[0].serial).length;
    return {
        title: '选择安装目标',
        size: 'large-dialog',
        body: `<div class="row"><h3>${esc(batchLabel(batch))}</h3>${tag(modes[mode], 'accent')}</div>
          <p class="help">${text(image.name)} · 已选 ${machines.length} 台。请按目标盘的设备路径和序列号核对。</p>
          ${mode === 'seat-dynamic' ? note('设备会先获取 DHCP 地址。请在编组后从 Desktop 下发 Agent 邀请，再授权安装。')
                : importControls(batch, machines[0])}
          <div class="split disk-actions">
            ${single ? `<button type="button" id="single">为 ${single} 台单盘设备选择唯一磁盘</button>` : ''}
            <span id="chosen" role="status"></span>
          </div>
          <div class="editor mode-${esc(mode)}">
            <div class="edit-head" aria-hidden="true">
              <span>设备 / 临时地址</span><span>目标盘 · 序列号 · 容量</span>
              ${mode === 'imported' ? '<span>指定 IP</span>' : ''}
              ${mode === 'seat-dynamic' ? '' : '<span>座位号</span>'}
            </div>
            ${machines.map(m => editorRow(m, mode, choices.get(m.machineId))).join('')}
          </div>`,
        submitLabel: '预览分配',
        check: current => changed(current, pinned, batch, 'pending'),
        setup(form) {
            if (mode !== 'seat-dynamic') bindMapping(form, machines, batch);
            const selections = $$('.disk-choice', form);
            const count = () => {
                $('#chosen', form).textContent = `已选磁盘 ${selections.filter(s => s.value).length} / ${machines.length}`;
            };
            if (single) {
                $('#single', form).onclick = () => {
                    selections.forEach((s, index) => { if (machines[index].disks.length === 1) s.value = '0'; });
                    count();
                };
            }
            $('.editor', form).onchange = count;
            count();
        },
        submit(form) {
            const targets = $$('.edit-row', form).map((row, index) => {
                const m = machines[index];
                const disks = m.disks.filter(d => d.serial && d.size > 0);
                const field = $('.disk-choice', row);
                const selection = { ...pinned[index], disk: field.value ? disks[Number(field.value)] : undefined };
                const reason = incompatible(m, selection.disk, image);
                if (reason) {
                    field.focus();
                    throw Error(`${m.machineId} 的${reason}。`);
                }
                if (mode === 'imported') selection.ip = $('.ip-choice', row).value.trim();
                if (mode !== 'seat-dynamic') selection.seat = $('.seat-choice', row).value.trim();
                return selection;
            });
            const payload = { batchId: batch.id, targets };
            return {
                endpoint: 'preview', payload,
                after: result => open({
                    title: '核对分配预览',
                    size: 'large-dialog',
                    body: `<div class="row"><h3>${esc(batchLabel(batch))}</h3>${tag(modes[mode], 'accent')}</div>
                      ${note('加入草稿将预留这些设备和地址。请在授权时再次核对最终分配，当前操作不会写盘。')}
                      ${review(result.machines)}`,
                    back: () => open(diskEditor(data, batch, machines, open, after, targets)),
                    submitLabel: `加入草稿 · ${targets.length} 台`,
                    check: current => changed(current, targets, batch, 'pending'),
                    submit: () => ({ endpoint: 'stage', payload, after, message: `已将 ${targets.length} 台设备加入批次草稿。` }),
                }),
            };
        },
    };
}

export function review(machines) {
    return `<div class="review">
        <div class="review-head"><span>设备 / 主机名</span><span>路径 / 磁盘序列号 / 容量</span><span>座位 / 网络</span></div>
        ${machines.map(m => `<div class="review-row">
          <div>${code(m.machineId)}<small>${text(m.hostname)} · ${m.availableRam == null ? '可用内存未上报' : '可用 ' + bytes(m.availableRam)}</small></div>
          <div class="serial">${m.disk?.name ? code(diskLabel(m.disk)) : '无目标盘'}</div>
          <div>${text(m.seat || '未预设')}<small>${code(m.network?.address || networks[m.network?.mode])}</small></div>
        </div>`).join('')}
      </div>`;
}

export function unstage(batch, machines) {
    const targets = refs(machines);
    return {
        title: '移出批次',
        size: 'large-dialog',
        body: `${warn(`将从草稿「${esc(batch.name)}」中移出以下 ${targets.length} 台设备，并清除待下发的 Agent 邀请。`)}
          ${review(machines)}`,
        submitLabel: '确认移出',
        check: data => changed(data, targets, batch, 'staged'),
        submit: () => ({
            endpoint: 'unstage', payload: { batchId: batch.id, targets }, message: '已移出批次，可重新编组。',
        }),
    };
}
