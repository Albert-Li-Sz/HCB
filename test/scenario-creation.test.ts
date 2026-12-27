import type { Context } from 'hydrooj';
import { describe, expect, it, vi } from 'vitest';
import { applyScenarioCreation } from '../lib/scenario-creation';

const initialize = vi.hoisted(() => vi.fn());
vi.mock('hydrooj', () => ({
    DocumentModel: { TYPE_CONTEST: 30 },
    ValidationError: class extends Error {},
}));
vi.mock('../lib/site-store', () => ({ initializeMixedSites: initialize }));

function fixture() {
    const hooks = new Map<string, (value: unknown) => unknown>();
    const ctx = { on: (key: string, fn: (value: unknown) => unknown) => hooks.set(key, fn) } as unknown as Context;
    applyScenarioCreation(ctx, {});
    const add = hooks.get('contest/before-add')!;
    const insert = hooks.get('document/add')!;
    const submit = hooks.get('handler/before-operation/ContestEdit')!;
    const doc = { owner: 7, rule: 'ioi' };
    const response: { body?: { tid: string }; redirect?: string } = {};
    const handler = {
        args: { rule: doc.rule }, request: { body: { operation: 'update', hcbScenario: 'mixed' } },
        domain: { _id: 'campus' }, user: { _id: doc.owner }, response,
        url: (_name: string, { tid }: { tid: string }) => '/contest/' + tid + '/sites',
        async postUpdate(args: { allowPrint: boolean }) {
            expect(args.allowPrint).toBe(false);
            add(doc);
            const contest = { ...doc, domainId: 'campus', docId: 'event', docType: 30 };
            await insert({ ...contest, domainId: 'another' });
            await insert({ ...contest, docType: 32 });
            await insert(contest);
            response.body = { tid: contest.docId };
            response.redirect = '/contest/event';
        },
    };
    submit(handler);
    return { doc, add, submit, handler };
}

describe('Hydro creation hook', () => {
    it('stops the native insert if the mixed plan cannot be prepared', async () => {
        initialize.mockReset().mockRejectedValueOnce(new Error('site write failed'));
        const { handler, doc, add } = fixture();
        await expect(handler.postUpdate({ allowPrint: true })).rejects.toThrow('site write failed');
        expect(initialize).toHaveBeenCalledTimes(1);
        expect(doc).toMatchObject({ hcbSitesRequired: true, xcpcioProfile: { kind: 'mixed' } });
        expect(handler.response).toEqual({});
        // The failed creator's selection must not affect background creation.
        const next = { owner: doc.owner, rule: 'ioi' };
        add(next);
        expect(next).toMatchObject({ xcpcioProfile: { kind: 'training', features: { resolver: false, board: true } } });
        expect(next).not.toHaveProperty('hcbSitesRequired');
    });

    it('does not offer strict scoring as a new preset or modify native strict contests', () => {
        const { handler, add, submit } = fixture();
        const doc = { rule: 'strictioi', owner: 7, allowPrint: true };
        add(doc);
        expect(doc).toEqual({ rule: 'strictioi', owner: 7, allowPrint: true });
        expect(() => submit({ ...handler, args: { rule: 'strictioi' } })).toThrow('hcbScenario');
        const edit = { ...handler, args: { rule: 'strictioi', tid: 'existing' } };
        submit(edit);
        expect(edit.postUpdate).toBe(handler.postUpdate);
    });

    it('leaves editing and ordinary unsupported-rule creation to Hydro', () => {
        const { handler, add, submit } = fixture();
        const edit = { ...handler, args: { rule: 'acm', tid: 'existing' } };
        submit(edit);
        expect(edit.postUpdate).toBe(handler.postUpdate);
        const doc = { rule: 'oi', owner: 7 };
        add(doc);
        expect(doc).not.toHaveProperty('xcpcioProfile');
        expect(() => submit({ ...handler, args: { rule: 'oi' } })).toThrow('hcbScenario');
    });
});
