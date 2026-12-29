import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import type { HostCapacityStats, HostGpuStats, HostStats } from './ops-host-types';

const cacheMs = 1500;
const maxIntervalMs = 120_000;
const timeoutMs = 1200;
const percent = (part: number, total: number) => Math.round(part / total * 1000) / 10;
const valid = (value: number) => Number.isFinite(value) && value >= 0;
const text = (file: string) => fs.readFile(file, 'utf8').then(value => value.trim(), () => '');
const entries = (dir: string) => fs.readdir(dir).catch(() => [] as string[]);
const exists = (file: string) => fs.access(file).then(() => true, () => false);

function optional<T>(get: () => T): T | null {
    try { return get(); } catch { return null; }
}

// A hung mount or device must not keep other readings out of the response.
async function bounded<T>(work: Promise<T>): Promise<T | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>(resolve => { timer = setTimeout(resolve, timeoutMs, null); });
    try { return await Promise.race([work, timeout]); }
    catch { return null; }
    finally { clearTimeout(timer); }
}

// Workers behind a load balancer may report different machines. Never
// connect their histories or send the OS hostname in a JSON response.
function sourceLabel() {
    const label = process.env.HCB_HOST_LABEL?.trim();
    if (label && /^[\p{L}\p{N}_ -]{1,32}$/u.test(label)) return label;
    const hostname = optional(() => os.hostname());
    if (!hostname) return undefined;
    return '节点 ' + createHash('sha256').update(hostname).digest('hex').slice(0, 8);
}
const nodeLabel = sourceLabel();

function cpuCounters() {
    const cpus = os.cpus();
    if (!cpus.length) return null;
    let total = 0;
    let idle = 0;
    for (const cpu of cpus) {
        const { user, nice, sys, idle: free, irq } = cpu.times;
        total += user + nice + sys + free + irq;
        idle += free;
    }
    return { cores: cpus.length, total, idle, at: performance.now() };
}

let lastCpu: ReturnType<typeof cpuCounters> = null;
function readCpu(platform: string): HostStats['cpu'] {
    const previous = lastCpu;
    const now = lastCpu = optional(cpuCounters);
    const averages = platform === 'win32' ? null : optional(() => os.loadavg());
    const load = averages?.length === 3 && averages.every(valid)
        ? averages.map(value => Math.round(value * 100) / 100) as [number, number, number] : null;
    let usagePercent = null;
    const reasons: string[] = [];
    if (!now || !valid(now.total) || !valid(now.idle) || !now.total || now.idle > now.total) {
        lastCpu = null;
        reasons.push('无法读取 CPU 计时');
    } else if (!previous || now.at - previous.at > maxIntervalMs) reasons.push('等待下一次采样计算 CPU 使用率');
    else {
        const total = now.total - previous.total;
        const idle = now.idle - previous.idle;
        if (now.cores !== previous.cores || !(total > 0 && idle >= 0 && idle <= total)) {
            reasons.push('CPU 计时发生变化，等待重新采样');
        } else usagePercent = percent(total - idle, total);
    }
    if (!load) reasons.push('系统负载不可用');
    return { cores: now?.cores ?? null, usagePercent, load, reason: reasons.join('，') || null };
}

function unavailable(reason: string): HostCapacityStats {
    return { totalBytes: null, usedBytes: null, availableBytes: null, usagePercent: null, reason };
}

function readMemory(info: string | null): HostCapacityStats {
    const total = /^MemTotal:\s+(\d+)\s+kB$/m.exec(info ?? '');
    const available = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(info ?? '');
    const totalBytes = total ? Number(total[1]) * 1024 : optional(() => os.totalmem());
    const availableBytes = available ? Number(available[1]) * 1024 : optional(() => os.freemem());
    if (!totalBytes || !valid(totalBytes) || availableBytes === null || !valid(availableBytes) || availableBytes > totalBytes) {
        return unavailable('无法读取系统内存容量');
    }
    const usedBytes = totalBytes - availableBytes;
    return {
        totalBytes, availableBytes, usedBytes, usagePercent: percent(usedBytes, totalBytes),
        reason: available ? null : '按系统空闲内存估算，已用量可能包含可回收缓存',
    };
}

