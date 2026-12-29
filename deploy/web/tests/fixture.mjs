// Strict in-memory transport for the embedded UI. Every URL is intercepted.
// It never contacts a controller, opens sockets, sends multicast or writes disks.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const origin = 'http://127.0.0.1:8090';
const random = () => randomBytes(32).toString('hex');
export const output = fileURLToPath(new URL('../../../test-output/deploy-next/console/', import.meta.url));
export const G = 1024 ** 3;
export const contest = { server: 'http://10.20.0.3/d/system', tid: '68ea00000000000000000000', siteId: 'main' };
export const plan = {
    start: '10.20.4.1', end: '10.20.7.240', prefix: 21, gateway: '10.20.0.1',
    dns: ['10.20.0.1'], hostIP: '10.20.0.3', hostPrefix: 'HCB-A', exclude: [],
};
export const installed = index => `10.20.${4 + Math.floor(index / 256)}.${index % 256}`;
const mac = index => '02:10:20:00:' + index.toString(16).padStart(4, '0').replace(/^../, '$&:');
export const machineID = index => 'PC-' + mac(index).toUpperCase().replaceAll(':', '');
export function machine(index, now) {
    const tmp = index + 99;
    return {
        machineId: machineID(index), order: index, source: `10.20.${Math.floor(tmp / 256)}.${tmp % 256}`,
        mac: mac(index), serial: 'LAB-' + String(index).padStart(4, '0'),
        cpu: 'Intel Core i5', ram: 16 * G, firmware: 'UEFI', nic: 'enp3s0',
        disks: [{ name: '/dev/nvme0n1', model: 'NVMe SSD', serial: 'SSD-' + String(index).padStart(6, '0'), size: 512 * G, sector: 512 }],
        seenAt: now - index % 30 * 1000, revision: 1, disk: {}, network: {}, state: 'pending', report: {},
    };
}

export function makeState(count = 800) {
    const now = Date.now();
    return {
        revision: 1, deployURL: 'http://10.20.0.2:8090', pxe: true, trustedLAN: true, demo: true, httpBytesPerSecond: 100 * 1024 ** 2,
        images: [
            { id: 'iso01', name: 'contest.iso', kind: 'iso', size: 8 * G, sha256: '0123456789abcdef'.repeat(4) },
            { id: 'img01', name: 'reference.hcbimg', kind: 'clone', size: 11 * G, diskBytes: 512 * G, sector: 512, sha256: 'feda43210987bc65'.repeat(4) },
        ],
        batches: [], machines: Array.from({ length: count }, (_, i) => machine(i + 1, now)),
        pairings: [], activity: [],
    };
}

export function batch(now = Date.now()) {
    return {
        id: 'batch-1', imageId: 'iso01', area: 'A', name: '主场馆 A 区', ...contest, pool: { ...plan, mode: 'sequential' },
        state: 'draft', group: '239.192.0.1:8091', joinSeconds: 60, bytesPerSecond: 50 * 1024 ** 2,
        createdAt: now, expiresAt: 0, minutes: 120,
    };
}

export function assigned(m, b, t) {
    return {
        ...m, state: 'staged', batchId: b.id, revision: m.revision + 1,
        hostname: `HCB-A-${String(m.order).padStart(3, '0')}`,
        disk: t?.disk || m.disks[0], seat: t?.seat || '',
        network: ['keep', 'dhcp', 'seat-dynamic'].includes(b.pool.mode)
            ? { mode: b.pool.mode === 'keep' ? 'keep' : 'dhcp', hostIP: b.pool.hostIP }
            : { mode: 'static', address: (t?.ip || installed(m.order)) + '/21', gateway: plan.gateway, dns: plan.dns, hostIP: plan.hostIP },
    };
}

export function activeState(count = 800) {
    const data = makeState(count);
    const now = Date.now();
    const b = { ...batch(), expiresAt: now + 7_200_000, state: 'active', stream: 'sending', streamBytes: 5 * G };
    data.batches = [b];
    data.machines = data.machines.map(m => {
        const phase = m.order % 5 ? 'multicast' : 'repair';
        const bytes = 5 * G - (m.order % 19) * 40 * 1024 ** 2;
        return { ...assigned(m, b), state: 'approved', report: { phase, bytes, total: 8 * G } };
    });
    return data;
}

