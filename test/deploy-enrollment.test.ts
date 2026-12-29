import type { Context, Tdoc } from 'hydrooj';
import { describe, expect, it, vi } from 'vitest';
import {
    checkDeployReceipt, deployApproval, deployBatches, deployClaim, issueDeploy, revokeDeploy,
} from '../lib/deploy-enrollment';
import { desktopMutation, desktopSecret } from '../lib/desktop-access';
import { pollRoom, presenceWriter } from '../lib/lab-poll';
import { deviceIdentity, editLab, labAccess, mayChangeLab, newLab, type LabState } from '../lib/lab-state';
import { auditDetail } from '../lib/operation-audit';

const clock = { now: 100000, beginAt: 700000, endAt: 900000 };
const site = { id: 'north', agentAreas: ['A'] };
const venue = 'trial/' + 'a'.repeat(24) + '/site/north';
const input = { siteId: site.id, machineIds: ['PC-001ABF000001', 'PC-001ABF000002'], pairArea: 'A', minutes: 60 };
const candidate = deviceIdentity('1'.repeat(24), 'LAB-001', 'linux');
const roomKey = desktopSecret();
const unavailable = expect.objectContaining({ status: 403 });

function state(): LabState {
    const lab = newLab('场馆测试', 2);
    lab.published = { areas: ['A', 'B'].map(code => ({ code, name: code, count: 800, start: 1, reserved: [], disabled: [] })), teams: [] };
    lab.publishedVersion = 4;
    lab.pairingUntil = clock.now + 300000;
    return lab;
}

function issued() {
    const lab = state();
    const { deploy, delivery } = issueDeploy(lab, venue, input, 27, clock, site);
    const { token, machineId } = delivery.tokens[0];
    const claim = deployClaim(venue, { action: 'register', machineId, siteId: site.id }, token, roomKey)!;
    return { lab: { ...lab, deploy }, delivery, claim, token, machineId };
}

