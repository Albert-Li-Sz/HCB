import { describe, expect, it } from 'vitest';
import { ccUploadAllowed, contestantPath, entryMatch, entryOf, entryStage, nextEntry, submissionKey } from '../lib/contest-entry';

describe('HCB Contest Center entry', () => {
    const tid = '1234567890123456789abcde';
    it('separates CC shell capabilities from the editor, preserves old client updates and drops them for web', () => {
        const initial = nextEntry({}, { mode: 'cc', revision: 0, cliSubmit: true });
        expect(initial).toMatchObject({ cliSubmit: true, editor: 'internal' });
        expect(initial.cliPrint).toBeUndefined();
        const doc = { hcbEntry: initial };
        expect(nextEntry(doc, { mode: 'cc', revision: 1 }).cliSubmit).toBe(true);
        const changed = nextEntry(doc, { mode: 'cc', revision: 1, cliSubmit: false, cliPrint: true });
        expect(changed.cliPrint).toBe(true);
        expect(changed.cliSubmit).toBeUndefined();
        expect(nextEntry(doc, { mode: 'web', revision: 1 }).cliSubmit).toBeUndefined();
        expect(() => nextEntry(doc, { mode: 'cc', revision: 1, cliSubmit: 'false' })).toThrow();
    });
    it('preserves Web for old contests and rejects stale or locked changes', () => {
        const old = { mode: 'web', editor: 'both', revision: 0 };
        expect(entryOf({})).toEqual(old);
        expect(entryMatch({})).toEqual({ 'hcbEntry.revision': { $exists: false }, 'hcbEntry.locked': { $ne: true } });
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
