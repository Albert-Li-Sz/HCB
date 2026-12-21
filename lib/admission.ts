import { createHash, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { Context } from 'hydrooj';

interface Bucket {
    _id: string;
    rev: string;
    members: { id: string; until: number }[];
    expiresAt: Date;
}

declare module 'hydrooj' {
    interface Collections { 'xcpcio.admission': Bucket }
}

export type Rule = readonly [name: string, limit: number, ...scope: string[]];
export type Release = () => Promise<void>;
const digest = (parts: readonly unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

// Use only Hydro's resolved peer address. Never trust an extra forwarded header here.
export function admissionSource(ip: string) {
    const value = (ip || '').split('%', 1)[0].toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
    if (isIP(value) === 4) return value;
    if (isIP(value) !== 6) return 'unknown';
    const canonical = new URL('http://[' + value + ']').hostname.slice(1, -1);
    const [left, right] = canonical.split('::');
    const head = left ? left.split(':') : [];
    const tail = right ? right.split(':') : [];
    return [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail].slice(0, 4).join(':');
}

/**
 * Each scope has one bounded document. The revision is compared by MongoDB, also
 * when several Hydro workers admit a connection simultaneously. Expired entries
 * never count, even while waiting for Mongo's background TTL sweep.
 */
export class Admission {
    private docs;
    private queues = new Map<string, { tail: Promise<unknown>; waiting: number }>();

    constructor(db: Context['db'], private leaseMs = 60_000) {
        this.docs = db.collection('xcpcio.admission');
    }

    ensureIndexes() {
        return this.docs.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    }

    private async change([name, max, ...scope]: Rule, id: string, ttl: number, renew = false, at?: number) {
        const _id = digest([name, ...scope]);
        // Serialize local contenders to avoid read/write stampedes. Never queue unbounded new work.
        const queue = this.queues.get(_id) ?? { tail: Promise.resolve(), waiting: 0 };
        if (ttl && !renew && queue.waiting >= max) return false;
        this.queues.set(_id, queue);
        queue.waiting++;
        const update = async () => {
            for (let retry = 0; retry < 16; retry++) {
                const doc = await this.docs.findOne({ _id });
                const now = at ?? Date.now();
                const members = (doc?.members ?? []).filter(item => item.until > now && item.id !== id);
                const exists = doc?.members.some(item => item.id === id && item.until > now);
                if (!ttl && !exists) return true;
                if (ttl && ((renew && !exists) || members.length >= max)) return false;
                if (ttl) members.push({ id, until: now + ttl });
                const expiresAt = new Date(Math.max(now, ...members.map(item => item.until)));
                const next = { rev: randomUUID(), members, expiresAt };
                if (!doc) {
                    try { await this.docs.insertOne({ _id, ...next }); return true; }
                    catch (error) { if ((error as { code?: number })?.code !== 11000) throw error; }
                } else if ((await this.docs.updateOne({ _id, rev: doc.rev }, { $set: next })).matchedCount) return true;
            }
            return false;
        };
        const result = queue.tail.then(update);
        queue.tail = result.catch(() => false);
        try { return await result; }
        finally { if (!--queue.waiting) this.queues.delete(_id); }
    }

    // Sliding window, optionally keyed by a stable client id for reconnects.
    take(rule: Rule, ttl: number, now = Date.now(), key?: string) {
        return this.change(rule, key ? digest([key]) : randomUUID(), ttl, false, now);
    }

    async hold(rules: Rule[], lost: () => void): Promise<Release | null> {
        const id = randomUUID();
        const held: Rule[] = [];
        let closed = false;
        let refresh: NodeJS.Timeout;
        let deadline: NodeJS.Timeout;
        const release = async () => {
            if (closed) return;
            closed = true;
            clearTimeout(refresh);
            clearTimeout(deadline);
            await Promise.all(held.map(rule => this.change(rule, id, 0).catch(() => false)));
        };
        const expire = () => {
            if (closed) return;
            void release();
            lost();
        };
        const schedule = (start: number) => {
            if (closed) return;
            clearTimeout(deadline);
            const left = start + this.leaseMs - Date.now();
            deadline = setTimeout(expire, left);
            deadline.unref?.();
            refresh = setTimeout(async () => {
                const began = Date.now();
                const ok = await Promise.all(held.map(rule => this.change(rule, id, this.leaseMs, true).catch(() => false)));
                if (ok.every(Boolean)) schedule(began);
                else expire();
            }, Math.max(1, left / 3));
            refresh.unref?.();
        };
        const began = Date.now();
        try {
            for (const rule of rules) {
                if (!await this.change(rule, id, this.leaseMs)) { await release(); return null; }
                held.push(rule);
            }
            if (Date.now() - began >= this.leaseMs) { await release(); return null; }
            schedule(began);
            return release;
        } catch (error) { await release(); throw error; }
    }
}
