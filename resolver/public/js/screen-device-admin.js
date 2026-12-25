import { assignment, counts, currentPanes, editWall } from './screen-wall-editor.js';
import { detailTable, fieldCells } from './hydro-workspace-table.js';
// DOM screens arrive as markup and are shown in a sandbox without scripts, styled by the screen's own sheet.
const screenCss = new URL('../hydro-screen.css', import.meta.url).href;
const srcdoc = (thumb) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${location.origin} 'unsafe-inline'; img-src ${location.origin} data:; font-src ${location.origin}"><link rel="stylesheet" href="${screenCss}"></head><body>${thumb.data}</body></html>`;
const keyLabels = { prev: '←', next: '→', pause: '暂停', fullscreen: '全屏', 'exit-fullscreen': '退出全屏' };
function receipt(ack) {
    const label = keyLabels[ack.key] || ack.key;
    if (!ack.ok) return `${label} 失败：${ack.message}`;
    const page = ack.state?.pages ? ` · 第 ${ack.state.page} / ${ack.state.pages} 页` : '';
    const pause = ack.key === 'pause' ? (ack.state?.paused ? ' · 已暂停' : ' · 已继续') : '';
    return `${label} 已执行${page}${pause}`;
}

export function deviceAdmin(runtime, el, showError) {
    const $ = id => document.getElementById(id);
    let remoteRow = null;
    function thumbView(thumb, width, height = width * 9 / 16) {
        if (thumb.kind === 'image') return el('img', { src: thumb.data, alt: '' });
        const ratio = Math.min(width / thumb.width, height / thumb.height);
        const frame = el('iframe', { sandbox: '', tabindex: '-1', 'aria-hidden': 'true', title: '' });
        frame.srcdoc = srcdoc(thumb);
        Object.assign(frame.style, { width: thumb.width + 'px', height: thumb.height + 'px', transform: `scale(${ratio})` });
        const box = el('span', { class: 'device-thumb-html' });
        Object.assign(box.style, { width: Math.round(thumb.width * ratio) + 'px', height: Math.round(thumb.height * ratio) + 'px' });
        box.append(frame);
        return box;
    }
    const form = $('device-form'), dialog = $('device-dialog'), list = $('device-list');
    const endpoint = runtime.base + '/devices';
    const types = runtime.types.map(id => [id, runtime.labels[id]]);
    const boards = [['', '跟随画面'], ...runtime.boards.map(board => [board.id, board.name])];
    let repair = null, busy = false, refreshId = 0;
    const rows = new Map();
    function updateChoices(select) {
        for (const opt of select.options) {
            opt.disabled = !!runtime.wallTypes && !runtime.wallTypes.includes(opt.value);
            opt.textContent = runtime.labels[opt.value] + (opt.disabled ? ' · 未开启' : '');
        }
    }
    function options(select, choices) {
        for (const [id, label] of choices) select.add(new Option(label, id));
        if (choices === types) {
            select.dataset.screenTypes = '';
            updateChoices(select);
        }
    }
    window.addEventListener('hcb:screen-types', () => {
        for (const select of document.querySelectorAll('select[data-screen-types]')) updateChoices(select);
    });
    options(form.elements.type, types); options(form.elements.boardId, boards);
    form.elements.type.onchange = () => { form.elements.boardId.disabled = !runtime.standingsTypes.includes(form.elements.type.value); };
    function open(device = null) {
        repair = device; form.reset();
        $('device-error').textContent = '';
        $('device-dialog-title').textContent = device ? '重新配对 · ' + device.name : '连接大屏';
        $('device-initial').hidden = !!device;
        form.elements.name.required = !device;
        form.elements.type.onchange();
        dialog.showModal(); form.elements.code.focus();
    }
    async function action(data) {
        const response = await fetch(endpoint, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ payload: JSON.stringify(data) }) });
        const result = await response.json();
        if (!response.ok || result.error) throw new Error(result.error?.message || result.error || '设备操作失败');
        return result;
    }
    $('screen-connect').onclick = () => open();
    $('device-cancel').onclick = () => dialog.close();
    form.onsubmit = async event => {
        event.preventDefault();
        const submit = form.querySelector('[type=submit]'); submit.disabled = true;
        try {
            const code = form.elements.code.value;
            await action(repair ? { action: 'repair', id: repair.id, code } : { action: 'claim', code,
                name: form.elements.name.value, type: form.elements.type.value, boardId: form.elements.boardId.value || null });
            dialog.close(); await refresh();
        } catch (error) { $('device-error').textContent = error.message; }
        finally { submit.disabled = false; }
    };
    const field = (tag, label, attrs = {}) => el(tag, { 'aria-label': label, ...attrs });
    function makeRow(device) {
        const row = el('div', { class: 'device-row', 'data-device': device.id });
        const preview = el('button', { type: 'button', class: 'device-thumb', 'aria-label': '放大画面' });
        let shown = null, loading = 0;
        preview.onclick = () => {
            if (!shown) return;
            $('device-thumb-title').textContent = name.value;
            const width = Math.min(960, innerWidth - 96);
            $('device-thumb-large').replaceChildren(thumbView(shown, width, Math.min(width * 9 / 16 * 1.4, innerHeight - 160)));
            $('device-thumb-dialog').showModal();
        };
        async function loadThumb(d) {
            if (!d.thumb) { shown = null; preview.replaceChildren(); return; }
            if (shown?.at === d.thumb.at || loading === d.thumb.at) return;
            loading = d.thumb.at;
            try {
                const response = await fetch(`${endpoint}?thumb=${encodeURIComponent(device.id)}`, { cache: 'no-store', headers: { Accept: 'application/json' } });
                const { thumb } = await response.json();
                if (!thumb || thumb.at !== d.thumb.at) return;
                shown = thumb;
                preview.replaceChildren(thumbView(thumb, 176, 99));
            } finally { if (loading === d.thumb.at) loading = 0; }
        }
        const online = el('strong'), last = el('small'), monitor = el('small');
        const name = field('input', '设备名称', { class: 'textbox device-name', maxlength: 80 });
        const type = field('select', '设备画面', { class: 'select' }), board = field('select', '设备分榜', { class: 'select' });
        options(type, types); options(board, boards);
        const scale = field('input', '设备缩放', { type: 'number', min: .6, max: 2, step: .1, class: 'textbox device-scale' });
        let current = device;
        let previous = { type: device.type, boardId: device.boardId ?? null };
        const layoutLabel = el('small');
        const layoutStatus = el('small');
        const target = field('select', '遥控分区', { class: 'select' });
        async function operate(payload) {
            const check = payload.action === 'delete' || payload.action === 'edit';
            try {
                return await action({ id: device.id, ...(check ? { previous, revision: current.wall?.revision || 0 } : {}), ...payload });
            } finally {
                await refresh(check ? device.id : null).catch(showError);
            }
        }
        function edit(patch) { operate({ action: 'edit', ...patch }).catch(showError); }
        const btn = (label, fn) => {
            const b = el('button', { type: 'button', class: 'button', text: label });
            b.onclick = async () => { b.disabled = true; try { await fn(); } catch (e) { showError(e); } finally { b.disabled = false; } };
            return b;
        };
        name.onchange = () => edit({ name: name.value }); type.onchange = () => edit({ type: type.value });
        board.onchange = () => edit({ boardId: board.value || null });
        scale.onchange = () => { if (scale.reportValidity()) edit({ scale: scale.valueAsNumber }); };
        const step = by => { scale.value = Math.min(2, Math.max(.6, Number(scale.value) + by)).toFixed(1); edit({ scale: Number(scale.value) }); };
        const copy = btn('复制启动链接', async () => {
            const { link } = await operate({ action: 'link' });
            const url = new URL(link, location.href).href;
            try { await navigator.clipboard.writeText(url); $('device-status').textContent = '启动链接已复制'; }
            catch { window.prompt('复制启动链接', url); }
        });
        const actions = el('div', { class: 'device-actions' }, btn('识别', () => operate({ action: 'identify' })),
            btn('刷新', () => operate({ action: 'reload' })), copy, btn('重新配对', () => open({ id: device.id, name: name.value })),
            btn('删除', () => confirm('删除大屏「' + name.value + '」并解除配对？原启动链接将失效。') && operate({ action: 'delete' })));
        const minus = btn('−', () => step(-.1)), plus = btn('+', () => step(.1));
        const configure = btn('分屏设置', () => editWall(current, runtime, el, action, refresh));
        const black = btn('临时黑屏', async () => {
            const panes = structuredClone(currentPanes(current, runtime));
            const pane = panes[Number(target.value || 0)];
            pane.blank = !pane.blank;
            await action({ action: 'layout', ...assignment(current), panes });
            await refresh(current.id);
        });
        if (device.desktop) {
            copy.hidden = true;
            for (const button of actions.querySelectorAll('button')) if (button.textContent === '重新配对') button.hidden = true;
        }
        // Remote keys: buttons, or the keyboard while this row's remote is on. Receipts come back from the screen.
        let sent = null;
        const answer = el('span', { class: 'device-receipt', role: 'status' });
        async function press(key) {
            const { command } = await action({ id: device.id, action: 'key', key, pane: Number(target.value || 0), revision: current.wall?.revision || 0 });
            sent = { ...command, label: keyLabels[key] };
            answer.textContent = `${sent.label} 等待执行`;
        }
        const pad = el('div', { class: 'device-remote', hidden: true },
            target, black, ...Object.entries(keyLabels).map(([key, label]) => btn(label, () => press(key))), answer);
        const remote = el('button', { type: 'button', class: 'button', text: '遥控', 'aria-pressed': 'false' });
        const api = {};
        api.remote = (on) => {
            remote.setAttribute('aria-pressed', String(on));
            remote.classList.toggle('primary', on);
            pad.hidden = !on;
        };
        api.press = (key) => press(key).catch(showError);
        api.operate = (payload) => operate(payload).catch(showError);
        remote.onclick = () => {
            const on = remoteRow !== api;
            remoteRow?.remote(false);
            remoteRow = on ? api : null;
            api.remote(on);
        };
        actions.prepend(remote);
        const status = el('div', { class: 'device-status' }, online, last, monitor);
        row.append(detailTable([
            ['预览', preview], ['状态', status], ['布局', configure, layoutLabel, layoutStatus], fieldCells('设备名称', name), fieldCells('画面', type),
            fieldCells('分榜', board), ['缩放', minus, scale, plus], ['操作', actions, pad],
        ], '大屏设备'));
        list.append(row);
        return Object.assign(api, { row, update(d, committed) {
            current = d;
            const panes = currentPanes(d, runtime);
            const report = d.client?.layout?.revision === d.wall?.revision ? d.client?.layout : null;
            const choices = panes.map((p, i) => [String(i), (report?.positions?.[i] || '第' + (i + 1) + '区') + ' · ' +
                (p.blank ? '黑屏' : runtime.labels[p.type])]);
            const choiceKey = JSON.stringify(choices);
            if (target.dataset.choices !== choiceKey) {
                const index = target.selectedIndex;
                target.replaceChildren();
                options(target, choices);
                target.selectedIndex = index >= 0 && index < panes.length ? index : 0;
                target.dataset.choices = choiceKey;
            }
            target.hidden = panes.length === 1;
            target.onchange = () => { black.textContent = panes[Number(target.value)].blank ? '恢复显示' : '临时黑屏'; };
            target.onchange();
            layoutLabel.textContent = counts[panes.length - 1] + ' · ' + panes.map(p => p.blank ? '黑屏' : runtime.labels[p.type]).join(' / ');
            layoutStatus.textContent = !d.wall ? '' : !d.online ? '已保存 · 待上线' : !report ? '等待设备同步' :
                report.warnings.length ? '请核对 ' + report.warnings.map(i => report.positions[i]).join('、') : '已显示';
            for (const control of [type, board]) control.closest('tr').hidden = !!d.wall;
            if (committed || (document.activeElement !== type && document.activeElement !== board))
                previous = { type: d.type, boardId: d.boardId ?? null };
            void loadThumb(d).catch(() => {});
            if (sent) {
                if (d.ack?.id === sent.id) { answer.textContent = (report?.positions[d.ack.pane] ? report.positions[d.ack.pane] + ' · ' : '') + receipt(d.ack); sent = null; }
                else if (Date.now() - sent.at > 10000) { answer.textContent = `${sent.label} 大屏未响应`; sent = null; }
            }
            remote.disabled = !d.paired;
            online.textContent = d.online ? '在线' : d.paired ? '离线' : '待重新配对'; online.className = d.online ? 'device-online' : '';
            last.textContent = d.lastSeen ? new Date(d.lastSeen).toLocaleString('zh-CN') : '尚未上线';
            for (const [field, value] of [[name, d.name], [type, d.type], [board, d.boardId || ''], [scale, d.scale.toFixed(1)]]) {
                if (document.activeElement !== field || (committed && (field === type || field === board))) field.value = value;
            }
            board.disabled = !runtime.standingsTypes.includes(type.value);
            const fixed = !panes.some(p => runtime.scalableTypes.includes(p.type));
            for (const control of [scale, minus, plus]) control.disabled = fixed;
            copy.disabled = !d.paired;
            const c = d.client;
            monitor.textContent = c ? `${c.screenWidth} × ${c.screenHeight} · ${c.fullscreen ? '全屏' : '窗口'}` : '';
            monitor.title = c ? `视口 ${c.width} × ${c.height} · DPR ${c.dpr} · ${c.version} · ${c.ip} · ${c.ua}` : '';
        } });
    }
    async function refresh(committedId) {
        const id = ++refreshId;
        const response = await fetch(endpoint, { cache: 'no-store', headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error('设备列表读取失败');
        const { devices } = await response.json();
        if (id !== refreshId) return;
        for (const [key, row] of rows) if (!devices.some(d => d.id === key)) { if (remoteRow === row) remoteRow = null; row.row.remove(); rows.delete(key); }
        for (const d of devices) {
            if (!rows.has(d.id)) rows.set(d.id, makeRow(d));
            rows.get(d.id).update(d, d.id === committedId);
        }
        list.dataset.count = devices.length;
    }
    const tick = async () => { if (busy) return; busy = true; try { await refresh(); } catch (e) { showError(e); } finally { busy = false; } };
    tick(); setInterval(tick, 3000);
    const keys = { ArrowLeft: 'prev', ArrowRight: 'next', ' ': 'pause', f: 'fullscreen', F: 'fullscreen', Escape: 'exit-fullscreen' };
    document.addEventListener('keydown', (event) => {
        if (!remoteRow || event.ctrlKey || event.metaKey || event.altKey || event.repeat || document.querySelector('dialog[open]')) return;
        if (event.target.closest?.('input, select, textarea, [contenteditable=true]')) return;
        const key = event.key;
        if (keys[key]) remoteRow.press(keys[key]);
        else if (key === 'r' || key === 'R') remoteRow.operate({ action: 'reload' });
        else if (key === 'i' || key === 'I') remoteRow.operate({ action: 'identify' });
        else return;
        event.preventDefault();
    });
}
