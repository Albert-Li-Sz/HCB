import { describe, expect, it } from 'vitest';
import { desktopMutation, desktopRoute } from '../lib/desktop-access';
import { autoAccount, importSeats, jobKeys, permissions, requiredJobs, roleList, isDesk, markDesk } from '../lib/workstations';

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
