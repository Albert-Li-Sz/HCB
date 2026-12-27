import { describe, expect, it } from 'vitest';
import { contestScenarios, isScenarioId, scenarioDefaults, scenarioEntry, scenarioPlan, scenarioState } from '../lib/contest-scenarios';
import { builtIn, featureState, namedPreset, routeAllowed } from '../lib/contest-features';
import { defaultCaptureSettings } from '../lib/live/capture';

const before = { beginAt: new Date(1000), endAt: new Date(2000), ...scenarioDefaults('casual') };
const settings = { canApply: true, relayAvailable: false, now: 100 };

describe('competition scenarios', () => {
    it('includes five shortcuts and no implicit recording or intake', () => {
        expect(contestScenarios.map(({ id }) => id)).toEqual(['xcpc-onsite', 'xcpc-online', 'mixed', 'daily-onsite', 'casual']);
        expect(contestScenarios.map(({ name }) => name)).toEqual(['XCPC 现场赛', '网络赛', '线上线下并行赛', '日常训练赛', '普通周赛']);
        for (const item of contestScenarios) {
            const { xcpcioProfile: profile, hcbEntry: entry, allowPrint, hcbSitesRequired } = scenarioDefaults(item.id);
            const lab = item.id === 'xcpc-onsite' || item.id === 'mixed';
            expect(profile.kind).toBe(item.id);
            expect(!!hcbSitesRequired).toBe(item.id === 'mixed');
            expect(profile.features.submit).toBe(lab);
            expect(profile.features.presence).toBe(lab);
            expect(profile.features.jury).toBe(item.id !== 'casual');
            expect(profile.features.capture).toBe(lab || item.id === 'xcpc-online');
            expect(profile.features.recording || profile.features.reactions || allowPrint).toBe(false);
            expect(entry.mode).toBe(item.id === 'xcpc-online' ? 'cc' : 'web');
        }
        for (const invalid of ['online', 'constructor', 'toString', 123]) expect(isScenarioId(invalid)).toBe(false);
    });

    it.each(['ioi', 'strictioi'])('preserves %s scoring when applying any entry preset', rule => {
        const contest = { ...before, rule };
        for (const { id } of contestScenarios) {
            const { xcpcioProfile, hcbEntry } = scenarioDefaults(id, undefined, rule);
            const plan = scenarioPlan(contest, id, settings);
            expect(plan.profile.features).toEqual(xcpcioProfile.features);
            expect(plan.profile.features).toMatchObject({
                board: true, results: true, balloons: false, resolver: false, live: false, screens: false, jury: false, archive: false,
            });
            expect(plan.entry).toBe(hcbEntry.mode);
        }
        expect(scenarioPlan(contest, 'mixed', settings).profile.features).toMatchObject({
            presence: true, submit: true, capture: true, print: true, desk: true,
        });
        expect(scenarioState(contest, settings).version).not.toBe(scenarioState(before, settings).version);
        const services = featureState(undefined, [], true, rule);
        expect(services.names.board).toMatch(/得分榜/);
        expect(services.builtins.every(item => !item.features.balloons && !item.features.resolver)).toBe(true);
        expect(builtIn('xcpc-onsite').features.balloons).toBe(true);
    });

    it('previews mixed entry and never replaces a configured site plan with a contest-wide entry', () => {
        const plan = scenarioPlan({ ...before, attend: 4 }, 'mixed', settings);
        expect(plan.changes).toContainEqual({ label: '参赛入口', before: '浏览器', after: '按分区参赛' });
        expect(plan.warnings.join(' ')).toMatch(/已有报名队伍需分配考点/);
        expect(plan.warnings.join(' ')).toMatch(/Relay/);
        // Named feature presets copy switches only. They never create sites.
        expect(namedPreset({ ...plan.profile, name: '校赛' }).kind).toBe('onsite');
        const sites = scenarioState(before, { ...settings, sitesEnabled: true });
        expect(sites.presets.every(item => item.blockers.some(text => text.includes('考点与分区')))).toBe(true);
        const created = scenarioState({ ...before, ...scenarioDefaults('mixed') }, settings);
        expect(created.presets.every(item => item.blockers.length)).toBe(true);
        expect(sites.version).not.toBe(scenarioState(before, settings).version);
    });

    it('masks ACM-only actions after a rule change and keeps authorized monitoring separate from broadcasting', () => {
        const profile = { ...builtIn('xcpc-onsite'), revision: 2 };
        const preset = { ...profile, name: '机房', id: 'room' };
        const state = featureState(profile, [preset], true, 'strictioi');
        for (const item of [state.current, ...state.presets]) {
            expect(item.features).toMatchObject({ live: false, capture: true, balloons: false, screens: false, resolver: false,
                jury: false, archive: false });
        }
        expect(preset.features.live && profile.features.balloons).toBe(true);
        for (const contest of [{ rule: 'ioi' }, { rule: 'strictioi', xcpcioProfile: profile }]) {
            for (const path of ['resolver/config', 'screens', 'balloons', 'live/admin', 'live/ws/admin/actions', 'jury', 'results/export/code', 'reactions'])
                expect(routeAllowed(contest, path)).toBe(false);
            for (const path of ['live/capture', 'live/ws/capture', 'live-capture/me', 'results', 'clarification-desk'])
                expect(routeAllowed(contest, path)).toBe(true);
        }
    });

    it('keeps the current entry when staying on the web and shows actual restrictions before switching', () => {
        expect(scenarioEntry(before, 'web')).toBeUndefined();
        expect(scenarioEntry(before, 'cc')).toMatchObject({ mode: 'cc', editor: 'internal' });
        const plan = scenarioPlan(before, 'xcpc-onsite', { ...settings, unavailable: { results: '升级站点后可用' } });
        expect(plan.profile.features.results).toBe(false);
        expect(plan.profile.features.archive).toBe(false);
        expect(plan.warnings.join(' ')).toMatch(/升级站点后可用/);
        expect(plan.warnings.join(' ')).toMatch(/Relay/);
        expect(builtIn('xcpc-onsite').features.archive).toBe(true);
        const saved = scenarioPlan(before, 'xcpc-online', { ...settings, relayAvailable: true,
            capture: { ...defaultCaptureSettings(), enabled: true, allowBroadcast: true } });
        expect(saved.warnings.join(' ')).not.toMatch(/Relay/);
        expect(saved.profile.features.capture || saved.profile.features.live).toBe(false);
    });

    it('invalidates stale previews and protects busy or locked contests', () => {
        const initial = scenarioState(before, settings);
        expect(initial.current).toBe('casual');
        for (const change of [{ canApply: false }, { now: 1000 }, { participantsEntered: true }]) {
            const state = scenarioState(before, { ...settings, ...change });
            expect(state.version).not.toEqual(initial.version);
            expect(state.presets.every(row => row.blockers.length)).toBe(true);
        }
        const locked = { ...before, hcbEntry: { ...before.hcbEntry, locked: true } };
        expect(scenarioPlan(locked, 'xcpc-online', settings).blockers.join(' ')).toMatch(/已锁定/);
        const onsite = { ...before, ...scenarioDefaults('xcpc-onsite'), allowPrint: true };
        const changed = scenarioPlan(onsite, 'casual', { ...settings, balloonsEnabled: true });
        expect(changed.changes.map(row => row.after)).toEqual(expect.arrayContaining(['暂停接单', '暂停配送']));
    });
});
