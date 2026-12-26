import { createHash } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { expect, it, describe, vi } from 'vitest';
import { demoData } from './fixture';
import { defaultSettings } from '../lib/settings';
import { chooseAccess, contestBundle } from '../lib/contest-bundle';
import { recordingReference } from '../lib/bundle-media';

async function unzip(bytes: Uint8Array) {
    const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
    const files = new Map<string, Buffer>();
    for (const entry of await reader.getEntries())
        if (!entry.directory)
            files.set(entry.filename, Buffer.from(await entry.getData(new Uint8ArrayWriter(), { checkSignature: true })));
    await reader.close();
    return files;
}
const rights = { code: true, recordings: true, dq: true };
const fixture = () => ({
    id: 'abc',
    snapshot: 'pinned',
    qualificationRevision: 2,
    excluded: new Set(['2']),
    access: rights,
    source: {
        data: demoData(),
        settings: { ...defaultSettings, manualOnly: true, manualBoards: [{ id: 'x', name: 'A 组', teamIds: ['1', '2'] }] },
        beginAt: 0,
        endAt: 5000,
        at: 10000,
        lockAt: null,
        unlocked: true,
        coaches: {},
        problemIds: [101, 102, 103],
    },
});
describe('一键归档', () => {
    it('记录暂缓版本，成绩快照、归档清单与 CDP 保持同一暂定状态', async () => {
        const input = fixture();
        const jury = { revision: 4, holdCount: 1 };
        const files = await unzip(await buffer(contestBundle({
            ...input, source: { ...input.source, jury }, currentJury: jury,
            access: { code: false, dq: false, recordings: false },
        })));
        for (const path of ['manifest.json', '成绩/快照.json']) {
            expect(JSON.parse(files.get(path)!.toString())).toMatchObject({ final: false, jury, publicationJury: jury });
        }
        const cdp = await unzip(files.get('成绩/CDP.zip')!);
        expect(JSON.parse(cdp.get('state.json')!.toString())).toMatchObject({ finalized: null, end_of_updates: null });
    });
    it('交接岗位时中断导出，不再读取下一项受限内容', async () => {
        const load = vi.fn(async () => new Map());
        const media = vi.fn(async function* () { yield { name: '索引', data: 'private' }; });
        const checkAccess = vi.fn()
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(new Error('岗位已交接'));
        const decisions = { 2: { at: new Date(), by: 4, reason: '仅供裁判' } };
        await expect(buffer(contestBundle({ ...fixture(), decisions, checkAccess, load, media }))).rejects.toThrow('岗位已交接');
        expect(checkAccess).toHaveBeenCalledTimes(2);
        expect(load).not.toHaveBeenCalled();
        expect(media).not.toHaveBeenCalled();
    });

    it('所有文件来自同一成绩版本，按原始字节复核清单，DQ 仅进入受限目录', async () => {
        const load = vi.fn(async () => new Map());
        const bytes = await buffer(
            contestBundle({
                ...fixture(),
                load,
                decisions: { 2: { at: new Date(), by: 4, reason: '仅供裁判' } },
                media: async function* () {
                    yield {
                        name: '分段索引.jsonl',
                        data: (async function* () {
                            yield Buffer.from('{"node":1}\n');
                        })(),
                    };
                    yield { name: '完整性报告.json', data: '{}' };
                },
            }),
        );
        const files = await unzip(bytes);
        const manifest = JSON.parse(files.get('manifest.json')!.toString());
        expect(manifest).toMatchObject({
            snapshot: 'pinned',
            qualificationRevision: 2,
            boards: [{ id: 'all' }, { id: 'manual-x' }],
        });
        expect(manifest.files).toHaveLength(files.size - 2);
        for (const f of manifest.files) {
            expect(files.get(f.path)?.length).toBe(f.bytes);
            expect(createHash('sha256').update(files.get(f.path)!).digest('hex')).toBe(f.sha256);
        }
        for (const row of files.get('SHA256SUMS')!.toString().trim().split('\n')) {
            const [hash, path] = row.split('  ');
            expect(createHash('sha256').update(files.get(path)!).digest('hex')).toBe(hash);
        }
        expect(files.get('受限/取消资格.json')!.toString()).toContain('仅供裁判');
        expect(files.get('受限/录像/分段索引.jsonl')!.toString()).toContain('node');
        const scores = JSON.parse(files.get('成绩/快照.json')!.toString());
        expect(scores.standings.some((x: { id: string }) => x.id === '2')).toBe(false);
        expect(scores.submissions.some((x: { team_id: string }) => x.team_id === '2')).toBe(false);
        expect((await unzip(files.get('受限/提交代码.zip')!)).get('提交记录.csv')!.toString()).toContain('缺失');
        expect((await unzip(files.get('成绩/CDP.zip')!)).has('event-feed.ndjson')).toBe(true);
    });
    it('拒绝已撤销权限的下载，无权限时不查询录像或源文件', async () => {
        const none = { code: false, recordings: false, dq: false };
        for (const k of Object.keys(rights)) expect(() => chooseAccess({ ...rights, [k]: false }, rights)).toThrow();
        expect(chooseAccess(rights)).toEqual(rights);
        expect(chooseAccess(rights, none)).toEqual(none);
        const load = vi.fn(),
            media = vi.fn();
        const files = await unzip(await buffer(contestBundle({ ...fixture(), load, media, access: none })));
        expect([...files.keys()].some((path) => path.startsWith('受限'))).toBe(false);
        expect(load).not.toHaveBeenCalled();
        expect(media).not.toHaveBeenCalled();
    });
    it('录像索引只含节点和封存编号，不带下载凭据', () => {
        const part = {
            teamUid: 4,
            stream: 'screen',
            kind: 'archive',
            startAt: 0,
            endAt: 80,
            bytes: 50,
            mime: 'video/webm',
            createdAt: 100,
        } as const;
        const node = 'a'.repeat(24),
            id = 'b'.repeat(32),
            sha256 = 'c'.repeat(64);
        const entry = recordingReference({ ...part, path: 'relay/' + node + '/' + id + '/' + sha256 });
        expect(entry).toMatchObject({ node, id, sha256 });
        expect(JSON.stringify(recordingReference({ ...part, path: 'https://s.example/?token=secret' }))).not.toContain('secret');
    });
});