describe('one-use Deploy authorization for a single lab', () => {
    it('uses the pair permission and requires the ordinary Desktop revision and dispatcher checks', () => {
        const path = '/contest/' + 'a'.repeat(24) + '/workstations/lab';
        for (const action of ['deploy-issue', 'deploy-revoke']) {
            expect(mayChangeLab(labAccess(['labPair'], false, false, true), action, undefined, true)).toBe(true);
            expect(mayChangeLab(labAccess(['labRelease', 'labTerminal'], false, false, true), action, undefined, true)).toBe(false);
            expect(mayChangeLab(labAccess([], true, true, false), action, undefined, false)).toBe(false);
            expect(desktopMutation(path, { action, revision: 45 })).toBe(true);
            expect(desktopMutation(path, { action })).toBe(false);
            expect(desktopMutation(path, { action, operation: 'grant', revision: 45 })).toBe(false);
        }
    });

    it('requires an active publication, valid area, bounded lifetime and unique canonical machine labels', () => {
        const lab = state();
        for (const machineIds of [[], null, [123], ['PC-001abf000001'], ['PC-001ABF000001.x'], [{ $gt: '' }],
            ['constructor'], [input.machineIds[0], input.machineIds[0]], Array(1001).fill(input.machineIds[0])])
            expect(() => issueDeploy(lab, venue, { ...input, machineIds }, 27, clock, site)).toThrow();
        for (const minutes of [null, 0, 1.5, '10', 181]) expect(() =>
            issueDeploy(lab, venue, { ...input, minutes }, 27, clock, site)).toThrow();
        for (const pairArea of ['', 'B', 'AA', undefined])
            expect(() => issueDeploy(lab, venue, { ...input, pairArea }, 27, clock, site)).toThrow();
        expect(() => issueDeploy(lab, venue, input, 27, clock)).toThrow(unavailable);
        expect(() => issueDeploy(lab, venue, { ...input, siteId: undefined }, 27, clock, site)).toThrow(unavailable);
        expect(() => issueDeploy({ ...lab, published: null }, venue, input, 27, clock, site)).toThrow();
        expect(() => issueDeploy({ ...lab, pairingUntil: clock.now }, venue, input, 27, clock, site)).toThrow();
        expect(issueDeploy(lab, venue, input, 27, { ...clock, endAt: clock.now + 1 }, site).delivery.expiresAt).toBe(clock.now + 1);
        const bulk = Array.from({ length: 1000 }, (_, i) => 'PC-' + String(i).padStart(12, '0'));
        const result = issueDeploy(lab, venue, { ...input, machineIds: bulk, minutes: 1 }, 27, clock, site);
        expect(result.delivery.expiresAt).toBe(clock.now + 60000);
        expect(new Set(result.delivery.tokens.map(row => row.token)).size).toBe(1000);
        expect(lab.deploy).toBeUndefined();
    });

    it('separates room keys from enrollment and binds a grant to the venue, publication, site, area and time', () => {
        const { lab, delivery, claim, token, machineId } = issued();
        expect(delivery.expiresAt).toBe(lab.pairingUntil);
        expect(JSON.stringify(lab)).not.toContain(token);
        expect(JSON.stringify(claim)).not.toContain(token);
        const request = { action: 'register', machineId, siteId: site.id };
        expect(() => deployClaim(venue, { action: 'register', machineId }, token, roomKey)).toThrow(unavailable);
        expect(deployClaim(venue, { action: 'register' }, undefined, roomKey)).toBeUndefined();
        for (const invalid of [undefined, 'abc', roomKey, token + token, [token]])
            expect(() => deployClaim(venue, request, invalid, roomKey)).toThrow(unavailable);
        for (const action of ['status', 'bind', 'enter'])
            expect(() => deployClaim(venue, { ...request, action }, token, roomKey)).toThrow(unavailable);
        for (const other of ['other/domain', venue + '/x']) {
            const wrong = deployClaim(other, request, token, roomKey)!;
            expect(() => deployApproval(lab, wrong, candidate, clock, site)).toThrow(unavailable);
        }
        expect(() => deployApproval(lab, claim, candidate, clock)).toThrow(unavailable);
        expect(() => deployApproval(lab, claim, candidate, clock, { ...site, id: 'south' })).toThrow(unavailable);
        expect(() => deployApproval(lab, claim, candidate, clock, { ...site, agentAreas: ['B'] })).toThrow(unavailable);
        expect(() => deployApproval({ ...lab, publishedVersion: 5 }, claim, candidate, clock, site)).toThrow(unavailable);
        expect(() => deployApproval(lab, claim, candidate, { ...clock, now: delivery.expiresAt }, site)).toThrow(unavailable);
        expect(() => deployApproval(lab, { ...claim, machineId: input.machineIds[1] }, candidate, clock, site)).toThrow(unavailable);
        expect(() => deployApproval(lab, claim, { ...candidate, status: 'revoked' }, clock, site)).toThrow(unavailable);
    });

    it('invalidates outstanding grants on a new window and preserves receipts solely for the approved installation', () => {
        const { lab, delivery, claim } = issued();
        const approved = deployApproval(lab, claim, candidate, clock, site);
        expect(approved).toMatchObject({ pairArea: 'A', status: 'approved', seat: '', opened: false });
        expect(() => issueDeploy(lab, venue, input, 27, clock, site)).toThrow(/已配机/);
        expect(() => checkDeployReceipt(approved, { ...claim, digest: desktopSecret() })).toThrow(unavailable);
        const changed = editLab({ ...lab, devices: [{ ...approved, seat: 'A-01' }] },
            { action: 'devices', operation: 'unbind', ids: [approved.id] }, clock);
        checkDeployReceipt(changed.devices[0], claim);
        const reopened = editLab(changed, { action: 'pairing', minutes: 50 }, clock);
        expect(reopened.deploy).toBeUndefined();
        expect(() => issueDeploy(reopened, venue, input, 27, clock, site)).toThrow(/已配机/);
        const retired = editLab(reopened, { action: 'devices', operation: 'revoke', ids: [approved.id] }, clock);
        expect(retired.devices[0].enrollment).toBeUndefined();
        expect(() => checkDeployReceipt(retired.devices[0], claim)).toThrow(unavailable);
        const fresh = issueDeploy(retired, venue, input, 27, clock, site);
        expect(fresh.delivery.batchId).not.toBe(delivery.batchId);
        expect(() => deployApproval({ ...retired, deploy: fresh.deploy }, claim, candidate, clock, site)).toThrow(unavailable);
    });

    it('scopes batch metadata and audit records without copying identifiers, tokens or proofs', () => {
        const { lab, delivery } = issued();
        const { batchId, expiresAt } = delivery;
        const second = issueDeploy(lab, venue, { ...input, machineIds: ['PC-001ABF000003'] }, 27, clock, site);
        const mixed = { ...lab, deploy: second.deploy };
        expect(deployBatches(mixed, clock, site)).toHaveLength(2);
        expect(deployBatches(mixed, { ...clock, now: expiresAt }, site)).toEqual([]);
        expect(deployBatches(mixed, clock, { ...site, id: 'other' })).toEqual([]);
        expect(deployBatches({ ...mixed, deploy: revokeDeploy(mixed, second.delivery.batchId) }, clock, site))
            .toEqual([{ batchId, expiresAt, operator: 27, issued: 2, remaining: 2, pairArea: 'A' }]);
        const detail = auditDetail('workstations/lab', 'POST', { ...input, action: 'deploy-issue' }, delivery);
        expect(detail).toEqual({ action: '签发装机配机凭据', scope: 'seats', target: batchId + ' · 2 台' });
        expect(auditDetail('workstations/lab', 'POST', { action: 'deploy-revoke', batchId: delivery.tokens[0].token })?.target)
            .toBeUndefined();
    });
});

