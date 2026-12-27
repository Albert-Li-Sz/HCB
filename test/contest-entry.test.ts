import { describe, expect, it } from 'vitest';
import { currentEpoch, emergencyEntry, entryEpoch, sameEntry, ccUploadAllowed, contestantPath, entryMatch, entryOf, entryStage, nextEntry, submissionKey } from '../lib/contest-entry';

describe('HCB Contest Center entry', () => {
    const tid = '1234567890123456789abcde';
    it('ignores retired CC command settings on stored contests and old settings requests', () => {
        const legacy = { mode: 'cc', editor: 'file', revision: 1, rear: true, cliSubmit: true, cliPrint: true };
        expect(entryOf({ hcbEntry: legacy })).toEqual({ mode: 'cc', editor: 'internal', revision: 1, rear: true });
        expect(entryOf({ hcbEntry: { ...legacy, mode: 'web', editor: 'both' } })).toEqual({ mode: 'web', editor: 'both', revision: 1, rear: true });
        expect(nextEntry({ hcbEntry: legacy }, { mode: 'cc', revision: 1, cliSubmit: true, cliPrint: true }))
            .toEqual({ mode: 'cc', editor: 'internal', revision: 2, rear: true });
        expect(legacy.cliSubmit && legacy.cliPrint).toBe(true);
    });
    it('rotates credentials for each emergency change and never renews a previous consent', () => {
        const first = { ...nextEntry({}, { revision: 0, mode: 'cc', rear: true, cliSubmit: true, cliPrint: true, warmup: 20,
            contact: '值班室', retention: '赛后两天' }), locked: true };
        expect(sameEntry({ hcbEntry: first }, {})).toBe(true);
        expect(currentEpoch({})).toEqual({ epoch: { $exists: false } });
        expect(emergencyEntry(first, 'web')).toEqual({ mode: 'web', editor: 'both', locked: true, revision: 2, epoch: 2,
            retention: '赛后两天' });
        expect(first).not.toHaveProperty('contact');
        expect(entryOf({ hcbEntry: { ...first, contact: '旧通知' } })).not.toHaveProperty('contact');
        const second = emergencyEntry(first, 'web');
        const third = emergencyEntry(second, 'cc');
        const doc = { hcbEntry: third };
        expect(entryEpoch(doc)).toEqual({ epoch: 3 });
        expect(currentEpoch(doc)).toEqual({ epoch: 3 });
        expect(sameEntry(doc, {})).toBe(false);
        expect(sameEntry(doc, second)).toBe(false);
        expect(sameEntry(doc, third)).toBe(true);
        expect(third.rear || third.warmup).toBeUndefined();
        expect(emergencyEntry(second, 'cc', { cliPrint: true, cliSubmit: true, rear: true })).toEqual({ ...third, rear: true });
        expect(() => emergencyEntry(first, 'web', { rear: true })).toThrow(/后置机位/);
        expect(() => emergencyEntry(second, 'cc', { rear: 'yes' })).toThrow(/后置机位/);
        expect(() => emergencyEntry(first, 'cc')).toThrow(/切换目标/);
        expect(() => emergencyEntry(first, 'anything')).toThrow(/切换目标/);
        expect(() => emergencyEntry({ ...first, locked: false }, 'web')).toThrow(/切换目标/);
    });

    it('preserves Web for old contests and rejects stale or locked changes', () => {
        const old = { mode: 'web', editor: 'both', revision: 0 };
        expect(entryOf({})).toEqual(old);
        expect(entryMatch({})).toEqual({ 'hcbEntry.revision': { $exists: false }, 'hcbEntry.locked': { $ne: true }, hcbSitesRequired: { $ne: true } });
        const input = { mode: 'cc', editor: 'file', revision: 0 };
        const doc = { hcbEntry: nextEntry({}, input) };
        expect(doc.hcbEntry).toEqual({ ...input, editor: 'internal', revision: 1 });
        expect(entryOf({ hcbEntry: input }).editor).toBe('internal');
        expect(entryOf({ hcbEntry: { ...input, editor: 'paste' } }).editor).toBe('internal');
        expect(nextEntry({}, { mode: 'cc', revision: 0 })).toEqual(doc.hcbEntry);
        expect(() => nextEntry(doc, input)).toThrow(/更新/);
        expect(() => nextEntry({ hcbEntry: { ...old, locked: true } }, input)).toThrow(/锁定/);
        expect(() => nextEntry({}, { ...input, mode: 'all' })).toThrow();
        expect(() => nextEntry({}, { ...input, editor: 'shell' })).toThrow();
        expect(nextEntry(doc, { ...input, revision: 1, mode: 'web' })).toEqual({ ...old, revision: 2 });
    });

    it('covers contestant paths without blocking the lobby, staff and public screens', () => {
        for (const path of ['problems/', 'file/private/test.pdf', 'machine', 'agent', 'submit-client/linux',
            'print', 'api/printing/team', 'presence/beat', 'live-capture/me/segments', 'code']) {
            expect(contestantPath('/d/campus/contest/' + tid + '/' + path, null)).toBe(tid);
        }
        for (const path of ['/p/P001', '/p/1/submit', '/record', '/record-conn'])
            expect(contestantPath(path, tid.toUpperCase())).toBe(tid);
        for (const path of ['', '/cc', '/cc/problem', '/control', '/scoreboard', '/presence/data', '/edit'])
            expect(contestantPath('/contest/' + tid + path, tid)).toBeNull();
        expect(contestantPath('/p/1/submit', 'invalid')).toBeNull();
    });

    it('honors start and deadline boundaries and a shorter individual duration', () => {
        const window = (now: number) => entryStage(new Date(100), new Date(5000000), { startAt: new Date(200) }, 1, now);
        expect(window(199).stage).toBe('waiting');
        expect(window(200).stage).toBe('running');
        expect(window(3600199).stage).toBe('running');
        expect(window(3600200).stage).toBe('ended');
        expect(entryStage(new Date(10), new Date(100), { endAt: new Date(40) }, undefined, 40).stage).toBe('ended');
    });

    it('keeps a shared ACM clock and the first recording when a team opens its first problem', () => {
        const clock = (at: number) => entryStage(new Date(1000), new Date(10000),
            { startAt: new Date(4000) }, undefined, at);
        expect(clock(3500)).toMatchObject({ stage: 'waiting', begin: 4000 });
        expect(clock(5000)).toMatchObject({ stage: 'running', begin: 1000, end: 10000 });
        expect(ccUploadAllowed(clock(10020), { kind: 'archive', start: 1500, end: 10000 }, 7000)).toBe(true);
    });

    it('scopes a receipt to one domain, contest team and account', () => {
        const nonce = 'a'.repeat(32);
        const key = submissionKey('x', tid, 7, nonce);
        expect(submissionKey('x', tid, 7, nonce)).toBe(key);
        expect(submissionKey('x', tid, -7, nonce)).not.toBe(key);
        expect(submissionKey('x', tid, -7, nonce, 1)).not.toBe(submissionKey('x', tid, -7, nonce, 2));
        expect(submissionKey('y', tid, 7, nonce)).not.toBe(key);
        expect(submissionKey('x', 'b'.repeat(24), 7, nonce)).not.toBe(key);
        expect(() => submissionKey('x', tid, 7, {})).toThrow();
    });
});

it('limits final uploads to existing contest footage, a fresh channel and the personal deadline', () => {
    const clock = entryStage(new Date(1000), new Date(900000), { endAt: new Date(300000) }, undefined, 300010);
    const last = { kind: 'archive', start: 240000, end: 300000 };
    expect(ccUploadAllowed(clock, last, 298000)).toBe(true);
    expect(ccUploadAllowed(clock, { ...last, kind: 'clip' }, 298000)).toBe(true);
    for (const patch of [{ kind: 'test' }, { end: 300001 }, { start: 999 }, { start: 300000 }, { end: NaN }])
        expect(ccUploadAllowed(clock, { ...last, ...patch }, 298000)).toBe(false);
    expect(ccUploadAllowed({ ...clock, now: 390000 }, last, 298000)).toBe(false);
    expect(ccUploadAllowed(clock, last, 260000)).toBe(false);
});
