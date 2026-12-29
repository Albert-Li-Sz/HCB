'use strict';
const $ = id => document.getElementById(id);
const put = (el, value) => {
    const next = String(value);
    if (el.textContent !== next) el.textContent = next;
};
const text = (id, value) => put($(id), value);
const node = (tag, value) => {
    const el = document.createElement(tag);
    if (value != null) el.textContent = String(value);
    return el;
};
const units = [' B', ' KiB', ' MiB', ' GiB', ' TiB'];
const bytes = n => {
    const i = Math.max(0, Math.min(4, Math.floor(Math.log2(Math.max(1, n)) / 10)));
    return (n / 1024 ** i).toFixed(i ? 1 : 0) + units[i];
};
const bandwidth = n => (8 * n / 1e6).toFixed(2) + ' Mbps';
const streamName = value => value === 'screen' ? '屏幕' : value === 'webcam' ? '摄像头' : '未标记';
const titles = new Map();
let inventoryTime = 0, loadingInventory, searchIndex;
const locationName = s => titles.get(s.contest) || s.title || s.contest || '未标记';
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const shortTime = at => clock.format(at);
const form = $('config').elements;
let tab, data, busy, expired, storageProfile, page = 0, records = [], lastFiles, review, reviewTimer, tokenTimer;
const rates = [];
let filesRequest = 0, previewing = false, pairRequest = 0;
function notice(value = '') {
    $('notice').hidden = !value;
    text('notice', value);
}
function message(error, source = 'action') {
    const alert = $('alert');
    if (!error) notice();
    alert.dataset.source = source;
    alert.hidden = !error;
    text('alert', error?.message || error || '');
    if (expired) {
        clearToken();
        $('review').close();
        form.password.value = '';
        $('refresh').disabled = true;
        $('time').dataset.state = 'down';
        text('time', '授权失效');
        document.querySelectorAll('main section').forEach(section => { section.hidden = true; });
        const a = node('a', '重新登录');
        a.href = './login';
        alert.hidden = false;
        text('alert', '登录已过期或授权已撤销。');
        alert.append(' ', a);
    }
}
function fault(error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return Error('请求超时，请检查网络后重试。');
    if (error instanceof TypeError) return Error('无法连接中转节点，请检查网络后重试。');
    return error;
}
async function request(action, fields = {}, signal) {
    if (expired) throw Error('请重新登录');
    let res;
    try {
        res = await fetch('./api', {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-HCB-Admin': '1' },
            body: JSON.stringify({ action, ...fields }), signal: signal || AbortSignal.timeout(action === 'cleanup' ? 100000 : 30000),
            redirect: 'error',
        });
    } catch (e) { throw fault(e); }
    if ([401, 403].includes(res.status)) expired = true;
    const body = await res.json().catch(() => null);
    if (expired) throw Error('请重新登录');
    if (!res.ok || body == null) throw Error(body?.error || '节点响应异常，请刷新重试。');
    return body;
}
function run(button, fn) {
    return async () => {
        if (button.disabled) return;
        const focused = button === document.activeElement;
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        message();
        try { await fn(); }
        catch (error) { message(error); }
        finally {
            button.removeAttribute('aria-busy');
            button.disabled = !!expired;
            if (focused && document.activeElement === document.body) button.focus({ preventScroll: true });
        }
    };
}
function button(label, fn) {
    const b = node('button', label);
    b.onclick = run(b, () => fn(b));
    return b;
}

