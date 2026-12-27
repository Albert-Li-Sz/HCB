import type { Context, Tdoc } from 'hydrooj';
import { describe, expect, it, vi } from 'vitest';
import { inspectContest, checkPrintCoverage } from '../lib/contest-health';
import type { SitePlan } from '../lib/contest-sites';
import { attendanceBySite } from '../lib/overview-sites';
import { pointsOverview } from '../lib/overview-points';
import { preflight } from '../lib/preflight';

const entries = vi.hoisted(() => [
    { uid: -7, members: [11, 12], attend: 1 }, { uid: 2, attend: 1 }, { uid: 3, attend: 1 },
    { uid: 4, attend: 1 }, { uid: 5, attend: 1 }, { uid: 6, attend: 1 }, { uid: 7, attend: 0 },
]);
vi.mock('hydrooj', () => ({
    ContestModel: { getMultiStatus: () => ({ project: () => ({ toArray: async () => entries }) }) },
    RecordModel: { count: async () => 2 },
    STATUS: { STATUS_WAITING: 0, STATUS_COMPILING: 21, STATUS_JUDGING: 20, STATUS_FETCHED: 22 },
}));

const plan: SitePlan = {
    _id: 'd/t', domain: 'd', tid: 't', revision: 1, admins: [], onlineGroups: [],
    sites: [
        { id: 'main', name: '主校区', admins: [123], groups: [], sections: [
            { code: 'A', name: 'A', kind: 'onsite', policy: 'web', capacity: 20 },
            { code: 'B', name: 'B', kind: 'onsite', policy: 'agent', capacity: 20 },
        ] },
        { id: 'west', name: '西校区', admins: [123, 124], groups: [], sections: [
            { code: 'A', name: 'A', kind: 'onsite', policy: 'cc', capacity: 20 },
            { code: 'R', name: '线上', kind: 'online', policy: 'cc', capacity: 20, rear: true },
        ] },
    ],
    assignments: [
        { uid: -7, members: [11, 12], siteId: 'main', section: 'A', version: 1, kind: 'onsite', entered: true },
        { uid: 2, siteId: 'main', section: 'B', version: 1, kind: 'onsite' },
        { uid: 3, siteId: 'west', section: 'A', version: 1, kind: 'onsite' },
        { uid: 4, siteId: 'west', section: 'R', version: 1, kind: 'online', entered: true },
        { uid: 5, siteId: 'west', section: '', version: 1, kind: 'onsite' },
        { uid: 7, siteId: 'west', section: 'A', version: 1, kind: 'onsite', entered: true },
    ],
};
const contest = { domainId: 'd', docId: 't', rule: 'acm', allowTeam: true, pids: [8, 9],
    beginAt: new Date(Date.now() + 60000), endAt: new Date(Date.now() + 180000) } as unknown as Tdoc;
const extra = { problems: 2, settings: null, staff: 0, tickets: null, capture: null };
const deps = {
    machines: async () => [], printers: async () => 1, snapshots: vi.fn(async () => []),
    review: vi.fn(async () => ({ pending: 0, holds: 0 })),
};
function context(sites: SitePlan | null) {
    const venues = [
        { _id: 'd/t', seats: [{ uid: 11, team: -7, seat: 'A-01' }] },
        { _id: 'd/t/site/west', seats: [{ uid: 3, seat: 'A-01' }, { uid: 2, seat: 'B-01' }] },
    ];
    return { db: { collection: (name: string) => ({
        findOne: async () => name === 'hcb.sites' ? sites : null,
        find: () => ({ toArray: async () => name === 'hcb.venues' ? venues : [] }),
        countDocuments: async () => 0,
    }) } } as unknown as Context;
}

