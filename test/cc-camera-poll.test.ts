import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cameraPolls = createRequire(import.meta.url)('./cc-camera-poll.cjs');
const reset = () => Object.assign(Error('connection reset'), { code: 'ECONNRESET' });

describe('capture-page rehearsal', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

    it('counts a lost episode and recovers only on the next scheduled heartbeat', async () => {
        const timers = cameraPolls();
        const main = vi.fn().mockRejectedValueOnce(reset()).mockRejectedValueOnce(reset()).mockResolvedValue(undefined);
        const rear = vi.fn().mockResolvedValue(undefined);
        const stop = timers.watch('main', main, () => true);
        const stopRear = timers.watch('rear', rear, () => true);
        await vi.advanceTimersByTimeAsync(14999);
        expect(main).toHaveBeenCalledTimes(2);
        expect(rear).toHaveBeenCalledTimes(2);
        expect(timers.stats()).toMatchObject({ n: 2, missed: 2, interruptions: 1, recovered: 0 });
        await vi.advanceTimersByTimeAsync(1);
        await Promise.all([stop(), stopRear()]);
        await vi.advanceTimersByTimeAsync(5000);
        expect(timers.stats()).toMatchObject({ n: 4, missed: 2, recovered: 1, maxGapMs: 15000, codes: { ECONNRESET: 2 } });
        expect(main).toHaveBeenCalledTimes(3);
    });

    it('coalesces overlapping ticks and does not revive a stopped device', async () => {
        const timers = cameraPolls();
        let finish!: () => void;
        const send = vi.fn(() => new Promise<void>(done => { finish = done; }));
        const stop = timers.watch('main', send, () => true);
        await vi.advanceTimersByTimeAsync(15000);
        expect(send).toHaveBeenCalledTimes(1);
        finish();
        await vi.advanceTimersByTimeAsync(0);
        expect(send).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(5000);
        const pending = stop();
        finish();
        await pending;
        expect(send).toHaveBeenCalledTimes(2);
        expect(timers.stats()).toMatchObject({ n: 2, busy: 3 });
    });

    it('rejects a failed or excessively late recovery even when a socket stayed open', async () => {
        for (const answer of [false, true]) {
            const timers = cameraPolls();
            let attempts = 0;
            const stop = timers.watch('rear', async () => {
                if (++attempts < 13 || !answer) throw reset();
            }, () => true);
            await vi.advanceTimersByTimeAsync(65000);
            expect(() => timers.stats()).toThrow(/lost|deadline/);
            await stop();
        }
    });

    it('does not hide revoked access, invalid payloads, socket closure or an unresolved last tick', async () => {
        for (const reason of ['denied', 'invalid', 'closed', 'unresolved']) {
            const timers = cameraPolls();
            const stop = timers.watch('rear', async () => {
                if (reason === 'denied') throw Object.assign(reset(), { status: 403 });
                if (reason === 'invalid') throw Error('inactive');
                throw reset();
            }, () => reason !== 'closed');
            await vi.advanceTimersByTimeAsync(5000);
            await stop();
            expect(() => timers.stats()).toThrow(/rejected|socket closed|stopped before/);
        }
    });
});
