const { randomUUID } = require('node:crypto');
const { Handler, PRIV, UserModel } = require('hydrooj');
const { normalizeFields, RegistrationProfileError, lineMessage } = require('./profile');
const { applyPersonalPage } = require('./profile-mine');
const { exportProfiles } = require('./profile-export');
const { requestList, decideRequest, reviewFilters } = require('./profile-requests');
const { normalizeYear, yearOptions } = require('./enrollment');
const { normalizeMajor, majorOptions, majorAliases } = require('./majors');
const { FIELDS, PROJECTION, profileValues, studentKey, changes, DUPLICATE, STALE, LOCKED } = require('./profile-store');
const { privateFormHeaders, option, term, matches, pagination, pageNumber, readUid, batches, PAGE_SIZE } = require('./manage-common');

const ROUTE = 'manage_registration_profiles';
const TEMPLATE = 'hcb_registration/manage_registration_profiles.html';
const MAX_ROWS = 200;
const REVIEW_EXPIRED = 'The preview expired or was already used. Preview the data again.';

function parseRows(text, translate) {
    const records = [];
    const errors = [];
    const seen = new Set();
    if (typeof text !== 'string' || !text.trim() || text.length > 200000) {
        throw new RegistrationProfileError('Enter up to 200 rows of profile data.');
    }
    let firstDataLine = true;
    for (const [index, line] of text.split(/\r\n?|\n/).entries()) {
        if (!line.trim()) continue;
        const columns = line.split(line.includes('\t') ? '\t' : ',').map((v) => v.trim());
        const header = firstDataLine && columns[0].toLowerCase() === 'uid';
        firstDataLine = false;
        if (header) continue;
        const [id, displayName, gender, school, studentId, major, enrollmentYear] = columns;
        try {
            if (columns.length < 2 || columns.length > FIELDS.length + 1) throw new RegistrationProfileError('Check the column count.');
            const uid = readUid(id);
            if (seen.has(uid)) throw new RegistrationProfileError('Duplicate UID in this batch.');
            seen.add(uid);
            const values = normalizeFields({ displayName, gender, school, studentId, major, enrollmentYear });
            if (!Object.keys(values).length) throw new RegistrationProfileError('Provide at least one value.');
            records.push({ line: index + 1, uid, values });
        } catch (error) {
            errors.push(lineMessage(index + 1, error instanceof RegistrationProfileError ? error.msg() : 'Invalid UID.', translate));
        }
        if (records.length + errors.length > MAX_ROWS) throw new RegistrationProfileError('Enter up to 200 rows of profile data.');
    }
    if (!seen.size && !errors.length) errors.push(translate('Provide at least one value.'));
    return { records, errors };
}

function numberChanges(mode, rows) {
    return rows.filter((r) => studentKey(mode, r.before) !== studentKey(mode, r.after))
        .map((r) => ({ ...r.after, uid: r.uid, line: r.line }));
}

async function preview(store, handler) {
    const { domainId } = handler.args;
    const { input, mode } = handler.request.body;
    const translate = (s) => handler.translate(s);
    const { records, errors } = parseRows(input, translate);
    const users = await store.load(domainId, records.map((r) => r.uid));
    const rows = [];
    for (const { uid, line, values } of records) {
        const user = users.get(uid);
        if (!user || user.locked) {
            errors.push(lineMessage(line, !user ? 'User not found.' : LOCKED, translate));
            continue;
        }
        const before = profileValues(user);
        const after = { ...before };
        for (const [key, value] of Object.entries(values)) {
            if (mode === 'replace' || before[key] === null) after[key] = value;
        }
        const diff = changes(before, after);
        if (diff.length) rows.push({ line, uid, uname: user.uname, before, after, diff });
    }
    for (const r of await store.conflicts(numberChanges(store.mode, rows))) {
        errors.push(lineMessage(r.line, DUPLICATE, translate));
    }
    const result = { input, mode, errors, rows, skipped: records.length - rows.length, preview: true };
    if (!errors.length && rows.length) {
        result.token = randomUUID();
        await store.previews.insertOne({
            _id: result.token, uid: handler.user._id, domainId, rows, expireAt: new Date(Date.now() + 600000),
        });
    }
    return result;
}

