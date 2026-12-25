import {surface, command} from './desktop-surface-check.mjs';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

async function until(label, probe, timeout = 30000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const value = await probe();
        if (value) return value;
        await delay(400);
    }
    throw new Error(label);
}

const streams = ['screen', 'webcam'];

// Verify playability and full-window coverage independently. Cross-check the
// displayed gaps against the timelines of both recorded streams.
function clipCoverage(clip, segments) {
    const { windowStart, windowEnd } = clip;
    assert.ok(windowEnd > windowStart);
    const coverage = {};
    for (const stream of streams) {
        const track = clip.streams[stream];
        const rows = track.segments.map(id => segments.find(row => (row.id || row._id) === id));
        assert.ok(rows.every(row => row?.stream === stream && row.endAt > row.startAt), 'missing or invalid ' + stream + ' segment');
        const missing = [];
        let cursor = windowStart;
        // Recorder timestamps allow a 250 ms join between adjacent segments.
        for (const row of rows.sort((a, b) => a.startAt - b.startAt)) {
            const from = Math.max(windowStart, row.startAt);
            const to = Math.min(windowEnd, row.endAt);
            if (from >= to) continue;
            if (from > cursor + 250) missing.push({ from: cursor, to: from });
            cursor = Math.max(cursor, to);
        }
        if (windowEnd > cursor + 250) missing.push({ from: cursor, to: windowEnd });
        assert.deepEqual(track.missing, missing, stream + ' gaps do not match stored segments');
        coverage[stream] = { segments: rows.length, missingMs: missing.reduce((n, gap) => n + gap.to - gap.from, 0),
            gaps: missing.map(({ from, to }) => [from - windowStart, to - windowStart]) };
    }
    assert.equal(clip.state, streams.some(stream => coverage[stream].missingMs) ? 'partial' : 'ready');
    return { state: clip.state, requestedMs: windowEnd - windowStart, ...coverage };
}

// The Web dialog shows coverage only. Decode both tracks in the Desktop picture layer.
async function playDialog(manage, context, rows) {
    assert.equal(await manage.locator('dialog video').count(),0);
    await manage.getByRole('button',{name:'完成',exact:true}).click();
    const player=await context.newPage();
    const base=manage.url().split('/live/capture')[0];
    const urls=[];
    try {
        await surface(player,base);
        for(const row of rows) {
            const url = new URL(row.url,base);
            urls.push(url.href);
            const range=await context.request.get(url.href,{headers:{Range:'bytes=0-31'}});
            assert.equal(range.status(),206);
            assert.equal((await range.body()).length,32);
            const file=url.pathname.slice(new URL(base).pathname.length);
            await command(player,{file});
            await player.waitForFunction(path=>{
                const current=document.querySelector('video');
                return current?.currentSrc.endsWith(path) && current.videoWidth && current.videoHeight && current.currentTime>0;
            },file,{timeout:15000});
        }
        assert.equal(new Set(urls).size,2);
        return urls;
    } finally {await player.close();}
}

async function firstPair(context,url,submission) {
    const data=await (await context.request.get(url+'/recordings/data')).json();
    const clip=submission || data.clips.find(c=>c.state==='ready');
    return streams.map(stream=>data.segments.find(x=>x.id===clip.streams[stream].segments[0] || x._id===clip.streams[stream].segments[0]));
}

