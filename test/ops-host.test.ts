import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
    files: new Map<string, string>(), dirs: new Map<string, string[]>(),
    hostname: vi.fn(), execFile: vi.fn(), statfs: vi.fn(), cpus: vi.fn(), uptime: vi.fn(), platform: vi.fn(),
    loadavg: vi.fn(), totalmem: vi.fn(), freemem: vi.fn(),
}));
vi.mock('node:os', () => ({ default: host }));
vi.mock('node:child_process', () => ({ execFile: host.execFile }));
vi.mock('node:fs/promises', () => ({
    statfs: host.statfs,
    readFile: async (path: string) => {
        if (!host.files.has(path)) throw Error(`EACCES ${path}`);
        return host.files.get(path);
    },
    readdir: async (path: string) => {
        if (!host.dirs.has(path)) throw Error(`EACCES ${path}`);
        return host.dirs.get(path);
    },
    access: async (path: string) => {
        if (!host.files.has(path)) throw Error(`ENOENT ${path}`);
    },
}));

const start = 1_800_000_000_000;
let readHostStats: typeof import('../lib/ops-host').readHostStats;
function cpu(user: number, idle: number) {
    host.cpus.mockReturnValue([{ times: { user, idle, nice: 0, sys: 0, irq: 0 } }]);
}
function net(name: string, rx: number | string, tx: number) {
    return `  ${name}:${rx} 50 0 0 0 0 0 0 ${tx} 20 0 0 0 0 0 0`;
}
function stdout(output: string) {
    host.execFile.mockImplementation((_file, _args, _options, done) => done(null, output));
}
async function next() {
    vi.advanceTimersByTime(2000);
    return readHostStats();
}

