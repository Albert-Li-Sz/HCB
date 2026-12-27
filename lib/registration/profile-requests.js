const { randomUUID } = require('node:crypto');
const { RegistrationProfileError, normalizeFields } = require('./profile');
const { FIELDS, profileValues, changes, canFill, studentKey, STALE, LOCKED } = require('./profile-store');
const { option, term, pagination, PAGE_SIZE } = require('./manage-common');

function note(value, required = false) {
    if (typeof value !== 'string' && value != null) throw new RegistrationProfileError('Invalid review note.');
    const text = (value || '').trim();
    if (text.length > 300 || (required && !text)) throw new RegistrationProfileError('Invalid review note.');
    return text;
}

function numbers(store, uid, before, after) {
    return studentKey(store.mode, before) === studentKey(store.mode, after) ? [] : [{ ...after, uid }];
}

// Only accept identity fields understood by normalizeFields. The caller
// cannot specify an account, old values, reviewer, domain, or lock state.
async function submitProfile(store, handler, request) {
    const { domainId } = handler.args;
    const uid = handler.user._id;
    const body = handler.request.body;
    const input = normalizeFields(body);
    return store.exclusive([uid], async () => {
        const user = (await store.load(domainId, [uid])).get(uid);
        if (!user) throw new RegistrationProfileError(STALE);
        const before = profileValues(user);
        const after = { ...before, ...input };
        const diff = changes(before, after);
        if (!diff.length) throw new RegistrationProfileError('Provide at least one change.');
        if (!request) {
            if (diff.some((c) => !canFill(user, c.field))) throw new RegistrationProfileError(user.locked ? LOCKED : STALE);
            await store.withNumbers(numbers(store, uid, before, after),
                () => store.writeChanges(handler, uid, diff, 'Completed profile'));
            return;
        }
        if (!user.locked) throw new RegistrationProfileError(STALE);
        const reason = note(body.reason, true);
        if (await store.requests.findOne({ uid, domainId, status: 'pending' })) {
            throw new RegistrationProfileError('You already have a pending request.');
        }
        await store.withNumbers(numbers(store, uid, before, after), () => store.requests.insertOne({
            _id: randomUUID(), domainId, uid, uname: user.uname, at: new Date(), status: 'pending', diff, reason,
        }));
    });
}

function approvalProblem(item, user) {
    if (!user || user.uname !== item.uname) return 'The applicant account has changed. Please reject this request.';
    if (!user.locked) return 'This profile is unlocked. The applicant can edit it directly.';
    if (item.diff.some((c) => user[c.field] !== c.before && !(item.approval && user[c.field] === c.after))) {
        return 'Values changed after submission. Reject this request and ask for a new one.';
    }
    return '';
}

async function finishApproval(store, filter, approval) {
    const result = await store.requests.updateOne(filter, { $set: {
        status: 'approved', decidedBy: approval.actor, decidedAt: new Date(), reply: approval.reply,
    } });
    if (!result.matchedCount) throw new RegistrationProfileError(STALE);
}

async function approve(store, handler, item, filter, actor, reply) {
    const { uid, domainId } = item;
    const user = (await store.load(domainId, [uid])).get(uid);
    const problem = approvalProblem(item, user);
    if (problem) throw new RegistrationProfileError(problem);
    const before = profileValues(user);
    const proposed = normalizeFields(Object.fromEntries(item.diff.map((c) => [c.field, c.after])));
    if (!item.diff.length || Object.keys(proposed).length !== item.diff.length
        || item.diff.some((c) => proposed[c.field] !== c.after || c.before === c.after)) {
        throw new RegistrationProfileError(STALE);
    }
    const after = { ...before, ...proposed };
    return store.withNumbers(numbers(store, uid, before, after), async () => {
        // Profile fields, history and requests use separate collections. Persist
        // the approval before writing fields so it can resume after an interruption.
        const approval = item.approval || { actor, reply, at: new Date() };
        if (!item.approval) {
            const started = await store.requests.updateOne(filter, { $set: { approval } });
            if (!started.matchedCount) throw new RegistrationProfileError(STALE);
        }
        await store.writeChanges(handler, uid, changes(before, after));
        try {
            await store.audit.insertOne({
                _id: 'approval/' + item._id, uid, domainId, actor: approval.actor,
                action: 'Approved profile change', diff: item.diff, at: new Date(),
            });
        } catch (error) {
            if (error.code !== 11000) throw error;
        }
        await finishApproval(store, filter, approval);
    });
}