export function mixedState() {
    const data = activeState();
    const b = data.batches[0];
    for (const m of data.machines) {
        const token = m.order % 16;
        if (token === 0) Object.assign(m, machine(m.order, Date.now()));
        else if (token === 3) {
            m.state = 'failed';
            m.report = { phase: 'failed', retryable: true, message: '镜像校验失败，请检查装机网连接。' };
            m.retryUntil = Date.now() + 900_000;
        } else if (token === 4 || token === 5) {
            m.state = 'installing';
            m.report = { phase: token === 4 ? 'installing' : 'rebooting' };
            m.claimedAt = Date.now() - 15_000;
        } else if ([1, 6, 7, 8, 9, 14, 15].includes(token)) {
            m.state = 'done';
            m.report = { phase: 'ready', ip: installed(m.order), checks: [
                { name: '网络连通', ok: true, detail: '已连接比赛网站' },
                { name: '地址确认', ok: true, detail: installed(m.order) },
                { name: 'Agent', ok: true, detail: '运行中' },
            ] };
            m.enrollment = 'delivered';
            m.claimedAt = Date.now() - 25_000;
        }
        if (m.state !== 'pending') {
            m.seat = 'A-' + String(m.order).padStart(2, '0');
            if (m.state !== 'done') {
                m.enrollment = 'pending';
                m.enrollmentExpires = b.expiresAt;
            }
        } else {
            delete m.batchId;
            delete m.hostname;
        }
    }
    return data;
}

