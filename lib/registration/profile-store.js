const { createHash, randomUUID } = require('node:crypto');
const { DomainModel, UserModel } = require('hydrooj');
const { RegistrationProfileError, normalizeSchool, normalizeStudentNumber, settingsFields } = require('./profile');

const FIELDS = [...settingsFields('domain'), ...settingsFields('account')];
const PROJECTION = { uname: 1, school: 1, studentId: 1, gender: 1, major: 1, enrollmentYear: 1 };
const DUPLICATE = 'That student number is already in use.';
const LOCKED = 'Your profile has been verified and locked. Contact an administrator to change it.';
const STALE = 'The profile changed. Preview the current values again.';

// Old locked accounts may supply only these newly introduced fields once.
function canFill(user, field) {
    return user.missing.includes(field) && (!user.locked || field === 'major' || field === 'enrollmentYear');
}

function filled(key, value) {
    return key === 'gender' ? value === 0 || value === 1 : value != null && String(value).trim() !== '';
}

function profileValues(user) {
    return Object.fromEntries(FIELDS.map((key) => [key, filled(key, user[key]) ?
        (key === 'gender' ? user[key] : String(user[key])) : null]));
}

function describeProfile(user) {
    const values = profileValues(user);
    const missing = FIELDS.filter((key) => values[key] === null);
    return { ...values, missing, percent: Math.round(100 * (FIELDS.length - missing.length) / FIELDS.length) };
}

function studentKey(mode, { studentId, school }) {
    if (mode === 'off' || !filled('studentId', studentId)) return null;
    const id = normalizeStudentNumber(String(studentId));
    const name = mode === 'school' ? normalizeSchool(school) : '';
    if (!id || (mode === 'school' && !name)) return null;
    return JSON.stringify([name, id]);
}

function changes(before, after) {
    return FIELDS.filter((key) => before[key] !== after[key])
        .map((field) => ({ field, before: before[field], after: after[field] }));
}

