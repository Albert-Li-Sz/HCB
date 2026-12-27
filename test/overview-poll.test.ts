import { describe, expect, it, vi } from 'vitest';
import type { Context } from 'hydrooj';
import { applyOverview } from '../lib/overview-routes';

const { statuses, records, scores } = vi.hoisted(() => ({
    statuses: vi.fn(), records: vi.fn(), scores: vi.fn(),
}));
vi.mock('hydrooj', () => ({
    Handler: class {}, Types: {}, PERM: { PERM_VIEW_CONTEST_SCOREBOARD: 1n }, param: () => () => undefined,
    ContestModel: { getMultiStatus: statuses, canShowRecord: () => true, isLocked: () => false }, RecordModel: { getMulti: records },
    TaskModel: { count: async () => 0 },
}));
vi.mock('../lib/points-routes', () => ({ readPoints: scores }));
vi.mock('../lib/host', () => ({ hostPressure: () => ({}), judgePressure: () => [] }));
vi.mock('../lib/site-store', () => ({ readSitePlan: async () => null }));
vi.mock('../lib/resolver-data', () => ({ resolverCodeBase: () => '/' }));

describe('得分制总览轮询', () => {
    it('仅合并同一账号、权限与封榜状态的并发流水查询，每次独立读取 Hydro 榜单', async () => {
        let Data!: new () => { get(): Promise<void>; response: { body: string } };
        applyOverview({
            db: { collection: () => ({ find: () => ({ toArray: async () => [] }) }) },
            Route: (name: string, _: string, handler: typeof Data) => { if (name.endsWith('_data')) Data = handler; },
            i18n: { load: vi.fn() },
        } as unknown as Context, { loadSettings: vi.fn(), loadData: vi.fn() });
        const now = Date.now();
        const rows = Array.from({ length: 20 }, (_, uid) => ({
            uid, journal: Array.from({ length: 500 }, (_, i) => ({
                rid: Math.floor((now - 10000) / 1000).toString(16) + (uid * 500 + i).toString(16).padStart(16, '0'),
                pid: 1, status: 1,
            })),
        }));
        statuses.mockImplementation(() => ({ project: () => ({ toArray: async () => structuredClone(rows) }) }));
        const runs = rows.flatMap(row => row.journal.map(run => ({ _id: run.rid, status: 2 })));
        records.mockImplementation(() => ({ toArray: async () => structuredClone(runs) }));
        scores.mockResolvedValue({ points: { labels: ['A'], rows: [] } });
        async function poll(uid = 1, allowed = true, unlocked = false, rule = 'strictioi') {
            const h = Object.assign(new Data(), {
                user: { _id: uid, hasPerm: () => allowed }, response: { body: '' },
                tdoc: { domainId: 'd', docId: 't', rule, pids: [1], unlocked, lockAt: new Date(now - 20000),
                    beginAt: new Date(now - 60000), endAt: new Date(now + 60000) },
            });
            await h.get();
            return JSON.parse(h.response.body);
        }
        const results = await Promise.all([poll(), poll(), poll()]);
        expect(results[0]).toMatchObject({ submissions: 10000, accepted: 0, status: 'frozen' });
        expect(scores).toHaveBeenCalledTimes(3);
        expect(statuses).toHaveBeenCalledTimes(1);
        expect(records).toHaveBeenCalledTimes(1);
        runs[0].status = 1;
        const [updated, , hidden, open, ordinary] = await Promise.all([poll(), poll(2), poll(1, false), poll(1, true, true), poll(1, true, false, 'ioi')]);
        expect(statuses).toHaveBeenCalledTimes(6);
        expect(records).toHaveBeenCalledTimes(4);
        expect(updated.accepted).toBe(1);
        expect(hidden).toMatchObject({ visibleRecords: false, accepted: null, scoreVisible: false });
        expect(open).toMatchObject({ status: 'running', lockAt: null });
        expect(ordinary.accepted).toBe(10000);
    });
});