export async function launch() {
    await mkdir(output, { recursive: true });
    const configured = process.env.HCB_BROWSER;
    return chromium.launch({
        ...(configured ? { executablePath: configured } : existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' }),
        args: ['--disable-background-networking'],
    });
}

export async function fixture(browser, data = makeState(), options = {}) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', ...options });
    page.setDefaultTimeout(6000);
    const state = { key: random(), pairKey: random(), data, errors: [], requests: [], etags: 0 };
    page.on('pageerror', error => state.errors.push(error.message));
    page.on('console', message => {
        const value = message.text();
        if (value.includes(state.key) || value.includes(state.pairKey)) state.errors.push('credential leak');
        if (/content security policy|uncaught|refused to/i.test(value)) state.errors.push('browser error or CSP violation');
    });
    await page.route('**/*', async route => {
        try {
            const request = route.request();
            const url = new URL(request.url());
            assert.equal(url.origin, origin);
            assert.equal(url.search, '');
            if (!url.pathname.startsWith('/v1/admin/')) {
                assert.ok(/^\/(?:[a-z]+\.js|console\.css|brand\.png)?$/.test(url.pathname));
                const path = fileURLToPath(new URL('..' + (url.pathname === '/' ? '/index.html' : url.pathname), import.meta.url));
                return await route.fulfill({
                    path, headers: {
                        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
                    },
                });
            }
            const endpoint = url.pathname.slice('/v1/admin/'.length);
            if (request.headers().authorization !== 'Bearer ' + state.key || state.unauthorized) return await route.fulfill({ status: 401, json: {} });
            assert.equal(request.headers().cookie, undefined);
            if (endpoint === 'state') {
                assert.equal(request.method(), 'GET');
                if (state.offline) return await route.fulfill({ status: 503, json: { error: '装机服务暂时不可用' } });
                const etag = `"test-${data.revision}"`;
                if (request.headers()['if-none-match'] === etag) {
                    state.etags++;
                    return await route.fulfill({ status: 304, headers: { ETag: etag } });
                }
                return await route.fulfill({ json: data, headers: { ETag: etag } });
            }
            if (endpoint === 'export') return await route.fulfill({ body: 'ID,MAC\n', contentType: 'text/csv' });
            assert.equal(request.method(), 'POST');
            assert.equal(request.headers()['content-type'], 'application/json');
            const body = request.postDataJSON();
            assert.ok(!request.postData().includes(state.key));
            state.requests.push({ endpoint, body });
            if (state.reject) {
                state.reject = false;
                return await route.fulfill({ status: 409, json: { error: '目标盘信息有变动，请检查后重试。' } });
            }
            const b = data.batches.find(item => item.id === body.batchId);
            const m = data.machines.find(item => item.machineId === body.machineId);
            let result;
            switch (endpoint) {
            case 'batches':
                result = { ...body, id: 'batch-' + (data.batches.length + 1), createdAt: Date.now(), expiresAt: 0, state: 'draft' };
                data.batches.unshift(result);
                break;
            case 'preview':
            case 'stage': {
                assert.equal(b.state, 'draft');
                const machines = body.targets.map(t => {
                    const source = data.machines.find(item => item.machineId === t.machineId);
                    assert.equal(source.revision, t.revision);
                    assert.equal(source.state, 'pending');
                    assert.ok(source.disks.some(d => d.serial === t.disk.serial));
                    const row = assigned(source, b, t);
                    if (endpoint === 'stage') Object.assign(source, row);
                    return row;
                });
                result = { machines };
                break;
            }
            case 'unstage':
                for (const t of body.targets) {
                    const row = data.machines.find(item => item.machineId === t.machineId);
                    assert.equal(t.revision, row.revision);
                    row.state = 'pending';
                    row.revision++;
                    delete row.batchId;
                }
                break;
            case 'pair':
                result = { token: state.pairKey, id: 'desk-1', expiresAt: Date.now() + body.minutes * 60_000 };
                data.pairings.push({ ...body, id: result.id, expiresAt: result.expiresAt });
                break;
            case 'unpair':
                data.pairings = data.pairings.filter(p => p.id !== body.id);
                break;
            case 'action':
                if (body.action === 'start') {
                    const targets = data.machines.filter(item => item.batchId === b.id);
                    assert.equal(body.confirm, 'ERASE ' + targets.length);
                    assert.deepEqual(body.targets, targets.map(({ machineId, revision }) => ({ machineId, revision })));
                    Object.assign(b, { state: 'active', stream: 'waiting', expiresAt: Date.now() + 7_200_000 });
                    for (const row of targets) {
                        row.revision++;
                        row.state = 'approved';
                        row.report = { phase: 'joined' };
                    }
                } else if (body.action === 'send') {
                    b.stream = 'sending';
                    b.streamBytes = 5 * G;
                    data.machines.filter(item => item.batchId === b.id).forEach((row, i) => {
                        row.report = { phase: 'multicast', total: 8 * G, bytes: 5 * G - i * 100 * 1024 ** 2 };
                    });
                } else {
                    b.state = ({ pause: 'paused', resume: 'active', cancel: 'cancelled' })[body.action];
                    assert.ok(b.state);
                }
                break;
            case 'retry':
            case 'reset':
            case 'release':
            case 'abandon':
                assert.equal(body.revision, m.revision);
                if (endpoint !== 'retry') assert.equal(body.confirm, endpoint.toUpperCase() + ' ' + m.machineId);
                if (endpoint === 'release') data.machines = data.machines.filter(item => item !== m);
                else {
                    m.revision++;
                    m.state = ({ retry: 'approved', abandon: 'failed', reset: 'reset' })[endpoint];
                    if (endpoint === 'reset') delete m.batchId;
                }
                break;
            default: throw Error('Unexpected endpoint');
            }
            if (endpoint !== 'preview') {
                data.activity.unshift({ at: Date.now(), action: body.action || endpoint, detail: body.name || body.batchId || '操作完成', batchId: body.batchId });
                data.revision++;
            }
            return await route.fulfill(result ? { json: result } : { status: 204 });
        } catch (error) {
            if (!page.isClosed()) state.errors.push(error.message);
            return route.abort().catch(() => {});
        }
    });
    await page.goto(origin);
    state.page = page;
    state.login = async () => {
        await page.fill('#key', state.key);
        await page.click('#login button');
        await page.waitForSelector('#workspace');
    };
    state.shot = async name => {
        // Even failure diagnostics must never record a generated secret.
        if (await page.locator('#token').count() || await page.inputValue('#key')) return;
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: output + name + '.png', animations: 'disabled', caret: 'hide' });
    };
    state.check = async () => {
        const bounds = await page.evaluate(() => ({
            screen: innerWidth, doc: document.documentElement.scrollWidth,
            body: document.body.scrollWidth,
            overflow: [...document.querySelectorAll('.dialog-body, .queue, nav, .entry')].filter(el => el.offsetWidth && el.scrollWidth > el.clientWidth + 2).map(el => el.className || el.tagName),
        }));
        assert.equal(bounds.doc, bounds.screen, JSON.stringify(bounds));
        assert.deepEqual(bounds.overflow, [], JSON.stringify(bounds));
        const secrets = await page.evaluate(() => [JSON.stringify({ ...localStorage, ...sessionStorage }), document.cookie, location.href]);
        assert.deepEqual(secrets.slice(0, 2), ['{}', '']);
        assert.equal(secrets[2], origin + '/');
        assert.deepEqual(state.errors, []);
    };
    return state;
}
