const { createHash } = require('node:crypto');
const { Readable } = require('node:stream');
const { DomainModel, Handler, PRIV, UserModel } = require('hydrooj');
const { csvRow, linkedSummary, presentLinked, presentStats, toCsv } = require('./cpdata');
const { PLATFORM, DATA_FIELD, bindingsForUser, bindingFilter, snapshotForBinding } = require('./cpoauth-store');
const { RegistrationProfileError } = require('./profile');
const { privateFormHeaders, option, term, matches, pagination, pageNumber, readUid, batches, PAGE_SIZE } = require('./manage-common');

const ROUTE = 'manage_cpoauth';
const STATUS = {
    never: 'Not synced', success: 'Sync successful', partial: 'Partial sync', failed: 'Sync failed',
    clist: 'Link Clist.by', invalid: 'Invalid Rating format', unavailable: 'Rating is unavailable.',
    orphan: 'Missing local account', duplicate: 'Multiple bindings',
};
const PROJECTION = { uid: 1, id: 1, cpoauthLinkVersion: 1 };

function syncTime(value) {
    if (!(value instanceof Date) && typeof value !== 'string' && typeof value !== 'number') return null;
    const time = new Date(value);
    return Number.isFinite(time.getTime()) ? time : null;
}

function isoTime(value) {
    return value?.toISOString() || '';
}

function presentContestData(data) {
    if (!data) return null;
    let linked = null;
    if (Array.isArray(data.linked)) {
        const accounts = presentLinked(data.linked);
        if (accounts.length || !data.linked.length) linked = accounts;
    }
    const stats = presentStats(data.stats);
    return {
        ...data, linked, stats,
        linkedSyncedAt: syncTime(data.linkedSyncedAt),
        syncedAt: syncTime(data.syncedAt),
    };
}

function syncStatus(data, attempt) {
    if (attempt?.failed) return 'failed';
    const warning = data?.ratingUnavailable;
    if (warning?.message === 'Link a Clist.by account to enable CP stats') return 'clist';
    if (warning?.message === 'Invalid Rating data received.') return 'invalid';
    if (warning?.message) return 'unavailable';
    if (warning || (attempt && (!attempt.linked || !attempt.rating))) return 'partial';
    return data?.stats || Array.isArray(data?.linked) ? 'success' : 'never';
}

function filtersFrom(query) {
    return {
        q: term(query.q), status: option(query.status, Object.keys(STATUS)),
        platform: term(query.platform).toLowerCase(), sort: option(query.sort, ['rating', 'contests', 'time'], 'uid'),
        order: option(query.order, ['asc', 'desc'], 'asc'),
    };
}

function accepts(row, filters) {
    if (!matches(row, filters.q)) return false;
    if (filters.status !== row.status && (filters.status || row.issue)) return false;
    return !filters.platform || row.data?.linked?.some((a) => a.platform === filters.platform);
}

function orderValue(row, sort) {
    if (sort === 'rating') return row.data?.stats?.highestRating;
    if (sort === 'contests') return row.data?.stats?.totalContests;
    if (sort === 'time') return row.syncedAt?.getTime();
    return row.uid;
}

function byOrder(order) {
    return (a, b) => {
        const left = a.value, right = b.value;
        if ((left == null) !== (right == null)) return left == null ? 1 : -1;
        return (order === 'asc' ? left - right : right - left) || a.binding.uid - b.binding.uid;
    };
}

// A review applies to this exact binding, never a replacement at the same UID.
function bindingKey(binding) {
    return createHash('sha256').update(JSON.stringify(bindingFilter(binding))).digest('hex');
}