// One persistent scroll region per table. Polling changes only the text in
// updated cells. Detached stream rows can be reused by subsequent searches.
const tables = new Map();
function table(id, labels, rows, empty) {
    const host = $(id);
    let state = tables.get(id);
    if (!state) {
        const scroll = node('div'), t = node('table'), blank = node('p');
        scroll.className = 'scroll';
        blank.className = 'empty';
        const head = t.createTHead().insertRow(), body = t.createTBody();
        for (const title of labels) {
            const th = node('th', title);
            th.scope = 'col';
            head.append(th);
        }
        scroll.append(t);
        host.replaceChildren(scroll, blank);
        state = { scroll, blank, t, body, pool: [] };
        tables.set(id, state);
    }
    const { scroll, blank, t, body, pool } = state;
    const title = host.closest('article').querySelector('h2').textContent;
    if (t.getAttribute('aria-label') !== title) t.setAttribute('aria-label', title);
    blank.hidden = rows.length !== 0;
    scroll.hidden = !rows.length;
    if (!rows.length) put(blank, empty);
    for (let i = 0; i < rows.length; i++) {
        let tr = pool[i];
        if (!tr) {
            tr = pool[i] = node('tr');
            for (const title of labels) tr.insertCell().dataset.heading = title;
        }
        for (let j = 0; j < rows[i].length; j++) {
            const value = rows[i][j], cell = tr.cells[j];
            if (value instanceof Node) cell.replaceChildren(value);
            else put(cell, value);
        }
        if (!tr.parentNode) body.append(tr);
    }
    while (body.childElementCount > rows.length) body.lastElementChild.remove();
    if (id !== 'streams') pool.length = rows.length;
}
function listValues(dl, items) {
    for (let i = 0; i < items.length; i++) {
        let block = dl.children[i];
        if (!block) {
            block = node('div');
            block.append(node('dt'), node('dd'));
            dl.append(block);
        }
        const [label, value, caption] = items[i];
        put(block.children[0], label);
        put(block.children[1], value);
        if (caption != null) {
            if (!block.children[2]) block.append(node('small'));
            put(block.children[2], caption);
        }
    }
    while (dl.childElementCount > items.length) dl.lastElementChild.remove();
    dl.removeAttribute('aria-busy');
}
function figures(id, items) {
    const host = $(id);
    if (!host.querySelector('dl')) host.replaceChildren(node('dl'));
    listValues(host.firstElementChild, items);
}
const graph = $('graph');
let inspectedAt, frame = 0, scaleX;
function scheduleDraw() {
    if (!frame && tab === 'overview' && !document.hidden) {
        frame = requestAnimationFrame(() => {
            frame = 0;
            if (tab === 'overview' && !expired) draw();
        });
    }
}
function draw() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = graph.clientWidth, h = graph.clientHeight;
    if (!w || !h) return;
    if (graph.width !== Math.round(w * dpr)) graph.width = Math.round(w * dpr);
    if (graph.height !== Math.round(h * dpr)) graph.height = Math.round(h * dpr);
    const ctx = graph.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.font = '12px system-ui, sans-serif';
    const theme = getComputedStyle(document.documentElement);
    const color = name => theme.getPropertyValue('--' + name).trim();
    const peak = Math.max(.01, ...rates.map(([up, down]) => Math.max(up, down) * 8e-6));
    const unit = 10 ** Math.floor(Math.log10(peak / 4));
    const step = Math.ceil(peak / 4 / unit) * unit;
    const label = n => String(Number((step * n).toFixed(4)));
    const left = Math.max(42, ...[0, 1, 2, 3, 4].map(n => ctx.measureText(label(n)).width + 12));
    const top = 20, bottom = h - 24, right = w - 6;
    ctx.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
        const y = Math.round(top + (bottom - top) * i / 4);
        ctx.fillStyle = color('muted');
        ctx.fillText(label(4 - i), left - 10, y + 4);
        ctx.fillStyle = color('line');
        ctx.fillRect(left, y, right - left, 1);
    }
    graph.toggleAttribute('data-active', !!rates.length);
    if (!rates.length) {
        scaleX = inspectedAt = null;
        text('sample', $('time').dataset.state === 'down' ? '缺少采样数据，请检查连接。' : '等待下一次采样…');
        return;
    }
    const latest = rates.at(-1)[2], start = Math.min(rates[0][2], latest - 15000);
    scaleX = time => left + (right - left) * (time - start) / (latest - start);
    ctx.fillStyle = color('muted');
    ctx.fillText(shortTime(latest), right, h - 2);
    ctx.textAlign = 'left';
    ctx.fillText(shortTime(start), left, h - 2);
    const selected = rates.find(p => p[2] === inspectedAt);
    if (selected) {
        ctx.fillStyle = color('muted');
        ctx.fillRect(Math.round(scaleX(selected[2])), top, 1, bottom - top);
        text('sample', shortTime(selected[2]) + ' · 上行 ' + bandwidth(selected[0]) + ' · 下行 ' + bandwidth(selected[1]));
    } else {
        inspectedAt = null;
        text('sample', matchMedia('(pointer: coarse)').matches ? '轻触图表查看采样值' : '移动指针或使用左右方向键查看采样值');
    }
    const focus = selected || rates.at(-1);
    for (let i = 0; i < 2; i++) {
        const y = point => bottom - (bottom - top) * point[i] * 8e-6 / (step * 4);
        ctx.strokeStyle = color(i === 0 ? 'accent' : 'green');
        ctx.beginPath();
        ctx.lineWidth = 2;
        ctx.lineJoin = 'round';
        ctx.setLineDash(i === 0 ? [] : [7, 4]);
        for (const p of rates) ctx.lineTo(scaleX(p[2]), y(p));
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(scaleX(focus[2]), y(focus), 3.5, 0, 2 * Math.PI);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fill();
        ctx.strokeStyle = color('surface');
        ctx.lineWidth = 1;
        ctx.stroke();
    }
}
function inspect(time) {
    if (time !== inspectedAt) {
        inspectedAt = time;
        scheduleDraw();
    }
}
function inspectPointer(event) {
    if (!scaleX || !rates.length) return;
    const distance = p => Math.abs(scaleX(p[2]) - event.offsetX);
    inspect(rates.reduce((near, p) => distance(p) < distance(near) ? p : near)[2]);
}
graph.addEventListener('pointermove', inspectPointer);
graph.addEventListener('pointerdown', inspectPointer);
graph.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') inspect(null); });
graph.addEventListener('blur', () => inspect(null));
graph.addEventListener('keydown', e => {
    if (e.key === 'Escape') return inspect(null);
    if (!rates.length || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const index = rates.findIndex(p => p[2] === inspectedAt);
    const to = { ArrowLeft: index < 0 ? rates.length - 1 : index - 1, ArrowRight: index + 1, Home: 0, End: rates.length - 1 };
    inspect(rates[Math.max(0, Math.min(to[e.key], rates.length - 1))][2]);
});
new ResizeObserver(scheduleDraw).observe(graph);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', scheduleDraw);
function usage() {
    const groups = new Map(records.map(r => [r.key, [r.title, 0, 0, 0, 0, bytes(r.bytes)]]));
    for (const s of data.streams) {
        const r = groups.get(s.contest) || [locationName(s), 0, 0, 0, 0, '—'];
        r[1]++;
        r[2] += s.viewers;
        r[3] += s.rx;
        r[4] += s.tx;
        groups.set(s.contest, r);
    }
    const rows = [...groups.values()].sort((a, b) => b[1] - a[1]).map(([c, n, v, rx, tx, size]) => [c, n, v, bytes(rx), bytes(tx), size]);
    table('usage', ['比赛', '视频流', '观看连接', '接收', '转发', '录像'], rows, '当前没有在线流或已登记的录像。');
}
function streams() {
    const q = $('search').value.toLowerCase().trim();
    const channel = $('channel').value, audience = $('audience').value;
    const all = data?.streams || [];
    if (q && !searchIndex) {
        searchIndex = all.map(s => [locationName(s), s.label, s.device, s.contest].join(' ').toLowerCase());
    }
    const filtered = q || channel || audience;
    const matches = !filtered ? all : all.filter((s, i) =>
        (!channel || channel === s.stream) &&
        (!audience || (audience === 'on') === (s.viewers > 0)) &&
        (!q || searchIndex[i].includes(q)));
    const pages = Math.max(1, Math.ceil(matches.length / 30));
    page = Math.min(pages - 1, Math.max(0, page));
    table('streams', ['比赛', '设备', '画面', '观看连接', '接收', '转发'], matches.slice(page * 30, page * 30 + 30).map(s =>
        [locationName(s), s.label || s.device || '—', streamName(s.stream), s.viewers, bytes(s.rx), bytes(s.tx)]),
    filtered ? '没有匹配的视频流，请更改搜索词或筛选条件。' : '当前没有在线流。');
    text('liveTotal', '本机在线 ' + all.length + ' 路');
    text('pages', matches.length + ' 路 · ' + (page + 1) + ' / ' + pages);
    $('prev').disabled = page === 0;
    $('next').disabled = page + 1 === pages;
}
function showPage(index) {
    page = index;
    streams();
    tables.get('streams').scroll.scrollTo(0, 0);
}
for (const id of ['search', 'channel', 'audience']) $(id).oninput = () => showPage(0);
$('prev').onclick = () => showPage(page - 1);
$('next').onclick = () => showPage(page + 1);
function freshness(state) {
    $('time').dataset.state = state;
    const time = data ? shortTime(data.at) : '';
    text('time', state !== 'ok' ? (time ? '更新失败 · ' + time : '尚未连接') : time + ' 更新');
    if (!data && state === 'down') {
        $('metrics').removeAttribute('aria-busy');
        for (const id of ['usage', 'streams', 'contests', 'destination']) {
            if (!tables.has(id)) text(id, '读取失败，请检查连接后刷新。');
        }
        scheduleDraw();
    }
}
function recordingWarning(status) {
    if (status.recordingIssue === 'write') return '录像目录不可写，请检查挂载状态和目录权限。';
    if (status.recordingIssue === 'space') return '扣除预留和在途写入后，录像可用空间不足 20 MiB。';
    if (status.recordable === false) return '无法检查录像磁盘，请检查挂载状态。';
    return '';
}
function render() {
    if (!data || expired) return;
    text('hostname', data.node);
    $('hostname').title = data.node;
    $('hydro').href = data.hydro + '/manage/hcb-relay';
    $('hydro').hidden = false;
    if (tab === 'live') return streams();
    if (tab === 'storage') return showStorage();
    if (tab !== 'overview') return;
    text('uptime', '已运行 ' + data.uptime);
    const views = data.streams.reduce((n, s) => n + s.viewers, 0);
    listValues($('metrics'), [
        [data.processCPU ? '进程 CPU' : 'CPU · ' + data.cores + ' 核', data.cpu == null ? '—' : data.cpu.toFixed(1) + '%',
            data.cpu == null ? '等待系统采样' : data.processCPU ? '单核为 100%' : '服务器总占用'],
        [data.ram ? '内存' : '进程堆内存', bytes(data.used), data.ram ? '共 ' + bytes(data.ram) : '主机统计不可用'],
        ['磁盘剩余', data.diskOK ? bytes(data.free) : '不可用', '预留 ' + bytes(data.reserve)],
        ['在线流', data.streams.length, views + ' 个观看连接'],
    ]);
    const warnings = [];
    const issue = recordingWarning(data);
    if (issue) warnings.push(issue);
    else if (!data.diskOK || data.free <= data.reserve) warnings.push('请检查录像磁盘和预留空间。');
    if (data.failed) warnings.push(data.failed + ' 项远端任务失败，等待重试。');
    $('warning').hidden = !warnings.length;
    text('warning', warnings.join(' '));
    text('scope', (data.network ? '节点网卡' : '媒体流量') + ' · Mbps');
    text('upload', '上行 ' + (rates.length ? bandwidth(rates.at(-1)[0]) : '—'));
    text('download', '下行 ' + (rates.length ? bandwidth(rates.at(-1)[1]) : '—'));
    scheduleDraw();
    usage();
}
function refresh() {
    if (expired) return Promise.reject(Error('请重新登录'));
    if (busy) return busy;
    busy = request('metrics').then(next => {
        if (!Number.isFinite(next.at) || !Array.isArray(next.streams)) throw Error('节点采样不完整，请刷新重试。');
        if (data && next.at < data.at) rates.length = 0;
        if (data && next.at > data.at) {
            const secs = (next.at - data.at) / 1000;
            if (secs > 10 || next.rx < data.rx || next.tx < data.tx || next.network !== data.network) rates.length = 0;
            else rates.push([(next.tx - data.tx) / secs, (next.rx - data.rx) / secs, next.at]);
            if (rates.length > 60) rates.shift();
        }
        data = next;
        searchIndex = null;
        if ($('alert').dataset.source === 'metrics') $('alert').hidden = true;
        freshness('ok');
        render();
    }).catch(error => {
        freshness('down');
        throw error;
    }).finally(() => { busy = null; });
    return busy;
}
async function listFiles(r, cursors = [], source = lastFiles?.source) {
    const seq = ++filesRequest;
    const result = await request('files', { key: r.key, cursor: cursors.at(-1) });
    if (seq !== filesRequest || tab !== 'files') return;
    const key = node('span', r.key);
    key.className = 'file-key';
    $('filetitle').replaceChildren(r.title, node('span', ' · '), key);
    table('segments', ['开始时间', '队伍', '画面', '类型', '大小'], result.files.map(f => [
        new Date(f.startAt).toLocaleString('zh-CN'), 'UID ' + f.teamUid, streamName(f.stream),
        ({ archive: '留档', clip: '片段', test: '试录' })[f.kind] || f.kind, bytes(f.bytes),
    ]), '暂无录像。');
    lastFiles = { r, cursors, next: result.cursor, source };
    tables.get('segments').scroll.scrollTo(0, 0);
    text('filepage', '第 ' + (cursors.length + 1) + ' 页');
    $('back').hidden = !cursors.length;
    $('more').hidden = !result.cursor;
    $('filelist').hidden = false;
    $('filetitle').focus({ preventScroll: true });
    $('filelist').scrollIntoView({ block: 'nearest' });
}
$('more').onclick = run($('more'), () => listFiles(lastFiles.r, [...lastFiles.cursors, lastFiles.next]));
$('back').onclick = run($('back'), () => listFiles(lastFiles.r, lastFiles.cursors.slice(0, -1)));
function closeFiles() {
    filesRequest++;
    $('filelist').hidden = true;
}
$('closefiles').onclick = () => {
    closeFiles();
    if (lastFiles?.source?.isConnected) lastFiles.source.focus();
    else $('title').focus();
};
async function preview(r) {
    if (previewing || $('review').open || $('remove').disabled) return;
    previewing = true;
    const seq = filesRequest;
    let result;
    try { result = await request('preview', { key: r.key }); }
    finally { previewing = false; }
    if (seq !== filesRequest || tab !== 'files') return;
    if (result.key !== r.key || !result.confirmation) throw Error('清单已变化，请刷新后重新预览。');
    review = result;
    if (!review.count) return message('此比赛已没有可清理的录像，请刷新列表。');
    text('range', review.title + ' · ' + review.key + '，共 ' + review.count + ' 个分片，' + bytes(review.bytes) + '。预览有效期 2 分钟。');
    $('review').showModal();
    reviewTimer = setTimeout(() => {
        $('review').close();
        message('清理预览已过期，请重新预览。');
    }, 120000);
}
$('review').onclose = () => {
    clearTimeout(reviewTimer);
    review = null;
};
$('cancel').onclick = () => $('review').close();
$('remove').onclick = run($('remove'), async () => {
    if (!$('review').open || !review) return;
    const { key, confirmation } = review;
    $('review').close();
    const result = await request('cleanup', { key, confirmation });
    closeFiles();
    notice('已清理 ' + result.deleted + ' 个分片，失败或跳过 ' + result.failed + ' 个。' + (result.changed ? '清单已变化，请重新预览。' : '已关联的远端删除任务将在后台完成。'));
    await inventory(true);
});
async function inventory(force = false) {
    if (!force && Date.now() - inventoryTime < 30000) return;
    while (loadingInventory) {
        await loadingInventory;
        if (!force) return;
    }
    loadingInventory = request('recordings');
    try {
        const result = await loadingInventory;
        if (!Array.isArray(result.contests)) throw Error('录像清单不完整，请刷新重试。');
        records = result.contests;
    } catch (error) {
        if (!tables.has('contests')) text('contests', '读取失败，请检查连接后刷新。');
        throw error;
    }
    finally { loadingInventory = null; }
    inventoryTime = Date.now();
    titles.clear();
    for (const record of records) titles.set(record.key, record.title);
    searchIndex = null;
    if ($('alert').dataset.source === 'inventory') $('alert').hidden = true;
    if (tab === 'overview' || tab === 'live') render();
    if (tab === 'files') renderInventory();
}
function renderInventory() {
    table('contests', ['比赛', '分片', '用量', '操作'], records.map(r => {
        const actions = node('div');
        actions.append(button('查看', source => listFiles(r, [], source)));
        if (r.ended) actions.append(button('预览清理', () => preview(r)));
        else actions.append(node('small', '不可清理'));
        return [r.title, r.count, bytes(r.bytes), actions];
    }), '本机没有已登记的录像。');
}
function fields() {
    const kind = form.kind.value, s3 = kind === 's3';
    form.region.parentElement.hidden = !s3;
    form.port.parentElement.hidden = s3;
    form.port.required = !s3;
    form.port.value = s3 ? '' : kind === 'smb' ? 445 : 21;
    form.host.required = !s3;
    text('hostLabel', s3 ? '服务地址（AWS 可留空）' : '主机名或 IP');
    form.host.placeholder = s3 ? 'https://s3.example.org' : 'storage.example.org';
    form.root.placeholder = s3 ? 'bucket/hcb' : kind === 'smb' ? '共享名/hcb' : 'hcb';
    text('rootLabel', s3 ? '存储桶及目录' : kind === 'smb' ? '共享名及目录' : '远端目录');
    text('userLabel', s3 ? 'Access Key ID' : '账号');
    text('passLabel', s3 ? 'Secret Access Key' : '密码');
    $('ftpWarning').hidden = kind !== 'ftp';
}
form.kind.onchange = fields;
function showStorage() {
    const d = data.storage || {};
    text('destination', d.kind === 'external' ? '当前由服务器配置文件管理。' :
        d.kind ? [d.kind.toUpperCase(), d.host || 'AWS', d.root].join(' · ') : '当前只保存在本机。');
    $('settings').hidden = d.kind === 'external';
    figures('tasks', [['已复制', data.copied ?? 0], ['等待处理', data.pending ?? 0], ['失败待重试', data.failed ?? 0]]);
    const profile = JSON.stringify([d.kind, d.host, d.port, d.region, d.user, d.root]);
    if (storageProfile === profile) return;
    storageProfile = profile;
    form.password.value = '';
    if ($('settings').hidden) return;
    form.kind.value = d.kind || 's3';
    fields();
    for (const key of ['host', 'region', 'user', 'root']) form[key].value = d[key] || '';
    if (d.port) form.port.value = d.port;
    for (const key of ['kind', 'host', 'port', 'region', 'root']) form[key].disabled = !!d.kind;
}
$('config').onsubmit = async event => {
    event.preventDefault();
    const action = event.submitter?.value || 'test';
    const config = {};
    for (const key of ['kind', 'host', 'port', 'region', 'user', 'root', 'password']) config[key] = form[key].value;
    config.port = Number(config.port);
    if (config.kind !== 's3') config.region = '';
    if (form.kind.closest('form').inert) return;
    $('config').inert = true;
    $('configResult').dataset.error = 'false';
    text('configResult', '正在连接…');
    try {
        await request(action, { storage: config });
        text('configResult', action === 'test' ? '目录读取成功。尚未保存。' : '配置已保存，开始同步远端副本。');
        if (action === 'save') {
            form.password.value = '';
            storageProfile = undefined;
            if (busy) await busy.catch(() => {});
            await refresh();
        }
    } catch (e) {
        $('configResult').dataset.error = 'true';
        if (expired) message(e);
        else text('configResult', e.message);
    }
    finally { $('config').inert = false; }
};
function clearToken() {
    pairRequest++;
    clearTimeout(tokenTimer);
    $('issued').hidden = true;
    $('token').value = '';
    text('copied', '');
}
$('hide').onclick = clearToken;
$('issue').onclick = run($('issue'), async () => {
    const seq = ++pairRequest;
    const { token } = await request('token');
    if (tab !== 'pair' || seq !== pairRequest) return;
    clearToken();
    $('token').value = token;
    $('issued').hidden = false;
    tokenTimer = setTimeout(clearToken, 600000);
});
$('copy').onclick = run($('copy'), async () => {
    try { await navigator.clipboard.writeText($('token').value); text('copied', '已复制'); }
    catch { $('token').select(); text('copied', '请手动复制'); }
});
$('diagnose').onclick = run($('diagnose'), async () => {
    const start = performance.now();
    text('diagnosis', '正在检查授权和端口…');
    let res;
    try { res = await request('diagnose'); }
    catch (e) { text('diagnosis', '检查未完成'); throw e; }
    figures('diagnosis', [['Hydro 授权往返', Math.round(performance.now() - start) + ' ms'], ['媒体 UDP', res.udp ? '已监听' : '未监听'],
        ['录像磁盘', recordingWarning(res) || (res.recordable ? '可写入' : res.disk ? '可读取' : '异常')]]);
});
$('speed').onclick = run($('speed'), async () => {
    const test = async body => {
        const start = performance.now();
        const res = await fetch('./speed', { method: 'POST', body, headers: { 'X-HCB-Admin': '1' }, signal: AbortSignal.timeout(30000), redirect: 'error' });
        if ([401, 403].includes(res.status)) expired = true;
        if (!res.ok) throw Error('测速未完成，请检查授权或稍后重试');
        const n = (await res.arrayBuffer()).byteLength;
        if (!body && n !== (2 << 20)) throw Error('测速数据不完整，请重试。');
        return bandwidth((body ? body.length : n) * 1000 / (performance.now() - start));
    };
    const blob = new Uint8Array(2 << 20);
    for (let i = 0; i < blob.length; i += 65536) crypto.getRandomValues(blob.subarray(i, i + 65536));
    try {
        text('results', '正在测试上传…');
        const upload = await test(blob);
        text('results', '上传 ' + upload + '，正在测试下载…');
        figures('results', [['浏览器上传', upload], ['浏览器下载', await test()]]);
    } catch (e) { text('results', '测速未完成'); throw fault(e); }
});
$('logout').onclick = run($('logout'), async () => {
    await request('logout');
    location.replace('../');
});
async function update(force = false) {
    message();
    try { await refresh(); }
    catch (error) { message(error, 'metrics'); return; }
    if (['overview', 'files', 'live'].includes(tab)) await inventory(force);
}
$('refresh').onclick = run($('refresh'), () => update(true));
$('skip').onclick = e => {
    e.preventDefault();
    $('title').focus();
};
function navigate() {
    const links = [...document.querySelectorAll('nav a')];
    const active = links.find(a => a.hash === location.hash) || links[0];
    for (const item of links) item.removeAttribute('aria-current');
    active.setAttribute('aria-current', 'page');
    tab = active.hash.slice(1);
    if (tab !== 'pair') clearToken();
    if (tab !== 'files') {
        closeFiles();
        $('review').close();
    }
    if (tab !== 'storage') form.password.value = '';
    for (const section of document.querySelectorAll('section')) section.hidden = !!expired || section.dataset.panel !== tab;
    text('title', active.textContent);
    document.title = active.textContent + ' · HCB Relay';
    scrollTo(0, 0);
    if (active.matches(':focus-visible')) $('title').focus({ preventScroll: true });
    if (expired) return;
    if (tab === 'files' && inventoryTime) renderInventory();
    render();
    update().catch(error => message(error, 'inventory'));
}
window.addEventListener('hashchange', navigate);
window.addEventListener('pagehide', () => { clearToken(); form.password.value = ''; });
function tick() {
    if (document.hidden || expired) return;
    if (!busy && ['overview', 'live', 'storage'].includes(tab)) refresh().catch(error => message(error, 'metrics'));
    if (tab === 'overview' && !loadingInventory && Date.now() - inventoryTime >= 30000) inventory().catch(error => {
        inventoryTime = Date.now() - 20000;
        message(error, 'inventory');
    });
}
document.addEventListener('visibilitychange', tick);
setInterval(tick, 2500);
navigate();
