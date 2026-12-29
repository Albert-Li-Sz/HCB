import { describe, expect, it } from 'vitest';
import { desktopConfiguration, desktopMutation, desktopRoute, validVersionChange } from '../lib/desktop-access';
import { check, checkDevice, checkLogin, checkPrinter, checkReceipts, checkSeat, summarizeTeams, teamState, trialChecks } from '../lib/ops-center-checks';
import type { CenterTeam } from '../lib/ops-center-types';

const now = 1800000000000;
const present = { lastSeen: now - 150, paired: true };

describe('contest center check semantics', () => {
    it('does not turn an unobserved Web contest into an installation or login incident', () => {
        expect(checkSeat('', false, false, false, false).state).toBe('off');
        expect(checkDevice('web', 'running', now, null).state).toBe('off');
        expect(checkLogin('web', 'running', now, null, true, false, false).state).toBe('off');
        expect(checkPrinter(null, false).state).toBe('off');
        expect(checkReceipts(null, null, 'web').state).toBe('off');
    });
    it('separates pairing, publishing, opening the browser and checking in', () => {
        expect(checkSeat('A-01', true, true, false, true).state).toBe('blocked');
        expect(checkSeat('A-01', true, true, true, true).state).toBe('ok');
        expect(checkSeat('', true, true, true, false).state).toBe('blocked');
        expect(checkSeat('', true, false, true, false).state).toBe('unknown');
        const station = { ...present, stage: 'waiting' };
        expect(checkDevice('agent', 'waiting', now, station).state).toBe('ok');
        expect(checkDevice('agent', 'running', now, station).state).toBe('blocked');
        expect(checkDevice('agent', 'running', now, { ...present, launchFailed: true }).state).toBe('blocked');
        expect(checkDevice('agent', 'waiting', now, { ...present, kioskMissing: true }).state).toBe('blocked');
        expect(checkDevice('agent', 'running', now, { ...present, paired: false }).state).toBe('blocked');
        expect(checkDevice('agent', 'running', now, { ...present, lastSeen: now - 30_000 }).state).toBe('attention');
        expect(checkLogin('agent', 'running', now, null, true, false, true).state).toBe('attention');
        expect(checkLogin('agent', 'running', now, null, true, true, true).detail).toContain('入场记录');
        expect(checkLogin('agent', 'running', now, now - 99_000, true, true, true).state).toBe('attention');
        expect(checkLogin('agent', 'running', now, now, true, true, true).state).toBe('ok');
    });
    it('distinguishes waiting, a stale CC clock and missing receipt evidence', () => {
        expect(checkDevice('cc', 'waiting', now, { ...present, paired: false }).state).toBe('off');
        expect(checkDevice('cc', 'running', now, { ...present, clockSynced: false }).state).toBe('attention');
        expect(checkDevice('cc', 'running', now, { ...present, lastSeen: now - 45_000 }).state).toBe('attention');
        expect(checkDevice('cc', 'running', now, { ...present, pendingConfirmation: true }).state).toBe('blocked');
        expect(checkDevice('cc', 'running', now, null).state).toBe('unknown');
        expect(checkDevice('cc', 'ended', now, null).state).toBe('off');
        expect(checkLogin('cc', 'running', now, null, false, true, true).state).toBe('unknown');
        expect(checkReceipts(null, null, 'cc').state).toBe('unknown');
        expect(checkReceipts(3, 1, 'cc').detail).toContain('1 份待核对');
        expect(checkReceipts(3, 0, 'cc').state).toBe('ok');
        expect(checkReceipts(0, 0, 'cc').state).toBe('off');
    });
    it('does not reuse another camera’s trial or treat a missing result as a pass', () => {
        const trial = trialChecks({ targets: ['main', 'rear'], summary: { passed: true, failedDevices: [] } });
        trial.observe(1, 'main');
        expect(trial.evaluate(1).state).toBe('ok');
        trial.observe(1, 'replacement');
        expect(trial.evaluate(1).state).toBe('attention');
        expect(trial.evaluate(1).detail).toContain('1 台在线设备');
        expect(trial.evaluate(2).state).toBe('attention');
        const partial = trialChecks({ targets: ['main', 'rear'], summary: { passed: false, failedDevices: ['rear'] } });
        for (const id of ['main', 'rear', 'replacement']) partial.observe(1, id);
        expect(partial.evaluate(1).state).toBe('blocked');
        const incomplete = trialChecks({ targets: ['main'] });
        incomplete.observe(2, 'main');
        expect(incomplete.evaluate(2).state).toBe('unknown');
    });
    it('requires the correct room when a printer is dedicated', () => {
        const printer = { enabled: true, available: 0, degraded: false, dedicated: true };
        expect(checkPrinter(printer, true).state).toBe('blocked');
        expect(checkPrinter({ ...printer, enabled: false }, true).state).toBe('off');
        expect(checkPrinter({ ...printer, available: 1, degraded: true }, true).state).toBe('attention');
        expect(checkPrinter(null, true).state).toBe('unknown');
    });
    it('counts a team with multiple issues once and puts its most severe finding first', () => {
        const cases = [
            [check('seat', 'off', ''), check('admission', 'ok', '')],
            [check('seat', 'unknown', ''), check('submission', 'attention', '')],
            [check('device', 'attention', '')],
            [check('login', 'unknown', ''), check('seat', 'blocked', '')],
        ];
        const teams = cases.map((checks, uid) => ({ uid, checks, state: teamState(checks) } as CenterTeam));
        expect(summarizeTeams(teams)).toEqual({ total: 4, ok: 1, blocked: 1, unknown: 1, attention: 1 });
        expect(teams.map(team => team.uid)).toEqual([3, 1, 2, 0]);
    });
});

describe('contest center Desktop operation scope', () => {
    const path = '/contest/' + '0'.repeat(24) + '/control/center';
    const freeze = { action: 'freeze', channel: 'preview', beginAt: now };
    const release = { ...freeze, action: 'release', frozenAt: now - 3000 };
    it('treats both reads and writes as manager-only configuration, never a media lens', () => {
        for (const method of ['GET', 'POST']) {
            expect(desktopRoute(path, method, false)).toBe(true);
            expect(desktopRoute(path, method, true)).toBe(false);
            expect(desktopConfiguration('control/center', method, {}, 'host')).toBe(true);
        }
        expect(desktopMutation(path, freeze)).toBe(true);
        expect(desktopMutation(path, release)).toBe(true);
    });
    it('binds actions to the selected channel, schedule and exact previously displayed freeze', () => {
        for (const invalid of [
            {}, { ...freeze, action: 'release' }, { ...freeze, beginAt: '123' }, { ...freeze, beginAt: -1 },
            { ...freeze, beginAt: 9e15 }, { ...release, frozenAt: null }, { ...release, channel: 'foo' },
            { ...freeze, channel: ['preview'] }, { ...freeze, version: '1.0' }, { ...freeze, operation: 'delete' },
            { ...freeze, manifest: 'manual' }, { ...release, siteId: 'west' }, { ...freeze, frozenAt: 0 },
        ]) {
            expect(validVersionChange(invalid)).toBe(false);
            expect(desktopMutation(path, invalid)).toBe(false);
        }
    });
});