describe('多考点赛前检查', () => {
    it('允许跨考点同号，忽略错误考点机位，只检查已排区的现场队伍', async () => {
        const health = await inspectContest(context(plan), contest, deps);
        expect(health.roster).toMatchObject({ count: 6, missing: 1, sites: {
            count: 2, sections: 4, admins: 2, rear: true,
            onsite: 3, online: 1, pending: 2, noSite: 1, entered: 2, web: 1, agent: 1, onsiteCC: 1, onlineCC: 1,
            breakdown: [
                { name: '主校区', onsite: 2, online: 0, pending: 0, entered: 1 },
                { name: '西校区', onsite: 1, online: 1, pending: 1, entered: 1 },
            ],
        } });
        const { items } = preflight(contest, health, extra);
        expect(items).toContainEqual(expect.objectContaining({ title: '考点与分区', page: 'sites', state: 'blocked' }));
        expect(items.find(row => row.title === '参赛入口')).toMatchObject({ state: 'attention',
            detail: 'Web 1 队 · Web + Agent 1 队 · 现场 CC 1 队 · 网络 CC 1 队 · 西校区 未设置自测题' });
        expect(items.find(row => row.title === '评测试交')).toMatchObject({ state: 'attention', detail: expect.stringContaining('尚未试交') });
        expect(items.find(row => row.title === '机位分配')?.detail).toBe('现场 3 队 · 1 队尚未安排座位');
    });

    it('设备在线不代表每队都有画面，监考缺路只提醒，试交只在赛前显示', async () => {
        const t = { ...contest, beginAt: new Date(Date.now() - 1000) } as Tdoc;
        const health = await inspectContest(context({ ...plan, ccDefaults: { warmup: 23 } }), contest, deps);
        const policy = { enabled: true, recording: false, relay: false, online: false, standby: false, standbyOnline: false, warning: '' };
        const { items } = preflight(t, { ...health, capture: { total: 1, online: 1 }, captureCoverage: { total: 6, online: 1 } },
            { ...extra, capture: policy });
        expect(items.find(row => row.title === '参赛入口')?.state).toBe('ok');
        expect(items.find(row => row.title === '采集设备')?.state).toBe('ok');
        expect(items.find(row => row.title === '监考画面')).toMatchObject({ state: 'attention', detail: expect.stringContaining('1 / 6') });
        expect(items.find(row => row.title === '评测试交')).toBeUndefined();
    });
    it('东区打印在线不掩盖西区专用机掉线，可区分全部暂停及未核实', async () => {
        const t = { ...contest, allowPrint: true } as Tdoc;
        const shared = { siteId: 'main', siteName: '主校区', section: 'A', sectionName: '机房 1',
            enabled: true, available: 1, dedicated: false, offline: [] as string[] };
        const west = { ...shared, siteId: 'west', siteName: '西校区', dedicated: true, available: 0, offline: ['专用机'] };
        const health = await inspectContest(context(plan), t, {
            ...deps, printers: async () => ({ available: 1, rooms: [shared, west] }),
        });
        const print = preflight(t, health, extra).items.find(item => item.title === '文档打印');
        expect(health.printers).toBe(1);
        expect(print).toMatchObject({ state: 'blocked', detail: expect.stringMatching(/西校区.*机房 1.*专用.*不会转/) });
        expect(checkPrintCoverage({ available: 1, rooms: [shared, { ...west, enabled: false }] }, true)?.state).toBe('ok');
        expect(checkPrintCoverage({ available: 0, rooms: [{ ...west, enabled: false }] }, true)?.state).toBe('off');
        expect(checkPrintCoverage({ available: 1, rooms: [{ ...west, available: 1 }] }, true)?.state).toBe('attention');
        expect(checkPrintCoverage(1, true)).toBeNull();
        expect(checkPrintCoverage(1, false)?.state).toBe('ok');
        expect(checkPrintCoverage(1, undefined)).toBeNull();
    });

    it('入场需要已保存报名且所属考点、分区和参赛方式一致', () => {
        const invalid = { ...plan, assignments: [
            { ...plan.assignments[3], uid: 1, section: 'A' },
            { ...plan.assignments[3], uid: 2, siteId: 'missing' },
            { ...plan.assignments[3], uid: 3, lease: 'registration-in-progress' },
        ] };
        expect(attendanceBySite(invalid, [1, 2, 3])).toMatchObject({ pending: 3, entered: 0, online: 0, onsite: 0 });
    });

    it('纯线上严格 IOI 跳过实体机位和 ACM 专用检查，直接读取待评测记录', async () => {
        const online = { ...plan, sites: [{ ...plan.sites[1], sections: [plan.sites[1].sections[1]] }] };
        const t = { ...contest, rule: 'strictioi' } as Tdoc;
        deps.review.mockClear();
        deps.snapshots.mockClear();
        const health = await inspectContest(context(online), t, deps);
        expect(health.roster?.missing).toBe(0);
        expect(deps.review).not.toHaveBeenCalled();
        expect(deps.snapshots).not.toHaveBeenCalled();
        const { items } = preflight(t, health, extra);
        expect(items.find(row => row.title === '待评测')?.detail).toContain('2 次');
        expect(items.find(row => row.title === '计分规则')?.detail).toContain('严格 IOI');
        expect(JSON.stringify(items)).not.toMatch(/机位分配|打印|气球|场馆大屏|分榜奖项|暂缓|成绩快照/);
    });

    it('混合赛考点未加载成功时提示无法核对，不回落到 Web', async () => {
        const t = { ...contest, hcbSitesRequired: true };
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const health = await inspectContest(context(null), t, deps);
            expect(health.roster).toBeNull();
            expect(preflight(t, health, extra).items.find(row => row.title === '参赛入口')?.state).toBe('unknown');
        } finally {
            warning.mockRestore();
        }
    });
});