async function decideRequest(store, handler, withdraw = false) {
    const { domainId } = handler.args;
    const { requestId, decision, reply } = handler.request.body;
    if (typeof requestId !== 'string' || (!withdraw && !['approved', 'rejected'].includes(decision))) {
        throw new RegistrationProfileError(STALE);
    }
    const actor = handler.user._id;
    const filter = { _id: requestId, domainId, status: 'pending' };
    if (withdraw) filter.uid = actor;
    const pending = await store.requests.findOne(filter);
    if (!pending) throw new RegistrationProfileError('This request is no longer pending.');
    if (!withdraw && pending.uid === actor) throw new RegistrationProfileError('Another administrator must review your request.');
    const status = withdraw ? 'withdrawn' : decision;
    const message = withdraw ? '' : note(reply, status === 'rejected');
    const uid = pending.uid;
    return store.exclusive([uid], async () => {
        const item = await store.requests.findOne(filter);
        if (!item) throw new RegistrationProfileError('This request is no longer pending.');
        if (withdraw && item.approval) {
            throw new RegistrationProfileError('Approval has already started. Contact an administrator to complete the review.');
        }
        if (item.approval && await store.audit.findOne({ _id: 'approval/' + item._id })) {
            if (status !== 'approved') {
                throw new RegistrationProfileError('The changes have been applied. Finish the approval to update the request.');
            }
            return finishApproval(store, filter, item.approval);
        }
        if (status === 'approved') return approve(store, handler, item, filter, actor, message);
        const result = await store.requests.updateOne(filter, { $set: {
            status, decidedBy: actor, decidedAt: new Date(), reply: message,
        } });
        if (!result.matchedCount) throw new RegistrationProfileError(STALE);
    });
}

function reviewFilters(query) {
    return { applicant: term(query.applicant), field: option(query.field, FIELDS) };
}

async function requestList(store, handler, mine = false) {
    const query = handler.request.query;
    const status = option(query.requests, ['pending', 'approved', 'rejected', 'withdrawn'], 'pending');
    const filter = { domainId: handler.args.domainId };
    const filters = mine ? { requests: 'mine' } : { requests: status, ...reviewFilters(query) };
    if (mine) filter.uid = handler.user._id;
    else {
        filter.status = status;
        const { applicant, field } = filters;
        if (field) filter['diff.field'] = field;
        if (applicant) {
            const exact = /^uid:(\d+)$/i.exec(applicant);
            if (exact && Number.isSafeInteger(+exact[1])) filter.uid = +exact[1];
            else if (/^\d+$/.test(applicant) && Number.isSafeInteger(+applicant)) {
                filter.$or = [{ uid: +applicant }, { uname: applicant }];
            } else filter.uname = new RegExp(applicant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        }
    }
    const total = await store.requests.countDocuments(filter);
    const page = pagination(handler, mine ? 'registration_profile_mine' : 'manage_registration_profiles',
        filters, total);
    const requests = await store.requests.find(filter).sort({ at: -1, _id: -1 })
        .skip((page.page - 1) * PAGE_SIZE).limit(PAGE_SIZE).toArray();
    if (!mine && status === 'pending' && requests.length) {
        // The page is advisory. On approval we re-read the same fields under the UID lock.
        const reviewIds = requests.filter((item) => item.approval).map((item) => 'approval/' + item._id);
        const [current, completed] = await Promise.all([
            store.load(filter.domainId, requests.map((item) => item.uid)),
            reviewIds.length ? store.audit.find({ _id: { $in: reviewIds } }, { projection: { _id: 1 } }).toArray() : [],
        ]);
        const applied = new Set(completed.map((item) => item._id));
        for (const item of requests) {
            item.own = item.uid === handler.user._id;
            item.approvalApplied = applied.has('approval/' + item._id);
            item.problem = item.approvalApplied ? '' : approvalProblem(item, current.get(item.uid));
        }
    }
    // Keep the draft decision and reviewer note private until they are final.
    for (const item of requests) {
        if (item.approval && item.status === 'pending') item.approval = true;
        else delete item.approval;
    }
    return { requests, status, total, ...page, ...(!mine && { reviewFilters: filters }) };
}

module.exports = { submitProfile, decideRequest, requestList, reviewFilters };
