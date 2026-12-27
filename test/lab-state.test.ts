import { describe, expect, it } from 'vitest';
import {
    bindSeat, canCorrectSeat, checkBindings, correctSeat, deviceIdentity, deviceState, editLab, labAccess, labAssets, labLocks,
    mayChangeLab, newLab, roomGuard, unlockAt, withDraft, type LabAsset, type LabClock, type LabDevice, type LabState,
} from '../lib/lab-state';
import type { LabDraft, LabTeam } from '../lib/lab-seating';

const minute = 60_000;
const beginAt = Date.UTC(2035, 0, 1, 9);
const clock: LabClock = { beginAt, endAt: beginAt + 120 * minute, now: beginAt - 30 * minute };
const team = (id: string, uid: number, teamId: number, seat: string): LabTeam => ({
    id, uid, team: teamId, username: id, name: id, english: id, school: '', area: 'A', seat, fixed: false,
});
const roster: LabDraft = {
    areas: [{ code: 'A', name: '东楼机房', start: 1, count: 5, reserved: [], disabled: ['A-05'] }],
    teams: [team('one', 101, -1, 'A-01'), team('two', 102, -2, 'A-02'), team('unlinked', 0, 0, 'A-03')],
};

function published() {
    const lab = withDraft(newLab('例赛', 5), roster);
    return {
        ...lab, published: structuredClone(lab.draft), publishedVersion: 1,
        devices: ['desk', 'spare', 'third'].map(id => deviceIdentity(id, ' ' + id + ' ', 'linux')),
    };
}

function device(lab: LabState, id = 'desk') {
    return lab.devices.find(item => item.id === id)!;
}

function changeDevices(lab: LabState, operation: string, ids: string[], when = clock) {
    return editLab(lab, { action: 'devices', operation, ids }, when);
}

function prepare(...ids: string[]) {
    const approved = changeDevices(published(), 'approve', ids);
    return editLab(approved, { action: 'pairing', minutes: 90 }, clock);
}

function seat(lab: LabState, id: string, label: string) {
    const bound = bindSeat(lab, device(lab, id), label, clock.now);
    return { ...lab, devices: lab.devices.map(item => item.id === id ? bound : item) };
}

const settings = (lab: LabState, patch: Partial<LabState['settings']>) =>
    editLab(lab, { action: 'settings', settings: { ...lab.settings, ...patch } }, clock);

