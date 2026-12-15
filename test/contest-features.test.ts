import { describe, expect, it } from 'vitest';
import { builtIn, enabled, featureState, namedPreset, parseProfile, routeAllowed } from '../lib/contest-features';

describe('contest profiles', () => {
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
