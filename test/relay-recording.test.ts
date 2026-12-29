import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultCaptureSettings } from '../lib/live/capture';
import { needsRecording } from '../lib/live/capture-policy';
import { evaluateRoute, routeHealth, type RelayAssignment } from '../lib/live/relay-plan';
import { recordingHealth, setRelayConnection, type RelayStatus } from '../lib/live/video-relay';
import { probeRecordingStorage, recordingTests } from '../lib/recording-tests';
import { relayFreeBytes } from '../lib/recording-store';

const good = { online: true, recordable: true };
const full = { online: true, recordable: false, recordingIssue: 'space' };
const readOnly = { online: true, recordable: false, recordingIssue: 'write' };
const plan = { primary: 'default', standby: 'backup', automatic: true, revision: 1 };
const config = (name: string) => ({ url: 'https://' + name + '.test', backend: 'https://' + name + '.test', key: 'x'.repeat(64) });
function serve(status: RelayStatus) {
    setRelayConnection({ ...config('primary'), nodes: { backup: config('backup') } });
    const request = vi.fn(async () => Response.json(status));
    vi.stubGlobal('fetch', request);
    return request;
}
afterEach(() => {
    setRelayConnection();
    vi.unstubAllGlobals();
});

describe('录像中转可用性', () => {
    it('旧节点仍可用，已知的预留空间和在途分片不可挪用', () => {
        expect(recordingHealth({ online: true }).recordable).toBe(true);
        expect(recordingHealth({ online: true, free: (20 << 20) + 100, reserve: 100 }).recordable).toBe(true);
        expect(recordingHealth({ online: true, free: (20 << 20) + 100, reserve: 100, reserved: 1 }).recordable).toBe(false);
        expect(recordingHealth({ online: true, free: 100, reserve: 100 }).recordable).toBe(false);
        expect(recordingHealth({ online: true, free: 200, reserve: 100, reserved: 100 }).recordable).toBe(false);
        expect(recordingHealth({ online: false, recordable: true }).recordable).toBe(false);
        expect(recordingHealth({ online: true, recordable: false, recordingIssue: 'raw error' }).reason).toBe('录像存储不可用');
    });

    it('容量估算扣除正在写入的分片，磁盘状态未知时不展示错误的零容量', () => {
        expect(relayFreeBytes({ free: 1000, reserve: 100 })).toBe(900);
        expect(relayFreeBytes({ free: 1000, reserve: 100, reserved: 150 })).toBe(750);
        expect(relayFreeBytes({ free: 1000, reserve: 100, reserved: 950 })).toBe(0);
        expect(relayFreeBytes({ free: 0, reserve: 100, recordingIssue: 'disk' })).toBeNull();
        expect(relayFreeBytes({ free: 1000, reserve: 100, reserved: -1 })).toBeNull();
        expect(relayFreeBytes({ free: 1000 })).toBeNull();
    });

    it('按整场和考点设置决定是否要求可写，任一考点需要片段也算录制', () => {
        const settings = defaultCaptureSettings();
        settings.recording.archive.enabled = true;
        expect(needsRecording(settings)).toBe(false);
        settings.enabled = true;
        expect(needsRecording(settings)).toBe(true);
        expect(needsRecording(settings, { sites: [{ recording: 'off' }, { recording: 'accepted' }] })).toBe(false);
        settings.recording.archive.enabled = false;
        settings.recording.clips.enabled = true;
        expect(needsRecording(settings, { sites: [{ recording: 'off' }, { recording: 'accepted' }] })).toBe(true);
        expect(needsRecording(settings, { sites: [{ recording: 'archive' }] })).toBe(false);
        settings.monitorOnly = true;
        expect(needsRecording(settings)).toBe(false);
    });

    it('只在连续三次不可用且备用可写时接管，恢复后仍需手动切回', () => {
        const doc: RelayAssignment = { relayId: 'default', relayPlan: plan };
        let now = 0;
        function tick(primary: RelayStatus, backup: RelayStatus = good, recording = true) {
            const result = evaluateRoute(doc, new Date(now += 10_000), primary, backup, recording);
            doc.relayProbe = result.probe;
            return result;
        }
        expect(tick(readOnly).takeover).toBe(false);
        expect(tick(full).takeover).toBe(false);
        expect(tick(good).probe.failures).toBe(0);
        expect(tick(full).takeover).toBe(false);
        expect(tick(full).takeover).toBe(false);
        expect(tick(full, readOnly).takeover).toBe(false);
        expect(tick(full).takeover).toBe(true);
        doc.relayId = 'backup';
        expect(tick(good, full).takeover).toBe(false);
        expect(tick(full).takeover).toBe(false);
    });

    it('仅监考时不因磁盘切换，掉线仍会接管，切换录制策略后重新计数', () => {
        const doc: RelayAssignment = { relayPlan: plan };
        const offline = { online: false };
        for (let i = 1; i <= 3; i++) {
            const tick = evaluateRoute(doc, new Date(i * 10000), full, readOnly, false);
            doc.relayProbe = tick.probe;
            expect(tick.probe.failures).toBe(0);
        }
        for (let i = 1; i <= 3; i++) {
            const tick = evaluateRoute(doc, new Date(30000 + i * 10000), offline, readOnly, false);
            doc.relayProbe = tick.probe;
            expect(tick.takeover).toBe(i === 3);
        }
        expect(evaluateRoute(doc, new Date(70000), full, good, true).probe.failures).toBe(1);
    });

    it('主备都在线但不可写时显示两个具体原因，监考仍可用', async () => {
        const request = serve(readOnly);
        const doc = { relayPlan: plan };
        const health = await routeHealth(doc, full, true);
        expect(request).toHaveBeenCalledTimes(1);
        expect(health).toMatchObject({ primaryOnline: true, standbyOnline: true,
            primaryRecordable: false, standbyRecordable: false, standbyRecordingReason: '录像目录不可写' });
        expect(health.warning).toMatch(/主节点.*空间不足.*备用节点.*不可写.*无可用录像节点/);
        expect((await routeHealth(doc, full, false)).warning).toBe('');
        expect((await routeHealth({ ...doc, relayId: 'backup' }, good, true)).warning).not.toContain('已恢复');
    });

    it('拒绝检查和试录，失败前不启动磁盘压测也不向设备发指令', async () => {
        const request = serve(readOnly);
        const send = vi.fn();
        const ctx = { db: { collection: () => ({ findOne: async () => ({ relayId: 'default' }) }) } };
        const tests = recordingTests(ctx as never, { tests: {} } as never, send);
        await expect(probeRecordingStorage('default')).rejects.toThrow(/录像目录不可写/);
        await expect(tests.start('domain/contest', { kind: 'device' }, defaultCaptureSettings().recording, ['a']))
            .rejects.toThrow(/录像目录不可写/);
        expect(request.mock.calls).toEqual([['https://primary.test/v1/status', expect.anything()], ['https://primary.test/v1/status', expect.anything()]]);
        expect(send).not.toHaveBeenCalled();
    });
});
