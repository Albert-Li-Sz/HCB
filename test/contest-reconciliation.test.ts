import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { reconcilePrint, reconcileSubmissions } from '../lib/contest-reconciliation';

const local = createRequire(import.meta.url);
const { ObjectId } = createRequire(local.resolve('hydrooj/package.json'))('mongodb') as Pick<typeof import('hydrooj'), 'ObjectId'>;
const contest = { pids: [10, 11], beginAt: new Date(1000), endAt: new Date(22000) };
const id = (s: number) => ObjectId.createFromTime(s);
const run = { _id: id(10), pid: 10, uid: 13, status: 1, score: 100 };
const team = { uid: -3, members: [13, 16], journal: [{ rid: id(10), pid: 10, status: 1, score: 100 }] };
const ack = { created: new Date(11000), team: -3, state: 'received' as const, link: { rid: id(10), uid: 13, pid: 10 } };
describe('CC, Hydro and scoring reconciliation', () => {
    it('matches hidden records to team members and treats web submissions independently', () => {
        const second = { ...run, _id: id(12), uid: 16 };
        const entries = [{ ...team, journal: [{ ...team.journal[0], status: 2 }, ...team.journal, { ...team.journal[0], rid: id(12) }] }];
        const result = reconcileSubmissions(contest, entries, [run, second], [ack]);
        expect(result.issues).toEqual([]);
        expect(result.cc).toMatchObject({ total: 1, matched: 1, other: 1 });
        expect(result.grades).toMatchObject({ total: 2, matched: 2 });
        expect(JSON.stringify(result)).not.toContain(String(id(10)));
    });
    it('does not guess about unmatched, duplicate, conflicting or rejected receipts', () => {
        for (const bad of [
            { ...ack, link: undefined },
            { ...ack, link: { ...ack.link, uid: 16 } },
            { ...ack, link: { ...ack.link, pid: 11 } },
            { ...ack, team: 16 },
            { ...ack, rid: String(id(9)) },
            { ...ack, link: { ...ack.link, rid: id(9) } },
            { ...ack, state: 'rejected' as const },
        ]) {
            const result = reconcileSubmissions(contest, [team], [run], [bad]);
            expect(result.cc.matched).toBe(0);
            expect(result.issues).toHaveLength(1);
        }
        const pending = { ...ack, state: 'pending' as const };
        const result = reconcileSubmissions(contest, [team], [run], [pending, ack, { ...pending, link: undefined }]);
        expect(result.cc).toMatchObject({ pending: 2, recoverable: 1, matched: 0 });
        expect(result.issues.map(x => x.problem)).toEqual(['已入库，等待 CC 查收', '多个回执指向同一提交', '待查收，未绑定记录']);
    });
    it('does not equate judging, missing, stale, orphan or out-of-window submissions', () => {
        const records = [run, { ...run, _id: id(8), status: 20 }, { ...run, _id: id(0) },
            { ...run, _id: id(22) }, { ...run, _id: id(9) }, { ...run, _id: id(1), pid: 20 }];
        const result = reconcileSubmissions(contest, [{ ...team, journal: [
            { ...team.journal[0], score: 50 }, { ...team.journal[0], rid: id(4) },
        ] }], records, []);
        expect(result.grades).toEqual({ total: 6, matched: 0, different: 1, missing: 1, waiting: 1, outside: 3, orphan: 1 });
        expect(result.issues).toHaveLength(4);
    });
    it('counts each task once, keeps browser printing separate and traces uncertain receipts', () => {
        const link = { uid: 7, taskId: String(id(1)), created: new Date(42000) };
        const rows = [1, 2].map(n => ({ docId: id(n), owner: 7, status: 'printed' }));
        const result = reconcilePrint(rows, [link, { ...link, uid: 8 }, link,
            { ...link, taskId: undefined }, { ...link, taskId: String(id(3)) }]);
        expect(result).toMatchObject({ printed: 2, total: 2, receipts: 5, matched: 1, other: 1 });
        expect(result.pending.map(r => r.state)).toEqual(['任务账号不符', '多份回执指向同一任务', '尚未分配任务号', '未查到对应任务']);
        expect(result.pending[0]).toMatchObject({ uid: 8, task: String(id(1)), at: 42000 });
    });
    it('keeps failed and pending jobs visible without exposing documents', () => {
        const rows = ['pending', 'printed', 'failed', 'printing'].map((status, n) => ({ docId: id(n), owner: 7, status, content: 'private' }));
        const result = reconcilePrint(rows);
        expect(result.printed).toBe(1);
        expect(result.pending.map(v => v.state)).toEqual(['排队中', '失败', '打印中']);
        expect(JSON.stringify(result)).not.toContain('private');
    });
});
