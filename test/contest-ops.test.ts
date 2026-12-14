import { describe, expect, it } from 'vitest';
import { changesBetween, checkRevision, editReason, revisions, RevisionConflict } from '../lib/contest-ops';

describe('contest change records', () => {
    it('hides top-level and nested connection details while keeping ordinary values readable', () => {
        const diff = changesBetween(
            { iceServers: [{ credential: 'ice-old' }], apiToken: 'token-old', stream: { url: 'private-old' }, unfreezePolicy: 'scheduled' },
            { iceServers: [{ credential: 'ice-new' }], apiToken: 'token-new', stream: { url: 'private-new', enabled: true }, unfreezePolicy: 'judged' },
        );
        expect(JSON.stringify(diff)).not.toMatch(/ice-|token-|private-/);
        expect(diff).toContainEqual({ label: '自动解封条件', before: '到时直接解封', after: '等待全部评测完成' });
        expect(diff.find(({ label }) => label === 'stream')?.after).toContain('enabled');
        expect(changesBetween({ enabled: true }, { enabled: true })).toEqual([]);
    });

    it('names changed fields without copying their new values into the conflict', () => {
        const old = revisions({ tieBreak: 'icpc', apiToken: 'old-token' });
        const check = () => checkRevision({ tieBreak: 'ccpc', apiToken: 'new-token' }, old);
        expect(check).toThrow(RevisionConflict);
        expect(check).toThrow('同分规则');
        expect(check).not.toThrow(/new-token|old-token/);
        expect(editReason('  ', '默认原因')).toBe('默认原因');
        expect(editReason('x'.repeat(200), '')).toHaveLength(160);
    });
});