function createProfiles(ctx, configuredMode) {
    const mode = ['school', 'global'].includes(configuredMode) ? configuredMode : 'off';
    const locks = ctx.db.collection('registration.profile.lock');
    const audit = ctx.db.collection('registration.profile.audit');
    const requests = ctx.db.collection('registration.profile.request');
    const previews = ctx.db.collection('registration.profile.preview');
    const leases = ctx.db.collection('registration.profile.lease');
    for (const [collection, index] of [
        [requests, { name: 'profile_review_queue', key: { domainId: 1, status: 1, at: -1 } }],
        [requests, { name: 'profile_my_requests', key: { uid: 1, domainId: 1, at: -1 } }],
        [leases, { name: 'profile_lease_expiry', key: { expireAt: 1 }, expireAfterSeconds: 0 }],
        [previews, { name: 'profile_preview_expiry', key: { expireAt: 1 }, expireAfterSeconds: 0 }],
        [audit, { name: 'profile_history', key: { uid: 1, at: -1 } }],
    ]) ctx.db.ensureIndexes(collection, index).catch((e) => console.warn('[hydro-registration-profile] index', e.name));

    function record(handler, uid, action, diff = []) {
        return audit.insertOne({
            uid, domainId: handler.args.domainId, actor: handler.user._id, action, diff, at: new Date(),
        });
    }

    // Per-UID and per-number reservations work across workers without requiring
    // a replica set or a unique index that would reject existing duplicates.
    async function exclusive(keys, run) {
        const ids = [...new Set(keys.filter(Boolean))].sort();
        if (!ids.length) return run();
        const owner = randomUUID();
        const now = new Date();
        const owned = { _id: { $in: ids }, owner };
        let timer;
        try {
            try {
                // A restarted worker can reclaim a crashed operation's leases as soon
                // as they expire, independently of MongoDB's asynchronous TTL sweep.
                await leases.deleteMany({ _id: { $in: ids }, expireAt: { $lte: now } });
                const expireAt = new Date(Date.now() + 300000);
                await leases.insertMany(ids.map((_id) => ({ _id, owner, expireAt })));
            } catch (error) {
                if (error.code !== 11000) throw error;
                throw new RegistrationProfileError('These records are being updated. Please retry.');
            }
            timer = setInterval(() => {
                leases.updateMany(owned, { $set: { expireAt: new Date(Date.now() + 300000) } })
                    .catch((e) => console.warn('[hydro-registration-profile] lease', e.name));
            }, 60000);
            timer.unref();
            return await run();
        } finally {
            clearInterval(timer);
            // A failed release must not turn a completed write into a failed response
            // or mask the operation's original error. The leases still expire.
            await leases.deleteMany(owned).catch((e) => console.warn('[hydro-registration-profile] lease release', e.name));
        }
    }

    // Compare normalized keys, including pre-plugin numbers stored as numbers
    // or fullwidth strings. One projected cursor handles an entire batch.
    async function conflicts(records) {
        const wanted = new Map();
        const errors = new Set();
        for (const r of records) {
            const key = studentKey(mode, r);
            if (!key) continue;
            if (wanted.has(key)) {
                errors.add(wanted.get(key));
                errors.add(r);
            }
            wanted.set(key, r);
        }
        if (wanted.size) {
            const cursor = UserModel.coll.find({ _id: { $gt: 1 }, studentId: { $exists: true } },
                { projection: { school: 1, studentId: 1 } });
            for await (const doc of cursor) {
                const candidate = wanted.get(studentKey(mode, doc));
                if (candidate && candidate.uid !== doc._id) errors.add(candidate);
            }
        }
        return [...errors];
    }

    async function withNumbers(records, run, reject) {
        const keys = records.map((r) => studentKey(mode, r)).filter(Boolean)
            .map((k) => 'student/' + createHash('sha256').update(k).digest('hex'));
        return exclusive(keys, async () => {
            const errors = await conflicts(records);
            if (errors.length) {
                if (reject) return reject(errors);
                throw new RegistrationProfileError(DUPLICATE);
            }
            return run();
        });
    }

    async function load(domainId, uids, docs) {
        const [accounts, domainUsers, verified] = await Promise.all([
            docs || UserModel.coll.find({ _id: { $in: uids } }, { projection: PROJECTION }).toArray(),
            DomainModel.collUser.find({ domainId, uid: { $in: uids } }, { projection: { displayName: 1, uid: 1 } }).toArray(),
            locks.find({ _id: { $in: uids } }).toArray(),
        ]);
        const names = new Map(domainUsers.map((u) => [u.uid, u.displayName]));
        const locked = new Set(verified.map((u) => u._id));
        return new Map(accounts.map((u) => [u._id, {
            uid: u._id, uname: u.uname, locked: locked.has(u._id),
            ...describeProfile({ ...u, displayName: names.get(u._id) }),
        }]));
    }

    // Native settings still handle all non-profile fields. Check against
    // fresh values under the same lock as reviews and administrator edits.
    async function saveSettings(handler, submit) {
        const { args, user } = handler;
        const uid = user._id;
        return exclusive([uid], async () => {
            const existing = (await load(args.domainId, [uid])).get(uid);
            if (!existing) throw new RegistrationProfileError(STALE);
            const before = profileValues(existing);
            const fields = settingsFields(args.category);
            const after = { ...before };
            for (const key of fields) {
                if (!Object.hasOwn(args, key)) continue;
                after[key] = filled(key, args[key]) ? args[key] : null;
                if (before[key] === after[key]) delete args[key];
            }
            const diff = changes(before, after);
            if (!diff.length) return submit();
            if (existing.locked && diff.some((c) => !canFill(existing, c.field))) throw new RegistrationProfileError(LOCKED);
            if (diff.some((c) => before[c.field] !== profileValues(user)[c.field])) throw new RegistrationProfileError(STALE);
            const needsNumber = studentKey(mode, before) !== studentKey(mode, after);
            return withNumbers(needsNumber ? [{ ...after, uid }] : [], async () => {
                const result = await submit();
                await record(handler, uid, 'Profile edited', diff);
                return result;
            });
        });
    }

    // Caller holds the UID and any required number lease. Log only fields
    // actually written, including partial success across the two collections.
    // Approval writes have a recovery record and are audited once when complete.
    async function writeChanges(handler, uid, diff, action) {
        const account = diff.filter((c) => c.field !== 'displayName');
        const name = diff.find((c) => c.field === 'displayName');
        const applied = [];
        try {
            if (account.length) {
                const updated = await UserModel.setById(uid, Object.fromEntries(account.map((c) => [c.field, c.after])));
                if (updated === null) throw new RegistrationProfileError(STALE);
                applied.push(...account);
            }
            if (name) {
                await DomainModel.setUserInDomain(handler.args.domainId, uid, { displayName: name.after });
                applied.push(name);
            }
        } finally {
            if (action && applied.length) await record(handler, uid, action, applied);
        }
    }

    async function setLock(handler, uid, locked, before) {
        return exclusive([uid], async () => {
            const user = (await load(handler.args.domainId, [uid])).get(uid);
            if (!user || user.locked === locked || (before && (before.uid !== uid || before.uname !== user.uname
                || before.locked !== user.locked || changes(before, profileValues(user)).length))) {
                throw new RegistrationProfileError(STALE);
            }
            if (locked) await locks.insertOne({ _id: uid, actor: handler.user._id, at: new Date() });
            else await locks.deleteOne({ _id: uid });
            await record(handler, uid, locked ? 'Profile locked' : 'Profile unlocked');
        });
    }

    return { mode, audit, requests, previews, load, exclusive, conflicts, withNumbers, record, writeChanges, saveSettings, setLock };
}

module.exports = {
    createProfiles, canFill, profileValues, describeProfile, changes, studentKey, FIELDS, PROJECTION, DUPLICATE, STALE, LOCKED,
};
