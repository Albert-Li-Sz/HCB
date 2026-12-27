// A small stand-in for the parts of `hydrooj` the plugin uses, so the tests run without
// Hydro or MongoDB. Each test file runs in its own process (node --test), so state here
// starts fresh per file. Tests reach the recorded calls through the `__` exports.

class UserFacingError extends Error {
    constructor(...params) {
        super();
        this.params = params;
        this.code = 400;
    }

    msg() {
        return 'UserFacingError';
    }

    get message() {
        return this.msg();
    }
}
class BadRequestError extends UserFacingError {}
class ForbiddenError extends UserFacingError {
    constructor(...params) {
        super(...params);
        this.code = 403;
    }
}
class Handler {}

const users = new Map(); // _id -> user document
const inserted = [];
const setCalls = [];
const tokens = new Map();
let nextToken = 0;

const coll = {
    insertOne(doc) {
        inserted.push(doc);
        users.set(doc._id, { ...doc });
        return Promise.resolve({ insertedId: doc._id });
    },
    findOne(query) {
        return Promise.resolve(users.get(query._id) || null);
    },
    find(query) {
        const docs = [...users.values()].filter((u) => query._id?.$in
            ? query._id.$in.includes(u._id) : u._id > (query._id?.$gt || 0));
        return { toArray: async () => docs, sort() { return this; },
            async *[Symbol.asyncIterator]() { yield* docs; } };
    },
};

// Schema is only used to declare the config shape; any chain of calls is accepted.
const chain = () => new Proxy(function schema() {}, {
    get: (target, key) => (key === 'toJSON' ? undefined : chain),
    apply: () => chain(),
});

module.exports = {
    BadRequestError,
    UserFacingError,
    ForbiddenError,
    BlacklistedError: class BlacklistedError extends ForbiddenError {},
    DomainModel: {
        async setUserInDomain(domain, uid, fields) {
            Object.assign(users.get(uid), fields);
        },
        collUser: {
            find({ uid }) {
                return { toArray: async () => uid.$in.map((id) => ({ uid: id, displayName: users.get(id)?.displayName })) };
            },
        },
    },
    Handler,
    PERM: { PERM_VIEW_USER_PRIVATE_INFO: 1n << 67n },
    PRIV: { PRIV_REGISTER_USER: 1, PRIV_USER_PROFILE: 2, PRIV_EDIT_SYSTEM: 4, PRIV_MANAGE_ALL_DOMAIN: 8 },
    Schema: chain(),
    SystemModel: {
        get: (key) => (key === 'server.url' ? (global.__serverUrl ?? 'https://oj.example.com/') : undefined),
    },
    TokenModel: {
        TYPE_OAUTH: 4,
        async add(type, ttl, data) {
            const id = `state${++nextToken}`;
            tokens.set(id, { ...data, _id: id, tokenType: type, expireAt: new Date(Date.now() + ttl * 1000) });
            return [id, tokens.get(id)];
        },
        coll: {
            async findOneAndDelete({ _id, platform, tokenType, uid, browserNonce, expireAt, $or }) {
                const token = tokens.get(_id);
                if (!token || token.platform !== platform || token.tokenType !== tokenType || token.uid !== uid
                    || token.browserNonce !== browserNonce || token.expireAt <= expireAt.$gt || !$or.some((check) => (
                        Object.entries(check).every(([key, value]) => token[key] === value)
                    ))) return null;
                tokens.delete(_id);
                return token;
            },
        },
        async del(id) {
            return tokens.delete(id);
        },
    },
    SettingModel: {
        FLAG_PRIVATE: 32,
        Setting: (family, key, value, range, name, desc, flag, validation) =>
            ({ family, key, value, range, name, desc, flag, validation }),
        AccountSetting(setting) {
            this.ACCOUNT_SETTINGS = [...(this.ACCOUNT_SETTINGS || []).filter((s) => s.key !== setting.key), setting];
            return () => { this.ACCOUNT_SETTINGS = []; };
        },
        DOMAIN_USER_SETTINGS_BY_KEY: { displayName: { validation: (s) => s.length <= 64 } },
    },
    Types: {
        ShortString: [null, (s) => typeof s === 'string' && s.length > 0 && s.length <= 255],
        Email: [null, (s) => /^[\w.+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(s)],
        Username: [null, (s) => /^(?:.{3,31}|[\u4e00-\u9fa5]{2})$/.test(s)],
        Password: [null, (s) => /^.{6,255}$/.test(s)],
        Boolean: [(value) => !!value && !['false', 'off', 'no', '0'].includes(value)],
    },
    UserModel: {
        _handleMailLower: (mail) => mail.trim().toLowerCase(),
        coll,
        async setById(uid, $set, $unset) {
            setCalls.push([uid, $set, $unset]);
            const doc = users.get(uid) || { _id: uid };
            Object.assign(doc, $set || {});
            for (const key of Object.keys($unset || {})) delete doc[key];
            users.set(uid, doc);
        },
        async getList(domainId, uids) {
            return Object.fromEntries(uids.map((uid) => [uid, { _id: uid, ...users.get(uid) }]));
        },
    },
    USER_GENDER_MALE: 0,
    USER_GENDER_FEMALE: 1,
    USER_GENDER_OTHER: 2,
    __users: users,
    __inserted: inserted,
    __setCalls: setCalls,
    __tokens: tokens,
};
