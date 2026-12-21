import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import { Admission, admissionSource, type Rule } from '../lib/admission';
import { previewDatabase } from '../preview/resolver-memory-db';

const uri = process.env.CCS_TEST_MONGO_URI || '';
const load = createRequire(import.meta.url);

describe('shared admission', () => {
    it('normalizes peers without trusting request headers or storing raw credentials', async () => {
        expect(admissionSource('::ffff:192.0.2.3')).toEqual(admissionSource('192.0.2.3'));
        expect(admissionSource('2001:db8::abcd')).toEqual(admissionSource('2001:db8::1'));
        expect(admissionSource('2001:db8:1::abcd')).not.toEqual(admissionSource('2001:db8::1'));
        const { db } = previewDatabase();
        const quota = new Admission(db);
        expect(await quota.take(['tabs', 1, 'private-token'], 100, 1, 'first-tab')).toBe(true);
        expect(await quota.take(['tabs', 1, 'private-token'], 100, 2, 'first-tab')).toBe(true);
        expect(await quota.take(['tabs', 1, 'private-token'], 100, 101, 'second-tab')).toBe(false);
        expect(await quota.take(['tabs', 1, 'private-token'], 100, 102, 'second-tab')).toBe(true);
        expect(JSON.stringify(await db.collection('xcpcio.admission').find({}).toArray())).not.toMatch(/private-token|second-tab/);
    });

    it('enforces each scope and rolls back partial reservations', async () => {
        const { db } = previewDatabase();
        const a = new Admission(db);
        const b = new Admission(db);
        const open = (peer: string, contest: string) => b.hold([['source', 1, peer], ['contest', 1, contest], ['global', 2]], vi.fn());
        const one = await open('a', 'one');
        expect(one).toBeTruthy();
        expect(await open('a', 'two')).toBeNull();
        expect(await open('b', 'one')).toBeNull();
        const two = await open('b', 'two');
        expect(two).toBeTruthy();
        expect(await open('c', 'three')).toBeNull();
        await one!();
        await one!();
        const after = await a.hold([['source', 1, 'c'], ['contest', 1, 'three'], ['global', 2]], vi.fn());
        expect(after).toBeTruthy();
        await two!(); await after!();
    });

    it('renews live slots, closes on lost ownership and expires abandoned slots', async () => {
        vi.useFakeTimers();
        try {
            const { db } = previewDatabase();
            const quota = new Admission(db, 300);
            const lost = vi.fn();
            const rule: Rule = ['open', 1];
            const off = await quota.hold([rule], lost);
            await vi.advanceTimersByTimeAsync(1200);
            expect(await quota.hold([rule], vi.fn())).toBeNull();
            expect(lost).not.toHaveBeenCalled();
            await db.collection('xcpcio.admission').deleteMany({});
            await vi.advanceTimersByTimeAsync(101);
            expect(lost).toHaveBeenCalledOnce();
            await off!();
            expect(vi.getTimerCount()).toBe(0);
            await quota.take(rule, 300);
            await vi.advanceTimersByTimeAsync(301);
            const next = await quota.hold([rule], vi.fn());
            expect(next).toBeTruthy();
            await next!();
        } finally { vi.useRealTimers(); }
    });

    it.skipIf(!uri)('arbitrates simultaneous workers on separate Mongo connections', async () => {
        const { MongoClient } = createRequire(load.resolve('hydrooj/package.json'))('mongodb');
        const database = 'hcb_admission_' + randomUUID().replaceAll('-', '');
        const clients = [new MongoClient(uri), new MongoClient(uri)];
        try {
            const quotas = clients.map(client => new Admission(client.db(database)));
            await Promise.all(quotas.map(q => q.ensureIndexes()));
            for (const [rule, limit] of [['watch-device', 40], ['watch-overlay', 20], ['feed-contest', 32], ['feed-global', 128]] as const) {
                const reserve = (n: number) => quotas[n % 2].hold([[rule, limit, 'test']], vi.fn());
                const slots = await Promise.all(Array.from({ length: limit + 8 }, (_, i) => reserve(i)));
                const accepted = slots.filter(slot => slot !== null);
                expect(accepted).toHaveLength(limit);
                expect(await reserve(0)).toBeNull();
                await Promise.all(accepted.map(off => off()));
                const retry = await reserve(1);
                expect(retry).toBeTruthy();
                await retry!();
            }
            const writes = await Promise.all(Array.from({ length: 50 }, (_, i) => quotas[i % 2].take(['status', 32, 'contest'], 1000)));
            expect(writes.filter(Boolean)).toHaveLength(32);
        } finally {
            await clients[0].db(database).dropDatabase();
            await Promise.all(clients.map(client => client.close()));
        }
    }, 30_000);
});