function applyCpManage(ctx, profiles) {
    class CpManageHandler extends Handler {
        async prepare() {
            this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
            privateFormHeaders(this.response);
        }

        async rows(bindings) {
            const uids = bindings.map((binding) => binding.uid);
            const [names, docs, current] = await Promise.all([
                DomainModel.collUser.find({ domainId: this.args.domainId, uid: { $in: uids } }, {
                    projection: { uid: 1, displayName: 1 },
                }).toArray(),
                UserModel.coll.find({ _id: { $in: uids } }, {
                    projection: { uname: 1, school: 1, studentId: 1, major: 1, enrollmentYear: 1, [DATA_FIELD]: 1 },
                }).toArray(),
                this.ctx.oauth.coll.find({ platform: PLATFORM, uid: { $in: uids } }, {
                    projection: { ...PROJECTION, [DATA_FIELD]: 1, cpoauthLastSync: 1 },
                }).toArray(),
            ]);
            const byUser = new Map(names.map((doc) => [doc.uid, doc.displayName]));
            const byId = new Map(docs.map((doc) => [doc._id, doc]));
            const active = new Map(current.map((binding) => [String(binding._id), binding]));
            const counts = new Map();
            for (const { uid } of current) counts.set(uid, (counts.get(uid) || 0) + 1);
            return bindings.flatMap((binding) => {
                const { uid, id: sub, cpoauthLinkVersion } = binding;
                const live = active.get(String(binding._id));
                if (!live || live.uid !== uid || live.id !== sub || live.cpoauthLinkVersion !== cpoauthLinkVersion) return [];
                const user = byId.get(uid);
                const issue = !user ? 'orphan' : counts.get(uid) > 1 ? 'duplicate' : null;
                const data = issue ? null : presentContestData(snapshotForBinding(binding, live[DATA_FIELD], user[DATA_FIELD]));
                let syncedAt = data?.syncedAt ?? null;
                if (data?.linkedSyncedAt && (!syncedAt || data.linkedSyncedAt > syncedAt)) syncedAt = data.linkedSyncedAt;
                const status = issue || syncStatus(data, live.cpoauthLastSync);
                return [{
                    binding, uid, sub, uname: user?.uname || '', displayName: byUser.get(uid) || '',
                    school: user?.school || '', studentId: user?.studentId ?? '', major: user?.major || '',
                    enrollmentYear: user?.enrollmentYear || '', data,
                    status, issue, reviewKey: issue ? bindingKey(binding) : null, syncedAt,
                }];
            });
        }

        async *scan(order = 'asc') {
            const direction = order === 'desc' ? -1 : 1;
            const cursor = this.ctx.oauth.coll.find({ platform: PLATFORM }, { projection: PROJECTION })
                .sort({ uid: direction, _id: direction });
            for await (const batch of batches(cursor)) yield* await this.rows(batch);
        }

        // A UID-ordered scan already uses the MongoDB index. Keep only the
        // requested page, or the last page if the request is past the end.
        // Other sort orders need lightweight references to all matching rows.
        async collect(filters, requestedPage = 1) {
            const byUid = filters.sort === 'uid';
            const summary = { active: 0, accounts: 0, stats: 0, ...Object.fromEntries(Object.keys(STATUS).map((s) => [s, 0])) };
            const platforms = new Set();
            const refs = [];
            let total = 0;
            for await (const row of this.scan(byUid ? filters.order : 'asc')) {
                summary[row.status]++;
                if (!row.issue) {
                    summary.active++;
                    if (Array.isArray(row.data?.linked) || row.data?.linkedSyncedAt) summary.accounts++;
                    if (row.data?.stats) summary.stats++;
                    for (const account of row.data?.linked || []) platforms.add(account.platform);
                }
                if (!accepts(row, filters)) continue;
                if (!byUid) refs.push({ binding: row.binding, value: orderValue(row, filters.sort) });
                else if (total < requestedPage * PAGE_SIZE) {
                    if (total % PAGE_SIZE === 0) refs.length = 0;
                    refs.push({ binding: row.binding });
                }
                total++;
            }
            if (!byUid) refs.sort(byOrder(filters.order));
            // Preserve the applied filter if its last matching account disappears.
            if (filters.platform) platforms.add(filters.platform);
            return { summary, platforms: [...platforms].sort(), refs, total };
        }

        async *exportRows(filters) {
            if (filters.sort === 'uid') {
                for await (const row of this.scan(filters.order)) if (accepts(row, filters)) yield row;
                return;
            }
            const { refs } = await this.collect(filters);
            for await (const group of batches(refs)) {
                for (const row of await this.rows(group.map((r) => r.binding))) if (accepts(row, filters)) yield row;
            }
        }

        async *csvChunks(filters) {
            yield toCsv([
                'UID', 'Username', 'Full name', 'School', 'Student Number', 'CP OAuth ID', 'Linked accounts',
                'Current highest rating', 'Current highest rating platform', 'Rated contests', 'Last synced',
                'Last linked-accounts sync', 'Last rating sync', 'Rating sync warning', 'Sync status', 'Major', 'Enrollment year',
            ].map((key) => this.translate(key)), []);
            for await (const row of this.exportRows(filters)) {
                const { data } = row;
                yield csvRow([
                    row.uid, row.uname, row.displayName, row.school, row.studentId, row.sub,
                    linkedSummary(data?.linked), data?.stats?.highestRating ?? null,
                    data?.stats?.highestResource || '', data?.stats?.totalContests ?? null,
                    isoTime(row.syncedAt), isoTime(data?.linkedSyncedAt), data?.stats ? isoTime(data.syncedAt) : '',
                    data?.ratingUnavailable ? this.translate('Rating is unavailable.') : '', this.translate(STATUS[row.status]),
                    row.major, row.enrollmentYear,
                ]);
            }
        }

        async get() {
            this.response.addHeader('Cache-Control', 'no-store');
            const filters = filtersFrom(this.request.query);
            if (this.request.query.format === 'csv') {
                this.response.type = 'text/csv; charset=utf-8';
                this.response.disposition = 'attachment; filename="cpoauth-users.csv"';
                this.response.body = Readable.from(this.csvChunks(filters), { objectMode: false });
                return;
            }
            const { summary, platforms, refs, total } = await this.collect(filters, pageNumber(this.request.query.page));
            const page = pagination(this, ROUTE, filters, total);
            const offset = (page.page - 1) * PAGE_SIZE;
            const bindings = (filters.sort === 'uid' ? refs : refs.slice(offset, offset + PAGE_SIZE)).map((r) => r.binding);
            const rows = bindings.length ? (await this.rows(bindings)).filter((r) => accepts(r, filters)) : [];
            for (const row of rows) delete row.binding;
            this.response.template = 'hcb_registration/manage_cpoauth.html';
            this.response.body = {
                rows, ...page, summary, filters, platforms, statuses: STATUS,
                synced: rows.filter(({ data }) => data?.stats || Array.isArray(data?.linked)).length,
                exportUrl: this.url(ROUTE, { query: { ...filters, format: 'csv' } }),
            };
        }

        async postResolve() {
            const { uid: id, key, issue, reviewed } = this.request.body;
            const uid = readUid(id);
            const changed = () => new RegistrationProfileError('Verify the current binding again before removal.');
            if (reviewed !== 'yes' || !['duplicate', 'orphan'].includes(issue)) throw changed();
            await profiles.exclusive([uid], async () => {
                const bindings = await bindingsForUser(this.ctx, uid);
                const target = bindings.find((b) => bindingKey(b) === key);
                const account = await UserModel.coll.findOne({ _id: uid }, { projection: { _id: 1 } });
                if (!target || (issue === 'orphan' ? account : !account || bindings.length < 2)) throw changed();
                const result = await this.ctx.oauth.coll.deleteOne(bindingFilter(target));
                if (!result.deletedCount) throw changed();
                await profiles.record(this, uid, issue === 'orphan' ? 'Removed orphan binding' : 'Removed duplicate binding');
            });
            const filters = filtersFrom(this.request.query);
            this.response.redirect = this.url(ROUTE, { query: {
                ...filters, status: issue, page: pageNumber(this.request.query.page),
            } });
        }
    }

    ctx.Route(ROUTE, '/manage/cpoauth', CpManageHandler, PRIV.PRIV_EDIT_SYSTEM);
    ctx.injectUI('ControlPanel', ROUTE, {}, PRIV.PRIV_EDIT_SYSTEM);
}

module.exports = { applyCpManage, presentContestData, syncStatus, STATUS };
