import { describe, expect, it } from 'vitest';
import { contestScenarios, isScenarioId, scenarioDefaults, scenarioEntry, scenarioPlan, scenarioState } from '../lib/contest-scenarios';
import { builtIn } from '../lib/contest-features';
import { defaultCaptureSettings } from '../lib/live/capture';

const before = { beginAt: new Date(1000), endAt: new Date(2000), ...scenarioDefaults('casual') };
const settings = { canApply: true, relayAvailable: false, now: 100 };

describe('competition scenarios', () => {
    it('includes four ways to run a contest and no implicit recording or intake', () => {
        expect(contestScenarios.map(({ id }) => id)).toEqual(['xcpc-onsite', 'xcpc-online', 'daily-onsite', 'casual']);
        for (const item of contestScenarios) {
            const { xcpcioProfile: profile, hcbEntry: entry, allowPrint } = scenarioDefaults(item.id);
            expect(profile.kind).toBe(item.id);
            expect(profile.features.submit).toBe(item.id === 'xcpc-onsite');
            expect(profile.features.presence).toBe(item.id === 'xcpc-onsite');
            expect(profile.features.jury).toBe(item.id !== 'casual');
            expect(profile.features.capture).toBe(item.id.startsWith('xcpc-'));
            expect(profile.features.recording || profile.features.reactions || allowPrint).toBe(false);
            expect(entry.mode).toBe(item.id === 'xcpc-online' ? 'cc' : 'web');
        }
        for (const invalid of ['online', 'constructor', 'toString', 123]) expect(isScenarioId(invalid)).toBe(false);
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
