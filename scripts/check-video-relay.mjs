import { command, streamFixture, surface } from './desktop-surface-check.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';
import { access, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

export async function testRelay(bin, origin, dir, freePort) {
    const address = '127.0.0.1:' + await freePort(), url = 'http://' + address;
    const key = randomBytes(32).toString('hex');
    let child;
    const status = async () => {
        const r = await fetch(url + '/v1/status', { method: 'POST', headers: { Authorization: 'Bearer ' + key } });
        assert.ok(r.ok);
        return r.json();
    };
    const start = async () => {
        child = spawn(resolve(bin), [], {
            env: { PATH: process.env.PATH, HOME: dir, HCB_RELAY_ADDR: address, HCB_RELAY_UDP: ':0', HCB_RELAY_KEY: key,
                HCB_RELAY_ORIGIN: origin, HCB_RELAY_LOOPBACK: '1', HCB_RELAY_DIR: resolve(dir, 'relay-data') },
            stdio: ['ignore', 'ignore', 'inherit'],
        });
        for (let n = 0; n < 50 && child.exitCode === null; n++) {
            if (await status().catch(() => null)) return;
            await delay(100);
        }
        child.kill();
        throw Error('relay failed to start');
    };
    const stop = async (signal = 'SIGTERM') => {
        if (child && child.exitCode === null && !child.signalCode) {
            const exit = once(child, 'exit');
            child.kill(signal);
            await exit;
        }
    };
    await start();
    process.env.HCB_RELAY_URL = url;
    process.env.HCB_RELAY_KEY = key;
    return { start, stop, status, url };
}

// Only the liveness probe is public. Test with a clean browser context and
// isolate a failed probe from the media connections in the rest of the suite.
export async function verifyRelayPage(browser, relay, origin) {
    const page = await browser.newPage();
    const errors = [];
    const requests = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('request', (req) => requests.push(new URL(req.url()).pathname));
    try {
        await page.goto(relay.url + '/');
        const state = page.getByRole('status');
        await page.locator('#state[data-state=ok]').waitFor();
        assert.equal(await page.locator('aside a').getAttribute('href'), new URL('/manage/hcb-relay', origin).href);
        for (const [width, colorScheme] of [[1440, 'light'], [375, 'dark']]) {
            await page.emulateMedia({ colorScheme });
            await page.setViewportSize({ width, height: 840 });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            assert.ok(await state.isVisible());
            if (process.env.HCB_UI_CAPTURE_DIR)
                await page.screenshot({ path: resolve(process.env.HCB_UI_CAPTURE_DIR, 'relay-' + width + '.png'), fullPage: true });
        }
        await page.route(relay.url + '/healthz', (route) => route.abort(), { times: 1 });
        const button = page.getByRole('button', { name: '重新检查' });
        await button.click();
        await page.locator('#state[data-state=down]').waitFor();
        await button.click();
        await page.locator('#state[data-state=ok]').waitFor();
        assert.equal(await page.locator('#history [data-state=down]').count(), 1);
        assert.ok(requests.every((path) => !path.startsWith('/v1/')));
        assert.deepEqual(errors, []);
        console.log('Relay Web: light, dark, public probes only, failure and recovery');
    } finally {
        await page.close();
    }
}

export async function verifyFanout(relay, context, base, manage) {
    const extra = await context.newPage();
    const playing = page => page.waitForFunction(() => [...document.querySelectorAll('figure video')].some(v => v.videoWidth > 0 && v.currentTime > 0.1), null, { timeout: 30000 });
    try {
        await streamFixture(extra,base);
        await Promise.all([playing(manage), playing(extra)]);
        let stats = await relay.status();
        assert.equal(stats.publishers, 1);
        assert.equal(stats.viewers, 2);
        assert.ok(stats.ingress && stats.forwarded);
        const began = Date.now();
        await relay.stop('SIGKILL');
        await delay(1000);
        await relay.start();
        for (let i = 0; i < 100; i++) {
            stats = await relay.status();
            if (stats.viewers === 2 && stats.ingress > 0) break;
            await delay(400);
        }
        assert.equal(stats.viewers, 2);
        assert.equal(stats.publishers, 1);
        await Promise.all([playing(manage), playing(extra)]);
        await Promise.all([manage, extra].map(page => page.waitForFunction(() => {
            const v = document.querySelector('figure video');
            if (!v) return false;
            if (v.dataset.recoveryTime === undefined) v.dataset.recoveryTime = String(v.currentTime);
            return v.currentTime > Number(v.dataset.recoveryTime) + 0.2;
        })));
        const target = Number(process.env.HCB_RECOVERY_MS || 5000);
        assert.ok(Date.now() - began < target, 'relay recovery exceeded ' + target + ' ms');
        console.log('SFU: one publisher and two decoded players restored after SIGKILL in', Date.now() - began, 'ms');
    } finally { await extra.close(); }
}

export async function verifyMonitorOnly(context, base) {
    const page = await context.newPage();
    try {
        await page.goto(base + '/live/capture');
        await page.locator('#capture-network summary').click();
        page.once('dialog', d => d.accept());
        await page.getByLabel('仅监考，不录像、不公开直播').click();
        await page.getByText('仅监考 · 禁止录像和公开画面', { exact: true }).waitFor();
        const { settings, relay, versions } = await (await context.request.get(base + '/live/capture/data')).json();
        assert.ok(settings.enabled && settings.monitorOnly && relay.online);
        assert.equal(settings.recording.archive.enabled, false);
        assert.equal(settings.recording.clips.enabled, false);
        assert.equal(settings.screenDuringContest, false);
        const director = await (await context.request.get(base + '/live/api/admin/capture')).json();
        assert.equal(director.available, false);
        assert.deepEqual(director.devices, []);
        const response = await context.request.post(base + '/live/capture', {
            data: { operation: 'settings', payload: JSON.stringify({ settings: { screenDuringContest: true }, versions }) },
        });
        assert.equal(response.status(), 400);
        assert.match((await response.json()).error, /仅监考/);
        await streamFixture(page,base);
        await page.waitForFunction(() => [...document.querySelectorAll('figure video')].some(v => v.videoWidth && v.currentTime > 0));
        for (const [width, height] of [[1440, 1030], [390, 844]]) {
            await page.setViewportSize({ width, height });
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'proctor controls overflow at ' + width);
            if (process.env.HCB_UI_CAPTURE_DIR) {
                await page.screenshot({ path: resolve(process.env.HCB_UI_CAPTURE_DIR, 'proctor-' + width + '.png'), fullPage: true });
            }
        }
        const test = await context.request.post(base + '/live/capture/tests', { data: { operation: 'start', payload: '{}' } });
        assert.equal(test.status(), 403);
        await page.goto(base + '/live/capture');
        await page.locator('#capture-network summary').click();
        await page.getByLabel('仅监考，不录像、不公开直播').click();
        await page.getByText('禁止公开画面', { exact: true }).waitFor();
        assert.equal(await page.getByLabel('允许导播台和 OBS 使用采集画面').isChecked(), false);
        assert.equal((await (await context.request.get(base + '/live/api/admin/capture')).json()).available, false);
        console.log('Monitor-only mode: patrol decodes, director hidden, broadcast rejected, archive and clips off');
    } finally { await page.close(); }
}