async function confirm(store, handler) {
    const { domainId } = handler.args;
    const { token } = handler.request.body;
    if (typeof token !== 'string') throw new RegistrationProfileError(REVIEW_EXPIRED);
    const available = () => ({
        _id: token, domainId, uid: handler.user._id, expireAt: { $gt: new Date() },
    });
    const plan = await store.previews.findOne(available());
    if (!plan) throw new RegistrationProfileError(REVIEW_EXPIRED);
    const uids = plan.rows.map((r) => r.uid);
    return store.exclusive(uids, async () => {
        const users = await store.load(domainId, uids);
        for (const row of plan.rows) {
            const user = users.get(row.uid);
            if (!user || user.locked || user.uname !== row.uname || changes(row.before, profileValues(user)).length) {
                throw new RegistrationProfileError(STALE);
            }
        }
        return store.withNumbers(numberChanges(store.mode, plan.rows), async () => {
            // Keep the preview usable after temporary lease contention and consume it
            // once, while holding all required leases, just before the first write.
            const claimed = await store.previews.findOneAndDelete(available(), { includeResultMetadata: false });
            if (!claimed) throw new RegistrationProfileError(REVIEW_EXPIRED);
            const saved = [], failed = [];
            for (const row of plan.rows) {
                const { uid, diff } = row;
                try {
                    await store.writeChanges(handler, uid, diff, 'Admin edit');
                    saved.push(uid);
                } catch (error) {
                    failed.push(uid);
                    console.warn('[hydro-registration-profile] profile update', error.name);
                }
            }
            return { saved, failed };
        });
    });
}

function profileFilters(query) {
    return {
        q: term(query.q), school: term(query.school), major: normalizeMajor(query.major) || term(query.major),
        enrollmentYear: normalizeYear(query.enrollmentYear) || term(query.enrollmentYear),
        gender: option(query.gender, ['0', '1']), verified: option(query.verified, ['yes', 'no']),
        pending: option(query.pending, ['yes', 'no']),
        filter: option(query.filter, [...FIELDS, 'incomplete', 'duplicates', 'locked', 'complete']),
    };
}

// One ordered scan for the HTML page and both export formats. Only list
// requests need the school directory, overall counts and pending badges.
async function* matchingProfiles(store, domainId, filters, stats) {
    const pending = new Set();
    if (stats || filters.pending) {
        const requests = store.requests.find({ domainId, status: 'pending' }, { projection: { _id: 0, uid: 1 } });
        let count = 0;
        for await (const { uid } of requests) {
            pending.add(uid);
            count++;
        }
        if (stats) stats.pendingCount = count;
    }
    const duplicateKeys = new Map();
    const scope = store.mode === 'global' ? 'global' : 'school';
    const projection = { school: 1, studentId: 1 };
    for await (const user of UserModel.coll.find({ _id: { $gt: 1 }, studentId: { $exists: true } }, { projection })) {
        const key = studentKey(scope, user);
        if (key) duplicateKeys.set(key, (duplicateKeys.get(key) || 0) + 1);
    }
    if (stats) stats.scope = scope;
    const cursor = UserModel.coll.find({ _id: { $gt: 1 } }, { projection: PROJECTION }).sort({ _id: 1 });
    for await (const docs of batches(cursor, 200)) {
        const users = await store.load(domainId, docs.map((u) => u._id), docs);
        for (const user of users.values()) {
            const duplicate = duplicateKeys.get(studentKey(scope, user)) > 1;
            const hasPending = pending.has(user.uid);
            if (stats) {
                const { summary, schools } = stats;
                summary.all++;
                if (!user.missing.length) summary.complete++;
                if (user.locked) summary.locked++;
                if (duplicate) summary.duplicates++;
                if (user.school) schools.add(user.school);
            }
            if (!matches(user, filters.q)
                || (filters.school && term(user.school) !== filters.school)
                || (filters.major && user.major !== filters.major)
                || (filters.enrollmentYear && user.enrollmentYear !== filters.enrollmentYear)
                || (filters.gender && user.gender !== Number(filters.gender))
                || (filters.pending && hasPending !== (filters.pending === 'yes'))
                || (filters.verified && user.locked !== (filters.verified === 'yes'))) continue;
            const f = filters.filter;
            if (f === 'incomplete' && !user.missing.length || f === 'complete' && user.missing.length
                || f === 'locked' && !user.locked || f === 'duplicates' && !duplicate
                || FIELDS.includes(f) && !user.missing.includes(f)) continue;
            yield { ...user, duplicate, hasPending };
        }
    }
}

