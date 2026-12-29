import type { CCVersionStatus } from './cc-contest-version-types';
import type { HostStats } from './ops-host-types';

// Times are Unix milliseconds. A missing measurement is never an all-clear.
export type CenterState = 'blocked' | 'attention' | 'ok' | 'off' | 'unknown';
export type CenterTopic = 'admission' | 'seat' | 'device' | 'login' | 'print' | 'capture' | 'submission';
export interface CenterCheck {
    topic: CenterTopic;
    state: CenterState;
    detail: string;
}
export interface CenterTeam {
    uid: number;
    name: string;
    school: string;
    siteId: string;
    siteName: string;
    section: string;
    seat: string;
    mode: 'web' | 'agent' | 'cc' | 'pending';
    state: CenterState;
    checks: CenterCheck[];
    lastSeen: number | null;
    machineId?: string;
    received: number | null; // Confirmed CC receipts, not the team's total score or submissions.
    pending: number | null;
}
export interface CenterLab {
    operator: number;
    siteId: string;
    siteRevision: number;
    permissions: { pair: boolean };
    devices: { id: string; machineId: string; state: string }[];
}
export interface CenterRelay {
    role: 'primary' | 'standby';
    active: boolean;
    online: boolean;
    recordable: boolean;
    reason: string;
}
export interface CenterSnapshot {
    checkedAt: number;
    contest: { title: string; beginAt: number; endAt: number; rule: string };
    summary: { total: number; blocked: number; attention: number; unknown: number; ok: number };
    teams: CenterTeam[];
    warnings: string[];
    links?: Partial<Record<CenterTopic | 'monitor' | 'relay' | 'cc', string>>;
    labs: CenterLab[]; // Only in Desktop, for matching with the operator's short-lived Deploy state.
    services: {
        judges: { total: number; online: number } | null;
        printEnabled: boolean;
        printers: number | null;
        captureState: 'disabled' | 'paused' | 'active' | 'unknown';
        recording: { missing: number; gaps: number } | null;
        capture: { total: number; online: number } | null;
        relayRequired: boolean;
        recordingRequired: boolean;
        relays: CenterRelay[];
        relayWarning: string;
        freeBytes: number | null;
    };
    cc: CCVersionStatus | null;
    systemAdmin: boolean;
    host: HostStats | null;
    hostReason: string;
}
// GET control/center?view=host returns only this object. POST control/center
// accepts a CCVersionChange and returns { cc: CCVersionStatus }.
export type CenterHost = Pick<CenterSnapshot, 'systemAdmin' | 'host' | 'hostReason'>;
