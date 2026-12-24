import { describe, expect, it } from 'vitest';
import { captureProfile, defaultCaptureSettings } from '../lib/live/capture';
import { defaultRecordingSettings, normalizeRecording, STORAGE_RESERVE_BYTES, teamStorageLimit } from '../lib/recording';
import { estimateVenue } from '../lib/venue-capacity';

const network = { webcam: true, rear: true, enabled: true, relay: true };
const stats = { teams: 60, seconds: 18000 };
const venue = { stations: 50, people: 150, screens: 10, fronts: 5, rears: 3, viewers: 2, reserve: 20,
    screenKbps: 1000, frontKbps: 600, rearKbps: 500, relayOutMbps: 30 };
const settings = (extra: Record<string, unknown> = {}) => normalizeRecording({
    archive: { enabled: true }, planning: { peakFactor: 2, uplinkMbps: 120, venue: { ...venue, ...extra } },
}, defaultRecordingSettings(), defaultCaptureSettings());

describe('HCB capacity rehearsal', () => {
    it('uses separate counts for machines, viewers and submissions, and adds no rear footage to storage', () => {
        const s = settings();
        const { recording, venue: plan } = estimateVenue(s, stats, network, { archiveScreen: 600, archiveWebcam: 200 });
        expect(recording.averageMbps).toBe(40);
        expect(recording.peakMbps).toBe(80);
        expect(recording.storageBytes).toBe(94500000000);
        expect(plan.diskBytes).toBe(113400000000 + STORAGE_RESERVE_BYTES);
        expect(plan.sources).toBe(18);
        expect(plan.liveMbps).toBe(14.5);
        expect(plan.outputMbps).toBe(29);
        expect(plan.requiredMbps).toBeCloseTo(113.4);
        expect(plan.relayOutMbps).toBeCloseTo(34.8);
        expect(plan.utilization).toBeCloseTo(0.945);
        expect(plan.outputLoad).toBeCloseTo(1.16);
        expect(plan.warnings.join(' ')).toMatch(/出口余量/);
        expect(plan.warnings.join(' ')).toMatch(/轮换/);
        expect(teamStorageLimit(s, stats.seconds)).toBe(teamStorageLimit(settings({ stations: 400 }), stats.seconds));
        expect(estimateVenue(s, stats, network).recording).toEqual(estimateVenue(s, stats, { ...network, rear: false }).recording);
    });
    it('can plan a full contest on a small rehearsal roster while preserving higher observed traffic', () => {
        const s = settings({ teams: 60, stations: null });
        s.clips.enabled = true;
        const estimate = (submissions: number) => estimateVenue(s,
            { teams: 2, seconds: 7200, elapsed: 3600, submissions, accepted: submissions }, network);
        const low = estimate(2);
        expect(low.venue).toMatchObject({ registered: 2, teams: 60, planned: true, stations: 60, auto: true });
        expect(low.recording.real).toBe(false);
        const high = estimate(10000);
        expect(high.recording.real).toBe(true);
        expect(high.recording.storageBytes).toBeGreaterThan(low.recording.storageBytes);
        const grown = estimateVenue(s, { ...stats, teams: 75 }, network);
        expect(grown.venue.warnings.join(' ')).toMatch(/超过预计队数 60/);
        expect(grown.venue).toMatchObject({ registered: 75, teams: 75, stations: 75, auto: true });
        expect(grown.recording.storageBytes).toBeGreaterThan(estimateVenue(s, stats, network).recording.storageBytes);
        const rotation = estimateVenue(settings({ teams: 50, stations: 32 }), stats, network);
        expect(rotation.venue).toMatchObject({ registered: 60, teams: 60, stations: 32, auto: false });
        expect(rotation.venue.warnings.join(' ')).toMatch(/手填值.*轮换/);
        expect(s.planning.venue?.teams).toBe(60);
    });
    it('counts per-viewer direct connections, excludes disabled cameras and never adds a disk reserve for live-only', () => {
        const s = settings();
        s.archive.enabled = false;
        const { venue: live, recording } = estimateVenue(s, stats, { ...network, relay: false, webcam: false, rear: false });
        expect(live.liveMbps).toBe(20);
        expect(live.outputMbps).toBe(0);
        expect(live.sources).toBe(10);
        expect(live.diskBytes).toBe(0);
        expect(recording.storageBytes).toBe(0);
        expect(live.warnings.join(' ')).toMatch(/正面.*后置/);
        expect(estimateVenue(s, stats, { ...network, webcam: false }).venue.liveMbps).toBe(11.5);
    });
    it('distinguishes a recording bottleneck from live viewing and distribution', () => {
        const s = settings({ stations: 60, screens: 20, fronts: 6, rears: 0, viewers: 1,
            screenKbps: 1500, relayOutMbps: 100 });
        Object.assign(s.planning, { uplinkMbps: 200, peakFactor: 3 });
        const cost = () => estimateVenue(s, stats, network).venue;
        expect(cost().requiredMbps).toBeCloseTo(558.72);
        expect(cost().warnings.join(' ')).toContain('仅录像就需 518.40 Mbps');
        s.planning.uplinkMbps = 540;
        expect(cost().warnings.join(' ')).toContain('实时上行最多 18.00 Mbps');
        s.planning.venue.relayOutMbps = 30;
        expect(cost().warnings.join(' ')).toContain('只接一个观看端仍不够');
        s.planning.venue.relayOutMbps = 100;
        s.planning.venue.viewers = 3;
        expect(cost().warnings.join(' ')).toContain('最多同时分发给 2 个观看端');
    });
    it('does not send a venue budget to cameras or change their encoder profile', () => {
        const capture = { ...defaultCaptureSettings(), recording: settings() };
        const profile = captureProfile(capture);
        expect(profile.recording).not.toHaveProperty('planning');
        expect(profile).toEqual(captureProfile({ ...capture, recording: settings({ people: 200, screens: 12 }) }));
    });
    it('keeps blank distinct from zero and explains missing rates or capacity instead of reporting a pass', () => {
        const empty = estimateVenue(defaultRecordingSettings(), { ...stats, teams: 0 }, network);
        expect(empty.venue.missing).toBe(true);
        expect(empty.venue.utilization).toBeNull();
        expect(empty.venue.warnings.join(' ')).toMatch(/并发机位/);
        const specified = estimateVenue(settings({ screens: 0, fronts: '0', rears: 0, stations: '' }), stats, network);
        expect(specified.venue.auto).toBe(true);
        expect(specified.venue.stations).toBe(60);
        expect(specified.venue.missing).toBe(false);
        expect(specified.venue.liveMbps).toBe(0);
        for (const invalid of [{ teams: 0 }, { teams: 1.5 }, { stations: -1 }, { fronts: 1.5 }, { viewers: 0 }, { viewers: 1.2 },
            { reserve: 101 }, { relayOutMbps: 'NaN' }, { screenKbps: 0 }]) expect(() => settings(invalid)).toThrow();
    });
});