describe('lab pairing and correction', () => {
    it('keeps the kiosk requirement across older editors and matches only compatible sessions', () => {
        const lab = settings(published(), { kiosk: true });
        expect(settings(lab, { kiosk: undefined }).settings.kiosk).toBe(true);
        expect(settings(lab, { kiosk: false }).settings.kiosk).toBeFalsy();
        expect(roomGuard('windows', 'windows')).toBe('windows');
        expect(roomGuard('linux', 'ubuntu')).toBe('ubuntu');
        expect(roomGuard('linux', 'windows')).toBe('');
        expect(roomGuard('windows', 'ubuntu')).toBe('');
        expect(roomGuard('linux', 'adapter')).toBe('adapter');
        expect(roomGuard('darwin', 'adapter')).toBe('');
        expect(roomGuard('linux', true)).toBe('');
    });

    it('requires a published roster and a current window for approved machines', () => {
        const empty = newLab('例赛');
        expect(empty.settings).toEqual({ title: '例赛', english: '', policy: 'auto', gate: 'manual', minutes: 0 });
        expect(empty.published).toBeNull();
        expect(() => editLab(empty, { action: 'pairing', minutes: 30 }, clock)).toThrow(/先发布/);

        const lab = published();
        const finalMinute = { ...clock, now: clock.endAt - minute };
        const open = editLab(lab, { action: 'pairing', minutes: 180 }, finalMinute);
        expect(open.pairingUntil).toBe(clock.endAt);
        expect(() => bindSeat(open, device(open), 'A-01', finalMinute.now)).toThrow(expect.objectContaining({ status: 403 }));
        const approved = changeDevices(open, 'approve', ['desk'], finalMinute);
        expect(() => bindSeat(approved, device(approved), 'A-01', clock.endAt)).toThrow(expect.objectContaining({ status: 403 }));
        const ended = { ...clock, now: clock.endAt };
        expect(() => editLab(lab, { action: 'pairing', minutes: 1 }, ended)).toThrow(/结束时间/);
        expect(() => editLab(lab, { action: 'pairing', minutes: 181 }, clock)).toThrow(/180 分钟/);
        const closed = editLab(approved, { action: 'pairing', minutes: 0 }, finalMinute);
        expect(closed.pairingUntil).toBe(0);
        expect(() => bindSeat(closed, device(closed), 'A-01', finalMinute.now)).toThrow(expect.objectContaining({ status: 403 }));
    });

    it('matches a restricted area exactly and corrects only a waiting assignment during setup', () => {
        const approval = { action: 'devices', operation: 'approve', ids: ['desk'], pairArea: 'A' };
        expect(() => editLab(published(), { ...approval, pairArea: 'AA' }, clock)).toThrow(/配机区域/);
        const open = editLab(editLab(published(), approval, clock), { action: 'pairing', minutes: 90 }, clock);
        expect(() => bindSeat(open, device(open), 'AA-01', clock.now)).toThrow(/仅获准/);
        const bound = seat(open, 'desk', 'A-01');
        expect(canCorrectSeat(bound, device(bound), clock)).toBe(true);
        const next = correctSeat(bound, device(bound), 'A-02', clock);
        expect(next).toMatchObject({ pairArea: 'A', uid: 102, seat: 'A-02', team: -2 });
        expect(next.binding).not.toBe(device(bound).binding);
        expect(() => correctSeat(bound, device(bound), 'AA-01', clock)).toThrow(/仅获准/);
        expect(() => correctSeat(bound, device(bound), 'A-02', { ...clock, now: beginAt })).toThrow(/状态已更新/);
        for (const op of ['release', 'hold', 'revoke', 'unbind']) {
            const changed = changeDevices(bound, op, ['desk']);
            expect(() => correctSeat(changed, device(bound), 'A-02', clock)).toThrow(/状态已更新/);
        }
        expect(device(changeDevices(bound, 'unbind', ['desk'])).pairArea).toBe('A');
        expect(device(bound).seat).toBe('A-01');
    });

    it('keeps one approved device per seat, rotates binding on correction and clears old authorization on revocation', () => {
        const lab = prepare('desk', 'spare');
        expect(() => bindSeat(lab, device(lab), 'A01', clock.now)).toThrow(/完整座位号/);
        for (const label of ['A-03', 'A-04', 'A-05'])
            expect(() => bindSeat(lab, device(lab), label, clock.now)).toThrow(/未发布或未安排队伍/);

        const bound = seat(lab, 'desk', ' a-01 ');
        expect(labLocks(lab)).toEqual([]);
        expect(labLocks(bound)).toEqual(['A-01']);
        expect(device(bound)).toMatchObject({ seat: 'A-01', uid: 101, team: -1 });
        expect(() => bindSeat(bound, device(bound, 'spare'), 'A-01', clock.now)).toThrow(expect.objectContaining({ status: 409 }));
        expect(() => bindSeat(bound, device(bound), 'A-02', clock.now)).toThrow(expect.objectContaining({ status: 403 }));

        const unbound = changeDevices(bound, 'unbind', ['desk']);
        expect(device(unbound)).toEqual({ ...deviceIdentity('desk', 'desk', 'linux'), status: 'approved' });
        const corrected = seat(unbound, 'desk', 'A-02');
        expect(device(corrected)).toMatchObject({ seat: 'A-02', uid: 102, team: -2 });
        expect(device(corrected).binding).toBeTruthy();
        expect(device(corrected).binding).not.toBe(device(bound).binding);
        const revoked = changeDevices(corrected, 'revoke', ['desk']);
        expect(device(revoked)).toEqual({ ...deviceIdentity('desk', 'desk', 'linux'), status: 'revoked' });
        expect(() => bindSeat(revoked, device(revoked), 'A-02', clock.now)).toThrow(expect.objectContaining({ status: 403 }));
        expect(() => changeDevices(revoked, 'approve', ['desk'])).toThrow(expect.objectContaining({ status: 409 }));
    });

    it('cannot bind with an old approved snapshot after the device was revoked, removed or already bound', () => {
        const lab = prepare('desk');
        const snapshot = device(lab);
        const newerStates = [
            changeDevices(lab, 'revoke', ['desk']),
            { ...lab, devices: lab.devices.filter(item => item.id !== snapshot.id) },
            seat(lab, 'desk', 'A-01'),
        ];
        for (const current of newerStates)
            expect(() => bindSeat(current, snapshot, 'A-02', clock.now)).toThrow(expect.objectContaining({ status: 409 }));
    });

    it('rejects stale and duplicate batch selections without changing any device entry', () => {
        const lab = published();
        const original = structuredClone(lab);
        expect(() => changeDevices(lab, 'approve', ['desk', 'absent']))
            .toThrow(expect.objectContaining({ status: 409 }));
        expect(() => changeDevices(lab, 'approve', ['desk', 'desk'])).toThrow(/核对所选设备/);
        const approved = changeDevices(lab, 'approve', ['desk', 'spare']);
        expect(approved.devices.map(item => item.status)).toEqual(['approved', 'approved', 'pending']);
        expect(lab).toEqual(original);
    });
});

