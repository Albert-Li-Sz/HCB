import { describe, expect, it, vi } from 'vitest';
import type { Context, ContestStatusDoc, Handler, Tdoc } from 'hydrooj';
import { ccServices } from '../lib/cc-services';
import { applyParticipantPrint } from '../lib/participant-print';
import { participantPrintEnabled, participantPrintStatus } from '../lib/participant-print-access';
import { entryOf } from '../lib/contest-entry';
import { resolveSiteEntry, type SitePlan } from '../lib/contest-sites';

vi.mock('hydrooj', () => ({
    ForbiddenError: class extends Error {},
    PERM: { PERM_EDIT_CONTEST: 1 }, DocumentModel: {}, ObjectId: class {},
    ContestModel: { getTeamVid: async () => -7 },
}));

const contest = { rule: 'acm', domainId: 'd', docId: 'c', allowPrint: true, allowTeam: true } as unknown as Tdoc;
const plan: SitePlan = {
    _id: 'd/c', domain: 'd', tid: 'c', admins: [], onlineGroups: [], revision: 1,
    sites: [
        { id: 'west', name: '西区', admins: [], groups: [], printEnabled: false,
            sections: [{ code: 'A', name: 'A', capacity: 5, policy: 'web', kind: 'onsite' }] },
        { id: 'east', name: '东区', admins: [], groups: [],
            sections: [{ code: 'A', name: 'A', capacity: 5, policy: 'agent', kind: 'onsite' },
                { code: 'B', name: 'B', capacity: 5, policy: 'cc', kind: 'online' }] },
    ],
    assignments: [
        { uid: -7, siteId: 'west', section: 'A', kind: 'onsite', version: 1 },
        { uid: 8, siteId: 'east', section: 'A', kind: 'onsite', version: 1 },
        { uid: 9, siteId: 'east', section: 'B', kind: 'online', version: 1 },
    ],
};

function setup() {
    const hooks = new Map<string, (h: unknown) => Promise<void>>();
    applyParticipantPrint({
        on: (event: string, cb: (h: unknown) => Promise<void>) => hooks.set(event, cb),
        db: { collection: () => ({ findOne: async () => plan }) },
    } as unknown as Context);
    const h = {
        request: { method: 'post', body: {} as Record<string, unknown> }, args: { type: 'contest', siteId: 'east' },
        response: { template: 'contest_detail.html', body: { tdoc: contest, vnode: { ...contest, attend: 1 } }, addHeader: vi.fn() },
        user: { _id: 8, own: () => false, hasPerm: () => false },
        team: -7, tsdoc: { attend: 1 }, tdoc: contest,
    };
    return { h, before: () => hooks.get('handler/before/ContestPrint')!(h), after: () => hooks.get('handler/after')!(h) };
}

describe('participant printing', () => {
    it('keeps legacy and default-on sites, denies online and unallocated teams and respects contest switches', () => {
        const site = (uid: number) => resolveSiteEntry(plan, entryOf(contest), uid);
        expect(participantPrintEnabled(contest)).toBe(true);
        expect(participantPrintEnabled(contest, site(8))).toBe(true);
        expect(participantPrintEnabled(contest, site(-7))).toBe(false);
        expect(participantPrintStatus(contest, site(-7))).toBe(true);
        for (const uid of [9, 10]) {
            expect(participantPrintEnabled(contest, site(uid))).toBe(false);
            expect(participantPrintStatus(contest, site(uid))).toBe(false);
        }
        expect(participantPrintEnabled({ ...contest, allowPrint: false }, site(8))).toBe(false);
        const off = { ...contest, xcpcioProfile: { features: { print: false } } };
        expect(participantPrintEnabled(off, site(8))).toBe(false);
    });

    it('lets onsite CC query old receipts while closing intake, and keeps online CC out', async () => {
        const lookup = vi.fn(async () => null);
        const ctx = {
            db: { collection: () => ({ findOne: lookup }) }, on: vi.fn(),
            withHandlerClass: (_name: string, cb: (cls: unknown) => void) =>
                cb({ prototype: { __prepare: vi.fn(), prepare: vi.fn(), postPrint: vi.fn() } }),
        } as unknown as Context;
        const h = setup().h;
        h.request.body = { nonce: 'a'.repeat(32) };
        const services = ccServices(ctx);
        const onsite = { ...resolveSiteEntry(plan, entryOf(contest), -7)!, policy: 'cc' as const };
        const online = resolveSiteEntry(plan, entryOf(contest), 9)!;
        const handler = h as unknown as Handler;
        const status = { uid: -7 } as ContestStatusDoc;
        expect(services.availability(handler, contest, true, onsite)).toMatchObject({ print: false, printStatus: true });
        await expect(services.service(handler, contest, status, 'print', true, onsite)).rejects.toMatchObject({ status: 403 });
        await expect(services.service(handler, contest, status, 'printStatus', true, onsite)).resolves.toMatchObject({ state: 'unknown' });
        await expect(services.service(handler, contest, status, 'printStatus', true, online)).rejects.toMatchObject({ status: 403 });
        expect(lookup).toHaveBeenCalledTimes(1);
    });

    it('uses the team for native print, alternate uploads and receipt lookup, ignoring requested sites', async () => {
        const { h, before } = setup();
        h.request.body = { operation: 'print', siteId: 'east' };
        await expect(before()).rejects.toThrow('未开放打印');
        h.request.body = { original_name: 'a', file_contents: 'YQ==' };
        await expect(before()).rejects.toThrow('未开放打印');
        h.request.body = { operation: 'get_print_task' };
        await expect(before()).resolves.toBeUndefined();
        h.request.method = 'get';
        await expect(before()).rejects.toThrow('未开放打印');
        h.team = 8;
        await expect(before()).resolves.toBeUndefined();
    });

    it('keeps native management available without allowing managers to send new participant jobs', async () => {
        const { h, before } = setup();
        h.user.hasPerm = () => true;
        for (const operation of ['allocate_print_task', 'update_print_task', 'get_print_task']) {
            h.request.body = { operation };
            await expect(before()).resolves.toBeUndefined();
        }
        h.request.body = { operation: 'print' };
        await expect(before()).rejects.toThrow('未开放打印');
    });

    it('hides native sidebar and navigation for this request only, including discussion pages', async () => {
        const { h, after } = setup();
        await after();
        expect(h.tdoc.allowPrint).toBe(false);
        expect(h.response.body.tdoc.allowPrint).toBe(false);
        expect(contest.allowPrint).toBe(true);
        h.response.template = 'discussion_main_or_node.html';
        await after();
        expect(h.response.body.vnode.allowPrint).toBe(false);
    });
});
