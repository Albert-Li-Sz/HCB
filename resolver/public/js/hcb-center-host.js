// Render only samples returned by the server. Keep gaps when the tab was in
// the background or a counter was unavailable. No readings persist on disk.
import { detailTable } from './hydro-workspace-table.js';

const decimal = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const percent = n => Number.isFinite(n) ? decimal.format(n) + '%' : '—';
const rate = n => Number.isFinite(n) ? bytes(n) + '/s' : '—';
const windowMs = 4 * 60_000;
export const hostInterval = 4000;

export function bytes(n) {
    if (!Number.isFinite(n) || n < 0) return '—';
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
    let i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return decimal.format(n) + ' ' + units[i];
}

function duration(seconds) {
    if (!Number.isFinite(seconds)) return '—';
    const minutes = Math.floor(seconds / 60);
    return (minutes >= 1440 ? Math.floor(minutes / 1440) + ' 天 ' : '') +
        Math.floor(minutes / 60) % 24 + ' 小时 ' + minutes % 60 + ' 分钟';
}

function svgElement(tag, attrs) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
}

function plot(samples, read, label, format) {
    const values = samples.map(read);
    const known = values.filter(Number.isFinite);
    if (!known.length) return null;
    const peak = Math.max(...known);
    const top = format === percent ? 100 : Math.max(peak, 1);
    const start = samples[0].sampledAt;
    const end = samples.at(-1).sampledAt;
    const span = Math.max(end - start, 1);
    const description = label + '趋势，' + known.length + ' 次有效采样，最低 ' +
        format(Math.min(...known)) + '，最高 ' + format(peak);
    const svg = svgElement('svg', {
        viewBox: '0 0 300 48', preserveAspectRatio: 'none', role: 'img', 'aria-label': description,
    });
    const title = svgElement('title', {});
    title.textContent = description;
    svg.append(title, svgElement('path', { class: 'hc-grid', d: 'M0 4H300 M0 24H300 M0 44H300' }));
    let line = '', firstX, lastX, lastY;
    function finish() {
        if (!line) return;
        if (firstX !== lastX) {
            svg.append(svgElement('path', { class: 'hc-area', d: line + 'V44H' + firstX + 'Z' }),
                svgElement('path', { class: 'hc-curve', d: line }));
        }
        svg.append(svgElement('circle', { cx: lastX, cy: lastY, r: 2.6 }));
        line = '';
    }
    for (let i = 0; i < samples.length; i++) {
        const n = values[i];
        if (i && samples[i].sampledAt - samples[i - 1].sampledAt > 2.5 * hostInterval) finish();
        if (!Number.isFinite(n)) { finish(); continue; }
        lastX = (296 - 292 * (end - samples[i].sampledAt) / span).toFixed(2);
        lastY = (44 - 40 * n / top).toFixed(2);
        if (!line) firstX = lastX;
        line += (line ? 'L' : 'M') + lastX + ' ' + lastY;
    }
    finish();
    return svg;
}

export function hostRenderer(clock) {
    const $ = key => document.getElementById('hc-' + key);
    const samples = [];

    function metric(label, kind, read, note, reason, format = percent) {
        const box = document.createElement('div');
        box.className = 'hc-metric hc-' + kind;
        const row = document.createElement('div');
        row.className = 'hc-line';
        const heading = document.createElement('h3');
        heading.textContent = label;
        const value = document.createElement('strong');
        value.className = 'hc-end';
        value.textContent = format(read(samples.at(-1)));
        row.append(heading, value);
        box.append(row);
        const chart = plot(samples, read, label, format);
        if (chart) box.append(chart);
        for (const text of [note, reason]) {
            if (!text) continue;
            const caption = document.createElement('div');
            caption.className = 'hc-note';
            caption.textContent = text;
            box.append(caption);
        }
        return box;
    }

    return ({ host, hostReason, systemAdmin }) => {
        $('host-error').textContent = hostReason || '';
        if (!systemAdmin || !host) {
            if (!systemAdmin) samples.length = 0;
            $('sample').textContent = '暂无采样';
            $('scope').textContent = '';
            $('metrics').replaceChildren();
            $('system').replaceChildren();
            if (!hostReason) $('host-error').textContent = '暂时无法读取服务器状态。';
            return;
        }
        const { sampledAt, scope, platform, uptimeSeconds, cpu, memory, disk, gpus, gpuReason, network } = host;
        const previous = samples.at(-1);
        if (previous && (previous.nodeLabel !== host.nodeLabel || previous.scope !== scope || previous.platform !== platform))
            samples.length = 0;
        if (samples.at(-1)?.sampledAt >= sampledAt) {
            if (samples.at(-1).sampledAt === sampledAt) samples.pop();
            else samples.length = 0;
        }
        samples.push(host);
        while (sampledAt - samples[0].sampledAt > windowMs || samples.length > 120) samples.shift();

        $('sample').textContent = '采样于 ' + clock(sampledAt);
        $('scope').textContent = (host.nodeLabel ? 'Hydro · ' + host.nodeLabel + ' · ' : '') + (scope === 'container' ? '容器可见范围' : '系统可见范围') +
            ' · 每 4 秒采样 · 近 4 分钟共 ' + samples.length + ' 次';
        const capacity = data => '已用 ' + bytes(data.usedBytes) + ' / ' + bytes(data.totalBytes) +
            ' · 可用 ' + bytes(data.availableBytes);
        const cards = [
            metric('CPU', 'cpu', r => r.cpu.usagePercent, (cpu.cores ?? '—') + ' 个逻辑核心', cpu.reason),
            metric('内存', 'memory', r => r.memory.usagePercent, capacity(memory), memory.reason),
            metric('硬盘', 'disk', r => r.disk.usagePercent, capacity(disk), disk.reason),
        ];
        gpus.forEach((gpu, index) => {
            const temperature = Number.isFinite(gpu.temperatureC) ? decimal.format(gpu.temperatureC) + ' °C' : '—';
            cards.push(metric('显卡 ' + (gpus.length > 1 ? (index + 1) + ' · ' : '') + gpu.model, 'gpu',
                r => r.gpus[index]?.model === gpu.model ? r.gpus[index].usagePercent : null,
                '显存 ' + bytes(gpu.memoryUsedBytes) + ' / ' + bytes(gpu.memoryTotalBytes) + ' · 温度 ' + temperature,
                gpu.reason));
        });
        if (!gpus.length) cards.push(metric('显卡', 'gpu', () => null, '', gpuReason || '未获取到显卡数据'));
        cards.push(
            metric('网络接收', 'rx', r => r.network.rxBytesPerSecond, '累计接收 ' + bytes(network.rxBytes), network.reason, rate),
            metric('网络发送', 'tx', r => r.network.txBytesPerSecond, '累计发送 ' + bytes(network.txBytes), network.reason, rate),
        );
        $('metrics').replaceChildren(...cards);
        const rows = [
            ['系统', platform + ' · 已运行 ' + duration(uptimeSeconds)],
            ['平均负载', (cpu.load ? cpu.load.join(' / ') : '—') + '（1 / 5 / 15 分钟）'],
            ['统计范围', '硬盘统计 Hydro 工作目录所在的文件系统，网络统计可见的非回环接口。'],
        ];
        if (host.scopeNote) rows.push(['采样说明', host.scopeNote]);
        if (gpus.length && gpuReason) rows.push(['显卡说明', gpuReason]);
        $('system').replaceChildren(detailTable(rows, '系统与采样范围'));
    };
}