describe('lab authorization and asset validation', () => {
    it('separates pairing, release and operating system jobs for an active contest', () => {
        const manager = labAccess([], true, true, true);
        expect(manager).toEqual({
            manage: true, create: true, pair: true, release: true,
            terminal: false, command: false, distribute: false, collect: false,
        });
        const pair = labAccess(['labPair'], false, true, true);
        expect(pair.create).toBe(false);
        for (const op of ['approve', 'revoke', 'unbind'])
            expect(mayChangeLab(pair, 'devices', op, true)).toBe(true);
        expect(mayChangeLab(pair, 'replace', undefined, true)).toBe(true);
        expect(mayChangeLab(pair, 'pairing', undefined, true)).toBe(true);
        expect(mayChangeLab(pair, 'publish', undefined, true)).toBe(false);

        const release = labAccess(['labRelease'], false, false, true);
        for (const op of ['release', 'hold', 'follow', 'manual']) {
            expect(mayChangeLab(release, 'devices', op, true)).toBe(true);
            expect(mayChangeLab(release, 'devices', op, false)).toBe(false);
            expect(mayChangeLab(pair, 'devices', op, true)).toBe(false);
        }
        expect(mayChangeLab(release, 'devices', 'approve', true)).toBe(false);
        expect(mayChangeLab(manager, 'publish', undefined, false)).toBe(false);
        expect(mayChangeLab(release, 'logo', undefined, true)).toBe(true);
        expect(mayChangeLab(labAccess(['labTerminal'], false, false, true), 'logo', undefined, true)).toBe(false);
        expect(labAccess(['labTerminal', 'labCollect'], false, false, true)).toMatchObject({
            terminal: true, collect: true, command: false, distribute: false, pair: false, release: false,
        });
        expect(labAccess(['labTerminal', 'labCommand', 'labDistribute', 'labCollect'], false, false, false))
            .toMatchObject({ terminal: false, command: false, distribute: false, collect: false });
    });

    const asset: LabAsset = { id: 'desk.1', host: 'Lab-A.example.test', user: 'contest', port: 22,
        os: 'linux', room: 'A', zone: '东楼', seat: 'A-01' };

    it('normalizes only allowed fields and accepts checked DNS, IPv4 and IPv6 endpoints', () => {
        const input = [
            { ...asset, host: ' ' + asset.host + ' ', password: 'ignored', keyPath: 'ignored' },
            { ...asset, id: 'desk.2', host: '192.0.2.10', port: 2222, os: 'windows' },
            { ...asset, id: 'desk.3', host: '2001:db8::1' },
        ];
        const assets = labAssets(input);
        expect(assets).toEqual([asset, input[1], input[2]]);
        expect(editLab(newLab('资产'), { action: 'assets', assets: input }, clock).assets).toEqual(assets);
    });

    it('rejects duplicate assets, invalid endpoints and unsupported operating systems', () => {
        expect(() => labAssets([asset, { ...asset, id: 'DESK.1', host: '192.0.2.11' }])).toThrow(/资产编号无效或重复/);
        expect(() => labAssets([asset, { ...asset, id: 'desk.2', host: 'lab-a.example.test' }])).toThrow(/主机、端口和账号重复/);
        for (const host of ['https://example.test', '192.0.2.256', 'machines.test:22', 'a..test'])
            expect(() => labAssets([{ ...asset, host }])).toThrow(/主机名或 IP/);
        for (const patch of [{ port: 0 }, { port: 65536 }, { port: 22.5 }, { user: 'other account' }, { os: 'macos' }])
            expect(() => labAssets([{ ...asset, ...patch }])).toThrow(/端口、账号和系统/);
    });
});