beforeEach(async () => {
    vi.resetModules();
    vi.resetAllMocks();
    vi.stubEnv('container', undefined);
    vi.stubEnv('HCB_HOST_LABEL', undefined);
    host.hostname.mockReturnValue('private.venue.machine');
    vi.stubEnv('KUBERNETES_SERVICE_HOST', undefined);
    vi.useFakeTimers({ now: start });
    host.files.clear();
    host.dirs.clear();
    host.platform.mockReturnValue('linux');
    cpu(20, 80);
    host.uptime.mockReturnValue(123.9);
    host.loadavg.mockReturnValue([0.25, 2, 0.35]);
    host.totalmem.mockReturnValue(1000);
    host.freemem.mockReturnValue(250);
    host.statfs.mockResolvedValue({ bsize: 10, blocks: 100, bfree: 30, bavail: 25 });
    host.files.set('/proc/meminfo', 'MemTotal:  1000 kB\nMemFree:   80 kB\nMemAvailable: 200 kB\n');
    host.files.set('/proc/net/dev', [net('lo', 700, 800), net('eth0', 300, 200), net('eth1', 40, 30)].join('\n'));
    ({ readHostStats } = await import('../lib/ops-host'));
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

describe('Hydro host readings', () => {
    it('coalesces callers and measures non-loopback traffic and CPU over a real interval', async () => {
        const [first, other] = await Promise.all([readHostStats(), readHostStats()]);
        expect(other).toBe(first);
        expect(await readHostStats()).toBe(first);
        expect(host.statfs).toHaveBeenCalledTimes(1);
        expect(host.execFile).not.toHaveBeenCalled();
        expect(first).toMatchObject({
            sampledAt: start, uptimeSeconds: 123, scope: 'system', scopeNote: null,
            cpu: { cores: 1, load: [0.25, 2, 0.35], usagePercent: null, reason: expect.stringContaining('下一次') },
            memory: { totalBytes: 1024000, availableBytes: 204800, usedBytes: 819200, usagePercent: 80, reason: null },
            disk: { totalBytes: 1000, availableBytes: 250, usedBytes: 700, usagePercent: 70, reason: null },
            network: { rxBytes: 340, txBytes: 230, rxBytesPerSecond: null, txBytesPerSecond: null, reason: expect.stringContaining('下一次') },
            gpus: [], gpuReason: expect.stringContaining('显卡'),
        });
        cpu(25, 95);
        host.files.set('/proc/net/dev', [net('eth1', 50, 40), net('eth0', 400, 300)].join('\n'));
        const second = await next();
        expect(second.sampledAt).toBe(start + 2000);
        expect(second.cpu).toMatchObject({ usagePercent: 25, reason: null });
        expect(second.network).toEqual({ rxBytes: 450, txBytes: 340, rxBytesPerSecond: 55, txBytesPerSecond: 55, reason: null });
        expect(JSON.stringify(second)).not.toMatch(/eth0|eth1|\/(proc|sys|usr)/);
    });

    it('distinguishes genuine idle readings from restarts, topology changes and stale baselines', async () => {
        await readHostStats();
        cpu(20, 100);
        const idle = await next();
        expect(idle.cpu.usagePercent).toBe(0);
        expect(idle.network.rxBytesPerSecond).toBe(0);
        cpu(2, 5);
        // The aggregate is still increasing, even though one interface restarted.
        host.files.set('/proc/net/dev', [net('eth0', 5, 10), net('eth1', 800, 800)].join('\n'));
        const reset = await next();
        expect(reset.cpu.usagePercent).toBeNull();
        expect(reset.network).toMatchObject({ rxBytesPerSecond: null, txBytesPerSecond: null, reason: expect.stringContaining('重新采样') });
        host.files.set('/proc/net/dev', net('eth2', 50000, 50000));
        expect((await next()).network.rxBytesPerSecond).toBeNull();
        vi.advanceTimersByTime(180_000);
        cpu(100, 200);
        const stale = await readHostStats();
        expect(stale.cpu.usagePercent).toBeNull();
        expect(stale.network.rxBytesPerSecond).toBeNull();
    });

    it('retains single-byte differences in large kernel counters', async () => {
        host.files.set('/proc/net/dev', net('eth0', '9007199254740992', 1));
        await readHostStats();
        host.files.set('/proc/net/dev', net('eth0', '9007199254740993', 3));
        expect((await next()).network).toMatchObject({ rxBytesPerSecond: 0.5, txBytesPerSecond: 1 });
    });

    it('restarts sampling after incomplete kernel counters without inventing a zero rate', async () => {
        await readHostStats();
        host.files.set('/proc/net/dev', [net('eth0', 12, 13), net('eth1', 'N/A', 300)].join('\n'));
        const broken = await next();
        expect(broken.network).toMatchObject({ rxBytes: null, txBytes: null, reason: expect.any(String) });
        host.files.set('/proc/net/dev', [net('eth0', 750, 700), net('eth1', 100, 300)].join('\n'));
        expect((await next()).network).toMatchObject({ rxBytes: 850, rxBytesPerSecond: null, reason: expect.stringContaining('下一次') });
    });

    it('uses macOS link rows once, including rows without addresses', async () => {
        host.platform.mockReturnValue('darwin');
        stdout([
            'lo0 16384 <Link#1> 4 0 500 3 0 600 0',
            'en0 1500 <Link#2> 00:11:22:33:44:55 4 0 70 1 0 50 0',
            'en0 1500 192.0.2 192.0.2.8 4 - 70 1 - 50 -',
            'utun0 1500 <Link#3> 4 0 12 3 0 9 0',
        ].join('\n'));
        const stats = await readHostStats();
        expect(stats.network).toMatchObject({ rxBytes: 82, txBytes: 59 });
        expect(stats.memory).toMatchObject({ usedBytes: 750, totalBytes: 1000, reason: expect.stringContaining('可回收缓存') });
        expect(stats.gpuReason).toContain('不支持');
        expect(JSON.stringify(stats)).not.toMatch(/192\.0\.2|00:11|utun0/);
        expect(host.execFile).toHaveBeenCalledWith('/usr/sbin/netstat', ['-ibn'], expect.objectContaining({ timeout: expect.any(Number) }), expect.any(Function));
    });

    it('merges NVIDIA and Linux DRM readings, converts units and preserves gaps', async () => {
        host.files.set('/usr/bin/nvidia-smi', '');
        stdout('NVIDIA RTX 6000, 43, 512, 8192, 69\nNVIDIA L4, [N/A], 0, 23034, [Not Supported]\n');
        const drm = '/sys/class/drm';
        host.dirs.set(drm, ['card0', 'card0-DP-1', 'card1']);
        host.files.set(`${drm}/card0/device/vendor`, '0x10de');
        const amd = `${drm}/card1/device`;
        host.files.set(`${amd}/vendor`, '0x1002');
        host.files.set(`${amd}/product_name`, 'AMD Radeon PRO W6600');
        host.files.set(`${amd}/gpu_busy_percent`, '0');
        host.files.set(`${amd}/mem_info_vram_used`, '200');
        host.files.set(`${amd}/mem_info_vram_total`, '300');
        host.dirs.set(`${amd}/hwmon`, ['hwmon2']);
        host.files.set(`${amd}/hwmon/hwmon2/temp1_input`, '42500');
        const result = await readHostStats();
        expect(result.gpuReason).toBeNull();
        expect(result.gpus).toEqual([
            { model: 'NVIDIA RTX 6000', usagePercent: 43, memoryUsedBytes: 512 * 1024 ** 2, memoryTotalBytes: 8192 * 1024 ** 2, temperatureC: 69, reason: null },
            { model: 'NVIDIA L4', usagePercent: null, memoryUsedBytes: 0, memoryTotalBytes: 23034 * 1024 ** 2, temperatureC: null, reason: expect.stringMatching(/使用率.*温度/) },
            { model: 'AMD Radeon PRO W6600', usagePercent: 0, memoryUsedBytes: 200, memoryTotalBytes: 300, temperatureC: 42.5, reason: null },
        ]);
        const [command, args, options] = host.execFile.mock.calls[0];
        expect(command).toBe('/usr/bin/nvidia-smi');
        expect(args).toContain('--format=csv,noheader,nounits');
        expect(options.shell).toBeFalsy();
        expect(options.timeout).toBeLessThan(1500);
    });

    it('reports the container scope without publishing cgroups, device paths, addresses or errors', async () => {
        host.files.set('/proc/self/cgroup', '0::/kubepods.slice/private-workload');
        host.files.set('/usr/bin/nvidia-smi', '');
        host.execFile.mockImplementation((_file, _args, _options, done) => done(Error('private error /home/alice 192.0.2.8'), ''));
        const root = '/sys/class/drm/card0/device';
        host.dirs.set('/sys/class/drm', ['card0']);
        host.files.set(`${root}/vendor`, '0x10de');
        host.files.set(`${root}/product_name`, '/home/alice/192.0.2.8');
        host.files.set(`${root}/gpu_busy_percent`, '101');
        host.files.set(`${root}/mem_info_vram_used`, '-1');
        host.statfs.mockRejectedValue(Error('private error /home/alice'));
        host.files.delete('/proc/net/dev');
        const result = await readHostStats();
        expect(result.scope).toBe('container');
        expect(result.scopeNote).toContain('宿主机');
        expect(result.disk).toMatchObject({ totalBytes: null, usagePercent: null, reason: expect.any(String) });
        expect(result.network).toMatchObject({ rxBytes: null, txBytes: null, reason: expect.any(String) });
        expect(result.gpus[0]).toMatchObject({ usagePercent: null, memoryUsedBytes: null, temperatureC: null, reason: expect.any(String) });
        expect(result.gpuReason).toContain('nvidia-smi');
        expect(JSON.stringify(result)).not.toMatch(/private|kubepods|alice|192\.0\.2|\/(proc|sys|home|usr)/);
    });

    it('separates cgroup v2 CPU and memory limits from the host readings', async () => {
        host.files.set('/.dockerenv', '');
        host.files.set('/proc/self/cgroup', '0::/');
        host.files.set('/sys/fs/cgroup/cpu.max', '150000 100000');
        host.files.set('/sys/fs/cgroup/memory.max', '1073741824');
        host.files.set('/sys/fs/cgroup/memory.current', '805306368');
        host.files.set('/proc/meminfo', 'MemTotal:  33554432 kB\nMemAvailable: 16777216 kB');
        const stats = await readHostStats();
        expect(stats.scope).toBe('container');
        expect(stats.scopeNote).toContain('CPU 配额 1.5 核，内存上限 1024 MiB，当前占用 768 MiB（含缓存）');
        expect(stats.memory.totalBytes).toBe(32 * 1024 ** 3);
        expect(stats.cpu.cores).toBe(1);
        host.files.set('/sys/fs/cgroup/cpu.max', 'max 100000');
        host.files.set('/sys/fs/cgroup/memory.max', 'max');
        expect((await next()).scopeNote).not.toMatch(/CPU 配额|内存上限|当前占用/);
    });

    it('reports only a safe, readable container limit, never the internal path', async () => {
        host.files.set('/proc/self/cgroup', '0::/kubepods.slice/private-group');
        const root = '/sys/fs/cgroup/kubepods.slice/private-group';
        host.files.set(root + '/cpu.max', '300000 0');
        host.files.set(root + '/memory.max', '268435456');
        const stats = await readHostStats();
        expect(stats.scopeNote).toContain('内存上限 256 MiB');
        expect(stats.scopeNote).not.toMatch(/private|kubepods|CPU 配额|当前占用/);
        host.files.set('/proc/self/cgroup', '0::/kubepods.slice/../../outside');
        host.files.set('/sys/fs/cgroup/kubepods.slice/../../outside/memory.max', '268435456');
        expect((await next()).scopeNote).not.toContain('内存上限');
    });

    it('bounds a stalled filesystem and command while preserving other measurements', async () => {
        host.files.set('/.dockerenv', '');
        host.files.set('/usr/bin/nvidia-smi', '');
        host.dirs.set('/sys/class/drm', ['card0']);
        host.files.set('/sys/class/drm/card0/device/vendor', '0x1002');
        host.files.set('/sys/class/drm/card0/device/device', '0x73bf');
        host.files.set('/sys/class/drm/card0/device/gpu_busy_percent', '22');
        host.statfs.mockImplementationOnce(() => new Promise(() => {}));
        host.execFile.mockImplementationOnce(() => {});
        const pending = readHostStats();
        await vi.advanceTimersByTimeAsync(1500);
        const result = await pending;
        expect(result.scope).toBe('container');
        expect(result.disk.usedBytes).toBeNull();
        expect(result.gpuReason).toContain('超时');
        expect(result.gpus[0]).toMatchObject({ model: 'AMD (PCI 0x73bf)', usagePercent: 22 });
        expect(result.network.rxBytes).toBe(340);
        stdout('NVIDIA L4, 25, 512, 23034, 52');
        const recovered = await next();
        expect(recovered.disk.usedBytes).toBe(700);
        expect(recovered.gpus[0].usagePercent).toBe(25);
        expect(recovered.gpuReason).toBeNull();
    });

    it('does not invent values on unsupported systems or for invalid counters', async () => {
        host.platform.mockReturnValue('win32');
        host.statfs.mockResolvedValue({ bsize: 4096, blocks: 0, bfree: 0, bavail: 0 });
        host.cpus.mockReturnValue([]);
        host.totalmem.mockReturnValue(0);
        host.uptime.mockImplementation(() => { throw Error('private'); });
        const result = await readHostStats();
        expect(result.cpu).toMatchObject({ cores: null, usagePercent: null, load: null, reason: expect.any(String) });
        expect(result.memory.usagePercent).toBeNull();
        expect(result.disk.usagePercent).toBeNull();
        expect(result.uptimeSeconds).toBeNull();
        expect(result.scopeNote).toContain('运行时间');
        expect(result.network.rxBytes).toBeNull();
    });
});

it('identifies the source across workers without exposing a private hostname or an invalid label', async () => {
    const first = (await readHostStats()).nodeLabel;
    expect(first).toMatch(/^节点 [a-f0-9]{8}$/);
    vi.stubEnv('HCB_HOST_LABEL', 'https://private.venue.machine');
    vi.resetModules();
    expect((await (await import('../lib/ops-host')).readHostStats()).nodeLabel).toBe(first);
    vi.stubEnv('HCB_HOST_LABEL', '主场馆 Hydro-02');
    vi.resetModules();
    expect((await (await import('../lib/ops-host')).readHostStats()).nodeLabel).toBe('主场馆 Hydro-02');
});
