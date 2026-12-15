import { describe, expect, it } from 'vitest';
import { desktopMutation, desktopRoute } from '../lib/desktop-access';
import {
    autoAccount,
    editSeats,
    emptyVenue,
    seatChanges,
    loginPolicy,
    importSeats,
    jobKeys,
    permissions,
    requiredJobs,
    roleList,
    isDesk,
    markDesk,
} from '../lib/workstations';

describe('per-contest machine and staff policy', () => {
    const seat = '101,明德楼,东,A-03,::ffff:192.0.2.11,PC-03';
    it('reads spreadsheet data, strips BOM and normalizes mapped addresses', () => {
        const rows = importSeats('\ufeffUID,机房,座区,座位,IP,计算机名\r\n' + seat.replaceAll(',', '\t'));
        expect(rows).toEqual([{ uid: 101, room: '明德楼', zone: '东', seat: 'A-03', ip: '192.0.2.11', host: 'PC-03' }]);
    });
    it.each(['101,东楼,B,B-05', '102,明德楼,东,a-03', '102,西楼,,09,999.1.2.3', '1,西楼,,09', '102,西楼,,'])(
        'rejects conflicting and invalid seats %s',
        (row) => {
            expect(() => importSeats(seat + '\n' + row)).toThrow(/第 2 行/);
        },
    );
    it('does not grant IP access to multiple accounts behind one address', () => {
        const seats = importSeats(seat);
        const ip = '192.0.2.11';
        expect(autoAccount({ seats, policy: 'ip' }, ip, 12)).toBe(101);
        expect(autoAccount({ seats, policy: 'manual' }, ip, 0)).toBeNull();
        expect(autoAccount({ seats, policy: 'mixed' }, ip, 12)).toBeNull();
        expect(autoAccount({ seats, policy: 'mixed' }, ip, 0)).toBe(101);
        seats.push({ ...seats[0], uid: 102, seat: 'A-05' });
        expect(autoAccount({ seats, policy: 'mixed' }, ip, 0)).toBeNull();
        expect(autoAccount({ seats, policy: 'ip' }, ip, 0)).toBeNull();
    });
    it('keeps manual exceptions behind a shared address usable in an IP-only contest', () => {
        const ip = '192.0.2.11';
        const doc = editSeats(emptyVenue('demo', 'one'), {
            action: 'venue', policy: 'ip',
            seats: seat + ',manual\n102,西楼,B,2,' + ip + ',PC-04,mixed\n103,西楼,B,3,192.0.2.12,PC-05',
        });
        expect(autoAccount(doc, ip, 0)).toBeNull();
        expect(loginPolicy(doc, ip, 101)).toBe('manual');
        expect(loginPolicy(doc, ip, 102)).toBe('mixed');
        expect(loginPolicy(doc, ip, 103)).toBe('ip');
        expect(loginPolicy(doc, ip, 0)).toBe('ip');
        expect(loginPolicy(doc, ip, 999)).toBe('ip');
    });
    it('does not disconnect an existing account just because the seating chart now includes its label', () => {
        const newLabels = importSeats('101,东楼,A,1,,PC-01,manual');
        expect(seatChanges([], newLabels, 'manual', 'manual').affected).toEqual([]);
        expect(seatChanges([], newLabels, 'ip', 'manual').affected).toEqual([101]);
        expect(seatChanges([], importSeats(seat), 'manual', 'manual').affected).toEqual([101]);
        const wasAnotherTeam = importSeats('102,东楼,A,1');
        expect(seatChanges(wasAnotherTeam, newLabels, 'manual', 'manual').affected).toEqual([102, 101]);
    });
    it('supports per-seat overrides and reverts to the contest policy without weakening strict IP login', () => {
        const initial = { ...emptyVenue('demo', 'one'), seats: importSeats(seat + ',ip\n102,东楼,B,1,192.0.2.12,PC-04,manual') };
        const before = initial.seats;
        expect(autoAccount(initial, '192.0.2.11', 0)).toBe(101);
        expect(autoAccount(initial, '192.0.2.12', 101)).toBeNull();
        expect(loginPolicy(initial, '192.0.2.12', 101)).toBe('ip');
        const switched = { ...initial, ...editSeats(initial, { action: 'policy', policy: 'ip' }) };
        expect(loginPolicy(switched, '192.0.2.12', 0)).toBe('manual');
        expect(seatChanges(before, switched.seats, 'manual', 'ip').affected).toEqual([]);
        const restored = editSeats(switched, { action: 'assign', originalUid: 102, ...before[1], login: '' });
        expect(autoAccount(restored, '192.0.2.12', 0)).toBe(102);
        expect(seatChanges(before, restored.seats, 'ip', 'ip').affected).toEqual([102]);
        const renamed = editSeats(switched, {
            action: 'assign',
            originalUid: 101,
            ...before[0],
            room: '图书馆',
            seat: '09',
            host: '新名字',
        });
        expect(seatChanges(before, renamed.seats, 'ip', 'ip').affected).toEqual([]);
        const replaced = editSeats(switched, { action: 'assign', originalUid: 101, ...before[0], uid: 150 });
        const changed = seatChanges(before, replaced.seats, 'ip', 'ip');
        expect(changed.affected).toEqual([101, 150]);
        expect(changed.reassigned.map((x) => x.uid)).toEqual([150]);
        const removed = editSeats(switched, { action: 'unassign', originalUid: 101 });
        expect(removed.seats).toEqual([before[1]]);
        expect(seatChanges(before, removed.seats, 'ip', 'ip').affected).toEqual([101]);
    });
    it('does not silently overwrite a seat, accept extra records, or auto-login on a duplicated address', () => {
        const doc = { ...emptyVenue('demo', 'one'), seats: importSeats(seat + ',ip') };
        const add = { ...doc.seats[0], action: 'assign' };
        for (const change of [
            {},
            { uid: 102 },
            { originalUid: 999 },
            { login: 'invalid' },
            { seat: '09', uid: 103 },
            { host: 'X\n102,西楼,,A10' },
        ])
            expect(() => editSeats(doc, { ...add, ...change })).toThrow();
        expect(() => editSeats(doc, { ...add, originalUid: 101, ip: '' })).toThrow();
        expect(() => editSeats(doc, { action: 'unassign' })).toThrow();
        expect(() => importSeats(seat + ',unknown')).toThrow();
        const ip = { ...doc, ...editSeats(doc, { action: 'policy', policy: 'ip' }) };
        expect(() => editSeats(ip, { action: 'unassign', originalUid: 101 })).toThrow();
        expect(permissions(null, 19, 'default', true)).toEqual(['documents', 'receipts', 'presence']);
    });
    it('restricts Desktop mutations to the seat editor, fleet and supported director actions', () => {
        const path = '/contest/' + 'a'.repeat(24) + '/';
        for (const suffix of ['workstations/seats', 'station', 'live/api/admin/workstation/catalog'])
            expect(desktopRoute(path + suffix, 'GET', false)).toBe(true);
        for (const action of ['grant', 'venue', 'root'])
            expect(desktopMutation(path + 'workstations/seats', { action, revision: 0 })).toBe(false);
        for (const action of ['assign', 'unassign', 'policy']) {
            expect(desktopMutation(path + 'workstations/seats', { action, revision: 0 })).toBe(true);
            expect(desktopMutation(path + 'workstations/seats', { action })).toBe(false);
        }
        for (const op of ['picture/0/edit', 'tickerMessage/1/delete', 'title/12/edit', 'workstation/layout', 'workstation/widget'])
            expect(desktopRoute(path + 'live/api/admin/' + op, 'POST', false)).toBe(true);
        expect(desktopRoute(path + 'live/api/admin/settings/delete', 'POST', false)).toBe(false);
    });
    it('separates role management and feature access from domain root', () => {
        const doc = { staff: [{ uid: 18, jobs: roleList(['watch', 'watch', 'documents']) }] };
        expect(permissions(doc, 18, 'default')).toEqual(['watch', 'documents']);
        expect(permissions(doc, 19, 'admin')).toEqual([]);
        expect(permissions(null, 18, 'default')).toEqual([]);
        expect(permissions(null, 19, 'root')).toEqual(jobKeys);
        expect(() => roleList(['__proto__'])).toThrow();
        const handler = {};
        markDesk(handler, 'one', ['documents'], 'test', async () => true);
        expect(isDesk(handler, { docId: 'one' }, 'documents')).toBe(true);
        expect(isDesk(handler, { docId: 'two' }, 'documents')).toBe(false);
        expect(isDesk({}, { docId: 'one' })).toBe(false);
    });
    it('limits the media ticket and keeps storage, access, rendering and dispatch independent', () => {
        const prefix = '/contest/' + 'a'.repeat(24) + '/';
        const path = 'live/capture/recordings/media/segment';
        expect(desktopRoute(prefix + path, 'GET', true)).toBe(true);
        expect(requiredJobs(path, 'GET')).toEqual(['replay']);
        expect(requiredJobs('live/ws/capture', 'GET')).toEqual(['watch']);
        expect(requiredJobs('control/checks', 'GET')).not.toContain('watch');
        expect(requiredJobs('live/capture/recordings', 'POST')).toEqual(['storage']);
        expect(requiredJobs('reactions/desktop/reactions/worker', 'POST')).toEqual(['render']);
        expect(requiredJobs('balloons/dispatch', 'POST')).toEqual(['receipts']);
        expect(desktopMutation(prefix + 'balloons/dispatch', { operation: 'extra' })).toBe(false);
        expect(desktopRoute(prefix + 'reactions/desktop/reactions/layouts.json', 'GET', true)).toBe(false);
        expect(desktopRoute(prefix + 'live/admin', 'GET', false)).toBe(false);
        expect(desktopRoute(prefix + 'workstations/data', 'POST', false)).toBe(false);
    });
});