async function listProfiles(store, handler) {
    const filters = profileFilters(handler.request.query);
    const stats = { summary: { all: 0, complete: 0, locked: 0, duplicates: 0 }, schools: new Set() };
    const requested = pageNumber(handler.request.query.page);
    let total = 0;
    const rows = [];
    // Keep the latest page up to the requested one. If a filter or review
    // removed the last page, this also gives the correct clamped results.
    for await (const row of matchingProfiles(store, handler.args.domainId, filters, stats)) {
        if (total < requested * PAGE_SIZE) {
            if (total % PAGE_SIZE === 0) rows.length = 0;
            rows.push(row);
        }
        total++;
    }
    const page = pagination(handler, ROUTE, filters, total);
    const download = (format) => handler.url(ROUTE, { query: { ...filters, format } });
    const years = yearOptions();
    return { rows, filters, ...page, ...stats, schools: [...stats.schools].sort(),
        xlsxUrl: download('xlsx'), csvUrl: download('csv'), majorOptions, majorAliases, yearOptions: years,
        legacyMajor: filters.major && !majorOptions.some(([name]) => name === filters.major),
        legacyYear: filters.enrollmentYear && !years.some(([year]) => year === filters.enrollmentYear) };
}

function applyProfilePages(ctx, store, completion) {
    class ManageRegistrationProfilesHandler extends Handler {
        async prepare() {
            this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
            privateFormHeaders(this.response);
            this.response.template = TEMPLATE;
        }

        async get() {
            const query = this.request.query;
            if (query.requests) {
                this.response.body = { queue: true, ...await requestList(store, this) };
            } else if (['xlsx', 'csv'].includes(query.format)) {
                this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
                await this.limitRate('profile_export', 60, 12);
                const rows = matchingProfiles(store, this.args.domainId, profileFilters(query));
                await exportProfiles(this, rows, query.format);
            } else if (query.history) {
                const uid = readUid(query.history);
                const filter = { uid, domainId: this.args.domainId };
                const count = await store.audit.countDocuments(filter);
                const page = pagination(this, ROUTE, { history: uid }, count);
                const history = await store.audit.find(filter).sort({ at: -1, _id: -1 })
                    .skip((page.page - 1) * PAGE_SIZE).limit(PAGE_SIZE).toArray();
                this.response.body = { history, uid, ...page };
            } else if (query.edit === '1') {
                this.response.body = { editor: true, input: '' };
            } else {
                this.response.body = { ...await listProfiles(store, this), uniqueness: store.mode };
            }
        }

        async postPreview() {
            this.response.body = await preview(store, this);
        }

        async postConfirm() {
            this.response.body = { result: await confirm(store, this) };
        }

        async postReview() {
            this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
            const query = this.request.query;
            try {
                await decideRequest(store, this);
            } catch (error) {
                if (!(error instanceof RegistrationProfileError) || this.request.json || this.request.method !== 'post') throw error;
                const { requestId, reply } = this.request.body;
                this.response.status = 400;
                this.response.body = {
                    queue: true, ...await requestList(store, this), reviewError: error.msg(),
                    reviewId: requestId, reply: typeof reply === 'string' ? reply.slice(0, 300) : '',
                };
                return;
            }
            this.response.redirect = this.url(ROUTE, { query: {
                requests: 'pending', ...reviewFilters(query), page: pageNumber(query.page),
            } });
        }

        async postLock() {
            const { uid, locked } = this.request.body;
            if (!['1', '0'].includes(locked)) throw new RegistrationProfileError(STALE);
            await store.setLock(this, readUid(uid), locked === '1');
            this.response.redirect = this.url(ROUTE, { query: {
                ...profileFilters(this.request.query), page: pageNumber(this.request.query.page),
            } });
        }
    }
    ctx.Route(ROUTE, '/manage/registration-profiles', ManageRegistrationProfilesHandler, PRIV.PRIV_EDIT_SYSTEM);
    ctx.injectUI('ControlPanel', ROUTE, {}, PRIV.PRIV_EDIT_SYSTEM);
    applyPersonalPage(ctx, store, completion);
}

module.exports = { applyProfilePages, parseRows, preview, confirm, listProfiles };