describe('IOI 赛况总览', () => {
    const run = (time: number, pid: number, status: number) => ({
        rid: { toString: () => String(time), getTimestamp: () => new Date(time) }, pid, status,
    });
    const sample = {
        title: '校赛', rule: 'ioi', beginAt: 100000, endAt: 180000, lockAt: null, now: 160000, pids: [8, 9], sites: plan,
        entries: [
            { uid: -7, journal: [run(130000, 8, 1), run(130000, 8, 2), run(140000, 9, 20), run(150000, 8, 1)] },
            { uid: 4, unrank: true, journal: [run(99999, 8, 1), run(170000, 8, 1), run(151000, 10, 1)] },
        ],
        standings: { labels: ['A', 'B'], rows: [
            { rank: '*', name: '打星队', score: '100', points: ['100', '+1'] },
            { rank: '1', name: '队伍', score: '78.25', points: ['50', '28.25 +1'] },
            { rank: 'DQ', name: '取消资格', score: '—', points: ['—', '—'] },
        ] },
        visibleRecords: true,
    };
    it('以原生得分榜为准，重判不重复计数，分区统计与预检一致', () => {
        const result = pointsOverview(sample);
        expect(result).toMatchObject({
            teams: 2, officialTeams: 1, submissions: 3, accepted: 1, pending: 1,
            sites: { online: 1, onsite: 1, pending: 0 }, topTeams: [{ rank: '1', name: '队伍', score: '78.25' }],
            problemStats: [{ label: 'A', attempted: 1, submissions: 2, scored: 2 }, { label: 'B', attempted: 1, submissions: 1, scored: 1 }],
        });
        expect(JSON.stringify(result)).not.toMatch(/penalty|firstSolve|balloon|solvedTeams|members|uid/);
    });
    const strict = {
        ...sample, rule: 'strictioi', pids: [8],
        entries: [{ uid: -7, journal: [run(130000, 8, 2), run(150000, 8, 1)] }],
        standings: { labels: ['A'], rows: [{ rank: '1', name: '队伍', score: '125', points: ['125'] }] },
    };
    it('严格 IOI 两次互补 WA 得到加权满分，逐次评测仍为两次 WA', () => {
        const result = pointsOverview({ ...strict, recordStatuses: new Map([['130000', 2], ['150000', 2]]) });
        expect(result).toMatchObject({
            submissions: 2, visibleRecords: true, accepted: 0, pending: 0,
            verdicts: [{ label: '答案错误', count: 2 }], topTeams: [{ score: '125' }],
            problemStats: [{ scored: 1, submissions: 2 }],
        });
        expect(result.trend.at(-1)?.accepted).toBe(0);
    });
    it('严格 IOI 原始记录不完整时隐藏整个判题分布和通过趋势，保留提交量与得分', () => {
        const result = pointsOverview({ ...strict, recordStatuses: new Map([['130000', 1]]) });
        expect(result).toMatchObject({
            submissions: 2, visibleRecords: false, accepted: null, pending: null, verdicts: [], topTeams: [{ score: '125' }],
        });
        expect(result.trend.at(-1)).toMatchObject({ submissions: 2, accepted: 0 });
    });
    it('隐藏评测结果及榜单时不泄露得分和通过状态', () => {
        const result = pointsOverview({ ...sample, visibleRecords: false, standings: null });
        expect(result).toMatchObject({ scoreVisible: false, topTeams: [], submissions: 3, accepted: null, pending: null, verdicts: [] });
        expect(JSON.stringify(result)).not.toMatch(/scored|78.25|打星队|答案错误/);
    });
});
