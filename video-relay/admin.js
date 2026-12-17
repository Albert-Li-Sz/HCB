'use strict';
const $ = id => document.getElementById(id);
const text = (id, value) => { $(id).textContent = value; };
const node = (tag, value) => {
    const el = document.createElement(tag);
    if (value instanceof Node) el.append(value);
    else if (value != null) el.textContent = String(value);
    return el;
};
const bytes = n => {
    const i = Math.max(0, Math.min(4, Math.floor(Math.log2(Math.max(1, n)) / 10)));
    return (n / 1024 ** i).toFixed(i ? 1 : 0) + [' B', ' KiB', ' MiB', ' GiB', ' TiB'][i];
};
const bandwidth = n => (8 * n / 1e6).toFixed(2) + ' Mbps';
const streamName = value => ({ screen: '屏幕', webcam: '摄像头' })[value] || '未标记';
const titles = new Map();
let inventoryTime = 0, loadingInventory;
const locationName = s => titles.get(s.contest) || s.title || s.contest || '未标记';
const shortTime = at => new Date(at).toLocaleTimeString('zh-CN', { hour12: false });
const form = $('config').elements;
let tab, data, busy, expired, initialized, page = 0, records = [], lastFiles, review, tokenTimer;
const rates = [];
let filesRequest = 0, previewing = false;
function message(error) {
    $('alert').hidden = !error;
    text('alert', error?.message || error || '');
    if (expired) {
        clearToken();
        $('review').close();
        form.password.value = '';
        document.querySelectorAll('main section').forEach(section => { section.hidden = true; });
        const a = node('a', '重新登录');
        a.href = './login';
        $('alert').append('　', a);
    }
}
async function request(action, fields = {}, signal) {
    const res = await fetch('./api', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-HCB-Admin': '1' },
        body: JSON.stringify({ action, ...fields }), signal: signal || AbortSignal.timeout(action === 'cleanup' ? 100000 : 30000),
    });
    if ([401, 403].includes(res.status)) expired = true;
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Error(body.error || '请求失败，请重试');
    return body;
}
function run(button, fn) {
    return async () => {
        if (button.disabled) return;
        button.disabled = true;
        message();
        try { await fn(); }
        catch (error) { message(error); }
        finally { button.disabled = false; }
    };
}
function button(label, fn) {
    const b = node('button', label);
    b.onclick = run(b, fn);
    return b;
}
function table(id, labels, rows, empty) {
    if (!rows.length) {
        $(id).replaceChildren(node('p', empty));
        return;
    }
    const wrap = node('div'), t = node('table');
    wrap.className = 'scroll';
    const head = t.createTHead().insertRow(), body = t.createTBody();
    for (const title of labels) head.append(node('th', title));
    for (const row of rows) {
        const tr = body.insertRow();
        for (const value of row) tr.append(node('td', value));
    }
    wrap.append(t);
    const prev = $(id).firstChild;
    $(id).replaceChildren(wrap);
    wrap.scrollLeft = prev?.scrollLeft || 0;
    wrap.scrollTop = prev?.scrollTop || 0;
}
function figures(id, items) {
    const dl = node('dl');
    for (const [key, value] of items) {
        const div = node('div');
        div.append(node('dt', key), node('dd', value));
        dl.append(div);
    }
    $(id).replaceChildren(dl);
}
function draw() {
    const graph = $('graph'), dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = graph.clientWidth, h = graph.clientHeight;
    if (!w) return;
    graph.width = w * dpr;
    graph.height = h * dpr;
    const ctx = graph.getContext('2d');
    ctx.scale(dpr, dpr);
    const peak = Math.max(0.01, ...rates.map(([up, down]) => Math.max(up, down) * 8e-6));
    const unit = 10 ** Math.floor(Math.log10(peak));
    const max = Math.ceil(peak / unit) * unit;
    const theme = getComputedStyle(document.documentElement);
    for (let i = 0; i <= 4; i++) {
        const y = 20 + (h - 36) * i / 4;
        ctx.fillStyle = theme.getPropertyValue('--muted');
        ctx.fillText(String(Number((max * (4 - i) / 4).toFixed(4))), 2, y + 3);
        ctx.fillStyle = theme.getPropertyValue('--line');
        ctx.fillRect(48, y, w - 48, 1);
    }
    ctx.fillStyle = theme.getPropertyValue('--muted');
    if (!rates.length) {
        ctx.fillText('正在采集上下行速率…', 64, h / 2 - 6);
        return;
    }
    const first = rates[0][2], last = rates.at(-1)[2];
    const start = Math.min(first, last - 15000);
    ctx.fillText(shortTime(start), 48, h - 1);
    ctx.fillText(shortTime(last), w - 45, h - 1);
    ['--accent', '--green'].forEach((color, i) => {
        ctx.beginPath();
        ctx.strokeStyle = theme.getPropertyValue(color);
        ctx.lineWidth = 2;
        const y = point => h - 16 - (h - 36) * point[i] * 8e-6 / max;
        for (const point of rates) ctx.lineTo(48 + (w - 51) * (point[2] - start) / (last - start), y(point));
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(w - 3, y(rates.at(-1)), 3, 0, 2 * Math.PI);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fill();
    });
}
new ResizeObserver(draw).observe($('graph'));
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
    const list = (data?.streams || []).filter(s => [locationName(s), s.label, s.device, s.contest].join(' ').toLowerCase().includes(q));
    const pages = Math.max(1, Math.ceil(list.length / 30));
    page = Math.min(pages - 1, Math.max(0, page));
    table('streams', ['比赛', '设备', '画面', '观看连接', '接收', '转发'], list.slice(page * 30, page * 30 + 30).map(s =>
        [locationName(s), s.label || s.device || '—', streamName(s.stream), s.viewers, bytes(s.rx), bytes(s.tx)]), q ? '没有匹配的视频流。' : '当前没有在线流。');
    text('pages', list.length + ' 路 · ' + (page + 1) + ' / ' + pages);
    $('prev').disabled = page === 0;
    $('next').disabled = page + 1 === pages;
}
$('search').oninput = () => { page = 0; streams(); };
$('prev').onclick = () => { page--; streams(); };
$('next').onclick = () => { page++; streams(); };
function render() {
    if (!data) return;
    text('hostname', data.node);
    $('hydro').href = data.hydro + '/manage/hcb-relay';
    text('time', shortTime(data.at) + ' 更新');
    text('uptime', '已运行 ' + data.uptime);
    if (tab === 'live') return streams();
    if (tab === 'storage') return showStorage();
    if (tab !== 'overview') return;
    const views = data.streams.reduce((n, s) => n + s.viewers, 0);
    const items = [
        [data.processCPU ? '进程 CPU' : 'CPU · ' + data.cores + ' 核', data.cpu == null ? '—' : data.cpu.toFixed(1) + '%',
            data.cpu == null ? '等待系统采样' : data.processCPU ? '单核为 100%' : '服务器总占用'],
        [data.ram ? '内存' : '进程堆内存', bytes(data.used), data.ram ? '共 ' + bytes(data.ram) : '主机统计不可用'],
        ['磁盘剩余', data.diskOK ? bytes(data.free) : '不可用', '预留 ' + bytes(data.reserve)],
        ['在线流', data.streams.length, views + ' 个观看连接'],
    ];
    $('metrics').replaceChildren(...items.map(([title, value, desc]) => {
        const block = node('div');
        block.append(node('dt', title), node('dd', value), node('small', desc));
        return block;
    }));
    const warnings = [];
    if (!data.diskOK || data.free <= data.reserve) warnings.push('请检查录像磁盘和预留空间。');
    if (data.failed) warnings.push(data.failed + ' 项远端任务失败，等待重试。');
    $('warning').hidden = !warnings.length;
    text('warning', warnings.join(' '));
    text('scope', (data.network ? '节点网卡' : '媒体流量') + ' · Mbps');
    if (rates.length) {
        text('upload', '上行 ' + bandwidth(rates.at(-1)[0]));
        text('download', '下行 ' + bandwidth(rates.at(-1)[1]));
    }
    draw();
    usage();
}
async function refresh() {
    if (expired) throw Error('请重新登录');
    if (busy) return busy;
    busy = (async () => {
        const next = await request('metrics');
        if (data && next.at < data.at) rates.length = 0;
        if (data && next.at > data.at) {
            const secs = (next.at - data.at) / 1000;
            if (secs > 10 || next.rx < data.rx || next.tx < data.tx) rates.length = 0;
            else rates.push([(next.tx - data.tx) / secs, (next.rx - data.rx) / secs, next.at]);
            if (rates.length > 60) rates.shift();
        }
        data = next;
        render();
    })();
    try { await busy; }
    finally { busy = null; }
}
async function listFiles(r, cursors = []) {
    const seq = ++filesRequest;
    const result = await request('files', { key: r.key, cursor: cursors.at(-1) });
    if (seq !== filesRequest || tab !== 'files') return;
    text('filetitle', r.title + ' · ' + r.key);
    table('segments', ['开始时间', '队伍', '画面', '类型', '大小'], result.files.map(f => [
        new Date(f.startAt).toLocaleString('zh-CN'), 'UID ' + f.teamUid, streamName(f.stream),
        ({ archive: '留档', clip: '片段', test: '试录' })[f.kind] || f.kind, bytes(f.bytes),
    ]), '暂无录像。');
    lastFiles = { r, cursors, next: result.cursor };
    text('filepage', '第 ' + (cursors.length + 1) + ' 页');
    $('back').hidden = !cursors.length;
    $('more').hidden = !result.cursor;
    $('filelist').hidden = false;
    $('filelist').scrollIntoView({ block: 'nearest' });
}
$('more').onclick = run($('more'), () => listFiles(lastFiles.r, [...lastFiles.cursors, lastFiles.next]));
$('back').onclick = run($('back'), () => listFiles(lastFiles.r, lastFiles.cursors.slice(0, -1)));
function closeFiles() {
    filesRequest++;
    $('filelist').hidden = true;
}
$('closefiles').onclick = closeFiles;
async function preview(r) {
    if (previewing || $('review').open || $('remove').disabled) return;
    previewing = true;
    try { review = await request('preview', { key: r.key }); }
    finally { previewing = false; }
    if (!review.count) return message('此比赛已没有可清理的录像，请刷新列表。');
    text('range', review.title + ' · ' + review.key + '，共 ' + review.count + ' 个分片，' + bytes(review.bytes) + '。预览有效期 2 分钟。');
    if (review.count && tab === 'files') $('review').showModal();
}
$('cancel').onclick = () => $('review').close();
$('remove').onclick = run($('remove'), async () => {
    $('review').close();
    const result = await request('cleanup', { key: review.key, confirmation: review.confirmation });
    closeFiles();
    await inventory(true);
    message('已清理 ' + result.deleted + ' 个分片，失败或跳过 ' + result.failed + ' 个。' + (result.changed ? '清单已变化，请重新预览。' : '已关联的远端删除任务将在后台完成。'));
});
async function inventory(force = false) {
    if (!force && Date.now() - inventoryTime < 30000) return;
    if (loadingInventory) {
        await loadingInventory;
        if (!force) return;
    }
    loadingInventory = request('recordings');
    try { records = (await loadingInventory).contests; }
    finally { loadingInventory = null; }
    inventoryTime = Date.now();
    titles.clear();
    for (const record of records) titles.set(record.key, record.title);
    if (tab === 'overview' || tab === 'live') render();
    table('contests', ['比赛', '分片', '用量', '操作'], records.map(r => {
        const actions = node('div');
        actions.append(button('查看', () => listFiles(r)));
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
    const d = data.storage;
    text('destination', d.kind === 'external' ? '当前由服务器配置文件管理。' :
        d.kind ? [d.kind.toUpperCase(), d.host || 'AWS', d.root].join(' · ') : '当前只保存在本机。');
    $('settings').hidden = d.kind === 'external';
    figures('tasks', [['已复制', data.copied], ['等待处理', data.pending], ['失败待重试', data.failed]]);
    if (initialized || $('settings').hidden) return;
    initialized = true;
    form.kind.value = d.kind || 's3';
    fields();
    for (const key of ['host', 'port', 'region', 'user', 'root']) if (d[key]) form[key].value = d[key];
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
    text('configResult', '正在连接…');
    try {
        await request(action, { storage: config });
        text('configResult', action === 'test' ? '目录读取成功。尚未保存。' : '配置已保存，开始同步远端副本。');
        if (action === 'save') {
            form.password.value = '';
            initialized = false;
            await refresh();
        }
    } catch (e) { if (expired) message(e); else text('configResult', e.message); }
    finally { $('config').inert = false; }
};
function clearToken() {
    clearTimeout(tokenTimer);
    $('issued').hidden = true;
    $('token').value = '';
    text('copied', '');
}
$('hide').onclick = clearToken;
$('issue').onclick = run($('issue'), async () => {
    const { token } = await request('token');
    if (tab !== 'pair') return;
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
    const res = await request('diagnose');
    figures('diagnosis', [['Hydro 授权往返', Math.round(performance.now() - start) + ' ms'], ['媒体 UDP', res.udp ? '已监听' : '未监听'], ['磁盘', res.disk ? '可读取' : '异常']]);
});
$('speed').onclick = run($('speed'), async () => {
    const test = async body => {
        const start = performance.now();
        const res = await fetch('./speed', { method: 'POST', body, headers: { 'X-HCB-Admin': '1' }, signal: AbortSignal.timeout(30000) });
        if ([401, 403].includes(res.status)) expired = true;
        if (!res.ok) throw Error('测速未完成，请检查授权或稍后重试');
        const n = (await res.arrayBuffer()).byteLength;
        return bandwidth((body ? body.length : n) * 1000 / (performance.now() - start));
    };
    const blob = new Uint8Array(2 << 20);
    for (let i = 0; i < blob.length; i += 65536) crypto.getRandomValues(blob.subarray(i, i + 65536));
    figures('results', [['浏览器上传', await test(blob)], ['浏览器下载', await test()]]);
});
$('logout').onclick = run($('logout'), async () => {
    await request('logout');
    location.replace('../');
});
async function update(force = false) {
    message();
    await refresh();
    if (['overview', 'files', 'live'].includes(tab)) await inventory(force);
}
$('refresh').onclick = run($('refresh'), () => update(true));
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
    for (const section of document.querySelectorAll('section')) section.hidden = expired || section.dataset.panel !== tab;
    text('title', active.textContent);
    document.title = active.textContent + ' · HCB Relay';
    scrollTo(0, 0);
    update().catch(message);
}
window.addEventListener('hashchange', navigate);
window.addEventListener('pagehide', clearToken);
function tick() {
    if (document.hidden || expired) return;
    if (['overview', 'live', 'storage'].includes(tab)) refresh().catch(message);
    if (tab === 'overview' && !loadingInventory && Date.now() - inventoryTime >= 30000) inventory().catch(e => {
        inventoryTime = Date.now() - 20000;
        message(e);
    });
}
document.addEventListener('visibilitychange', tick);
setInterval(tick, 2500);
navigate();