describe('lab draft undo', () => {
    it('keeps a single undo snapshot and leaves the published seats untouched', () => {
        const lab = published();
        const old = structuredClone(lab);
        const moved = editLab(lab, { action: 'manual', teamId: 'one', seat: 'A-04' }, clock);
        expect(moved.draft.teams[0].seat).toBe('A-04');
        expect(moved.undo).toEqual(old.draft);
        expect(moved.published).toEqual(old.published);
        expect(lab).toEqual(old);

        const undone = editLab(moved, { action: 'undo' }, clock);
        expect(undone.draft).toEqual(old.draft);
        expect(undone.undo).toBeUndefined();
        expect(moved.draft.teams[0].seat).toBe('A-04');
        expect(() => editLab(undone, { action: 'undo' }, clock)).toThrow(expect.objectContaining({ status: 409 }));
    });

    it('rejects both a draft change and an older undo snapshot that conflict with a current binding', () => {
        const lab = seat(prepare('desk'), 'desk', 'A-01');
        const changed = structuredClone(lab.draft);
        changed.teams[0].uid = 402;
        expect(() => checkBindings(lab, changed)).toThrow(expect.objectContaining({ status: 409 }));
        expect(() => withDraft(lab, changed)).toThrow(/A-01 不能改派/);
        expect(() => editLab(lab, { action: 'remove-team', teamId: 'one' }, clock)).toThrow(/A-01 不能改派/);
        expect(() => editLab(lab, { action: 'manual', teamId: 'one', seat: 'A-04' }, clock)).toThrow(/A-01 已配机/);

        const previous = structuredClone(lab.draft);
        previous.teams[0].seat = 'A-04';
        const withStaleUndo = { ...lab, undo: previous };
        expect(() => editLab(withStaleUndo, { action: 'undo' }, clock)).toThrow(/A-01 不能改派/);
        expect(device(lab).seat).toBe('A-01');
    });
});

