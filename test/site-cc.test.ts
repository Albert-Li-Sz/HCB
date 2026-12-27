import { describe, expect, it } from 'vitest';
import { ccVerdict } from '../lib/cc-points';
import { pointsTable } from '../lib/points';
import { awaitingSection, ccBinding, ccLocation, hasCC, sameCCBinding } from '../lib/cc-site';
import { resolveSiteEntry, type SitePlan } from '../lib/contest-sites';
import { entryOf } from '../lib/contest-entry';

const plan: SitePlan = {
    _id: 'domain/contest', domain: 'domain', tid: 'contest', revision: 9, admins: [], onlineGroups: [],
    sites: [
        { id: 'main', name: '东校区', admins: [], groups: [], sections: [
            { code: 'A', name: 'A 机房', policy: 'agent', kind: 'onsite', capacity: 8 },
            { code: 'B', name: 'B 机房', policy: 'cc', kind: 'onsite', capacity: 4 },
        ] },
        { id: 'net', name: '网络考点', admins: [], groups: [], sections: [
            { code: 'B', name: '网络区', policy: 'cc', kind: 'online', capacity: 8, rear: true },
        ] },
    ],
    assignments: [
        { uid: -100, siteId: 'main', section: 'A', kind: 'onsite', version: 1 },
        { uid: -101, siteId: 'main', section: 'B', kind: 'onsite', version: 2 },
        { uid: -102, siteId: 'net', section: 'B', kind: 'online', version: 2 },
        { uid: -103, siteId: 'main', section: '', kind: 'onsite', version: 3 },
    ],
};
const site = (team: number) => resolveSiteEntry(plan, entryOf({}), team);

describe('CC site binding', () => {
    it('requires a real CC section before offering CC in a managed contest', () => {
        const old = { hcbEntry: { mode: 'cc', revision: 3 } };
        expect(hasCC(old, null)).toBe(true);
        expect(hasCC({}, null)).toBe(false);
        expect(hasCC({}, plan)).toBe(true);
        const campus = plan.sites[0];
        expect(hasCC(old, { ...plan, sites: [{ ...campus, sections: [campus.sections[0]] }] })).toBe(false);
        expect(awaitingSection({ hcbEntry: { contact: '技术组' } })).toContain('技术组');
    });

    it('keeps a grant bound to the site, section and team allocation version', () => {
        const current = site(-101)!;
        const grant = ccBinding(current);
        expect(sameCCBinding(current, grant)).toBe(true);
        expect(sameCCBinding({ ...current, entered: true }, grant)).toBe(true);
        expect(sameCCBinding(site(-102), grant)).toBe(false);
        expect(sameCCBinding(site(-103), grant)).toBe(false);
        expect(sameCCBinding(undefined, grant)).toBe(false);
        expect(sameCCBinding(current, {})).toBe(false);
        expect(sameCCBinding(current, { ...grant, section: 'A' })).toBe(false);
        expect(sameCCBinding(current, { ...grant, siteVersion: 3 })).toBe(false);
        expect(sameCCBinding(site(-100), ccBinding(site(-100)!))).toBe(false);
        expect(sameCCBinding(undefined, {})).toBe(true);
    });

    it('shows the right campus and suppresses physical seats for remote teams', () => {
        const seat = { room: '机房', zone: 'B', seat: 'B-01' };
        expect(ccLocation(site(-101)!, seat)).toBe('东校区 · B 区 · 现场 · B-01');
        expect(ccLocation(site(-102)!, seat)).toBe('网络考点 · B 区 · 线上');
        expect(ccLocation(undefined, seat)).toBe('机房 · B · B-01');
        expect(ccLocation(undefined)).toBeUndefined();
    });
});

describe('CC IOI projection', () => {
    it('only returns points for a completed, visible IOI submission', () => {
        const run = { status: 2, score: 23.75 };
        for (const rule of ['ioi', 'strictioi']) {
            expect(ccVerdict(rule, run, true)).toMatchObject({ score: 23.75, text: '23.75 分 · 答案错误' });
            expect(ccVerdict(rule, { ...run, score: 0 }, true)).toMatchObject({ score: 0 });
            expect(ccVerdict(rule, run, false)).toMatchObject({ code: 'HIDDEN' });
            expect(ccVerdict(rule, run, false)).not.toHaveProperty('score');
            expect(ccVerdict(rule, { ...run, status: 20 }, true)).not.toHaveProperty('score');
        }
        expect(ccVerdict('acm', run, true)).not.toHaveProperty('score');
    });

    it('keeps native weights, ties and frozen counts, omitting private or practice data', () => {
        const users = { 17: { uname: 'A', displayName: 'private' }, [-20]: { uname: 'team-20', displayName: '校园队' } };
        const rows = [
            [{ type: 'rank', value: '#' }, { type: 'user', value: 'User' }, { type: 'total_score', value: 'Total' },
                { type: 'problem', value: 'A' }, { type: 'problem', value: 'B' }],
            ...[17, -20].map(raw => [
                { type: 'rank', value: '1' }, { type: 'user', value: 'user', raw }, { type: 'total_score', value: '84.375' },
                { type: 'record', value: '80<span style="color:orange">+2</span>', raw: 'hidden-rid' },
                { type: 'records', value: '', raw: [{ value: 4.375, score: 7 }, { value: 98 }] },
            ]),
        ];
        expect(pointsTable(rows, users, -20)).toEqual({
            problems: ['A', 'B'], standings: [
                { rank: '1', name: 'A', total: '84.375', scores: ['80 +2', '4.375'], own: false },
                { rank: '1', name: '校园队', total: '84.375', scores: ['80 +2', '4.375'], own: true },
            ],
        });
    });
});