// Isolated preview only. This measures signaling, device state and list refreshes.
// Real SRTP and disk I/O are measured separately by the Go load tests.
export async function verifyScale(base) {
    const { WebSocket } = await import('ws');
    const count = Number(process.env.HCB_RELAY_TEAMS || 500);
    assert.ok(Number.isSafeInteger(count) && count > 0 && count <= 2500);
    const url = base + '/live/capture';
    const devices = [];
    const stats = async () => (await fetch(url + '/data', { signal: AbortSignal.timeout(10000) })).json();
    const post = async (operation, args) => {
        const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation, payload: JSON.stringify(args) }), signal: AbortSignal.timeout(15000) });
        assert.ok(response.ok, await response.text());
    };
    const data = await stats();
    assert.ok(data.relay.online, 'set HCB_RELAY_TEST_BIN');
    await post('settings', { settings: { enabled: true, monitorOnly: true }, versions: data.versions });
    for (let i = 0; i < count; i += 32) {
        await Promise.all(Array.from({ length: Math.min(32, count - i) }, (_, n) => post('create', { name: 'test', seat: 'bench-' + (i + n) })));
    }
    const roster = (await stats()).devices.filter(d => d.seat.startsWith('bench-'));
    assert.equal(roster.length, count);
    const connects = [], durations = [];
    const percentile = (a, p) => Math.ceil(a.slice().sort((x, y) => x - y)[Math.ceil(a.length * p) - 1]);
    const started = performance.now();
    try {
        for (let i = 0; i < count; i += 50) {
            await Promise.all(roster.slice(i, i + 50).map(d => new Promise((resolve, reject) => {
                const t = performance.now();
                const ws = new WebSocket(new URL(d.url + '/ws', base).href.replace(/^http/, 'ws'));
                devices.push(ws);
                let ready = false;
                const timeout = setTimeout(() => reject(Error('device config timeout')), 15000);
                ws.on('error', reject);
                ws.on('close', () => { clearTimeout(timeout); reject(Error('device disconnected')); });
                ws.on('message', raw => {
                    if (raw.toString() === 'ping') return ws.send('pong');
                    const msg = JSON.parse(String(raw));
                    if (msg.type === 'config' && !ready) {
                        ready = true;
                        clearTimeout(timeout);
                        if (!msg.monitorOnly || !msg.viaRelay) return reject(Error('wrong transport'));
                        connects.push(performance.now() - t);
                        resolve();
                    }
                    if (['config', 'requestStatus'].includes(msg.type)) ws.send(JSON.stringify({ type: 'status', streams: ['screen', 'webcam'], screen: '1920x1080' }));
                });
            })));
        }
        const setup = Math.round(performance.now() - started);
        const barrier = process.env.HCB_LOAD_BARRIER;
        if (barrier) await writeFile(resolve(barrier, 'ready'), 'ready');
        const until = performance.now() + (Number(process.env.HCB_RELAY_SECONDS || 60) + 180) * 1000;
        for (let n = 0; ; n++) {
            if (!barrier && n >= 20) break;
            if (barrier && n && await access(resolve(barrier, 'done')).then(() => true, () => false)) break;
            if (performance.now() > until) throw Error('timed out waiting for the media workload');
            await delay(850);
            const t = performance.now(), result = await stats();
            durations.push(performance.now() - t);
            assert.equal(devices.filter(ws => ws.readyState === WebSocket.OPEN).length, count, 'a signaling connection was lost');
            assert.equal(result.devices.filter(d => d.online && d.seat.startsWith('bench-') && d.streams.length === 2).length, count);
        }
        assert.equal(connects.length, count);
        const metrics = { devices: count, setupMs: setup, connectP50Ms: percentile(connects, 0.5), connectP95Ms: percentile(connects, 0.95),
            refreshP50Ms: percentile(durations, 0.5), refreshP95Ms: percentile(durations, 0.95), polls: durations.length };
        console.log('Signaling', metrics);
        assert.ok(metrics.connectP95Ms <= 3000 && metrics.refreshP95Ms <= 1500, 'device signaling too slow');
    } finally { devices.forEach(ws => ws.terminate()); }
}