async function recoverArchive(manage, device, context, url) {
    const deviceUrl = device.url();
    const json = async () => (await context.request.get(url + '/recordings/data')).json();
    const reports = await json();
    const before = new Set(reports.segments.filter((row) => row.kind === 'archive').map((row) => row.id));
    await manage.getByRole('tab', { name: '录制设置' }).click();
    for (const label of ['留档 · 屏幕', '留档 · 摄像头']) assert.equal(await manage.getByLabel(label, { exact: true }).inputValue(), 'archiveHd');
    await manage.getByLabel('录制全程留档', { exact: true }).check();
    await manage.getByRole('button', { name: '保存录制设置' }).click();
    await manage.getByText('录制设置已保存', { exact: true }).waitFor();
    const probes = await until('both HD archive channels must upload separate probes', async () => {
        const { segments } = await json();
        const rows = streams.map((stream) => segments.find((row) => row.kind === 'archive' && row.stream === stream && !before.has(row.id)));
        return rows.every(Boolean) && rows;
    });
    for (const probe of probes) {
        assert.ok(['hevc', 'av1', 'h264'].includes(probe.quality?.codec));
        assert.ok(probe.quality.width > 0 && probe.quality.height > 0 && probe.quality.height <= 720);
        assert.equal(probe.quality.requestedHeight, 720);
        assert.equal(probe.quality.fps, 24);
        assert.equal(probe.quality.kbps, 1200);
        assert.ok(probe.endAt - probe.startAt < 4000, 'encoder verification should upload a short first segment');
    }
    await delay(14000);
    const network = await context.newCDPSession(device);
    const offline = (value) => network.send('Network.emulateNetworkConditions', { offline: value, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await network.send('Network.enable');
    await offline(true);
    try {
        await device.waitForFunction(() => !navigator.onLine);
        // Ending these synthetic device tracks must flush independently decodable archive tails.
        await device.locator('#screen-video, #webcam-video').evaluateAll((videos) => {
            for (const video of videos) {
                const track = video.srcObject.getVideoTracks()[0];
                track.stop();
                track.dispatchEvent(new Event('ended'));
            }
        });
        const stored = await until('both archives must persist while offline', () => device.evaluate(async (first) => {
            const { name } = (await indexedDB.databases()).find((db) => db.name?.startsWith('hydro-recording-v1:')) || {};
            if (!name) return null;
            const db = await new Promise((resolve) => { const r = indexedDB.open(name); r.onsuccess = () => resolve(r.result); });
            try {
                const rows = await new Promise((resolve) => { const r = db.transaction('segments').objectStore('segments').getAll(); r.onsuccess = () => resolve(r.result); });
                const found = first.map((probe) => rows.find((row) => row.kind === 'archive' && row.stream === probe.stream && row.startMs > probe.startAt && row.bytes > 0));
                return found.every(Boolean) && found;
            } finally { db.close(); }
        }, probes));
        device.once('dialog', (dialog) => dialog.accept());
        await device.goto('about:blank');
        await offline(false);
        await device.goto(deviceUrl);
        const uploaded = await until('reopened device did not drain its dual-channel archive', async () => {
            const { segments } = await json();
            const found = stored.map((saved) => segments.find((row) => row.kind === 'archive' && row.stream === saved.stream && row.startAt === saved.startMs));
            return found.every(Boolean) && found;
        });
        assert.ok(Math.min(...uploaded.map((row) => row.endAt)) - Math.max(...uploaded.map((row) => row.startAt)) > 12000, 'archives did not overlap for twelve seconds');
        for (const [index, row] of uploaded.entries()) {
            assert.equal(row.bytes, stored[index].bytes);
            assert.equal(row.quality.codec, probes[index].quality.codec);
            const reply = await context.request.get(new URL(row.url, url).href);
            const data = await reply.body();
            assert.equal(data.length, stored[index].bytes);
            // The fixture enables the synthetic webcam microphone, while screen sharing is silent.
            const hasAudio = row.mime === 'video/mp4' ? data.includes(Buffer.from('soun')) : data.includes(Buffer.from('A_OPUS')) || data.includes(Buffer.from('A_VORBIS'));
            assert.equal(hasAudio, row.stream === 'webcam', 'unexpected audio in ' + row.stream + ' ' + row.mime);
            console.log('Recovered archive', row.stream, row.quality.codec, row.quality.width + '×' + row.quality.height, row.bytes, (row.endAt - row.startAt) / 1000 + 's');
        }
        await manage.getByRole('tab', { name: '录像', exact: true }).click();
        // The longer segment contains the selected instant on both archive lanes.
        const later = uploaded[0].startAt > uploaded[1].startAt ? uploaded[0] : uploaded[1];
        const lane = manage.locator('.record-timeline > div').filter({ hasText: later.stream === 'screen' ? '屏幕' : '摄像头' });
        const segment = lane.locator('.record-segment').nth(1);
        await segment.focus();
        await segment.press('Enter');
        const urls = await playDialog(manage, context, uploaded);
        for (const row of uploaded) assert.ok(urls.includes(new URL(row.url, url).href));
    } finally { await offline(false); await network.detach(); }
}

async function screenSurvivesWebcamFailure(context, url, mode, uid) {
    // Different contestants do not share a browser profile, storage or a Web Lock.
    const computer = await context.browser().newContext();
    const device = await computer.newPage();
    try {
        await device.addInitScript((fault) => {
            if (fault === 'missing') {
                navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Synthetic webcam unavailable', 'NotFoundError'); };
            } else {
                const NativeRecorder = window.MediaRecorder;
                window.MediaRecorder = class extends NativeRecorder {
                    constructor(stream, options) {
                        // Only the archive of the synthetic webcam has both audio and this target bitrate.
                        if (stream.getAudioTracks().length && options.videoBitsPerSecond === 1200000) throw new Error('Synthetic webcam encoder unavailable');
                        super(stream, options);
                    }
                };
            }
        }, mode);
        const capture = new URL(url.replace('/live/capture', '/live-capture/me'));
        capture.searchParams.set('as', String(uid));
        await device.goto(capture.href);
        if (mode === 'missing') await device.locator('#status').filter({ hasText: '没有找到摄像头' }).waitFor();
        else await device.locator('#record-status').filter({ hasText: '高清摄像头留档已停止' }).waitFor();
        const rows = await until('screen archive was lost after webcam failure', async () => {
            const data = await (await context.request.get(url + '/recordings/data')).json();
            const archives = data.segments.filter((s) => s.teamUid === uid && s.kind === 'archive');
            return archives.some((r) => r.stream === 'screen') && archives;
        });
        assert.ok(rows.every((row) => row.stream === 'screen' && ['hevc', 'av1', 'h264'].includes(row.quality?.codec)));
        const sample = await context.request.get(new URL(rows[0].url, url).href);
        assert.equal((await sample.body()).length, rows[0].bytes);
        console.log('Screen archive persisted with synthetic webcam fault', mode, rows[0].quality.codec);
    } finally { await computer.close(); }
}


// Project Chromium regression with synthetic media. A device and manager use the shipped JS,
// real MediaRecorder / IndexedDB, multipart HTTP, reports, Range playback and cleanup.
export async function recordingWorkflow(manage, device, context, base, contest) {
    const url = base + contest + '/live/capture';
    const duplicate = await context.newPage();
    try {
        await duplicate.goto(device.url());
        await duplicate.locator('#status').filter({hasText:'本机已有本场采集窗口'}).waitFor({timeout:5000});
        assert.ok(await duplicate.locator('#start').isDisabled());
    } finally { await duplicate.close(); }
    // Screen and camera permissions finish independently. This test measures both sources.
    for (const stream of streams) {
        await device.locator('#' + stream + '-state').filter({ hasText: '正在采集' }).waitFor({ timeout: 15000 });
    }
    await device.getByRole('button', { name: '设备自检' }).click();
    await device.locator('#record-status').filter({ hasText: '设备测试中' }).waitFor();
    await manage.getByRole('tab', { name: '录制设置' }).click();
    await manage.getByLabel('录制提交片段', { exact: true }).check();
    await manage.getByLabel('录制范围').selectOption('all');
    await manage.getByLabel('提交前 / 秒', { exact: true }).fill('2');
    await manage.getByLabel('通过后 / 秒', { exact: true }).fill('3');
    await manage.getByLabel('其他结果后 / 秒', { exact: true }).fill('3');
    await manage.getByRole('button', { name: '保存录制设置' }).click();
    await manage.getByText('录制设置已保存', { exact: true }).waitFor();
    await device.locator('#record-status').filter({ hasText: '录像中' }).waitFor({ timeout: 15000 });
    await manage.getByRole('tab', { name: '录像', exact: true }).click();
    await manage.getByLabel('状态', { exact: true }).selectOption('ready');
    const view = manage.getByRole('button', { name: '查看', exact: true }).first();
    await view.click();
    const [src] = await playDialog(manage, context, await firstPair(context,url));
    await manage.getByRole('tab', { name: '测试', exact: true }).click();
    let report;
    const deadline = Date.now() + 85000;
    while (!report && Date.now() < deadline) {
        const response = await context.request.get(url + '/tests', { headers: { Accept: 'application/json' } });
        const test = (await response.json()).tests.find((t) => t.kind === 'device' && t.endedAt && t.targets.length);
        if (test) {
            const metric = Object.values(test.devices)[0];
            report = { bytes: metric.bytes, uploads: metric.uploads, throughput: metric.throughputMbps, bitrates: metric.bitrates, archiveScreenCodec: metric.archiveScreenCodec, archiveWebcamCodec: metric.archiveWebcamCodec, failures: metric.failures, error: metric.recordingError };
        } else await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    assert.ok(report, 'No self-test result. Device: ' + await device.locator('#record-status').innerText());
    assert.equal(report.failures, 0, JSON.stringify(report));
    assert.ok(report.bytes > 0 && report.uploads > 0 && report.throughput > 0, 'self-test must actually upload encoded media: ' + JSON.stringify(report));
    for (const key of ['clipScreen', 'clipWebcam', 'archiveScreen', 'archiveWebcam']) assert.ok(report.bitrates[key] > 0, key + ': ' + JSON.stringify(report));
    for (const codec of [report.archiveScreenCodec, report.archiveWebcamCodec]) assert.ok(['hevc', 'av1', 'h264'].includes(codec));
    await manage.getByRole('button', { name: '刷新报告' }).click();
    await manage.getByText(/本次测试.*达标/).first().waitFor();
    await manage.getByRole('tab', { name: '录像', exact: true }).click();
    await manage.getByLabel('类型', { exact: true }).selectOption('archive');
    await manage.getByRole('button', { name: '预览删除范围' }).click();
    await manage.getByRole('dialog').getByText(/将永久删除 2 个文件/).waitFor();
    await manage.getByRole('dialog').getByRole('button', { name: '永久删除' }).click();
    await until('archive lanes were not cleared', async () => (await manage.locator('.record-segment').count()) === 0);
    assert.ok((await context.request.get(src)).ok(), 'scoped archive cleanup removed the unrelated clip');
    // A request that overlaps the moment recording is enabled can have an
    // incomplete pre-roll. Preserve those diagnostics and also require a full
    // two-track submission from the running preview before testing playback.
    const seen = new Set();
    const clip = await until('no complete dual-stream clip for a judged preview submission', async () => {
        const data = await (await context.request.get(url + '/recordings/data')).json();
        for (const row of data.clips) {
            if (row.rid === 'fixture' || !['ready', 'partial'].includes(row.state)) continue;
            if (!streams.every(stream => row.streams[stream]?.segments.length)) continue;
            const key = row.rid + ':' + row.state;
            if (seen.has(key)) continue;
            seen.add(key);
            const coverage = clipCoverage(row, data.segments);
            console.log('Uploaded judged clip', JSON.stringify(coverage));
            if (row.state === 'ready') return row;
        }
    }, 60000);
    await manage.getByRole('button', { name: '刷新', exact: true }).click();
    await manage.locator('button[data-rid="' + clip.rid + '"]').click();
    const urls = await playDialog(manage, context, await firstPair(context,url,clip));
    for (const stream of streams) assert.ok(urls.some((value) => clip.streams[stream].segments.some((id) => value.endsWith('/' + id))), 'unexpected ' + stream + ' clip');
    await recoverArchive(manage, device, context, url);
    await screenSurvivesWebcamFailure(context, url, 'missing', 2);
    await screenSurvivesWebcamFailure(context, url, 'encoder', 3);
    await manage.getByRole('tab', { name: '录制设置' }).click();
    await manage.getByLabel('录制全程留档', { exact: true }).uncheck();
    await manage.getByLabel('录制提交片段', { exact: true }).uncheck();
    await manage.getByRole('button', { name: '保存录制设置' }).click();
    await manage.getByText('录制设置已保存', { exact: true }).waitFor();
    await manage.getByRole('tab', { name: '采集设备' }).click();
    console.log('Recording browser workflow', JSON.stringify(report));
}

// A venue run takes at least three real minutes. Run it separately from the regular UI sweep
// with UI_SMOKE=venue; all participants below use separate browser contexts and real encoders.
export async function venueWorkflow(browser, base, contest) {
    const manager = await browser.newContext();
    const contexts = [];
    const path = base + contest + '/live/capture';
    const request = manager.request;
    const get = async (url) => {
        const r = await request.get(url, { headers: { Accept: 'application/json' } });
        assert.ok(r.ok(), await r.text()); return r.json();
    };
    const post = async (url, operation, data) => {
        const r = await request.post(url, { headers: { Accept: 'application/json' }, data: { operation, payload: JSON.stringify(data) } });
        assert.ok(r.ok(), await r.text()); return r.json();
    };
    try {
        const { settings, teams } = await get(path + '/data');
        const recording = settings.recording;
        recording.clips = { ...recording.clips, enabled: true, webcam: null, screen: { preset: 'low' }, beforeSeconds: 2, afterAcceptedSeconds: 3, afterOtherSeconds: 3 };
        recording.archive = { ...recording.archive, enabled: true, webcam: null, screen: { preset: 'low' } };
        recording.planning.peakFactor = 2;
        await post(path, 'settings', { settings: { enabled: true, webcam: false, recording } });
        for (const team of teams.slice(0, 2)) {
            const context = await browser.newContext({ permissions: ['camera', 'microphone'] });
            contexts.push(context);
            const device = await context.newPage();
            await device.goto(base + contest + '/live-capture/me?as=' + team.uid);
            await device.locator('#record-status').filter({ hasText: '录像中' }).waitFor();
        }
        assert.equal(contexts.length, 2);
        const { testId } = await post(path + '/tests', 'start', { kind: 'venue', mode: 'peak', intervalSeconds: 30, durationSeconds: 180 });
        const sample = () => get(path + '/tests').then((data) => data.tests.find((t) => t.testId === testId));
        const report = await until('two-device venue run did not complete within the grace period', async () => {
            const row = await sample();
            return row?.endedAt && row;
        }, 235000);
        assert.equal(report.targets.length, 2);
        assert.ok(report.endedAt - report.startedAt >= 178000, 'duration was truncated');
        for (const id of report.targets) {
            const d = report.devices[id];
            assert.ok(d.done && d.uploads >= 3 && d.bitrates.archiveScreen > 0 && d.bitrates.clipScreen > 0, JSON.stringify(d));
            assert.equal(d.failures, 0);
        }
        assert.ok(report.series.length > 0 && report.summary.peakMbps > 0);
        assert.equal(report.summary.failureRate, 0);
        console.log('Venue recording', JSON.stringify({ durationSeconds: (report.endedAt - report.startedAt) / 1000,
            devices: report.targets.map((id) => { const d = report.devices[id]; return { uploads: d.uploads, bytes: d.bytes, failures: d.failures }; }) }));
    } finally {
        for (const context of contexts) await context.close();
        await manager.close();
    }
}