describe('lab release and replacement', () => {
    it('applies schedule changes, exact clock boundaries and explicit overrides', () => {
        const bound = seat(prepare('desk'), 'desk', 'A-01');
        const automatic = settings(bound, { gate: 'auto', minutes: 5 });
        const starts = unlockAt(automatic.settings, clock.beginAt)!;
        expect(starts).toBe(clock.beginAt - 5 * minute);
        expect(unlockAt(bound.settings, clock.beginAt)).toBeNull();
        expect(deviceState(device(automatic), automatic.settings, { ...clock, now: starts - 1 })).toBe('waiting');
        const due = { ...clock, now: starts };
        expect(deviceState(device(automatic), automatic.settings, due)).toBe('released');
        expect(deviceState(device(automatic), automatic.settings, { ...due, beginAt: clock.beginAt + minute })).toBe('waiting');
        const onStart = settings(bound, { gate: 'auto', minutes: 0 });
        expect(deviceState(device(onStart), onStart.settings, { ...clock, now: clock.beginAt - 1 })).toBe('waiting');
        expect(deviceState(device(onStart), onStart.settings, { ...clock, now: clock.beginAt })).toBe('released');

        const held = changeDevices(automatic, 'hold', ['desk'], due);
        expect(deviceState(device(held), held.settings, due)).toBe('waiting');
        const resumed = changeDevices(held, 'follow', ['desk'], due);
        expect(deviceState(device(resumed), resumed.settings, due)).toBe('released');
        const immediate = changeDevices(held, 'release', ['desk'], clock);
        expect(deviceState(device(immediate), immediate.settings, clock)).toBe('released');
        const end = { ...clock, now: clock.endAt };
        expect(deviceState(device(immediate), immediate.settings, end)).toBe('ended');
        expect(() => changeDevices(immediate, 'release', ['desk'], end)).toThrow(expect.objectContaining({ status: 409 }));
    });

    it('limits manual login to one bound mixed-mode device and invalidates outstanding session references', () => {
        const bound = seat(seat(prepare('desk', 'spare'), 'desk', 'A-01'), 'spare', 'A-02');
        expect(() => changeDevices(bound, 'manual', ['desk'])).toThrow(/混合模式/);
        const mixed = settings(bound, { policy: 'mixed' });
        const ticketed = replaceLocal(mixed, { ...device(mixed), session: 'pending-session' });
        expect(() => changeDevices(ticketed, 'manual', ['desk', 'spare'])).toThrow(/单台设备/);
        const manual = changeDevices(ticketed, 'manual', ['desk']);
        expect(device(manual)).toMatchObject({ manual: true, binding: device(ticketed).binding });
        expect(device(manual)).not.toHaveProperty('session');
        const reissued = replaceLocal(manual, { ...device(manual), session: 'pending-manual-session' });
        const hold = changeDevices(reissued, 'hold', ['desk']);
        expect(device(hold)).not.toHaveProperty('session');
        const automatic = settings(reissued, { policy: 'auto' });
        expect(device(automatic).manual).toBe(false);
        expect(device(automatic)).not.toHaveProperty('session');
        expect(device(reissued).session).toBe('pending-manual-session');
    });

    it('retires the failed device and accepts only an approved spare for the same published seat', () => {
        const mixed = settings(seat(prepare('desk', 'spare'), 'desk', 'A-01'), { policy: 'mixed' });
        const closed = editLab(mixed, { action: 'pairing', minutes: 0 }, clock);
        const opened = replaceLocal(closed, { ...device(closed), manual: true, opened: true, session: 'old-session' });
        const action = { action: 'repair', fromId: 'desk' };
        const repaired = editLab(opened, action, clock);
        expect(device(repaired)).toEqual({ ...deviceIdentity('desk', 'desk', 'linux'), status: 'revoked' });
        expect(() => editLab(repaired, action, clock)).toThrow(/状态已更新/);
        expect(() => seat(repaired, 'desk', 'A-01')).toThrow();
        expect(() => seat(repaired, 'third', 'A-01')).toThrow();
        expect(() => seat(repaired, 'spare', 'A-02')).toThrow(/故障解绑/);
        expect(() => seat(repaired, 'spare', '01')).toThrow(/完整座位号/);
        const unmatched = { ...repaired, replacements: [] };
        expect(() => seat(unmatched, 'spare', '01')).toThrow(/完整座位号/);
        expect(() => seat(unmatched, 'spare', 'A-01')).toThrow(/故障解绑/);
        const wrong = replaceLocal(repaired, { ...device(repaired, 'spare'), pairArea: 'AA' });
        expect(() => seat(wrong, 'spare', 'A-01')).toThrow();
        const reassigned = structuredClone(repaired);
        reassigned.published!.teams[0].uid++;
        expect(() => seat(reassigned, 'spare', 'A-01')).toThrow(/状态已更新/);
        const result = device(seat(repaired, 'spare', 'A-01'), 'spare');
        expect(result).toMatchObject({ uid: 101, team: -1, manual: true, override: 'release', opened: false });
        expect(result.binding).not.toBe(device(opened).binding);
        expect(result.session).toBeUndefined();
        const direct = editLab(opened, { action: 'replace', fromId: 'desk', toId: 'spare' }, clock);
        expect(device(direct, 'spare').manual).toBe(true);
        const held = editLab(changeDevices(closed, 'hold', ['desk']), action, clock);
        expect(device(seat(held, 'spare', 'A-01'), 'spare').override).toBe('hold');
        expect(mayChangeLab(labAccess(['labRelease'], false, false, true), 'repair', undefined, true)).toBe(false);
    });

    it('transfers a seat to one approved spare and preserves whether its team may enter', () => {
        const bound = seat(prepare('desk', 'spare'), 'desk', 'A-01');
        const held = changeDevices(bound, 'hold', ['desk']);
        const action = { action: 'replace', fromId: 'desk', toId: 'spare' };
        const transferred = editLab(held, action, clock);
        expect(device(transferred)).toEqual({ ...deviceIdentity('desk', 'desk', 'linux'), status: 'revoked' });
        expect(device(transferred, 'spare')).toMatchObject({ seat: 'A-01', uid: 101, team: -1, override: 'hold', opened: false });
        expect(device(transferred, 'spare').binding).not.toBe(device(held).binding);
        expect(deviceState(device(transferred, 'spare'), transferred.settings, clock)).toBe('waiting');
        expect(labLocks(transferred)).toEqual(['A-01']);
        expect(() => editLab(transferred, action, clock)).toThrow(expect.objectContaining({ status: 409 }));
        expect(() => editLab(held, { ...action, toId: 'third' }, clock)).toThrow(expect.objectContaining({ status: 409 }));

        const opened = replaceLocal(bound, { ...device(bound), opened: true, session: 'used-session', manual: true });
        expect(() => changeDevices(opened, 'hold', ['desk'])).toThrow(expect.objectContaining({ status: 409 }));
        const next = editLab(opened, action, clock);
        expect(device(next)).not.toHaveProperty('binding');
        expect(device(next)).not.toHaveProperty('session');
        expect(device(next, 'spare')).toMatchObject({ override: 'release', manual: false, opened: false });
        expect(device(next, 'spare')).not.toHaveProperty('session');
        expect(deviceState(device(next, 'spare'), next.settings, clock)).toBe('released');
        expect(deviceState(device(opened), opened.settings, clock)).toBe('opened');
    });
});

function replaceLocal(lab: LabState, replacement: LabDevice) {
    return { ...lab, devices: lab.devices.map(item => item.id === replacement.id ? replacement : item) };
}