// Measure the contestant-side RTP payload with the same Chrome synthetic camera
// and the production CaptureViewer. No service API is used to synthesize bytes.
export async function verifyUplink(browser, base, relay) {
    const ctx = await browser.newContext();
    const count = 12;
    try {
        const api = base + '/live/capture';
        const get = async () => (await (await ctx.request.get(api + '/data')).json());
        const saved = await ctx.request.post(api, { data: { operation: 'settings', payload: JSON.stringify({
            settings: { enabled: true, webcam: true, webcamHeight: 360, webcamFps: 15, monitorOnly: true },
            versions: (await get()).versions,
        }) } });
        assert.ok(saved.ok());
        const device = await ctx.newPage();
        await device.addInitScript(() => {
            window.senderConnections = [];
            window.RTCPeerConnection = class extends RTCPeerConnection {
                constructor(...args) { super(...args); window.senderConnections.push(this); }
            };
        });
        await device.goto(base + '/live-capture/me?as=1');
        let active;
        for (let n = 0; n < 70 && !active; n++) {
            active = (await get()).devices.find(d => d.online && d.streams.includes('webcam'));
            if (!active) await delay(200);
        }
        assert.ok(active, 'webcam not active');
        const staff = await ctx.newPage();
        // The Hydro settings page no longer plays video. Request twelve
        // subscriptions to one camera through the same surface as Desktop.
        await surface(staff, base);
        const feeds = Array.from({ length: count }, (_, i) => ({ id: active.id, name: '分屏 ' + (i + 1), stream: 'webcam' }));
        await command(staff, { feeds });
        await staff.waitForFunction(n => [...document.querySelectorAll('figure video')]
            .filter(v => v.videoWidth && v.currentTime > 2).length === n, count);
        const read = () => device.evaluate(async () => {
            const peers = window.senderConnections.filter(pc => pc.connectionState === 'connected');
            let bytes = 0, frames = 0;
            for (const pc of peers) (await pc.getStats()).forEach(s => {
                if (s.type === 'outbound-rtp' && s.kind === 'video') { bytes += s.bytesSent; frames += s.framesEncoded; }
            });
            return { peers: peers.length, bytes, frames, at: performance.now() };
        });
        const start = await read();
        await delay(10000);
        const end = await read();
        assert.equal(start.peers, relay ? 1 : count);
        assert.equal(end.peers, start.peers);
        const outputs = await staff.locator('figure video').evaluateAll(vs => vs.map(v => [v.videoWidth, v.videoHeight, v.currentTime]));
        assert.ok(outputs.length === count && outputs.every(([w, h, t]) => w && h && t >= 10));
        if (relay) assert.equal((await relay.status()).viewers, count);
        console.log('Uplink', JSON.stringify({ relay: !!relay, viewers: count, publishers: start.peers, bytes: end.bytes - start.bytes,
            durationMs: Math.round(end.at - start.at), frameSize: outputs[0].slice(0, 2),
            kbps: Math.round((end.bytes - start.bytes) * 8 / (end.at - start.at)), frames: end.frames - start.frames }));
        const keep = count / 2;
        await staff.evaluate(() => { window.previousStreams = [...document.querySelectorAll('figure video')].map(v => v.srcObject); });
        await command(staff, { feeds: feeds.slice(0, keep) });
        await staff.waitForFunction(n => document.querySelectorAll('figure video').length === n, keep);
        assert.ok(await staff.evaluate(() => [...document.querySelectorAll('figure video')]
            .every((v, i) => v.srcObject && v.srcObject === window.previousStreams[i])));
        if (relay) {
            for (let i = 0; i < 50 && (await relay.status()).viewers !== keep; i++) await delay(100);
            assert.equal((await relay.status()).viewers, keep);
        }
    } finally { await ctx.close(); }
}