describe('Agent status bursts', () => {
    const contest = { domainId: 'trial', docId: 'a'.repeat(24), owner: 27 } as unknown as Tdoc;
    const filter = { _id: venue, labPublished: true, 'lab.epoch': 2 };
    const row = { lab: {
        devices: [
            { id: 'one', seat: 'A-01', status: 'approved' }, { id: 'two', seat: 'B-01', status: 'approved' },
            { id: 'spare', seat: '', status: 'approved', pairArea: 'A' },
        ],
        published: { teams: [{ team: 10, seat: 'A-01' }, { team: 11, seat: 'B-01' }] },
        replacements: [{ seat: 'AA-03' }, { seat: 'A-03' }],
    } };
    function fixture() {
        const venues = vi.fn(async () => row);
        const plans = vi.fn(async () => ({ sites: [], admins: [], assignments: [{ uid: 10 }, { uid: 11 }] }));
        const ctx = { db: { collection: (name: string) => ({ findOne: name === 'hcb.venues' ? venues : plans }) } } as unknown as Context;
        return { ctx, venues, plans };
    }

    it('returns only the requesting device, matching seat and assignment, including a restricted spare', async () => {
        const { ctx, venues, plans } = fixture();
        const [one, two, spare, unknown] = await Promise.all(['one', 'two', 'spare', 'missing'].map(id =>
            pollRoom(ctx, contest, filter, id)));
        expect(venues).toHaveBeenCalledTimes(1);
        expect(plans).toHaveBeenCalledTimes(1);
        expect(one.lab?.devices).toEqual([row.lab.devices[0]]);
        expect(one.plan?.assignments).toEqual([{ uid: 10 }]);
        expect(two.lab?.published?.teams).toEqual([row.lab.published.teams[1]]);
        expect(two.plan?.assignments).toEqual([{ uid: 11 }]);
        expect(two.lab?.replacements).toEqual([]);
        expect(spare.lab?.replacements).toEqual([{ seat: 'A-03' }]);
        expect(spare.plan?.assignments).toEqual([]);
        expect(unknown.lab).toBeUndefined();
        expect(unknown.plan?.assignments).toEqual([]);
    });

    it('splits bounded batches at site, epoch and administrator changes, and retries fresh after a failed read', async () => {
        const { ctx, venues } = fixture();
        await Promise.all([
            ...Array.from({ length: 70 }, (_, i) => pollRoom(ctx, contest, filter, String(i))),
            pollRoom(ctx, contest, { ...filter, _id: 'other' }, 'one'),
            pollRoom(ctx, contest, { ...filter, 'lab.epoch': 3 }, 'one'),
            pollRoom(ctx, { ...contest, maintainer: [12] }, filter, 'one'),
        ]);
        expect(venues).toHaveBeenCalledTimes(5);
        venues.mockRejectedValueOnce(new Error('unavailable'));
        await expect(pollRoom(ctx, contest, filter, 'one')).rejects.toThrow('unavailable');
        expect((await pollRoom(ctx, contest, filter, 'one')).device?.id).toBe('one');
        expect(venues).toHaveBeenCalledTimes(7);
    });

    it('cannot reuse an already-started approval read for a poll arriving after revocation', async () => {
        const { ctx, venues } = fixture();
        let release!: (value: typeof row) => void, started!: () => void;
        const pending = new Promise<typeof row>(resolve => { release = resolve; });
        const reading = new Promise<void>(resolve => { started = resolve; });
        venues.mockImplementationOnce(() => { started(); return pending; });
        const old = pollRoom(ctx, contest, filter, 'one');
        await reading;
        venues.mockResolvedValueOnce({ lab: { ...row.lab, devices: [{ id: 'one', seat: '', status: 'revoked' }] } });
        const fresh = await pollRoom(ctx, contest, filter, 'one');
        release(row);
        expect(fresh.device?.status).toBe('revoked');
        expect(fresh.lab?.published?.teams).toEqual([]);
        expect((await old).device?.status).toBe('approved');
        expect(venues).toHaveBeenCalledTimes(2);
    });

    it('waits for presence writes and keeps the newest advisory telemetry for each device', async () => {
        const updateOne = vi.fn(), bulkWrite = vi.fn();
        const ctx = { db: { collection: () => ({ updateOne, bulkWrite }) } } as unknown as Context;
        const write = presenceWriter(ctx);
        const report = (id: string, ip: string) => ({
            _id: venue + '/' + id, id, ip, domain: 'trial', tid: '1'.repeat(24), lastSeen: new Date(1), expires: new Date(2),
        });
        await Promise.all([write(report('a', '10.0.0.1')), write(report('b', '10.0.0.2')), write(report('a', '10.0.0.3'))]);
        expect(updateOne).not.toHaveBeenCalled();
        expect(bulkWrite).toHaveBeenCalledTimes(1);
        const writes = bulkWrite.mock.calls[0][0];
        expect(writes).toHaveLength(2);
        expect(writes[0].updateOne.filter._id).toBe(venue + '/a');
        expect(writes[0].updateOne.update.$set.ip).toBe('10.0.0.3');
        expect(writes[1].updateOne.update.$set.ip).toBe('10.0.0.2');
        updateOne.mockRejectedValueOnce(new Error('unavailable'));
        await expect(write(report('a', '10.0.0.4'))).rejects.toThrow('unavailable');
        await write(report('a', '10.0.0.5'));
        expect(updateOne).toHaveBeenCalledTimes(2);
    });
});
