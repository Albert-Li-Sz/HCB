import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';

// Runs against the local fixture only. No public announcement, timing change,
// recording or rejudge leaves this preview server.
export async function rc2Workflows(browser, base, { open, checkLayout }) {
    const folder = process.env.HCB_UI_CAPTURE_DIR;
    const take = async (page, name, anchor) => {
        if (!folder) return;
        if (anchor) await anchor.evaluate(n => n.scrollIntoView({ block: 'center' }));
        await page.evaluate(async () => {
            await document.fonts.ready;
            await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        });
        await page.screenshot({ path: path.join(folder, 'rc2-' + name + '.png'), animations: 'disabled' });
    };
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
    context.setDefaultTimeout(8000);
    const visit = route => open(context, base, '/contest/demo/' + route, 'RC2 ' + route);
    const readable = async (page, name) => {
        await checkLayout(page, name);
        const overlap = await page.locator('dialog[open] .contest-impact').evaluateAll(groups => groups.some(group => {
            const boxes = [...group.children].map(el => el.getBoundingClientRect()).filter(r => r.height);
            return boxes.some((box, i) => i && box.top < boxes[i - 1].bottom);
        }));
        assert.equal(overlap, false, name + ' has overlapping confirmation steps');
    };
    const compact = async (page, name) => {
        await readable(page, name);
        await page.setViewportSize({ width: 375, height: 812 });
        await readable(page, 'mobile ' + name);
        await page.setViewportSize({ width: 1440, height: 960 });
    };
    const click = (page, name) => page.getByRole('button', { name, exact: true }).click();
    const captureUrl = base + '/contest/demo/live/capture';
    const capture = async () => (await context.request.get(captureUrl + '/data', { failOnStatusCode: true })).json();
    let initial;
    try {
        const results = await visit('results#reconcile');
        await results.getByText('已入库，等待 CC 查收', { exact: true }).waitFor();
        await take(results, 'reconcile');
        await results.getByText(/^录像覆盖与补传/).click();
        await results.getByText('8.5 秒', { exact: true }).waitFor();
        await results.getByText(/^入场、监考与求助/).click();
        await results.getByText('13.5 秒', { exact: true }).waitFor();
        await click(results, '登记问题');
        await results.getByLabel('负责人', { exact: true }).fill('技术组');
        await results.getByLabel('问题简述').fill('复核断档 <录制>');
        await results.getByLabel('影响范围').fill('第一排两队');
        await results.getByLabel('复现步骤').fill('切换测试机网络');
        await compact(results, 'issue form');
        await click(results, '保存问题');
        await results.getByText('复核断档 <录制>', { exact: true }).first().waitFor();
        await results.getByRole('button', { name: '查看与复测' }).first().click();
        await results.getByLabel('复测通过，关闭问题').check();
        await click(results, '保存问题');
        await results.getByText('请先填写复测结果。').waitFor();
        await results.getByLabel('复测结果', { exact: true }).fill('补传成功');
        await click(results, '保存问题');
        await results.getByText('已关闭', { exact: true }).first().waitFor();
        const [file] = await Promise.all([results.waitForEvent('download'), click(results, '下载核对报告')]);
        assert.match(file.suggestedFilename(), /\.json$/);
        const data = JSON.parse(await readFile(await file.path(), 'utf8'));
        assert.equal(data.reports[0].retest, '补传成功');
        assert.equal(data.recording.missing, 1);
        await compact(results, 'reconciliation');
        await results.close();

        const control = await visit('control?drill=entry#features');
        await click(control, '处理意外');
        const incident = control.getByRole('region', { name: '处理意外' });
        await incident.getByText(/110 \/ 113 台已同步/).waitFor();
        await incident.getByText(/需人工核对 3 台/).click();
        await incident.getByText(/队伍 13 · 失联/).waitFor();
        await incident.getByText(/队伍 36 · 待回报/).waitFor();
        await compact(control, 'incident');
        if (folder) await control.locator('#control-phase').screenshot({
            path: path.join(folder, 'rc2-incident.png'), animations: 'disabled',
        });
        await click(control, '核对参赛方式');
        const focusedEntry = () => control.waitForFunction(() => document.activeElement?.textContent === '预览全场切换');
        await focusedEntry();
        await control.getByRole('link', { name: '赛事总览', exact: true }).click();
        await control.locator('#control-phase[data-key=work]').waitFor();
        await click(control, '处理意外');
        await click(control, '核对参赛方式');
        await focusedEntry();
        assert.equal(await control.locator('dialog[open]').count(), 0);
        await click(control, '预览全场切换');
        await control.getByText(/全场报名 120 队/).waitFor();
        await control.getByLabel(/切换原因/).fill('网络故障，已通知队伍保存代码');
        const ack = control.getByLabel(/已通知全场保存代码/);
        await ack.check();
        await click(control, '重新预览');
        await control.waitForFunction(() => ![...document.querySelectorAll('button')].some(n => n.textContent === '重新预览' && n.disabled));
        assert.equal(await ack.isChecked(), false);
        await take(control, 'handover');
        await compact(control, 'emergency entry');
        await ack.check();
        await click(control, '确认切换到浏览器');
        await control.getByText(/已改用浏览器/).waitFor();
        await click(control, '处理意外');
        await incident.getByText(/本场用浏览器参赛/).waitFor();
        assert.equal(await incident.getByText(/台已同步/).count(), 0);
        await click(control, '收起处理步骤');
        await control.getByText(/重新选择 CC 采集权限/).click();
        assert.equal(await control.getByLabel(/本次允许终端/).count(), 0);
        await control.getByLabel('本次允许后置机位').check();
        await click(control, '预览全场切换');
        await control.getByText(/需重新登录并确认共享。本次允许后置机位。/).waitFor();
        await compact(control, 'restore CC');
        await control.getByLabel(/切换原因/).fill('恢复监考');
        await ack.check();
        await click(control, '确认切换到HCB CC');
        await control.getByText(/已改用HCB CC/).waitFor();
        await control.close();

        for (const [phase, action, field, key] of [
            ['before', '整体顺延', '顺延分钟数', 'delayMinutes'],
            ['running', '延长比赛', '延长分钟数', 'extendMinutes'],
            ['frozen', '调整封榜', '最后几分钟封榜', 'freezeMinutes'],
        ]) {
            const clock = await visit('control?drill=clock&phase=' + phase);
            await click(clock, action);
            const minutes = clock.getByLabel(field);
            await minutes.fill('10');
            await clock.getByLabel('调整原因').fill('测试赛时钟演练');
            await clock.getByLabel(/同时发全场公告/).check();
            if (phase === 'frozen') {
                const exposure = clock.getByLabel(/我已核对将提前公开的成绩范围/);
                await exposure.check();
                await minutes.fill('15');
                assert.equal(await exposure.isChecked(), false);
                await minutes.fill('300');
                await clock.getByText(/封榜时长应小于比赛时长/).waitFor();
                await minutes.fill('0');
                await clock.getByText(/部分原来封榜的成绩将立即公开/).waitFor();
                await take(clock, 'freeze');
                await exposure.check();
            }
            await compact(clock, 'contest time ' + phase);
            const save = clock.waitForRequest(r => r.method() === 'POST' && r.url().includes('/control?drill=clock'));
            await click(clock, '确认' + action);
            await clock.getByText(/预览赛程已更新/).waitFor();
            const payload = JSON.parse((await save).postDataJSON().payload);
            assert.equal(payload[key], phase === 'frozen' ? 0 : 10);
            assert.equal(payload.confirmExposure, phase === 'frozen');
            assert.equal(payload.announce, true);
            await clock.close();
        }
        const jury = await visit('jury');
        await jury.getByLabel('原因', { exact: true }).fill('核查样例');
        await click(jury, '暂缓公布');
        await click(jury, '更正与重测');
        await jury.getByLabel('全场更正内容').fill('A 题样例输出已修正，已提交的代码由裁判统一重测。');
        await click(jury, '预览更正');
        await click(jury, '确认发给全场');
        await jury.getByText(/已发布全场更正/).waitFor();
        if (!await jury.locator('#jury-treatment').count()) await click(jury, '更正与重测');
        await click(jury, '预览重测范围');
        await jury.getByLabel('重测原因').fill('同步更新评测数据');
        await take(jury, 'rejudge', jury.locator('#jury-treatment'));
        await compact(jury, 'review');
        await click(jury, '保存快照并重测');
        await jury.getByText(/暂缓仍生效/).waitFor();
        await click(jury, '公布');
        await jury.locator('#jury-confirm').getByLabel('原因').fill('已核对结果');
        await click(jury, '恢复公布');
        await jury.getByText('当前没有暂缓公布的题目。').waitFor();
        await jury.close();

        const fixture = await capture();
        initial = fixture.settings;
        const hasRelay = fixture.relay.enabled;
        if (process.env.HCB_RELAY_TEST_BIN) assert.ok(hasRelay && fixture.relay.online, 'RC2 needs the configured test Relay online');
        const recording = await visit('live/capture');
        await recording.getByRole('button', { name: '只录屏幕', exact: true }).waitFor();
        await compact(recording, 'capture quick settings');
        await take(recording, 'quick');
        await recording.getByRole('link', { name: '估算带宽与空间' }).click();
        await recording.waitForURL('**/live/capture#settings');
        await recording.getByLabel('录制全程留档', { exact: true }).check();
        await recording.getByLabel('预计人数', { exact: true }).fill('180');
        await recording.getByLabel('预计队数', { exact: true }).fill('60');
        await recording.getByLabel('上行 / Mbps', { exact: true }).fill('200');
        await recording.getByLabel('Relay 出口 / Mbps', { exact: true }).fill('100');
        const seats = recording.getByLabel('并发机位', { exact: true });
        await seats.fill('60');
        await recording.getByLabel('同时监看屏幕路数', { exact: true }).fill('20');
        await recording.getByLabel('同时监看正面路数', { exact: true }).fill('6');
        await recording.locator('[data-stations="60"]').getByText(/同时监看 26 路/).waitFor();
        await recording.locator('[data-stations="60"]').getByText(/60 队（当前报名/).waitFor();
        await recording.locator('[data-stations="60"]').getByText(/建议可用空间/).waitFor();
        await compact(recording, 'venue capacity');
        await take(recording, 'capacity', recording.getByLabel('每路观看端数'));
        await recording.getByText(/仅录像就需 518.40 Mbps/).waitFor();
        await take(recording, 'budget', recording.locator('[data-stations="60"]'));
        for (const stream of ['留档 · 屏幕', '留档 · 摄像头'])
            await recording.getByLabel(stream, { exact: true }).selectOption('high');
        await recording.locator('[data-stations="60"]').getByText('建议上行 126.72 Mbps').waitFor();
        assert.equal(await recording.getByText(/场地上行余量不足/).count(), 0);
        await take(recording, 'fit', recording.locator('[data-stations="60"]'));
        await recording.locator('#record-tab-capture').click();
        await click(recording, '只看屏幕');
        await recording.getByText(/录制设置还有未保存的修改/).waitFor();
        await recording.getByRole('link', { name: '估算带宽与空间' }).click();
        assert.equal(await seats.inputValue(), '60');
        if (!hasRelay) {
            // Estimating a recording is valid without a Relay. Starting one must
            // fail without modifying the existing capture configuration.
            const denied = await context.request.post(captureUrl, { data: { operation: 'settings',
                payload: JSON.stringify({ settings: { recording: { archive: { enabled: true } } }, versions: fixture.versions }) } });
            assert.equal(denied.status(), 409);
            assert.match((await denied.json()).error, /HCB Relay/);
            assert.deepEqual((await capture()).settings, initial);
            await recording.getByLabel('录制全程留档', { exact: true }).uncheck();
        }
        await click(recording, '保存录制设置');
        await recording.getByText('录制设置已保存', { exact: true }).waitFor();
        const savedPlan = (await capture()).settings.recording;
        assert.equal(savedPlan.planning.uplinkMbps, 200);
        assert.equal(savedPlan.archive.enabled, hasRelay);
        await recording.locator('#record-tab-capture').click();
        for (const mode of hasRelay ? ['只看屏幕', '只录屏幕'] : ['只看屏幕']) {
            recording.once('dialog', prompt => prompt.accept());
            await click(recording, mode);
            await recording.getByText('已应用「' + mode + '」', { exact: false }).waitFor();
            const { settings } = await capture();
            assert.equal(settings.monitorOnly, mode === '只看屏幕');
            assert.equal(settings.webcam || settings.webcamAudio || settings.allowBroadcast, false);
            assert.equal(settings.recording.archive.enabled, mode === '只录屏幕');
            assert.equal(settings.recording.clips.enabled, false);
        }
        await recording.close();
    } finally {
        try {
            // The general recording drill runs on this same preview server.
            // Restore the two-source fixture including its original bitrate plan.
            if (initial) {
                const { versions } = await capture();
                const { enabled, monitorOnly, webcam, webcamAudio, screenDuringContest, allowBroadcast, recording } = initial;
                const settings = { enabled, monitorOnly, webcam, webcamAudio, screenDuringContest, allowBroadcast, recording };
                await context.request.post(captureUrl, { failOnStatusCode: true,
                    data: { operation: 'settings', payload: JSON.stringify({ settings, versions }) } });
                assert.deepEqual((await capture()).settings, initial, 'RC2 rehearsal leaked capture settings');
            }
        } finally { await context.close(); }
    }
}
