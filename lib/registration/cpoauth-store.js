const { UserModel } = require('hydrooj');

const PLATFORM = 'cpoauth';
const DATA_FIELD = 'cpoauthData';
const PENDING_PLATFORM = 'hydro-registration-profile/cpoauth-pending';

function linkSlot(uid) {
    return { _id: `hydro-registration-profile/cpoauth/${uid}`, platform: PENDING_PLATFORM };
}

function ensureIndexes(ctx) {
    return ctx.db.ensureIndexes(ctx.oauth.coll, {
        name: 'cpoauth_link_expiry',
        key: { cpoauthLinkExpiresAt: 1 },
        expireAfterSeconds: 0,
    }, {
        name: 'cpoauth_manage_users',
        key: { platform: 1, uid: 1, _id: 1 },
    });
}

function bindingsForUser(ctx, uid) {
    return ctx.oauth.coll.find({ platform: PLATFORM, uid }).toArray();
}

async function reserveLink(ctx, { uid, _id: state, expireAt }) {
    if ((await bindingsForUser(ctx, uid)).length) return false;
    try {
        // Hydro's unique (platform, id) index protects the provider account. This
        // per-user _id protects the other direction, even across Hydro workers.
        await ctx.oauth.coll.updateOne(linkSlot(uid), {
            $set: { id: String(uid), cpoauthLinkState: state, cpoauthLinkExpiresAt: expireAt },
        }, { upsert: true });
        return true;
    } catch (error) {
        if (error.code === 11000) return false;
        throw error;
    }
}

async function finishLink(ctx, { uid, _id: state }, sub) {
    try {
        const { matchedCount } = await ctx.oauth.coll.updateOne({
            ...linkSlot(uid),
            cpoauthLinkState: state,
            cpoauthLinkExpiresAt: { $gt: new Date() },
        }, {
            $set: { platform: PLATFORM, id: sub, uid, cpoauthLinkVersion: state },
            $unset: { cpoauthLinkState: '', cpoauthLinkExpiresAt: '' },
        });
        return matchedCount ? 'linked' : 'expired';
    } catch (error) {
        if (error.code === 11000) return 'already-owned';
        throw error;
    }
}

function cancelLink(ctx, { uid, _id: state }) {
    return ctx.oauth.coll.deleteOne({ ...linkSlot(uid), cpoauthLinkState: state });
}

async function unlinkAll(ctx, uid) {
    await UserModel.setById(uid, undefined, { [DATA_FIELD]: '' });
    // Removing the pending slot also stops a callback that was already exchanging
    // its code. Removing the active binding drops any data stored with it.
    await ctx.oauth.coll.deleteMany({ $or: [{ platform: PLATFORM, uid }, linkSlot(uid)] });
}

function bindingFilter(binding) {
    return {
        _id: binding._id,
        platform: PLATFORM,
        id: binding.id,
        uid: binding.uid,
        cpoauthLinkVersion: binding.cpoauthLinkVersion ?? null,
    };
}

function storedSnapshot(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function snapshotForBinding(binding, stored, legacy) {
    // Before 1.6.1 snapshots were stored on user documents. Keep reading matching
    // data for those bindings, including when only one claim has been refreshed.
    const old = !binding.cpoauthLinkVersion && legacy?.sub === binding.id ? storedSnapshot(legacy) : null;
    const current = storedSnapshot(stored);
    return old || current ? { ...old, ...current } : null;
}

async function nextSync(ctx, binding) {
    const result = await ctx.oauth.coll.findOneAndUpdate(bindingFilter(binding), {
        $inc: { cpoauthSyncSeq: 1 },
    }, { returnDocument: 'after', includeResultMetadata: false, projection: { cpoauthSyncSeq: 1 } });
    return result?.cpoauthSyncSeq;
}

async function saveSnapshot(ctx, binding, data, sequence) {
    // State issued before the upgrade cannot be ordered relative to new requests.
    if (!Number.isSafeInteger(sequence) || sequence < 1) return false;
    const now = new Date();
    const filter = bindingFilter(binding);
    // Compare and swap the two successful revisions and the most recent
    // attempt together. A newer partial sync may still need the other claim.
    for (;;) {
        const current = await ctx.oauth.coll.findOne(filter, { projection: {
            cpLinkedSeq: 1, cpRatingSeq: 1, cpAttemptSeq: 1, [DATA_FIELD]: 1,
        } });
        if (!current) return false;
        const fields = {};
        const snapshot = {};
        if (data?.linked && sequence > (current.cpLinkedSeq || 0)) {
            fields.cpLinkedSeq = sequence;
            snapshot.linked = data.linked;
            snapshot.linkedSyncedAt = now;
        }
        if (data?.stats && sequence > (current.cpRatingSeq || 0)) {
            fields.cpRatingSeq = sequence;
            snapshot.stats = data.stats;
            snapshot.syncedAt = now;
        }
        if (sequence > (current.cpAttemptSeq || 0)) {
            fields.cpAttemptSeq = sequence;
            fields.cpoauthLastSync = { at: now, linked: !!data?.linked, rating: !!data?.stats, failed: !data };
            if (data) snapshot.ratingUnavailable = data.stats ? null : data.ratingUnavailable || { message: '' };
        }
        if (!Object.keys(fields).length) return 'obsolete';
        // Replace the snapshot under the same revision checks so a null or
        // malformed historical value cannot block nested field updates.
        if (Object.keys(snapshot).length) fields[DATA_FIELD] = { ...storedSnapshot(current[DATA_FIELD]), ...snapshot };
        const result = await ctx.oauth.coll.updateOne({
            ...filter,
            cpLinkedSeq: current.cpLinkedSeq ?? null,
            cpRatingSeq: current.cpRatingSeq ?? null,
            cpAttemptSeq: current.cpAttemptSeq ?? null,
        }, { $set: fields });
        if (result.matchedCount) return true;
    }
}

module.exports = {
    PLATFORM, DATA_FIELD, ensureIndexes, bindingsForUser, reserveLink, finishLink,
    cancelLink, unlinkAll, bindingFilter, snapshotForBinding, nextSync, saveSnapshot,
};