export async function verifyObs(browser, base, relay) {
    assert.ok(relay, 'set HCB_RELAY_TEST_BIN to the test binary');
    const context = await browser.newContext();
    try {
        const url = base + '/live/capture';
        const data = await (await context.request.get(url + '/data')).json();
        const result = await context.request.post(url, { data: { operation: 'settings', payload: JSON.stringify({
            settings: { enabled: true, screenDuringContest: true, allowBroadcast: true },
            versions: data.versions,
        }) } });
        assert.ok(result.ok());
        const director = await context.newPage();
        const output = await context.newPage();
        const device = await context.newPage();
        await director.goto(base + '/live/admin/capture');
        await output.goto(base + '/live-overlay/live0000000000000000000000000000000000000000000000');
        await device.goto(base + '/live-capture/me?as=1');
        await director.getByRole('button', { name: '上屏', exact: true }).first().click();
        await output.waitForFunction(() => Array.from(document.querySelectorAll('video')).some(v => v.srcObject && v.videoWidth && v.currentTime > 1));
        const stats = await relay.status();
        assert.equal(stats.publishers, 1);
        assert.ok(stats.ingress && stats.forwarded);
        await verifyMonitorOnly(context, base);
        await delay(5000);
        await output.waitForFunction(() => !Array.from(document.querySelectorAll('video')).some(v =>
            v.srcObject?.getTracks().some(t => t.readyState === 'live' && !t.muted)));
        assert.equal((await relay.status()).viewers, 0);
        assert.match(await device.locator('#capture-transport').innerText(), /视频经赛事中转服务传输/);
        console.log('ICPC Live director: OBS decoded the relay track and lost access on revocation');
    } finally { await context.close(); }
}

