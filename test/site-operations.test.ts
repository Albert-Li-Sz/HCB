import { describe, expect, it, vi } from 'vitest';
import type { Tdoc } from 'hydrooj';
import { noticeChannels } from '../lib/clarification-desk';
import { managesContest, type ContestManagerActor } from '../lib/contest-manager';
import type { SitePlan } from '../lib/contest-sites';
import { auditDetail } from '../lib/operation-audit';
import { nativeRanks } from '../lib/qualification';

vi.mock('hydrooj', () => ({ PERM: { PERM_EDIT_CONTEST: 32n }, PRIV: { PRIV_EDIT_SYSTEM: 4 } }));

describe('同场 Web 与 CC 赛事运营', () => {
    it('只给系统、域和本场管理者开放全场操作，局部管理员没有全场权限', () => {
        const contest = { owner: 81, maintainer: [82] } as Tdoc;
        const actor = (_id: number, perm = 0n, priv = 0, role = 'default') => ({
            _id, role, hasPriv: (p: number) => p === priv, hasPerm: (p: bigint) => p === perm,
            own: (t: Tdoc) => t.owner === _id || t.maintainer?.includes(_id),
        } as ContestManagerActor);
        for (const user of [actor(81), actor(82), actor(83, 32n), actor(84, 0n, 4), actor(85, 0n, 0, 'root')])
            expect(managesContest(user, contest)).toBe(true);
        for (const user of [actor(0, 32n), actor(-1001, 32n), actor(86, 8n, 2)])
            expect(managesContest(user, contest)).toBe(false);
    });

    it('沿用旧比赛入口，分区确认前不把选手归入 Web 或 CC', () => {
        expect(noticeChannels(null, 'web')(70)).toBe('web');
        expect(noticeChannels(null, 'cc')(70)).toBe('cc');
        const channel = noticeChannels({
            _id: 'x/y', domain: 'x', tid: 'y', revision: 1, admins: [], onlineGroups: [],
            sites: [{ id: 'main', name: '主考点', admins: [], groups: [], sections: [
                { code: 'A', name: '考场', policy: 'cc', kind: 'onsite', capacity: 10 },
                { code: 'B', name: '网络组', policy: 'web', kind: 'online', capacity: 10 },
            ] }],
            assignments: [
                { uid: 1, version: 1, siteId: 'main', section: 'A', kind: 'onsite' },
                { uid: 2, version: 1, siteId: 'main', section: 'A', kind: 'onsite', lease: 'pending' },
                { uid: 3, version: 1, siteId: 'main', section: 'A', kind: 'online' },
                { uid: 4, version: 1, siteId: 'main', section: 'B', kind: 'online' },
            ],
        } satisfies SitePlan, 'web');
        expect(channel(1)).toBe('cc');
        for (const uid of [2, 3, 4, 5]) expect(channel(uid)).toBe('waiting');
    });

    it('只记录考点与分区操作及数量，排除账号、考点名、模板、报名组和名单', () => {
        const raw = { admins: [442], onlineGroups: ['秘密名单'], name: '模板名称', sites: [{ name: '考点名称', groups: ['现场组'] }] };
        const audit = (action: string, input = {}, response = {}) =>
            auditDetail('sites', 'POST', { ...raw, action, ...input }, response);
        expect(audit('save')).toEqual({ scope: 'setup', action: '保存考点与权限', target: '1 个考点' });
        expect(audit('assign', { section: 'A', uids: [-884, 321] }))
            .toEqual({ scope: 'seats', action: '指定分区', target: '2 队' });
        expect(audit('assign', { section: '', uids: [321] }))
            .toEqual({ scope: 'seats', action: '撤销分区安排', target: '1 队' });
        expect(audit('auto', { siteId: 'first' }, { roster: [
            { siteId: 'first', name: '现场队', section: 'A' }, { siteId: 'first', name: '未分区' },
            { siteId: 'second', name: '远程队', section: 'B' },
        ] })).toEqual({ scope: 'seats', action: '自动排区', target: '已排区 1 队' });
        expect(audit('save-template')).toEqual({ scope: 'setup', action: '保存考点模板' });
        expect(audit('remove-template')).toEqual({ scope: 'setup', action: '移除考点模板' });
        expect(audit('未授权内容')).toEqual({ scope: 'seats', action: '考点与分区' });
        expect(auditDetail('sites', 'GET', {})).toBeNull();
    });

    it('IOI 的 DQ 行不泄漏子任务、记录链接或赛后练习，保留原生并列和得分样式', () => {
        const row = (uid: number, rank: string) => [
            { type: 'rank', value: rank }, { type: 'user', raw: uid, value: '#' + uid },
            { type: 'total_score', value: '160' },
            { type: 'record', raw: 'deadbeef', hover: '任务明细', value: '100', score: 100, style: 'original' },
            { type: 'records', value: '', raw: [{ raw: 'abc', value: '60' }, { raw: 'def', value: '99' }] },
        ];
        const header = [{ type: 'rank', value: '排名' }, { type: 'user', value: '参赛者' },
            { type: 'total_score', value: '总分' }, { type: 'problem', value: 'A' }, { type: 'problem', value: 'B' }];
        const rows = [header, row(70, '1'), row(71, '2'), row(72, '2'), row(73, '0'), row(74, '4')];
        nativeRanks(rows, { revision: 4, excluded: new Set(['70']) });
        expect(rows.slice(1).map(r => r[0].value)).toEqual(['1', '1', '0', '3', 'DQ']);
        expect(rows[1][3]).toEqual(row(71, '1')[3]);
        expect(rows.at(-1)).toEqual([{ type: 'rank', value: 'DQ' }, { type: 'user', raw: 70, value: '#70' },
            { type: 'total_score', value: '—' }, { type: 'record', value: '—' }, { type: 'record', value: '—' }]);
    });
});
