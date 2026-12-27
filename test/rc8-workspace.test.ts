import { describe, it, expect } from 'vitest';
import type { Tdoc } from 'hydrooj';
import { copyTemplate, newSchedule } from '../lib/contest-copy';
import { changeDivision } from '../lib/desktop-divisions';
import { defaultSettings, noBoardAwards, normalizeSettings } from '../lib/settings';
import { desktopRoute, desktopConfiguration, desktopMutation } from '../lib/desktop-access';
import { emptyVenue, seatChanges, type Venue } from '../lib/workstations';
import { layoutOf, editLayout, floorPlan } from '../lib/venue-layout';
import { auditDetail, auditFilter } from '../lib/operation-audit';
import { evaluateRoute, nextRelay, type RelayAssignment } from '../lib/live/relay-plan';
import { acmOnly, builtIn } from '../lib/contest-features';
import { defaultBalloonSettings } from '../lib/balloons';

const ids = new Set(['4', '5']);
const initial = normalizeSettings({ ...defaultSettings, manualOnly: true });
const edit = (input: Record<string, unknown>, board = initial) => changeDivision(board, input, ids);
const seat = { room: '南楼', zone: 'A', seat: 'A02', uid: 4, ip: '192.0.2.1', host: 'pc04' };
const venue: Venue = { ...emptyVenue('demo', '1'), seats: [seat], staff: [{ uid: 6, jobs: ['control'] }] };
const generate = { room: '南楼', zone: 'B', mode: 'generate', columns: 3, count: 5, prefix: 'B' };
describe('RC1 机房与配置复用', () => {
    it('同名跨座区独立，物理换位不会改账号或影响已有会话', () => {
        const doc = { ...venue, layout: editLayout(venue, generate) };
        const moved = editLayout(doc, { ...generate, mode: 'move', row: 1, column: 2, seat: 'B05' });
        expect(moved.find((s) => s.seat === 'B02')).toMatchObject({ row: 2, column: 2 });
        expect(moved.find((s) => s.seat === 'B05')).toMatchObject({ row: 1, column: 2 });
        expect(layoutOf(doc).find((s) => s.seat === 'B05')).toMatchObject({ row: 2, column: 2 });
        expect(seatChanges(doc.seats, venue.seats, 'manual', 'manual').affected).toEqual([]);
        expect(JSON.stringify(floorPlan(doc, false))).not.toContain(seat.ip);
        expect(JSON.stringify(floorPlan(doc, true))).toContain(seat.ip);
        expect(editLayout(doc, { ...generate, mode: 'clear' })).toHaveLength(1);
        expect(() => editLayout(doc, { ...seat, mode: 'remove' })).toThrow('解除');
        expect(() => editLayout(doc, generate)).toThrow('重复');
        expect(() => editLayout(doc, { ...generate, columns: 0 })).toThrow();
        expect(() => editLayout(doc, { ...generate, count: 5000 })).toThrow();
    });
    it('最多 5000 个座位，按数字自然排序，拒绝重叠和过大的布局', () => {
        const large = {
            ...venue,
            seats: Array.from({ length: 5000 }, (_, i) => ({ ...seat, uid: i + 5, seat: String(5000 - i) })),
        };
        const layout = layoutOf(large);
        expect(layout[0].seat).toBe('1');
        expect(layout.at(-1)).toMatchObject({ seat: '5000', row: 625, column: 8 });
        expect(() => layoutOf({ ...large, layout: [layout[0], { ...layout[1], column: 1 }] })).toThrow('重复');
    });
    it('分榜逐榜设奖，删除清理关联规则，保留主榜与其他分榜', () => {
        const created = edit({ action: 'create', name: '甲组', teamIds: ['4', '4'] });
        const id = created.manualBoards[0].id;
        const full = 'manual-' + id;
        expect(created.manualBoards[0].teamIds).toEqual(['4']);
        expect(created.boardAwards[full]).toEqual(noBoardAwards());
        const withRules = edit(
            { action: 'awards', id, rules: { medals: { gold: 1, silver: 0, bronze: 0 }, firstSolve: true } },
            created,
        );
        const special = edit(
            { action: 'special', award: { board: full, name: '现场奖', kind: 'manual', teamIds: ['4'] } },
            withRules,
        );
        expect(special.boardAwards[full].firstSolve).toBe(true);
        expect(special.medals).toEqual(initial.medals);
        expect(() => edit({ action: 'edit', id, name: '甲', teamIds: ['5'] }, special)).toThrow('特别奖');
        expect(() =>
            edit({ action: 'special', award: { board: full, name: '现场奖', kind: 'manual', teamIds: ['5'] } }, special),
        ).toThrow();
        expect(() => edit({ action: 'create', name: '乙', teamIds: ['8'] }, special)).toThrow();
        const removed = edit({ action: 'remove', id }, special);
        expect(removed.boardAwards).toEqual({});
        expect(removed.specialAwards).toEqual([]);
        expect(removed.manualBoards).toEqual([]);
    });
    it('复制只带规则、无主机信息的座位和自动特别奖，绝不带授权或获奖队伍', () => {
        const source = {
            docId: 'src',
            _code: 'NEVER',
            content: 'NEVER',
            assign: ['NEVER'],
            allowTeam: true,
            endAt: new Date(18e6),
            lockAt: new Date(144e5),
            allowPrint: true,
            xcpcioProfile: { ...builtIn('onsite'), revision: 9 },
            hcbEntry: { mode: 'cc', contact: 'NEVER', locked: true, cliSubmit: true, cliPrint: true },
        } as unknown as Tdoc;
        const settings = normalizeSettings({
            ...initial,
            showIdentity: true,
            publicAccess: true,
            ccsApi: true,
            manualBoards: [{ id: 'a', name: '女子组', teamIds: ['4'] }],
            specialAwards: [
                { id: 'b', name: '排名奖', kind: 'rank', board: 'manual-a' },
                { id: 'c', name: '指定奖', kind: 'manual', teamIds: ['4'] },
            ],
        });
        const balloon = defaultBalloonSettings();
        balloon.tickets.rules = [
            { id: 'a', name: 'NEVER', printers: [{ server: 'NEVER', printer: 'NEVER' }], zones: [], problems: [] },
        ];
        const result = copyTemplate(source, settings, venue, balloon, { beginAt: new Date(1), endAt: new Date(28e6), pids: [] });
        expect(result.board.manualBoards[0].teamIds).toEqual([]);
        expect(result.board.specialAwards.map((s) => s.name)).toEqual(['排名奖']);
        expect(result.board).toMatchObject({ ccsApi: false, publicAccess: false, showIdentity: false });
        expect(result.config.hcbEntry).toEqual({ mode: 'cc', editor: 'internal' });
        expect(result.config.lockAt).toEqual(new Date(28e6 - 36e5));
        expect(result.layout).toEqual([{ room: '南楼', zone: 'A', seat: 'A02', row: 1, column: 1 }]);
        expect(JSON.stringify(result)).not.toMatch(/NEVER|192\.0\.2\.1|pc04|staff|controlToken/);
        expect(() => newSchedule({ title: 'test', beginAt: '2001-01-01', endAt: '2002-01-01' }, Date.now())).toThrow();
    });
    it('来源或目标启用分区时只允许走考点模板，保留现有权限与入口', () => {
        const source = { rule: 'acm' } as Tdoc;
        const target = { beginAt: new Date(1), endAt: new Date(28e6), pids: [], rule: 'acm' };
        const copy = (from = {}, to = {}, room = venue) =>
            copyTemplate({ ...source, ...from }, initial, room, {}, { ...target, ...to });
        for (const marker of [{ hcbSitesRequired: true }, { xcpcioProfile: { ...builtIn('mixed'), revision: 1 } }]) {
            expect(() => copy(marker)).toThrow('考点模板');
            expect(() => copy({}, marker)).toThrow('考点模板');
        }
        expect(() => copy({}, {}, { ...venue, siteId: 'other' })).toThrow('考点模板');
        expect(() => copy({}, { rule: 'ioi' })).toThrow('相同赛制');
        expect(copy({ allowTeam: false }, { allowTeam: true }).config.allowTeam).toBe(true);
        expect(copy({ allowTeam: true }).summary.allowTeam).toBe(true);
    });
    it.each(['ioi', 'strictioi'])('%s 仅复制同赛制的入口和功能，过滤遗留的 ACM 配置', (rule) => {
        const source = {
            rule,
            allowTeam: true,
            assign: ['NEVER'],
            maintainer: [3322],
            xcpcioProfile: { ...builtIn('xcpc-onsite'), revision: 5 },
            hcbEntry: { mode: 'cc', contact: 'NEVER' },
        } as unknown as Tdoc;
        const settings = normalizeSettings({ ...initial, manualBoards: [{ id: 'a', name: 'NEVER', teamIds: ['4'] }] });
        const copy = (to: string) => copyTemplate(source, settings, venue, { enabled: true }, {
            beginAt: new Date(1), endAt: new Date(28e6), pids: [1], rule: to,
        });
        const result = copy(rule);
        expect(result.summary).toMatchObject({ rule, seats: 0, boards: 0, awards: 0, mode: 'cc' });
        expect(result.config.allowTeam).toBe(true);
        expect(result.config.xcpcioProfile.features.results).toBe(true);
        for (const key of acmOnly) expect(result.config.xcpcioProfile.features[key]).toBe(false);
        expect(result.balloon.enabled).toBe(false);
        expect(JSON.stringify(result)).not.toMatch(/NEVER|3322|192\.0\.2\.1|pc04|staff|controlToken/);
        expect(() => copy(rule === 'ioi' ? 'strictioi' : 'ioi')).toThrow('相同赛制');
        expect(() => copy('acm')).toThrow('相同赛制');
    });
});
describe('RC1 岗位范围与审计', () => {
    it('管理接口需要单场授权，媒体凭证和不相关写操作均不可用', () => {
        const base = '/contest/' + 'a'.repeat(24) + '/';
        for (const r of ['control/audit', 'control/divisions', 'control/copy', 'workstations/staff', 'workstations/seats']) {
            expect(desktopRoute(base + r, 'GET', false)).toBe(true);
            expect(desktopConfiguration(r, 'GET', {})).toBe(true);
            expect(desktopRoute(base + r, 'GET', true)).toBe(false);
        }
        expect(desktopConfiguration('workstations/map', 'GET', {})).toBe(false);
        expect(desktopConfiguration('workstations/map', 'POST', {})).toBe(true);
        expect(desktopMutation(base + 'workstations/staff', { action: 'grant', revision: 2, uid: 3, jobs: [] })).toBe(true);
        expect(desktopMutation(base + 'workstations/staff', { action: 'venue', revision: 2 })).toBe(false);
        expect(desktopMutation(base + 'workstations/map', { action: 'grant', revision: 2 })).toBe(false);
        expect(desktopRoute(base + 'control/audit', 'POST', false)).toBe(false);
    });
    it('日志只接收固定词汇、目标编号与结果', () => {
        const unsafe = { action: 'disqualify', uid: 3, reason: 'NEVER', payload: '{"token":"NEVER","content":"NEVER"}' };
        expect(auditDetail('qualification', 'POST', unsafe)).toEqual({
            scope: 'qualification',
            action: '参赛资格 · 取消资格',
            target: 'UID 3',
        });
        expect(auditDetail('workstations/staff', 'POST', { action: 'grant', uid: 4, jobs: [] })).toMatchObject({
            action: '撤销岗位',
        });
        expect(auditDetail('control/copy', 'POST', { action: 'preview' })).toBeNull();
        expect(auditDetail('qualification', 'POST', { ...unsafe, uid: '83' })).toMatchObject({ target: 'UID 83' });
        expect(auditDetail('resolver/sessions/abc/delete', 'POST', { action: 'preview' })).toMatchObject({
            action: '滚榜 · 删除',
        });
        expect(auditDetail('control', 'POST', { operation: 'schedule', payload: '{"open":true}' })).toMatchObject({
            action: '比赛设置 · 调整赛程与题单 · 开放副本',
        });
        expect(
            auditDetail('live/capture', 'POST', {
                operation: 'relay',
                payload: '{"previous":"default","id":"default","plan":{"standby":"NEVER"}}',
            }),
        ).toMatchObject({ target: 'default' });
        expect(auditDetail('live-capture/me/segments', 'POST', unsafe)).toBeNull();
        expect(auditDetail('results/export/bundle', 'GET', unsafe)?.action).toContain('一键归档');
        expect(JSON.stringify(auditDetail('control', 'POST', { ...unsafe, operation: 'NEVER' }))).not.toContain('NEVER');
        expect(() => auditFilter({ scope: 'constructor' })).toThrow();
        expect(() => auditFilter({ uid: { $ne: 1 } })).toThrow();
    });
});
describe('RC1 主备接管', () => {
    it('默认手动，拒绝过期配置、相同节点和无备自动接管', () => {
        const available = () => true;
        const plan = { primary: 'A', standby: 'B', automatic: false };
        const input = { previous: 'default', id: 'A', revision: 0, plan };
        const saved = nextRelay(null, input, available);
        expect(saved).toMatchObject({ ...plan, revision: 1 });
        const doc = { relayId: 'A', relayPlan: saved };
        expect(() => nextRelay(doc, { ...input, previous: 'A' }, available)).toThrow('已更新');
        expect(() => nextRelay(doc, { previous: 'A', id: 'B' }, available)).toThrow();
        expect(() => nextRelay(null, { ...input, plan: { ...plan, standby: 'A' } }, available)).toThrow();
        expect(() => nextRelay(null, { ...input, plan: { ...plan, standby: '', automatic: true } }, available)).toThrow();
        expect(evaluateRoute(doc, new Date(), false, true).takeover).toBe(false);
    });
    it('三次连续失败、备用在线且本场允许才接管，不自动切回', () => {
        const doc: RelayAssignment = { relayId: 'A', relayPlan: { primary: 'A', standby: 'B', automatic: true, revision: 1 } };
        const tick = (t: number, primary: boolean, backup: boolean) => {
            const res = evaluateRoute(doc, new Date(t * 1000), primary, backup);
            doc.relayProbe = res.probe;
            return res.takeover;
        };
        expect(tick(0, false, true)).toBe(false);
        expect(tick(10, false, true)).toBe(false);
        expect(tick(20, true, true)).toBe(false);
        expect(tick(30, false, true)).toBe(false);
        expect(tick(40, false, true)).toBe(false);
        expect(tick(80, false, true)).toBe(false);
        expect(tick(90, false, true)).toBe(false);
        expect(tick(100, false, false)).toBe(false);
        expect(tick(110, false, true)).toBe(true);
        doc.relayId = 'B';
        expect(tick(120, false, true)).toBe(false);
        expect(tick(130, true, false)).toBe(false);
    });
});