async function readDisk(): Promise<HostCapacityStats | null> {
    const stat = await fs.statfs('.');
    const size = stat.frsize || stat.bsize;
    const totalBytes = size * stat.blocks;
    const usedBytes = size * (stat.blocks - stat.bfree);
    const availableBytes = size * stat.bavail;
    if (!totalBytes || ![totalBytes, usedBytes, availableBytes].every(valid) || stat.bavail > stat.bfree) return null;
    return { totalBytes, usedBytes, availableBytes, usagePercent: percent(usedBytes, totalBytes), reason: null };
}

const nvidiaPaths = ['/usr/bin/nvidia-smi', '/usr/local/nvidia/bin/nvidia-smi', '/usr/lib/wsl/lib/nvidia-smi'] as const;
const netstat = '/usr/sbin/netstat';
function probe(file: typeof nvidiaPaths[number] | typeof netstat): Promise<string | null> {
    const args = file === netstat ? ['-ibn'] : [
        '--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu',
        '--format=csv,noheader,nounits',
    ];
    return new Promise(resolve => {
        execFile(file, args, {
            timeout: 850, killSignal: 'SIGKILL', maxBuffer: 128 * 1024, encoding: 'utf8',
            env: { LC_ALL: 'C', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
        }, (error, stdout) => resolve(error ? null : stdout));
    });
}

type Counters = { rx: bigint; tx: bigint };
async function networkCounters(platform: string) {
    const linux = platform === 'linux';
    const raw = linux ? await text('/proc/net/dev') : platform === 'darwin' ? await probe(netstat) : null;
    if (!raw) return null;
    const interfaces = new Map<string, Counters>();
    for (const line of raw.split('\n')) {
        const colon = line.lastIndexOf(':');
        const fields = (linux ? line.slice(colon + 1) : line).trim().split(/\s+/);
        // BSD netstat includes duplicate address rows and may omit the link address.
        if (linux ? colon < 0 : fields.length < 10 || !fields[2].startsWith('<Link#')) continue;
        const name = linux ? line.slice(0, colon).trim() : fields[0].replace(/\*$/, '');
        if (!name || /^lo\d*$/.test(name)) continue;
        const rx = linux ? fields[0] : fields.at(-5);
        const tx = linux ? fields[8] : fields.at(-2);
        if (!rx || !tx || !/^\d{1,20}$/.test(rx) || !/^\d{1,20}$/.test(tx)) return null;
        interfaces.set(name, { rx: BigInt(rx), tx: BigInt(tx) });
    }
    if (!interfaces.size) return null;
    let rx = 0n;
    let tx = 0n;
    for (const counters of interfaces.values()) {
        rx += counters.rx;
        tx += counters.tx;
    }
    return { rx, tx, interfaces, at: performance.now() };
}

let lastNetwork: Awaited<ReturnType<typeof networkCounters>> = null;
function readNetwork(now: typeof lastNetwork): HostStats['network'] {
    const previous = lastNetwork;
    lastNetwork = now;
    const data: HostStats['network'] = {
        rxBytes: now ? Number(now.rx) : null, txBytes: now ? Number(now.tx) : null,
        rxBytesPerSecond: null, txBytesPerSecond: null, reason: null,
    };
    if (!now) data.reason = '无法读取非回环网卡的流量计数';
    else if (!previous || now.at <= previous.at || now.at - previous.at > maxIntervalMs) {
        data.reason = '等待下一次采样计算网络速率';
    } else {
        const changed = now.interfaces.size !== previous.interfaces.size || [...now.interfaces].some(([name, current]) => {
            const prev = previous.interfaces.get(name);
            return !prev || current.rx < prev.rx || current.tx < prev.tx;
        });
        if (changed) data.reason = '网卡或计数器发生变化，等待重新采样';
        else {
            const seconds = (now.at - previous.at) / 1000;
            data.rxBytesPerSecond = Number(now.rx - previous.rx) / seconds;
            data.txBytesPerSecond = Number(now.tx - previous.tx) / seconds;
        }
    }
    return data;
}

function reading(value: string, min = 0, max = Number.MAX_SAFE_INTEGER, unit = 1): number | null {
    if (!/^-?\d+(?:\.\d+)?$/.test(value)) return null;
    const n = Number(value) * unit;
    return n >= min && n <= max ? n : null;
}

function gpu(name: string, usage: string, used: string, total: string, temp: string, nvidia: boolean): HostGpuStats {
    const model = /^[\p{L}\d .()+®™_-]{1,96}$/u.test(name) && !/\d+\.\d+\.\d+\.\d+/.test(name) ? name : '';
    const usagePercent = reading(usage, 0, 100);
    const unit = nvidia ? 1024 ** 2 : 1;
    const memoryTotalBytes = reading(total, 1, undefined, unit);
    const memoryUsedBytes = reading(used, 0, memoryTotalBytes ?? undefined, unit);
    const temperatureC = reading(temp, -273, 250, nvidia ? 1 : 0.001);
    const missing = [];
    if (!model) missing.push('型号');
    if (usagePercent === null) missing.push('使用率');
    if (memoryUsedBytes === null || memoryTotalBytes === null) missing.push('显存');
    if (temperatureC === null) missing.push('温度');
    return {
        model: model || (nvidia ? 'NVIDIA GPU' : 'GPU'), usagePercent, memoryUsedBytes, memoryTotalBytes, temperatureC,
        reason: missing.length ? `驱动未提供有效的${missing.join('、')}数据` : null,
    };
}

async function nvidiaCards() {
    const found = await Promise.all(nvidiaPaths.map(exists));
    const binary = nvidiaPaths.find((_, index) => found[index]);
    if (!binary) return [];
    const csv = await probe(binary);
    if (!csv) return null;
    const cards: HostGpuStats[] = [];
    for (const line of csv.split('\n')) {
        const values = line.split(',').map(field => field.trim().replace(/^"|"$/g, ''));
        if (values.length !== 5 || !values[0] || !values.slice(1).every(value =>
            /^-?\d+(?:\.\d+)?$|^\[[^\]]+\]$|^(?:N\/A|Not Supported)$/i.test(value))) continue;
        cards.push(gpu(values[0], values[1], values[2], values[3], values[4], true));
    }
    return cards.length ? cards : null;
}