export async function verifyMonitorGrid(browser, base, relay) {
    assert.ok(relay);
    const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    try {
        const url = base + '/live/capture';
        const get = async () => (await (await ctx.request.get(url + '/data')).json());
        const post = async (operation, payload) => {
            const response = await ctx.request.post(url, { data: { operation, payload: JSON.stringify(payload) } });
            assert.equal(response.status(), 200, await response.text());
        };
        await post('settings', { settings: { enabled: true, monitorOnly: true, webcamHeight: 360, webcamFps: 5, screenHeight: 720, screenFps: 5 }, versions: (await get()).versions });
        for (let i = 1; i <= 20; i++) {
            const seat = 'A-' + String(i).padStart(2, '0');
            const name = i === 20 ? seat + ' · 东校区计算机实验教学中心程序设计竞赛联合训练队第二小组' : seat;
            await post('create', { name, seat });
        }
        const list = (await get()).devices;
        assert.equal(list.length, 20);
        for (let i = 0; i < 20; i += 4) {
            await Promise.all(list.slice(i, i + 4).map(async d => {
                const device = await ctx.newPage();
                await device.goto(new URL(d.url, base).href);
            }));
        }
        let ready = 0;
        for (let i = 0; i < 50 && ready !== 20; i++) {
            await delay(300);
            ready = (await get()).devices.filter(d => d.online && d.streams.length === 2).length;
        }
        assert.equal(ready, 20);
        const page = await ctx.newPage();
        const feeds = await streamFixture(page,base,'webcam',20);
        await page.waitForFunction(() => [...document.querySelectorAll('figure video')].filter(v => v.videoWidth && v.currentTime > 1).length === 20, null, { timeout: 45000 });
        await page.evaluate(()=>document.body.requestFullscreen());
        await page.waitForFunction(() => !!document.fullscreenElement);
        await page.waitForFunction(() => [...document.querySelectorAll('figure video')].filter(v => v.videoWidth && v.currentTime > 3).length === 20);
        const layout = await page.locator('figure').evaluateAll(nodes => {
            const all = nodes.map(n => n.getBoundingClientRect());
            return [new Set(all.map(r => r.x)).size, new Set(all.map(r => r.y)).size, all.every(r => r.right <= innerWidth && r.bottom <= innerHeight)];
        });
        assert.deepEqual(layout, [5, 4, true]);
        const captions = await page.locator('figure figcaption').evaluateAll(nodes =>
            nodes.map(node => ({ name: node.textContent, title: node.title, height: node.offsetHeight })));
        assert.deepEqual(captions.map(c => c.name).sort(), list.map(device => device.name).sort());
        assert.ok(captions.every(c => c.title === c.name && c.height === captions[0].height),
            JSON.stringify(captions));
        const counters = await relay.status();
        assert.equal(counters.publishers, 20);
        assert.equal(counters.viewers, 20);
        if (process.env.HCB_UI_CAPTURE_DIR) await page.screenshot({ path: resolve(process.env.HCB_UI_CAPTURE_DIR, 'proctor-20.png') });
        // A renamed seat, a reorder and a departing team must not reconnect
        // the other 19. Check the media objects as well as the captions.
        await page.evaluate(() => {
            window.initialStreams = Array.from(document.querySelectorAll('figure video'), v => [v, v.srcObject, v.currentTime]);
        });
        const reduced = feeds.slice(1).reverse().map((item, i) => i ? item : { ...item, name: '换座后的队伍' });
        await command(page, { feeds: reduced });
        await page.waitForFunction(() => document.querySelectorAll('figure').length === 19 &&
            window.initialStreams[0][0].srcObject === null &&
            window.initialStreams.slice(1).every(([node,, time]) => node.currentTime > time));
        assert.ok(await page.evaluate(() => window.initialStreams.slice(1).every(([node, stream]) =>
            node.isConnected && stream && stream === node.srcObject)));
        assert.equal(await page.locator('figure[style*="order: 0"] figcaption').textContent(), '换座后的队伍');
        await command(page, { feeds });
        await page.waitForFunction(() => Array.from(document.querySelectorAll('figure video'))
            .filter(v => v.videoWidth && v.currentTime > 0).length === 20);
        assert.ok(await page.evaluate(() => window.initialStreams.slice(1).every(([v, stream]) => stream === v.srcObject)));
        console.log('Desktop monitor retained 19/19 active streams during rename, reorder, removal and return');
        await page.evaluate(() => document.exitFullscreen());
        await command(page,{feeds:[]});
        for (let i = 0; i < 40 && (await relay.status()).viewers; i++) await delay(200);
        assert.equal((await relay.status()).publishers, 0);
        console.log('20 browser devices with two sources each, 20 distinct decoded feeds on a 5 × 4 display, zero leaked publishers');
    } finally { await ctx.close(); }
}

