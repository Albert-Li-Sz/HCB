import { describe, expect, it } from 'vitest';
import { builtIn, enableFeature, enabled, featureKeys, featureState, namedPreset, parseProfile, prerequisites, routeAllowed } from '../lib/contest-features';

describe('contest profiles', () => {
    it.each(featureKeys)('enables only %s and its required parent without changing the selected contest kind', feature => {
        const current = { ...builtIn('training'), revision: 7 };
        for (const key of featureKeys) current.features[key] = false;
        const intake = feature === 'print' || feature === 'balloons';
        const request = { feature, revision: 7, ...(intake ? { start: true } : {}) };
        const change = enableFeature(current, request);
        expect(change.profile.kind).toBe('training');
        expect(featureKeys.filter(k => change.profile.features[k]).sort()).toEqual([feature, prerequisites[feature]].filter(Boolean).sort());
        expect(change.print).toBe(feature === 'print' ? true : undefined);
        expect(change.balloons).toBe(feature === 'balloons' ? true : undefined);
        expect(Object.values(current.features).some(Boolean)).toBe(false);
        if (intake) expect(enableFeature(current, { ...request, start: false })[feature]).toBe(false);
    });
    it('rejects ambiguous service selections, unrelated patches and stale intake commands', () => {
        const current = { ...builtIn('training'), revision: 1 };
        for (const bad of [{ feature: 'unknown' }, { feature: 'constructor' }, { feature: 'print' }, { feature: 'balloons', start: 1 },
            { feature: 'jury', start: true }, { feature: 'monitor', features: {} }, { feature: 'desk', kind: 'online' }, { feature: 'board' }])
            expect(() => enableFeature(current, bad)).toThrow();
    });
    it('preserves existing access and distinguishes onsite, training and online entry points', () => {
        expect(featureState(undefined, [], false).current).toMatchObject({ kind: 'legacy', revision: 0 });
        expect(enabled({}, 'balloons')).toBe(true);
        const training = { xcpcioProfile: builtIn('training') };
        const onsite = { xcpcioProfile: builtIn('onsite') };
        const online = { xcpcioProfile: builtIn('online') };
        expect(routeAllowed(online,'submit-client')).toBe(true); // the Agent also handles capture
        expect(routeAllowed(onsite,'submit-client')).toBe(true);
        expect(routeAllowed(training,'submit-client')).toBe(false);
        for (const resource of ['balloons', 'print', 'presence', 'screen/demo/balloons/data']) {
            expect(routeAllowed(onsite, resource)).toBe(true);
            expect(routeAllowed(online, resource)).toBe(false);
            expect(routeAllowed(training, resource)).toBe(false);
        }
        for (const path of ['resolver/config', 'scoreboard/xcpcio-plus', 'results/export/code', 'screen/demo/resolver/data'])
            expect(routeAllowed(training, path)).toBe(true);
        expect(routeAllowed(online, 'live/capture')).toBe(true);
        expect(routeAllowed(online, 'live/capture/recordings')).toBe(false);
        expect(routeAllowed(online, 'live-capture/me/segments')).toBe(false);
        expect(routeAllowed(online, 'screen/demo/reactions')).toBe(false);
        expect(routeAllowed(online, 'submit')).toBe(true);
        expect(routeAllowed(training, 'control')).toBe(true);
        training.xcpcioProfile.features.results = false;
        expect(routeAllowed(training, 'results/export/code?mode=last')).toBe(false);
    });
    it('only stores switches and contest type, and validates dependencies and unknown inputs', () => {
        const original = builtIn('onsite');
        const preset = namedPreset({ name: '  比赛  ', ...original, password: 'secret', recordingAuth: true,
            manualBoards: ['x'], teamIds: [1], tieBreak: 'ccpc', goldCitation: '金奖' });
        expect(preset).toEqual({ name: '比赛', ...builtIn('onsite') });
        original.features.print = false;
        expect(preset.features.print).toBe(true);
        expect(() => parseProfile({ ...original, kind: '__proto__' })).toThrow();
        expect(() => parseProfile({ ...original, features: { ...original.features, custom: true } })).toThrow();
        expect(() => parseProfile({ ...original, features: { ...original.features, recording: true } })).toThrow(/采集/);
        expect(() => parseProfile({ ...original, features: { ...original.features, results: false } })).toThrow(/成绩/);
        expect(() => parseProfile({ ...original, features: { ...original.features, print: 1 } })).toThrow(/打印/);
    });
});
