import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { TextWriter, Uint8ArrayReader, ZipReader } from '@zip.js/zip.js';
import { describe, expect, it, vi } from 'vitest';
import { archiveRuns, codeArchive, safePart } from '../lib/code-archive';
import { resultBoard, type ResultsData } from '../lib/results';
import { defaultSettings } from '../lib/settings';
import { demoData } from './fixture';

function fixture(): ResultsData {
    const data = demoData();
    data.teams[0].name = data.teams[1].name = '../重名队';
    data.teams[0].organization = data.teams[1].organization = '学校\\甲';
    return {
        data, settings: { ...defaultSettings, manualOnly: true, manualBoards: [{ id: 'x', name: '测试', teamIds: ['1', '2'] }] },
        problemIds: [101, 102, 103], beginAt: 0, endAt: 10000, at: 12000, lockAt: null, unlocked: true, coaches: {},
    };
}

describe('per-team source code archive', () => {
    it('keeps all attempts in the journal, scopes by team and picks the last AC per team and problem', () => {
        const source = fixture();
        const first = source.data.submissions[0];
        source.archiveJournal = [...source.data.submissions,
            { ...first, submission_id: 'later', timestamp: 5000000 },
            { ...first, submission_id: 'wrong', status: 'WRONG_ANSWER', timestamp: 5000010 }, first];
        const selected = resultBoard(source, 'manual-x');
        const ids = (mode: 'all' | 'accepted' | 'last') => archiveRuns(source, selected, mode).map(r => r.submission_id);
        expect(ids('all')).toHaveLength(7);
        expect(ids('accepted')).toHaveLength(6);
        expect(ids('last').sort()).toEqual(['later', 's-1', 's-2', 's-3', 's-4']);
        expect(archiveRuns(source, selected, 'all')[0].problem_id).toBe(101);
    });

    it('aborts before adding a slow source if the operator lost access while waiting for storage', async () => {
        const source = fixture();
        let revoked = false, reads = 0;
        const clock = vi.spyOn(performance, 'now').mockReturnValue(10);
        try {
            const zip = codeArchive(source, resultBoard(source, 'manual-x'), 'all', async ids => {
                return new Map(ids.map(id => [id, async () => {
                    reads++;
                    clock.mockReturnValue(5010);
                    revoked = true;
                    return { data: Buffer.from('private'), extension: 'cpp' };
                }]));
            }, async () => {
                if (revoked) throw Error('permission ended');
            });
            await expect(buffer(zip)).rejects.toThrow('permission ended');
            expect(reads).toEqual(1);
        } finally {
            clock.mockRestore();
        }
    });

    it('finishes a readable ZIP after absent and broken storage objects and handles duplicate names', async () => {
        const source = fixture();
        const broken = () => Readable.from((async function* () { yield Buffer.from('partial'); throw Error('missing'); })());
        const stream = codeArchive(source, resultBoard(source, 'manual-x'), 'all', async ids => {
            expect(ids).toHaveLength(5);
            return new Map(ids.filter(id => id !== 's-0').map(id => [id, async () => ({
                data: id === 's-1' ? broken() : id === 's-2' ? Readable.from([Buffer.from('测试')]) : Buffer.from(id),
                extension: id === 's-4' ? '../x' : 'cpp',
            })]));
        });
        const zip = new ZipReader(new Uint8ArrayReader(await buffer(stream)), { useWebWorkers: false });
        const contents = new Map<string, string>();
        for (const entry of await zip.getEntries()) {
            expect(entry.filename).not.toMatch(/\\|\.\.\/|^\//);
            if (!entry.directory) contents.set(entry.filename, await entry.getData(new TextWriter(), { checkSignature: true }));
        }
        await zip.close();
        const files = [...contents.keys()];
        expect(files.filter(p => p.endsWith('队伍信息.json'))).toHaveLength(2);
        expect(new Set(files.filter(p => p.includes('/')).map(p => p.split('/')[0])).size).toBe(2);
        expect(files.filter(p => p.endsWith('.cpp'))).toHaveLength(2);
        expect(files.some(p => p.endsWith('s-4.txt'))).toBe(true);
        expect([...contents.values()]).toContain('测试');
        expect(contents.get('提交记录.csv')).toMatch(/s-0[^\n]+缺失/);
        expect(contents.get('提交记录.csv')).toMatch(/s-1[^\n]+缺失/);
        expect(contents.get('归档说明.txt')).toContain('已归档 3 份，缺失 2 份');
        expect(safePart('CON.', '空')).toBe('_CON');
        expect(safePart('..', '空')).toBe('空');
    });
});
