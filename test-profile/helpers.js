const fs = require('node:fs');
const path = require('node:path');
const nunjucks = require('nunjucks');
const yaml = require('js-yaml');
const { __users } = require('hydrooj');

const ROOT = path.resolve(__dirname, '..');
const browserCookies = new WeakMap();

function matches(doc, query) {
    return Object.entries(query).every(([key, value]) => {
        if (key === '$or') return value.some((branch) => matches(doc, branch));
        if (key === 'diff.field') return doc.diff.some((item) => item.field === value);
        if (value instanceof RegExp) return value.test(doc[key]);
        if (value?.$in) return value.$in.includes(doc[key]);
        if (value?.$gt) return doc[key] > value.$gt;
        if (value?.$lte) return doc[key] <= value.$lte;
        return (doc[key] ?? null) === value;
    });
}

function mockCollection() {
    const docs = new Map();
    return {
        async insertOne(value) {
            const _id = value._id ?? docs.size + 1;
            if (docs.has(_id)) throw Object.assign(new Error('Duplicate key'), { code: 11000 });
            docs.set(_id, structuredClone({ ...value, _id }));
        },
        async insertMany(rows) { for (const row of rows) await this.insertOne(row); },
        async findOne(query) {
            return structuredClone([...docs.values()].find((doc) => matches(doc, query)) || null);
        },
        async countDocuments(query) {
            return [...docs.values()].filter((doc) => matches(doc, query)).length;
        },
        async updateOne(query, { $set }) {
            const doc = [...docs.values()].find((v) => matches(v, query));
            if (doc) Object.assign(doc, structuredClone($set));
            return { matchedCount: doc ? 1 : 0 };
        },
        async findOneAndDelete(query) {
            const first = [...docs.values()].find((doc) => matches(doc, query));
            if (first) docs.delete(first._id);
            return first;
        },
        async deleteOne(query) { await this.findOneAndDelete(query); },
        async deleteMany(query) {
            for (const doc of docs.values()) if (matches(doc, query)) docs.delete(doc._id);
        },
        find(query) {
            let rows = [...docs.values()].filter((doc) => matches(doc, query));
            return {
                sort() { rows.reverse(); return this; },
                skip(n) { rows = rows.slice(n); return this; },
                limit(n) { rows = rows.slice(0, n); return this; },
                async *[Symbol.asyncIterator]() { for (const row of rows) yield structuredClone(row); },
                toArray: async () => structuredClone(rows),
            };
        },
    };
}

/** A fake Hydro context that records routes, hooks and UI injections. */
function makeCtx() {
    const listeners = new Map();
    const routes = new Map();
    const ui = [];
    const bindings = new Map();
    const collections = new Map();
    const oauth = {
        providers: Object.create(null),
        seedBinding(id, uid) {
            if (!__users.has(uid)) __users.set(uid, { _id: uid });
            const _id = `legacy:${id}`;
            bindings.set(_id, { _id, platform: 'cpoauth', id, uid });
        },
        provide(name, provider) {
            if (this.providers[name]) throw new Error(`OAuth provider ${name} already exists`);
            this.providers[name] = provider;
        },
        async get(platform, id) {
            return (await this.coll.findOne({ platform, id }))?.uid ?? null;
        },
        async list(uid) {
            return this.coll.find({ uid }).toArray();
        },
        coll: {
            async countDocuments(query) {
                return [...bindings.values()].filter((doc) => matches(doc, query)).length;
            },
            find(query) {
                let docs = [...bindings.values()].filter((doc) => matches(doc, query));
                return {
                    toArray: async () => structuredClone(docs),
                    sort({ uid = 1, _id = 1 } = {}) {
                        docs.sort((a, b) => uid * (a.uid - b.uid) || _id * String(a._id).localeCompare(String(b._id)));
                        return this;
                    },
                    skip(n) { docs = docs.slice(n); return this; },
                    limit(n) { docs = docs.slice(0, n); return this; },
                    async *[Symbol.asyncIterator]() { for (const doc of docs) yield structuredClone(doc); },
                };
            },
            async findOne(query) {
                return structuredClone([...bindings.values()].find((doc) => matches(doc, query)) || null);
            },
            async findOneAndUpdate(query, { $inc }) {
                const doc = [...bindings.values()].find((item) => matches(item, query));
                if (!doc) return null;
                for (const [key, step] of Object.entries($inc)) doc[key] = (doc[key] || 0) + step;
                return structuredClone(doc);
            },
            async updateOne(query, update, { upsert = false } = {}) {
                const existing = [...bindings.values()].find((doc) => matches(doc, query));
                if (!existing && !upsert) return { matchedCount: 0 };
                const doc = structuredClone(existing || { _id: query._id, platform: query.platform });
                for (const [key, value] of Object.entries(update.$set || {})) {
                    const [field, nested] = key.split('.');
                    if (nested) (doc[field] ??= {})[nested] = value;
                    else doc[field] = value;
                }
                for (const key of Object.keys(update.$unset || {})) delete doc[key];
                if ([...bindings.values()].some((other) => (
                    other !== existing && (other._id === doc._id || (other.platform === doc.platform && other.id === doc.id))
                ))) throw Object.assign(new Error('Duplicate key'), { code: 11000 });
                bindings.set(doc._id, doc);
                return { matchedCount: existing ? 1 : 0 };
            },
            async deleteOne(query) {
                const first = [...bindings.values()].find((doc) => matches(doc, query));
                if (first) bindings.delete(first._id);
                return { deletedCount: first ? 1 : 0 };
            },
            async deleteMany(query) {
                for (const doc of bindings.values()) {
                    if (matches(doc, query)) bindings.delete(doc._id);
                }
            },
        },
    };
    return {
        listeners,
        routes,
        ui,
        oauth,
        db: {
            async ensureIndexes() {},
            collection(name) {
                if (!collections.has(name)) collections.set(name, mockCollection());
                return collections.get(name);
            },
        },
        Route(name, route, HandlerClass) {
            routes.set(name, HandlerClass);
        },
        on(name, fn) {
            if (!listeners.has(name)) listeners.set(name, []);
            listeners.get(name).push(fn);
        },
        effect(fn) {
            fn();
        },
        injections: [],
        inject(services, init) {
            this.injections.push(services);
            return init(this);
        },
        injectUI(node, name, args, ...checkers) {
            ui.push({ node, name, args, checkers });
        },
        async serial(name, ...args) {
            for (const fn of listeners.get(name) || []) {
                const control = await fn(...args);
                if (control) return control;
            }
        },
    };
}