async function drmCard(card: string) {
    const root = `/sys/class/drm/${card}/device`;
    const [vendor, device, name, usage, used, total, sensors] = await Promise.all([
        text(`${root}/vendor`), text(`${root}/device`), text(`${root}/product_name`),
        text(`${root}/gpu_busy_percent`), text(`${root}/mem_info_vram_used`), text(`${root}/mem_info_vram_total`),
        entries(`${root}/hwmon`),
    ]);
    if (!name && !vendor && !usage && !total) return null;
    const sensor = sensors.find(entry => /^hwmon\d+$/.test(entry));
    const temp = sensor ? await text(`${root}/hwmon/${sensor}/temp1_input`) : '';
    const brand = ({ '0x1002': 'AMD', '0x8086': 'Intel', '0x10de': 'NVIDIA' } as Record<string, string>)[vendor] || 'GPU';
    const model = name || (/^0x[\da-f]{4}$/i.test(device) ? `${brand} (PCI ${device})` : '');
    return { vendor, stats: gpu(model, usage, used, total, temp, false) };
}

async function drmCards() {
    const names = await entries('/sys/class/drm');
    return Promise.all(names.filter(name => /^card\d+$/.test(name)).map(drmCard));
}

async function readGpus(): Promise<Pick<HostStats, 'gpus' | 'gpuReason'>> {
    const [nvidia, devices] = await Promise.all([bounded(nvidiaCards()), bounded(drmCards())]);
    const gpus = [...(nvidia ?? [])];
    for (const device of devices ?? []) {
        if (device && (device.vendor !== '0x10de' || !nvidia?.length)) gpus.push(device.stats);
    }
    const reasons = [];
    if (!nvidia) reasons.push('nvidia-smi 读取失败或超时');
    if (!devices) reasons.push('系统显卡驱动读取失败或超时');
    if (!gpus.length && !reasons.length) reasons.push('未检测到可访问的显卡或驱动未提供监控数据');
    return { gpus, gpuReason: reasons.join('，') || null };
}

