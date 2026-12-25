import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Exercise the production capture document + recorder with two synthetic live
// tracks. Only the device pickers, pair response and signalling service are fakes.
// RTCPeerConnection, codecs, transmission and decoding all run in the browser.
export async function verifyCCCapture(browser, base) {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(9000);
    const config = {
        screen: { width: 320, height: 180, frameRate: 12 },
        webcam: { width: 320, height: 180, frameRate: 12, audio: false },
        monitorOnly: true,
        recording: { archive: { enabled: false }, clips: { enabled: false } },
    };
    const tpl = await readFile(new URL('../templates/xcpcio_live_capture_device.html', import.meta.url), 'utf8');
    const url = base + '/test-contest/cc-camera';
    const body = tpl
        .split('{% block content %}')[1]
        .split('{% endblock %}')[0]
        .replaceAll('{{ codeBase }}', '/test-cc-device')
        .replace(
            '{{ runtimeJson | safe }}',
            JSON.stringify({ cc: true, ws: '/test-contest/cc-camera', contest: '隔离赛', name: 'CC' }),
        );
    const posts = [];
    let admitted = false, heartbeatFault = '';
    const recorded = {
        ...config, viaRelay: true, monitorOnly: false, teamUid: 71, deviceId: 'synthetic',
        webcam: { ...config.webcam, audio: true },
        recording: { archive: { enabled: true,
            screen: { height: 180, fps: 8, kbps: 200, preset: 'custom' },
            webcam: { height: 180, fps: 8, kbps: 200, preset: 'custom' },
        }, clips: { enabled: false } },
    };
    let profile = config, timing;
    await page.route('**/test-cc-device/js/*', (route) => {
        const js = new URL(route.request().url()).pathname.split('/').pop();
        if (!/^hydro-[\w-]+\.js$/.test(js)) return route.abort();
        return route.fulfill({
            path: new URL('../resolver/public/js/' + js, import.meta.url).pathname,
            contentType: 'text/javascript',
        });
    });
    await page.route('**/test-cc-device/js/vendor/fix-webm-duration.js', (route) =>
        route.fulfill({ path: new URL('../resolver/public/js/vendor/fix-webm-duration.js', import.meta.url).pathname, contentType: 'text/javascript' }),
    );
    const stored = [], confirmed = [];
    await page.route(url + '/*/segments', async route => {
        const body = route.request().postDataBuffer().toString();
        const field = name => body.split('name="' + name + '"\r\n\r\n')[1]?.split('\r\n')[0];
        if (field('relayStage') === 'begin') return route.fulfill({ json: { ticket: 'synthetic', url: base + '/test-relay' } });
        if (field('relayStage') !== 'commit' || field('ticket') !== 'synthetic') return route.fulfill({ status: 400 });
        confirmed.push({ stream: field('stream'), end: Number(field('endMs')) });
        return route.fulfill({ json: { id: 'ok' } });
    });
    await page.route(base + '/test-relay', async route => {
        stored.push(route.request().postDataBuffer().length);
        return route.fulfill({ json: { ok: true } });
    });
    await page.route(url, (route) => {
        if (route.request().method() === 'GET') return route.fulfill({ body, contentType: 'text/html; charset=utf-8' });
        const payload = route.request().postDataJSON();
        if (payload.redeem && payload.token === 'f'.repeat(64)) return route.fulfill({ status: 429, json: {} });
        if (heartbeatFault && !payload.redeem && !payload.stop) {
            const fault = heartbeatFault;
            heartbeatFault = '';
            return fault === 'reset' ? route.abort('connectionreset') : route.fulfill({ status: 429, json: {} });
        }
        posts.push(payload);
        return route.fulfill({
            json: payload.redeem
                ? {
                      ...profile,
                      rules: { webcam: true, rearOnly: !!profile.rearOnly, audio: profile.webcam.audio, broadcast: false,
                          recording: profile.recording.archive.enabled, archive: profile.recording.archive.enabled,
                          relay: !!profile.viaRelay },
                      channel: 'a'.repeat(64),
                  }
                : { active: admitted, ...timing, now: Date.now() },
        });
    });
    await page.addInitScript(({ config, recorded }) => {
        if (location.protocol === 'about:') return;
        const test = (window.captureTest = { calls: [], tracks: [], sockets: [], videos: {}, peers: {} });
        const recording = location.hash.startsWith('#d');
        const profile = recording ? recorded : config;
        test.messages = [];
        test.encoders = [];
        window.nsh = { postMessage: (message) => test.messages.push(message) };
        const start = MediaRecorder.prototype.start;
        MediaRecorder.prototype.start = function (...args) {
            this.addEventListener('start', () => test.encoders.push({ audio: this.stream.getAudioTracks().length, at: Date.now() }));
            return start.apply(this, args);
        };
        const fake = (kind, opts) => {
            if (opts.audio !== (kind === 'webcam' && recording)) throw Error('unexpected microphone request');
            test.calls.push(kind);
            const canvas = document.createElement('canvas');
            canvas.width = 320;
            canvas.height = 180;
            const g = canvas.getContext('2d');
            const stream = canvas.captureStream(12);
            const track = stream.getVideoTracks()[0];
            test.tracks.push(track);
            if (opts.audio) {
                const ctx = test.audio = new AudioContext();
                const dest = ctx.createMediaStreamDestination();
                const oscillator = ctx.createOscillator();
                oscillator.connect(dest);
                oscillator.start();
                const mic = dest.stream.getAudioTracks()[0];
                stream.addTrack(mic);
                test.tracks.push(mic);
                test.mic = mic;
            }
            const timer = setInterval(() => {
                if (track.readyState === 'ended') return clearInterval(timer);
                g.fillStyle = kind === 'screen' ? '#f00' : '#00f';
                g.fillRect(0, 0, 320, 180);
                g.fillStyle = '#fff';
                g.fillText(String(performance.now()), 12, 22);
            }, 85);
            return Promise.resolve(stream);
        };
        Object.defineProperties(navigator.mediaDevices, {
            getDisplayMedia: {
                value: (opts) => {
                    if (test.cancel) return Promise.reject(new DOMException('Cancelled', 'NotAllowedError'));
                    return fake('screen', opts);
                },
            },
            getUserMedia: { value: (opts) => fake('webcam', opts) },
            enumerateDevices: { value: async () => [{ kind: 'videoinput', deviceId: 'cam1', label: 'Test camera' }] },
        });
        window.WebSocket = class {
            static OPEN = 1;
            constructor() {
                test.sockets.push(this);
                this.readyState = 1;
                setTimeout(() => {
                    this.onopen();
                    if (recording) {
                        profile.beginAt ||= Date.now() + 900;
                        profile.endAt = Date.now() + 60000;
                        test.begin = profile.beginAt;
                    }
                    this.deliver({ type: 'config', ...profile });
                }, 0);
            }
            deliver(value) {
                return this.onmessage({ data: JSON.stringify(value) });
            }
            async send(raw) {
                if (raw === 'ping') return;
                const { type, session, candidate, sdp } = JSON.parse(raw);
                const peer = test.peers[session];
                if (type === 'answer') await peer.setRemoteDescription({ type: 'answer', sdp });
                if (type === 'ice' && candidate) await peer.addIceCandidate(candidate);
            }
            close() {
                this.readyState = 3;
            }
        };
        test.view = async (kind) => {
            const peer = (test.peers[kind] = new RTCPeerConnection({ iceServers: [] }));
            const socket = test.sockets.at(-1);
            peer.addTransceiver('video', { direction: 'recvonly' });
            peer.onicecandidate = (e) => {
                if (e.candidate) void socket.deliver({ type: 'ice', candidate: e.candidate, session: kind });
            };
            peer.ontrack = (e) => {
                const video = (test.videos[kind] = document.createElement('video'));
                video.muted = true;
                video.srcObject = new MediaStream([e.track]);
                void video.play();
            };
            const offer = await peer.createOffer();
            await peer.setLocalDescription(offer);
            await socket.deliver({ type: 'offer', session: kind, stream: kind, sdp: offer.sdp });
        };
    }, { config, recorded });
    try {
        await page.goto(url + '#' + 'f'.repeat(64));
        await page.locator('#status').filter({ hasText: '共享请求过于频繁' }).waitFor();
        assert.deepEqual(await page.evaluate(() => window.captureTest.calls), []);
        assert.equal(page.url(), url);
        await page.goto('about:blank');
        await page.goto(url + '#' + 'b'.repeat(64));
        await page.locator('#cc-screen').waitFor();
        assert.equal(page.url(), url);
        assert.deepEqual(await page.evaluate(() => window.captureTest.calls), []);
        await page.evaluate(() => {
            window.captureTest.cancel = true;
        });
        await page.locator('#cc-screen').click();
        await page.locator('#status').filter({ hasText: '没有共享屏幕' }).waitFor();
        assert.deepEqual(await page.evaluate(() => window.captureTest.calls), []);
        await page.evaluate(() => {
            window.captureTest.cancel = false;
        });
        await page.locator('#cc-screen').click();
        await page.waitForFunction(() => document.querySelector('#screen-video').videoWidth > 0);
        await page.waitForFunction(() => window.captureTest.messages.includes('cc-preview-ready'));
        assert.deepEqual(await page.evaluate(() => window.captureTest.calls), ['screen', 'webcam']);
        assert.equal(await page.evaluate(() => window.captureTest.sockets.length), 0);
        const activation = performance.now();
        admitted = true;
        await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: 'cc-activate' })));
        await page.waitForFunction(
            () => window.captureTest.sockets.length && document.querySelector('#webcam-video').videoWidth > 0,
            undefined, { timeout: 2500 },
        );
        console.log('CC admission to signaling', Math.round(performance.now() - activation), 'ms');
        assert.equal(await page.evaluate(() => window.captureTest.encoders.length), 0);
        await page.evaluate(async () => {
            for (const k of ['screen', 'webcam']) await window.captureTest.view(k);
        });
        await page.waitForFunction(() => ['screen', 'webcam'].every((k) => window.captureTest.videos[k]?.currentTime > 0.1));
        const colors = await page.evaluate(() =>
            ['screen', 'webcam'].map((kind) => {
                const g = document.createElement('canvas').getContext('2d');
                g.drawImage(window.captureTest.videos[kind], 0, 0);
                return [...g.getImageData(100, 100, 1, 1).data];
            }),
        );
        assert.ok(colors[0][0] > 200 && colors[0][2] < 45 && colors[1][2] > 200 && colors[1][0] < 45);
        assert.ok(posts.some((p) => p.streams?.length === 2));
        await page.evaluate(async (profile) => {
            const t = window.captureTest;
            t.tracks[0].stop();
            t.tracks[0].dispatchEvent(new Event('ended'));
            await t.sockets[0].deliver({ type: 'config', ...profile });
        }, config);
        assert.equal(await page.locator('#cc-screen').isEnabled(), true);
        assert.deepEqual(await page.evaluate(() => window.captureTest.calls), ['screen', 'webcam']);
        // A transient network interruption must reconnect with already-approved
        // tracks only. The screen remains stopped until an explicit new click.
        await page.evaluate(() => {
            const s = window.captureTest.sockets[0];
            s.close();
            s.onclose({ code: 1006, reason: '' });
        });
        await page.waitForFunction(
            () => window.captureTest.sockets.length === 2 && document.querySelector('#cc-screen').disabled === false,
        );
        assert.deepEqual(await page.evaluate(() => window.captureTest.calls), ['screen', 'webcam']);
        await page.locator('#cc-screen').click();
        await page.waitForFunction(() => document.querySelector('#screen-video').videoWidth > 0);
        // Moving this contest to another Relay reuses both consented tracks.
        await page.evaluate(() => {
            const socket = window.captureTest.sockets.at(-1);
            socket.close();
            socket.onclose({ code: 4012, reason: '中转节点已更新' });
        });
        await page.waitForFunction(() => window.captureTest.sockets.length === 3);
        assert.deepEqual(await page.evaluate(() => window.captureTest.calls), ['screen', 'webcam', 'screen']);
        assert.equal(await page.evaluate(() => window.captureTest.tracks.filter(t => t.readyState === 'live').length), 2);
        const stopped = page.waitForResponse(
            (response) =>
                response.url() === url &&
                response.request().method() === 'POST' &&
                !!response.request().postDataJSON()?.stop,
        );
        await page.locator('#cc-stop').click();
        await stopped;
        await page.waitForFunction(
            () =>
                window.captureTest.tracks.every((t) => t.readyState === 'ended') &&
                !document.querySelector('video').srcObject,
        );
        assert.equal(await page.evaluate(() => window.captureTest.sockets.every((s) => s.readyState === 3)), true);
        await page.waitForFunction(() => document.querySelector('#cc-stop').hidden);
        assert.equal(posts.filter((p) => p.stop).length, 1);
        // Switching on the microphone or a recorder requires fresh consent.
        for (const change of [
            { webcam: { ...config.webcam, audio: true } },
            { recording: { archive: { enabled: true } } },
            { viaRelay: true },
        ]) {
            await page.goto('about:blank');
            await page.goto(url + '#' + 'c'.repeat(64));
            await page.locator('#cc-screen').click();
            await page.waitForFunction(
                () => window.captureTest.sockets.length && document.querySelector('#screen-video').videoWidth > 0,
            );
            await page.evaluate((change) => window.captureTest.sockets[0].deliver({ type: 'config', ...change }), change);
            assert.equal(await page.evaluate(() => window.captureTest.tracks.every((t) => t.readyState === 'ended')), true);
            assert.equal(await page.locator('#cc-stop').isVisible(), false);
        }
        // Only synthetic media in an isolated context. No actual capture or external uploads.
        profile = recorded;
        admitted = false;
        await page.goto('about:blank');
        await page.goto(url + '#' + 'd'.repeat(64));
        await page.locator('#cc-screen').click();
        await page.waitForFunction(() => window.captureTest.messages.includes('cc-preview-ready'));
        assert.equal(await page.evaluate(() => window.captureTest.encoders.length), 0);
        assert.equal(await page.evaluate(() => window.captureTest.sockets.length), 0);
        assert.ok(posts.at(-1).audioOn);
        admitted = true;
        await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: 'cc-activate' })));
        await page.waitForFunction(() => window.captureTest.encoders.length === 2);
        const stats = await page.evaluate(async () => ({
            delays: window.captureTest.encoders.map(e => e.at - window.captureTest.begin),
            audio: window.captureTest.encoders.map(e => e.audio).sort(),
            names: (await indexedDB.databases()).map(d => d.name),
        }));
        assert.deepEqual(stats.audio, [0, 1]);
        assert.ok(stats.delays.every(delay => delay >= 0 && delay < 3500));
        assert.ok(stats.names.every(name => !name.includes('a'.repeat(64))));
        console.log('CC scheduled video start offsets (ms)', stats.delays, 'microphone tracks', stats.audio);
        await page.locator('#record-status').filter({ hasText: '录像中' }).waitFor();
        if (!posts.some(p => p.recording)) await page.waitForResponse(r => r.url() === url && r.request().postDataJSON()?.recording);
        const loss = page.waitForResponse(r => r.url() === url && r.request().postDataJSON()?.audioOn === false);
        await page.evaluate(() => {
            const t = window.captureTest;
            t.mic.stop();
            t.mic.dispatchEvent(new Event('ended'));
        });
        await loss;
        assert.deepEqual(posts.at(-1).streams, ['screen']);
        assert.equal(await page.locator('#cc-webcam').isEnabled(), true);
        assert.deepEqual(await page.evaluate(() => window.captureTest.calls), ['screen', 'webcam']);
        await page.locator('#cc-webcam').click();
        await page.waitForFunction(() => window.captureTest.encoders.length === 3);
        await page.locator('#cc-stop').click();
        assert.ok(await page.evaluate(() => window.captureTest.tracks.every(track => track.readyState === 'ended')));
        await page.goto('about:blank');
        await page.goto(url + '#' + 'd'.repeat(64));
        admitted = true;
        stored.length = confirmed.length = 0;
        timing = { begin: Date.now(), end: Date.now() + 2800 };
        await page.locator('#cc-screen').click();
        await page.waitForFunction(() => window.captureTest.encoders.length === 2);
        await page.waitForFunction(() => window.captureTest.messages.includes('cc-finishing'));
        assert.ok(await page.evaluate(() => window.captureTest.tracks.every(track => track.readyState === 'ended')));
        await page.waitForFunction(() => window.captureTest.messages.includes('cc-uploaded'));
        assert.equal(stored.length, 2);
        assert.ok(stored.every(size => size > 1000));
        assert.deepEqual(confirmed.map(c => c.stream).sort(), ['screen', 'webcam']);
        assert.ok(confirmed.every(c => c.end <= timing.end && c.end >= timing.end - 150));
        console.log('CC last segments, bytes in simulated relay', stored, 'commits', confirmed.length);
        await page.goto('about:blank');
        profile = { ...config, rearOnly: true };
        timing = undefined;
        admitted = true;
        await page.goto(url + '#' + 'e'.repeat(64));
        await page.locator('#cc-webcam').waitFor();
        assert.ok(await page.locator('#cc-screen').isHidden());
        assert.deepEqual(await page.evaluate(() => window.captureTest.calls), []);
        await page.locator('#cc-webcam').click();
        await page.waitForFunction(() => window.captureTest.sockets.length > 0);
        assert.deepEqual(await page.evaluate(() => window.captureTest.calls), ['webcam']);
        const sharing = page.locator('#status').filter({ hasText: '正在共享摄像头' });
        await sharing.waitFor();
        for (const [fault, hasText] of [['reset', '连接中断，正在重试'], ['limit', '共享请求过于频繁']]) {
            heartbeatFault = fault;
            await page.locator('#status').filter({ hasText }).waitFor();
            await sharing.waitFor();
        }
        assert.deepEqual(await page.evaluate(() => ({
            calls: window.captureTest.calls, sockets: window.captureTest.sockets.length,
            live: window.captureTest.tracks.filter(t => t.readyState === 'live').length,
        })), { calls: ['webcam'], sockets: 1, live: 1 });
        console.log('OK rear camera status recovered after a transport reset and rate limit without reacquiring');
        await page.locator('#cc-stop').click();
        await page.waitForFunction(() => window.captureTest.tracks.every(t => t.readyState === 'ended'));
        assert.deepEqual(errors, []);
        console.log(
            'OK CC two synthetic sources, live WebRTC frames, reconnect, no automatic recapture, stop on consent change',
        );
    } finally {
        await ctx.close();
    }
}