/** The minimum a Hydro handler instance needs in these tests. */
function handlerBase(ctx, overrides = {}) {
    const handler = {
        ctx,
        session: { _id: 'session' },
        args: { domainId: 'system' },
        request: { method: 'get', json: false, body: {}, query: {} },
        response: {
            headers: {},
            addHeader(key, value) {
                this.headers[key] = value;
            },
        },
        user: { _id: 0 },
        url: (name, opts) => {
            const base = {
                registration_profile_cpoauth: '/register-profile/cpoauth',
                registration_profile_cp: '/register-profile/cp',
                registration_profile_mine: '/register-profile',
                manage_cpoauth: '/manage/cpoauth',
                home_security: '/home/security',
                user_login: '/login',
                user_register: '/register',
                homepage: '/',
            }[name] || `/${name}`;
            return opts?.query ? `${base}?${new URLSearchParams(opts.query)}` : base;
        },
        checkPriv() {},
        async limitRate() {},
        back() { this.response.redirect = '/home/security'; },
        translate: (key) => key,
        ...overrides,
    };
    let cookies = browserCookies.get(handler.session);
    if (!cookies) {
        cookies = new Map();
        browserCookies.set(handler.session, cookies);
    }
    handler.request.cookies ??= {
        get: (name) => name === 'sid' ? handler.session._id : cookies.get(name),
        set: (name, value) => cookies.set(name, value),
    };
    return handler;
}

function locale(lang) {
    return yaml.load(fs.readFileSync(path.join(ROOT, 'locales', `${lang}.yaml`), 'utf8'));
}

/**
 * Renders one of the plugin's templates without Hydro's layouts: the `extends` line is
 * dropped so only the plugin's own blocks are rendered.
 */
function render(template, body, { translate = (s) => s } = {}) {
    const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(path.join(ROOT, 'templates')), { autoescape: true });
    env.addGlobal('_', translate);
    env.addGlobal('url', (name, opts) => handlerBase(null).url(name, opts?.query ? opts : undefined));
    env.addGlobal('datetimeSpan', (date) => new Date(date).toISOString());
    env.addGlobal('global', { Hydro: { version: { [require('../package.json').name]: 'test' } } });
    const source = fs.readFileSync(path.join(ROOT, 'templates', template), 'utf8')
        .replace(/{% extends [^%]+%}/, '')
        .replace(/{{\s*super\(\)\s*}}/g, '');
    return env.renderString(source, body);
}

// Hydro adds these to String.prototype; the templates use them.
String.prototype.formatFromArray = function formatFromArray(args) {
    return this.replace(/\{(\d+)\}/g, (match, i) => args?.[i] ?? match);
};
String.prototype.format = function format(...args) {
    return this.formatFromArray(args);
};

module.exports = {
    handlerBase, locale, makeCtx, render,
};