// A standard cgroup v2 mount reports the quota for this process's own group.
// Keep those limits separate from host counters and never return a cgroup path.
async function containerScope() {
    const [docker, podman, systemd, cgroup] = await Promise.all([
        exists('/.dockerenv'), exists('/run/.containerenv'), exists('/run/systemd/container'), text('/proc/self/cgroup'),
    ]);
    if (!(process.env.container || process.env.KUBERNETES_SERVICE_HOST || docker || podman || systemd
        || /\b(?:docker|kubepods|lxc|crio|containerd|libpod)[./-]/.test(cgroup))) return false;
    const note = '容器中只能读取当前环境可见的指标，CPU、内存和运行时间可能来自宿主机，磁盘和网络可能仅覆盖容器。';
    const group = /^0::(\/[\w./-]*)$/m.exec(cgroup)?.[1];
    if (!group || group.split('/').some(part => part === '..' || part === '.')) return note;
    const root = '/sys/fs/cgroup' + (group === '/' ? '' : group);
    const [cpu, memory, current] = await Promise.all([
        text(root + '/cpu.max'), text(root + '/memory.max'), text(root + '/memory.current'),
    ]);
    const parts: string[] = [];
    const quota = /^(\d+)\s+(\d+)$/.exec(cpu);
    if (quota && reading(quota[1], 1) && reading(quota[2], 1)) {
        const cores = Number(quota[1]) / Number(quota[2]);
        parts.push('CPU 配额 ' + Number(cores.toPrecision(4)) + ' 核');
    }
    const max = reading(memory, 1), used = reading(current);
    if (max) {
        const mib = (bytes: number) => Math.round(bytes / 1024 ** 2 * 10) / 10 + ' MiB';
        parts.push('内存上限 ' + mib(max) + (used === null ? '' : '，当前占用 ' + mib(used) + '（含缓存）'));
    }
    return parts.length ? note + '当前控制组 · ' + parts.join('，') + '。' : note;
}

async function sample(): Promise<HostStats> {
    const sampledAt = Date.now();
    const platform = os.platform();
    const linux = platform === 'linux';
    const cpu = readCpu(platform);
    const uptime = optional(() => os.uptime());
    const uptimeSeconds = uptime !== null && valid(uptime) ? Math.floor(uptime) : null;
    const [memory, disk, network, graphics, container] = await Promise.all([
        linux ? bounded(text('/proc/meminfo')) : null,
        bounded(readDisk()), bounded(networkCounters(platform)),
        linux ? readGpus() : null,
        linux ? bounded(containerScope()) : false,
    ]);
    const notes = [];
    if (container) notes.push(container);
    if (container === null) notes.push('无法判断当前进程是否运行于容器中。');
    if (uptimeSeconds === null) notes.push('无法读取系统运行时间。');
    return {
        sampledAt, nodeLabel, uptimeSeconds, platform, scope: container ? 'container' : 'system', scopeNote: notes.join('') || null,
        cpu, memory: readMemory(memory), disk: disk ?? unavailable('无法读取 Hydro 所在文件系统的容量'),
        network: readNetwork(network),
        ...(graphics ?? { gpus: [], gpuReason: '当前平台不支持显卡监控' }),
    };
}

let cached: HostStats | undefined;
let cachedAt = -Infinity;
let pending: Promise<HostStats> | undefined;

/** Demand-driven. All operators in this Hydro worker share a sample and its rate baselines. */
export async function readHostStats(): Promise<HostStats> {
    if (pending) return pending;
    if (cached && performance.now() - cachedAt < cacheMs) return cached;
    pending = sample();
    try {
        cached = await pending;
        cachedAt = performance.now();
        return cached;
    } finally { pending = undefined; }
}
