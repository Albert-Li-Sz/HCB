const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { buffer } = require('node:stream/consumers');
const test = require('node:test');
const hydro = require('hydrooj');
const plugin = require('../lib/registration');
const { callbackUrl } = require('../lib/registration/cpoauth');
const { handlerBase, locale, makeCtx, render } = require('./helpers');

const NOT_SET_UP = 'CP OAuth sign-in is not set up on this site yet. Please contact the administrator.';
const NOT_LINKED = 'This CP OAuth account is not linked to a local account. Register first, or sign in and link CP OAuth in Security.';
const EXPIRED = 'CP OAuth sign-in has expired. Please try again.';
const CREDENTIALS = { clientId: 'cid', clientSecret: 'csecret' };
const CONFIG = { cpoauth: { enabled: true, ...CREDENTIALS } };

// Fake CP OAuth endpoints. The authorisation code picks the account: "good-<sub>".
const calls = [];
let userinfoExtra = {};
let userinfoFailure = false;
let userinfoResponse;
let refreshToken;
let beforeUserInfo;
global.fetch = async (url, init = {}) => {
    const u = String(url);
    const body = init.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : null;
    calls.push({ url: u, body, headers: init.headers, redirect: init.redirect });
    const json = (status, data) => Response.json(data, { status });
    if (u === 'https://www.cpoauth.com/api/oauth/token') {
        if (!body.code.startsWith('good-')) return json(400, { error: 'invalid_grant' });
        return json(200, { access_token: `at-${body.code.slice(5)}`, refresh_token: refreshToken, token_type: 'Bearer' });
    }
    if (u === 'https://www.cpoauth.com/api/oauth/userinfo') {
        await beforeUserInfo?.();
        if (userinfoFailure) throw new Error('UserInfo unavailable');
        if (userinfoResponse) return userinfoResponse;
        const sub = String(init.headers.Authorization).replace('Bearer at-', '');
        return json(200, { sub, email: 'example@example.test', email_verified: false, ...userinfoExtra });
    }
    if (u === 'https://www.cpoauth.com/api/oauth/revoke') return new Response(null, { status: 204 });
    throw new Error(`unexpected fetch ${u}`);
};
console.info = () => {};
console.warn = () => {};

function setup(config = CONFIG) {
    const ctx = makeCtx();
    plugin.apply(ctx, config);
    return { ctx, provider: ctx.oauth.providers.cpoauth };
}

async function authorize(provider, ctx, session = { _id: 'login-session' }, user = { _id: 0 }, extras = {}) {
    const handler = handlerBase(ctx, { session, user, ...extras });
    await provider.get.call(handler);
    return { handler, url: new URL(handler.response.redirect) };
}

async function signIn(provider, ctx, code, session = {}, user = { _id: 0 }) {
    session._id ??= 'login-session';
    const { url } = await authorize(provider, ctx, session, user);
    return complete(ctx, session, user, { state: url.searchParams.get('state'), code });
}

async function complete(ctx, session, user, args, extras = {}) {
    const handler = handlerBase(ctx, { session, user, args: { type: 'cpoauth', ...args }, ...extras });
    try {
        const control = await ctx.serial('handler/before/OauthCallback#get', handler);
        if (control !== 'after') {
            await handler.limitRate('oauth_callback', 60, 5);
            // The stock callback looks up the identity and only then tries its e-mail fallback.
            const response = await ctx.oauth.providers.cpoauth.callback.call(handler, handler.args);
            const uid = await ctx.oauth.get('cpoauth', response._id);
            if (!uid) void response.email;
            else {
                await ctx.serial('auth/before-login', handler, {
                    _id: uid, uname: 'test-user', hasPriv: () => !hydro.__users.get(uid)?.disabled,
                });
                handler.session.uid = uid;
            }
            handler.response.redirect = handler.session.oauthRedirect || '/';
            await ctx.serial('handler/after/OauthCallback#get', handler);
        }
        return handler;
    } catch (error) {
        await ctx.serial('handler/error/OauthCallback', handler, error);
        if (extras.onerror) {
            await handler.onerror(error);
            return handler;
        }
        throw error;
    }
}

function accountPage(ctx, uid, session = { _id: `session-${uid}` }) {
    const Mine = ctx.routes.get('registration_profile_cp');
    return Object.assign(new Mine(), handlerBase(ctx, { session, user: { _id: uid } }));
}

function completeFrom(ctx, handler, code) {
    const state = new URL(handler.response.redirect).searchParams.get('state');
    return complete(ctx, handler.session, handler.user, { state, code });
}

async function startLink(ctx, uid) {
    if (!hydro.__users.has(uid)) hydro.__users.set(uid, { _id: uid });
    const session = { _id: `session-${uid}`, oauthBind: 'cpoauth' };
    const handler = handlerBase(ctx, {
        session,
        user: { _id: uid },
        args: { platform: 'cpoauth' },
        request: { method: 'post', body: { operation: 'link_account', platform: 'cpoauth' } },
    });
    await ctx.serial('handler/before/HomeSecurity#post', handler);
    await handler.postLinkAccount();
    return handler;
}

async function unlink(ctx, uid) {
    const handler = handlerBase(ctx, {
        args: { platform: 'cpoauth' }, request: { body: { operation: 'unlink_account' } }, user: { _id: uid },
    });
    await ctx.serial('handler/before/HomeSecurity#post', handler);
    await handler.postUnlinkAccount();
    assert.equal(handler.response.redirect, '/home/security');
}

test.beforeEach(() => {
    hydro.__users.clear();
    hydro.__tokens.clear();
    global.__serverUrl = 'https://oj.example.com/';
    userinfoExtra = {};
    userinfoFailure = false;
    userinfoResponse = undefined;
    refreshToken = 'rt';
    beforeUserInfo = undefined;
    calls.length = 0;
});

test('CP OAuth requires explicit opt-in and both client id and secret', () => {
    for (const config of [
        {},
        { cpoauth: { clientId: 'id' } },
        { cpoauth: { clientSecret: 's' } },
        { cpoauth: CREDENTIALS },
        { cpoauth: { enabled: false, ...CREDENTIALS } },
        { cpoauth: { enabled: true, clientId: 'id' } },
        { cpoauth: { enabled: true, clientSecret: 's' } },
    ]) {
        const { ctx, provider } = setup(config);
        assert.equal(provider, undefined);
        if (!config.cpoauth?.enabled) assert.ok(ctx.injections.every((services) => !services.includes('oauth')));
        assert.equal(ctx.routes.has('manage_cpoauth'), false);
        assert.equal(ctx.routes.has('manage_registration_profiles'), true);
        assert.ok(ctx.ui.every((i) => !i.name.includes('cpoauth') && i.name !== 'registration_profile_cp'));
    }
});

test('the login redirect uses PKCE and asks only for the identity scope', async () => {
    const { ctx, provider } = setup();
    assert.equal(provider.canRegister, false);
    assert.ok(ctx.injections.some((services) => services.includes('oauth')));
    const { url } = await authorize(provider, ctx);
    const q = Object.fromEntries(url.searchParams);
    assert.equal(url.origin + url.pathname, 'https://www.cpoauth.com/oauth/authorize');
    assert.equal(q.client_id, 'cid');
    assert.equal(q.redirect_uri, 'https://oj.example.com/oauth/cpoauth/callback');
    assert.equal(q.scope, 'openid');
    assert.equal(q.code_challenge_method, 'S256');
    assert.equal(q.code_challenge, createHash('sha256').update(hydro.__tokens.get(q.state).verifier).digest('base64url'));
    assert.doesNotMatch(url.search, /csecret/);
});

test('turning contest sync off asks for openid only and adds no pages', async () => {
    const { ctx, provider } = setup({ cpoauth: { ...CONFIG.cpoauth, syncCompetitiveData: false } });
    const { url } = await authorize(provider, ctx);
    assert.equal(url.searchParams.get('scope'), 'openid');
    assert.equal(ctx.routes.has('registration_profile_cp'), false);
    assert.equal(ctx.routes.has('manage_cpoauth'), false);
});

test('an unlinked account is refused before Hydro can match it by e-mail', async () => {
    const { ctx, provider } = setup();
    hydro.__users.set(7, { _id: 7, mail: 'example@example.test' });
    userinfoExtra = { email_verified: true };
    const pending = await authorize(provider, ctx);
    const { handler } = pending;
    handler.args = { type: 'cpoauth', state: pending.url.searchParams.get('state'), code: 'good-u1' };
    await ctx.serial('handler/before/OauthCallback#get', handler);
    // Refuse in the provider itself, before Hydro's fallback even runs.
    await assert.rejects(provider.callback.call(handler, handler.args), (e) => e.code === 403 && e.message === NOT_LINKED);
    assert.equal(await ctx.oauth.get('cpoauth', 'u1'), null);
    assert.equal(hydro.__users.size, 1);
    assert.equal(handler.session.uid, undefined);
    const token = calls.findLast((c) => c.url.endsWith('/token'));
    assert.equal(token.body.client_secret, 'csecret');
    assert.ok(token.body.code_verifier);
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(calls.some((c) => c.url.endsWith('/revoke') && c.body.token === 'rt'), 'refresh token is revoked');
});

test('unknown accounts get registration reminders and orphan bindings require review', async () => {
    const { ctx, provider } = setup();
    ctx.oauth.seedBinding('removed', 71);
    hydro.__users.delete(71);
    const zh = locale('zh');
    for (const [sub, uid, open] of [['new', 0, true], ['removed', 0, true], ['new', 0, false], ['new', 8, false]]) {
        const session = { _id: 'prev', oauthRedirect: '/contest', oauthBind: 'cpoauth' };
        const user = { _id: uid, hasPriv: (priv) => open && priv === hydro.PRIV.PRIV_REGISTER_USER };
        const { url } = await authorize(provider, ctx, session, user);
        const { response } = await complete(ctx, session, user, { state: url.searchParams.get('state'), code: 'good-' + sub }, {
            async onerror(error) { this.response.body = { error: { message: error.msg(), code: error.code } }; },
        });
        assert.equal(response.status, 403);
        assert.equal(response.body.error.code, 403);
        assert.equal(response.headers['Cache-Control'], 'no-store');
        assert.equal(response.headers['Referrer-Policy'], 'no-referrer');
        assert.equal(response.redirect, undefined);
        assert.equal(session.uid, undefined);
        assert.equal(session.oauthRedirect, null);
        assert.equal(session.oauthBind, null);
        const html = render(response.template, response.body, { translate: (key) => zh[key] || key });
        assert.match(html, /无法使用 CP OAuth 登录/);
        if (sub === 'removed') {
            assert.doesNotMatch(html, /href="\/register"/);
            assert.match(html, /联系管理员核验/);
            continue;
        }
        assert.equal(html.includes('href="/register"'), open);
        if (uid) assert.match(html, /href="\/home\/security"/);
        else {
            assert.match(html, /href="\/login\?redirect=%2Fhome%2Fsecurity"/);
            assert.match(html, open ? /请先用邮箱注册/ : /联系管理员注册/);
        }
    }
});

test('Hydro must resolve the same local user as the provider before creating a session', async () => {
    const { ctx, provider } = setup();
    ctx.oauth.seedBinding('original', 12);
    const session = {};
    let reads = 0;
    ctx.oauth.get = async () => (++reads === 1 ? 12 : 13);
    await assert.rejects(signIn(provider, ctx, 'good-original', session), (e) => e.code === 403);
    assert.equal(session.uid, undefined);
});

test('callback budgets distinguish browsers on one IP while keeping both login limits', async () => {
    const { ctx, provider } = setup();
    ctx.oauth.seedBinding('member', 12);
    const rateCalls = [];
    const limitRate = (...args) => rateCalls.push(args);
    const keys = [];
    const shared = { _id: 'returning' };
    for (const session of [shared, shared, { _id: 'other' }]) {
        const { handler, url } = await authorize(provider, ctx, session);
        const state = url.searchParams.get('state');
        const nonce = hydro.__tokens.get(state).browserNonce;
        const result = await complete(ctx, session, handler.user, { state, code: 'good-member' }, { limitRate });
        assert.equal(result.limitRate, limitRate);
        const [guard, pluginLimit, nativeLimit] = rateCalls.splice(0);
        assert.deepEqual(guard, ['cpoauth_callback_ip', 60, 600, '{{ip}}']);
        const key = pluginLimit[3];
        assert.ok(!key.includes(nonce));
        assert.deepEqual(pluginLimit, ['cpoauth_callback', 60, 5, key]);
        assert.deepEqual(nativeLimit, ['oauth_callback', 60, 5, key]);
        keys.push(key);
    }
    assert.equal(keys[0], keys[1]);
    assert.notEqual(keys[0], keys[2]);
    const link = await startLink(ctx, 91);
    const state = new URL(link.response.redirect).searchParams.get('state');
    await complete(ctx, link.session, link.user, { state, code: 'good-u91' }, { limitRate });
    assert.deepEqual(rateCalls[1], ['cpoauth_callback', 60, 5, 'cp-user:{{user}}']);
    assert.equal(rateCalls.length, 2);
});

test('an alternate host moves to the configured base before issuing state or reserving a link', async () => {
    global.__serverUrl = 'https://oj.example.com/oj/';
    const { ctx, provider } = setup();
    const alias = { request: { host: 'alias.example.com' } };
    const session = { oauthRedirect: '/contest?id=3' };
    const { url, handler } = await authorize(provider, ctx, session, { _id: 0 }, alias);
    assert.equal(url.origin + url.pathname, 'https://oj.example.com/oj/oauth/cpoauth/login');
    assert.equal(url.searchParams.get('redirect'), '/oj/contest?id=3');
    assert.equal(handler.request.cookies.get('hydro-cpoauth'), undefined);
    assert.equal(session.cpoauthSessionNonce, undefined);
    const mine = accountPage(ctx, 52);
    mine.request.host = 'alias.example.com';
    await mine.postLink();
    assert.equal(mine.response.redirect, 'https://oj.example.com/oj/register-profile/cp');
    assert.equal(await ctx.oauth.coll.countDocuments({}), 0);
    ctx.oauth.seedBinding('cp52', 52);
    await mine.postSync();
    assert.equal(mine.response.redirect, 'https://oj.example.com/oj/register-profile/cp');
    assert.equal(hydro.__tokens.size, 0);
    const primary = await authorize(provider, ctx, {}, { _id: 0 }, { request: { host: 'OJ.EXAMPLE.COM:443' } });
    assert.equal(primary.url.searchParams.get('redirect_uri'), 'https://oj.example.com/oj/oauth/cpoauth/callback');
    assert.equal(hydro.__tokens.size, 1);
    await assert.rejects(authorize(provider, ctx, {}, { _id: 0 }, {
        request: { host: 'alias.example.com', query: { cpoauthCanonical: '1' } },
    }), (e) => e.message === NOT_SET_UP);
});

test('state is single use and required', async () => {
    const { ctx, provider } = setup();
    ctx.oauth.seedBinding('u2', 5);
    const { handler, url } = await authorize(provider, ctx);
    const state = url.searchParams.get('state');
    const args = { state, code: 'good-u2' };
    const results = await Promise.allSettled([
        complete(ctx, handler.session, handler.user, args),
        complete(ctx, handler.session, handler.user, args),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(results.find((r) => r.status === 'rejected').reason.message, EXPIRED);
    assert.equal(calls.filter((call) => call.url.endsWith('/token')).length, 1);
    await assert.rejects(complete(ctx, handler.session, handler.user, { code: 'good-u2' }), (e) => e.message === EXPIRED);

    const pending = await authorize(provider, ctx);
    const expired = pending.url.searchParams.get('state');
    hydro.__tokens.get(expired).expireAt = new Date(0);
    await assert.rejects(complete(ctx, pending.handler.session, pending.handler.user, {
        state: expired, code: 'good-u2',
    }), (e) => e.message === EXPIRED);
});

test('an authorization saved for an unknown operation is rejected without using the code', async () => {
    const { ctx, provider } = setup();
    const { handler } = await authorize(provider, ctx);
    const state = new URL(handler.response.redirect).searchParams.get('state');
    hydro.__tokens.get(state).operation = 'other';
    await assert.rejects(completeFrom(ctx, handler, 'good-x'), (e) => e.message === EXPIRED);
    assert.equal(calls.filter((call) => call.url.endsWith('/token')).length, 0);
});

test('a pending authorization belongs to its original session and user', async () => {
    const { ctx, provider } = setup();
    ctx.oauth.seedBinding('u2', 5);
    const session = { _id: 'original' };
    const { url } = await authorize(provider, ctx, session, { _id: 5 });
    const args = { state: url.searchParams.get('state'), code: 'good-u2' };
    await assert.rejects(complete(ctx, { _id: 'another' }, { _id: 5 }, args), (e) => e.message === EXPIRED);
    await assert.rejects(complete(ctx, session, { _id: 6 }, args), (e) => e.message === EXPIRED);
    await assert.rejects(complete(ctx, { _id: 'original' }, { _id: 5 }, args), (e) => e.message === EXPIRED);
    const noSessionCookie = { request: { cookies: { get: () => undefined } } };
    await assert.rejects(authorize(provider, ctx, { _id: 'original' }, { _id: 5 }, noSessionCookie), /expired/);
    await assert.rejects(complete(ctx, { _id: 'original' }, { _id: 5 }, args, noSessionCookie), /expired/);
    assert.equal(calls.length, 0);
    const result = await complete(ctx, session, { _id: 5 }, args);
    assert.equal(result.session.uid, 5);
});

test('a first visit can log in after Hydro saves its new session', async () => {
    const { ctx, provider } = setup();
    ctx.oauth.seedBinding('u8', 8);
    const { handler } = await authorize(provider, ctx, { oauthRedirect: '/home/settings/preference' });
    assert.ok(handler.session.cpoauthSessionNonce);
    handler.session._id = 'new-hydro-session';
    const result = await completeFrom(ctx, handler, 'good-u8');
    assert.equal(result.session.uid, 8);
    assert.equal(result.response.redirect, '/home/settings/preference');
    assert.equal(result.session.cpoauthSessionNonce, null);
});

test('native Security links with openid and stores one binding without using email', async () => {
    const { ctx } = setup();
    const link = await startLink(ctx, 6);
    assert.equal(new URL(link.response.redirect).searchParams.get('scope'), 'openid');
    assert.equal(link.session.oauthBind, null);
    const result = await completeFrom(ctx, link, 'good-u3');
    assert.equal(result.response.redirect, '/register-profile/cp');
    assert.equal(result.session.cpLinkSuccess.next, '/home/security');
    assert.equal(await ctx.oauth.get('cpoauth', 'u3'), 6);
    assert.equal((await ctx.oauth.list(6))[0].cpoauthData, undefined);
    await assert.rejects(startLink(ctx, 6), /Unlink your current CP OAuth account/);
});

test('cancelled and failed authorisations show a message', async () => {
    const { ctx, provider } = setup();
    for (const [args, message] of [[{ error: 'access_denied' }, 'CP OAuth authorization was cancelled.'], [{ code: 'bad' }, 'CP OAuth sign-in failed: {0}']]) {
        const { handler, url } = await authorize(provider, ctx);
        await assert.rejects(complete(ctx, handler.session, handler.user, {
            state: url.searchParams.get('state'), ...args,
        }), (e) => e.message === message);
    }
});

test('server.url values', () => {
    const cases = [
        ['https://oj.example.com/', 'https://oj.example.com/oauth/cpoauth/callback'],
        ['https://oj.example.com', 'https://oj.example.com/oauth/cpoauth/callback'],
        ['https://example.com/oj', 'https://example.com/oj/oauth/cpoauth/callback'],
        ['http://localhost:8888/', 'http://localhost:8888/oauth/cpoauth/callback'],
        ['http://127.0.0.1/', 'http://127.0.0.1/oauth/cpoauth/callback'],
        ['http://[::1]/', 'http://[::1]/oauth/cpoauth/callback'],
        ['http://192.168.1.10:8888/', null], ['http://oj.example.com/', null],
        ['https://oj.example.com/?', null], ['https://oj.example.com/#', null],
        ['  https://oj.example.com/  ', 'https://oj.example.com/oauth/cpoauth/callback'],
        ['/', null], ['', null], [undefined, null], [null, null], ['oj.example.com', null], ['//oj.example.com/', null],
        ['ftp://oj.example.com/', null], ['https://oj.example.com/?a=1', null], ['https://oj.example.com/#x', null],
        ['https://user:pw@oj.example.com/', null], ['javascript:alert(1)', null],
    ];
    for (const [raw, expected] of cases) assert.equal(callbackUrl(raw), expected, JSON.stringify(raw));
});

test('with a bad server.url everything is hidden, and it comes back once fixed', async () => {
    global.__serverUrl = '/';
    const { ctx, provider } = setup();
    assert.equal(provider.hidden, true);
    await assert.rejects(provider.get.call(handlerBase(ctx)), (e) => e.message === NOT_SET_UP);
    const dropdown = ctx.ui.find((item) => item.node === 'UserDropdown');
    assert.equal(dropdown.checkers.find((c) => typeof c === 'function')(), false);

    const reg = handlerBase(ctx, { session: { uid: 12 }, tdoc: { identity: { platform: 'mail' } } });
    reg.response.redirect = '/home/settings/preference';
    await ctx.serial('handler/after/UserRegisterWithCode#post', reg);
    assert.equal(reg.response.redirect, '/home/settings/preference', 'no prompt');

    global.__serverUrl = 'https://oj.example.com/';
    assert.equal(provider.hidden, false);
    assert.equal(dropdown.checkers.find((c) => typeof c === 'function')(), true);
    await ctx.serial('handler/after/UserRegisterWithCode#post', reg);
    assert.equal(reg.response.redirect, '/register-profile/cpoauth');
    assert.equal(reg.session.cpoauthPromptNext, '/home/settings/preference');
});

test('the link prompt links, skips, and stays out of the way once linked', async () => {
    const { ctx } = setup();
    const Prompt = ctx.routes.get('registration_profile_cpoauth');
    const page = Object.assign(new Prompt(), handlerBase(ctx, {
        session: { _id: 'prompt-session', cpoauthPromptNext: '/next' }, user: { _id: 12 },
    }));
    await page.get();
    assert.equal(page.response.template, 'hcb_registration/registration_profile_cpoauth.html');
    await page.postLink();
    assert.equal(new URL(page.response.redirect).searchParams.get('scope'), 'openid');
    assert.equal(page.session.cpoauthPromptNext, null, 'cleared with null because Hydro saves sessions with $set');
    assert.equal((await completeFrom(ctx, page, 'good-u12')).response.redirect, '/register-profile/cp');
    const justLinked = accountPage(ctx, 12, page.session);
    await justLinked.get();
    assert.equal(justLinked.response.body.continueUrl, '/next');
    assert.match(render('hcb_registration/registration_profile_cp.html', justLinked.response.body), /Sync now/);

    const skip = Object.assign(new Prompt(), handlerBase(ctx, { session: { cpoauthPromptNext: '/next' }, user: { _id: 12 } }));
    await skip.postSkip();
    assert.equal(skip.response.redirect, '/next');

    ctx.oauth.seedBinding('u9', 13);
    const linked = Object.assign(new Prompt(), handlerBase(ctx, { session: { cpoauthPromptNext: '/n' }, user: { _id: 13 } }));
    await linked.get();
    assert.equal(linked.response.redirect, '/n');
});

test('only manual sync updates contest data, and unlink removes the data and login binding', async () => {
    const { ctx, provider } = setup();
    userinfoExtra = {
        linked_accounts: [
            { platform: 'codeforces', platformUid: '1', platformUsername: 'tourist' },
            { platform: 'luogu', platformUid: '114514', platformUsername: '' },
        ],
        cp_summary: { available: true, highest_rating: { rating: 3800, resource_name: 'codeforces.com' }, total_contests: 250, accounts: [] },
    };
    await completeFrom(ctx, await startLink(ctx, 20), 'good-u20');
    const page = accountPage(ctx, 20);
    await page.get();
    assert.equal(page.response.body.data, null);
    await page.postSync();
    assert.equal(new URL(page.response.redirect).searchParams.get('scope'), 'openid cp:linked cp:summary');
    await completeFrom(ctx, page, 'good-u20');
    await page.get();
    const data = page.response.body.data;
    assert.deepEqual(data.linked.map((a) => a.platform), ['codeforces', 'luogu']);
    assert.equal(data.stats.highestRating, 3800);
    assert.ok(data.syncedAt instanceof Date);
    userinfoExtra.cp_summary.total_contests = 251;
    const login = await signIn(provider, ctx, 'good-u20', { oauthBind: 'cpoauth' });
    assert.equal(login.session.uid, 20);
    await page.get();
    assert.equal(page.response.body.data.stats.totalContests, 250);

    ctx.oauth.seedBinding('old-duplicate', 20);
    hydro.__users.set(20, { _id: 20, cpoauthData: { sub: 'old-duplicate' } });
    await unlink(ctx, 20);
    assert.equal((await ctx.oauth.list(20)).length, 0);
    assert.equal(hydro.__users.get(20).cpoauthData, undefined);
    await assert.rejects(signIn(provider, ctx, 'good-u20'), (e) => e.message === NOT_LINKED);
    await assert.rejects(signIn(provider, ctx, 'good-old-duplicate'), (e) => e.message === NOT_LINKED);
});

test('linking an existing provider identity leaves the original owner in place', async () => {
    const { ctx } = setup();
    ctx.oauth.seedBinding('u30', 30);
    const link = await startLink(ctx, 31);
    await assert.rejects(completeFrom(ctx, link, 'good-u30'), /Already bound to another account/);
    assert.equal(await ctx.oauth.get('cpoauth', 'u30'), 30);
    assert.deepEqual(await ctx.oauth.list(31), []);
});

test('linked accounts and the Clist.by setup hint stay visible after refreshing', async () => {
    const { ctx } = setup();
    ctx.oauth.seedBinding('u35', 35);
    const page = accountPage(ctx, 35);
    userinfoExtra = {
        linked_accounts: [
            { platform: 'atcoder', platformUsername: 'atcoder-demo' },
            { platform: 'codeforces', platformUsername: 'codeforces-demo' },
        ],
        cp_summary: { available: false, message: 'Link a Clist.by account to enable CP stats' },
    };
    await page.postSync();
    await completeFrom(ctx, page, 'good-u35');
    await page.get();

    const refreshed = accountPage(ctx, 35);
    await refreshed.get();
    const zh = locale('zh');
    const html = render('hcb_registration/registration_profile_cp.html', refreshed.response.body, { translate: (key) => zh[key] || key });
    assert.match(html, /atcoder\.jp\/users\/atcoder-demo/);
    assert.match(html, /codeforces\.com\/profile\/codeforces-demo/);
    assert.equal(refreshed.response.body.linked, true);
    assert.match(html, /Rating 暂不可用/);
    assert.match(html, /关联 Clist\.by/);

    userinfoExtra = {
        cp_summary: { available: true, accounts: [{ resource_name: 'AtCoder', rating: 1900 }], total_contests: 12 },
    };
    await refreshed.postSync();
    await completeFrom(ctx, refreshed, 'good-u35');
    await refreshed.get();
    assert.deepEqual(refreshed.response.body.data.linked.map((account) => account.username), ['atcoder-demo', 'codeforces-demo']);
    const recovered = render('hcb_registration/registration_profile_cp.html', refreshed.response.body, { translate: (key) => zh[key] || key });
    assert.match(recovered, /当前最高 Rating: 1900/);
    assert.doesNotMatch(recovered, /Rating 暂不可用/);
});

test('sync preserves Rating and its last success time when the provider is temporarily unavailable', async () => {
    const { ctx } = setup();
    ctx.oauth.seedBinding('u32', 32);
    const lastRating = new Date('2026-11-01T00:00:00Z');
    hydro.__users.set(32, { _id: 32, cpoauthData: {
        sub: 'u32', syncedAt: lastRating, stats: {
            highestRating: 2000, accounts: [{ resource: 'atcoder.jp', rating: 2000 }],
        },
    } });
    userinfoExtra = {
        linked_accounts: [{ platform: 'atcoder', platformUsername: 'demo' }],
        cp_summary: { available: false, message: 'Failed to fetch data from Clist.by' },
    };
    const page = accountPage(ctx, 32);
    await page.postSync();
    await completeFrom(ctx, page, 'good-u32');
    await page.get();
    const partial = page.response.body;
    assert.equal(partial.data.stats.highestRating, 2000);
    assert.deepEqual(partial.data.syncedAt, lastRating);
    assert.equal(partial.data.linked[0].username, 'demo');
    assert.ok(partial.data.linkedSyncedAt instanceof Date);
    const html = render('hcb_registration/registration_profile_cp.html', partial);
    assert.match(html, /role="status"/);
    assert.match(html, /Failed to fetch data from Clist\.by/);
    assert.match(html, /Current highest rating: 2000/);

    userinfoFailure = true;
    await page.postSync();
    await completeFrom(ctx, page, 'good-u32');
    await page.get();
    assert.deepEqual(page.response.body.data, partial.data);
    assert.match(page.response.body.syncWarning, /sync failed/i);
});

test('manual sync leaves both binding and data intact when another CP account is selected', async () => {
    const { ctx } = setup();
    ctx.oauth.seedBinding('u33', 33);
    userinfoExtra = { linked_accounts: [] };
    const page = accountPage(ctx, 33);
    await page.postSync();
    await completeFrom(ctx, page, 'good-other');
    await page.get();
    assert.match(page.response.body.syncWarning, /already linked/);
    assert.equal(page.response.body.data, null);
    assert.equal((await ctx.oauth.list(33)).length, 1);
    assert.equal(await ctx.oauth.get('cpoauth', 'other'), null);
});

test('a refresh with no Rating claim flags the old score until ratings return', async () => {
    const { ctx } = setup();
    ctx.oauth.seedBinding('u34', 34);
    const page = accountPage(ctx, 34);
    const sync = async (claims) => {
        userinfoExtra = claims;
        await page.postSync();
        await completeFrom(ctx, page, 'good-u34');
        await page.get();
        return page.response.body.data;
    };
    const old = await sync({ linked_accounts: [], cp_summary: { highest_rating: 1680 } });
    const partial = await sync({ linked_accounts: [] });
    assert.equal(partial.stats.highestRating, 1680);
    assert.deepEqual(partial.syncedAt, old.syncedAt);
    assert.ok(partial.ratingUnavailable);
    assert.match(page.response.body.syncWarning, /Some CP OAuth data is unavailable/);
    const fresh = await sync({ linked_accounts: [], cp_summary: { highest_rating: 1700 } });
    assert.equal(fresh.stats.highestRating, 1700);
    assert.equal(fresh.ratingUnavailable, null);
});

test('a callback already in progress cannot restore a link or data after unlinking', async () => {
    const { ctx } = setup();
    const uid = 34;
    const link = await startLink(ctx, uid);
    const linkEntered = Promise.withResolvers();
    const linkResume = Promise.withResolvers();
    beforeUserInfo = () => {
        linkEntered.resolve();
        return linkResume.promise;
    };
    const pendingLink = assert.rejects(completeFrom(ctx, link, 'good-u34'), /binding changed/);
    await linkEntered.promise;
    try {
        await unlink(ctx, uid);
    } finally {
        linkResume.resolve();
    }
    await pendingLink;
    beforeUserInfo = undefined;
    assert.equal(await ctx.oauth.get('cpoauth', 'u34'), null);

    await completeFrom(ctx, await startLink(ctx, uid), 'good-u34');
    const page = accountPage(ctx, uid);
    await page.postSync();
    userinfoExtra = { linked_accounts: [] };
    const syncEntered = Promise.withResolvers();
    const syncResume = Promise.withResolvers();
    beforeUserInfo = () => {
        syncEntered.resolve();
        return syncResume.promise;
    };
    const pendingSync = completeFrom(ctx, page, 'good-u34');
    await syncEntered.promise;
    beforeUserInfo = undefined;
    try {
        await unlink(ctx, uid);
        await completeFrom(ctx, await startLink(ctx, uid), 'good-u34');
    } finally {
        syncResume.resolve();
    }
    await pendingSync;
    await page.get();
    assert.match(page.response.body.syncWarning, /binding changed/);
    assert.equal(page.response.body.data, null);
});

test('"My contest accounts" page shows data and starts a re-sync', async () => {
    const { ctx } = setup();
    const Mine = ctx.routes.get('registration_profile_cp');
    hydro.__users.set(40, {
        _id: 40,
        cpoauthData: {
            sub: 'u40', syncedAt: new Date('2026-12-01T00:00:00Z'),
            linked: [{ platform: 'codeforces', uid: '', username: 'tourist' }],
            stats: { highestRating: 3800, highestResource: 'codeforces.com', totalContests: 250, accounts: [{ resource: 'codeforces.com', handle: 'tourist', rating: 3700, maxRating: 3800, contests: 250 }] },
        },
    });

    const unlinked = Object.assign(new Mine(), handlerBase(ctx, { user: { _id: 40 } }));
    await unlinked.get();
    assert.equal(unlinked.response.body.linked, false);
    assert.equal(unlinked.response.body.data, null, 'data is only shown while linked');

    ctx.oauth.seedBinding('u40', 40);
    const page = Object.assign(new Mine(), handlerBase(ctx, { user: { _id: 40 } }));
    await page.get();
    assert.equal(page.response.body.data.linked[0].url, 'https://codeforces.com/profile/tourist');
    const zh = locale('zh');
    const html = render('hcb_registration/registration_profile_cp.html', page.response.body, { translate: (s) => zh[s] || s });
    assert.match(html, /href="https:\/\/codeforces\.com\/profile\/tourist"/);
    assert.match(html, /当前最高 Rating: 3700 \(codeforces\.com\)/);
    assert.match(html, /历史最高/);
    assert.match(html, /从 CP OAuth 同步/);

    await page.postSync();
    assert.equal(new URL(page.response.redirect).searchParams.get('scope'), 'openid cp:linked cp:summary');
    assert.match(page.response.redirect, /^https:\/\/www\.cpoauth\.com\/oauth\/authorize\?/);
});

test('the admin list pages through linked users and exports CSV', async () => {
    const { ctx } = setup();
    const Manage = ctx.routes.get('manage_cpoauth');
    for (let uid = 60; uid < 63; uid++) {
        ctx.oauth.seedBinding(`s${uid}`, uid);
        hydro.__users.set(uid, { _id: uid, uname: `user${uid}`, displayName: `学生${uid}`, school: '南京大学', studentId: `00${uid}`, major: uid === 60 ? '软件工程' : undefined, enrollmentYear: uid === 60 ? '2025' : undefined });
    }
    hydro.__users.get(61).displayName = '=HYPERLINK("http://evil")';
    hydro.__users.get(60).cpoauthData = {
        sub: 's60', syncedAt: new Date('2026-12-01T00:00:00Z'),
        linked: [{ platform: 'codeforces', uid: '', username: 'say "hi"' }],
        stats: {
            highestRating: 2500, highestResource: 'codeforces.com', totalContests: 40,
            accounts: [{ resource: 'codeforces.com', rating: 2100, maxRating: 2500 }],
        },
    };
    await ctx.oauth.coll.updateOne({ platform: 'cpoauth', id: 's62' }, {
        $set: {
            cpoauthLinkVersion: 'current-binding',
            cpoauthData: {
                linked: [{ platform: 'atcoder', uid: '', username: 'current-user' }],
                linkedSyncedAt: new Date('2026-12-02T00:00:00Z'),
                ratingUnavailable: { message: 'Link a Clist.by account to enable CP stats' },
            },
        },
    });

    const page = Object.assign(new Manage(), handlerBase(ctx));
    await page.get();
    assert.equal(page.response.template, 'hcb_registration/manage_cpoauth.html');
    assert.equal(page.response.body.total, 3);
    assert.equal(page.response.body.synced, 2);
    assert.equal(page.response.body.rows[0].sub, 's60');
    const zh = locale('zh');
    const html = render('hcb_registration/manage_cpoauth.html', page.response.body, { translate: (s) => zh[s] || s });
    assert.match(html, /有效绑定<strong>3<\/strong>/);
    assert.match(html, /<th>当前最高 Rating<\/th>/);
    assert.match(html, /2100 \(codeforces\.com\)/);
    assert.match(html, /Rating 暂不可用/);

    const csv = Object.assign(new Manage(), handlerBase(ctx, { request: { query: { format: 'csv' } } }));
    csv.translate = (key) => zh[key] || key;
    await csv.get();
    assert.match(csv.response.type, /^text\/csv/);
    assert.match(csv.response.disposition, /attachment/);
    const lines = (await buffer(csv.response.body)).toString().split('\r\n');
    assert.ok(lines[0].startsWith('﻿"UID"'));
    assert.match(lines[0], /"当前最高 Rating","当前最高 Rating 平台"/);
    assert.equal(lines.length, 5, 'header, three users, trailing newline');
    assert.equal(csv.response.headers['Cache-Control'], 'no-store');
    assert.equal(lines[1], '60,"user60","学生60","南京大学","0060","s60","Codeforces: say ""hi""",2100,"codeforces.com",40,"2026-12-01T00:00:00.000Z","","2026-12-01T00:00:00.000Z","","同步成功","软件工程","2025"');
    assert.match(lines[0], /"同步状态","专业","年级（入学年份）"$/);
    assert.ok(lines[2].includes(`"'=HYPERLINK(""http://evil"")"`), 'a cell starting with = is neutralised');
    assert.equal(lines[3], '62,"user62","学生62","南京大学","0062","s62","AtCoder: current-user",,"",,"2026-12-02T00:00:00.000Z","2026-12-02T00:00:00.000Z","","Rating 暂不可用。","需关联 Clist.by","",""');
});

test('CP sign-in only returns to the configured site', async () => {
    const { ctx, provider } = setup();
    ctx.oauth.seedBinding('r', 100);
    for (const [oauthRedirect, expected] of [
        ['/contest?p=1#scores', '/contest?p=1#scores'],
        ['https://oj.example.com/d/test', '/d/test'],
        ['https://example.org/', '/'],
        ['//example.org/', '/'],
        ['https://oj.example.com//example.org/', '/'],
        ['https://oj.example.com:8443/elsewhere', '/'],
        ['http://oj.example.com/other', '/'],
        ['http://[', '/'],
        [null, '/'],
    ]) {
        const result = await signIn(provider, ctx, 'good-r', { oauthRedirect });
        assert.equal(result.response.redirect, expected);
    }
});

test('callback and skip revalidate redirect targets saved before the upgrade', async () => {
    const { ctx, provider } = setup();
    ctx.oauth.seedBinding('return', 111);
    const { handler, url } = await authorize(provider, ctx);
    hydro.__tokens.get(url.searchParams.get('state')).next = 'https://example.org/';
    const result = await completeFrom(ctx, handler, 'good-return');
    assert.equal(result.response.redirect, '/');
    const Prompt = ctx.routes.get('registration_profile_cpoauth');
    const prompt = Object.assign(new Prompt(), handlerBase(ctx, {
        session: { cpoauthPromptNext: '//example.org' }, user: { _id: 113 },
    }));
    await prompt.postSkip();
    assert.equal(prompt.response.redirect, '/');
});

test('CP sign-in checks the account resolved by Hydro without changing other sign-in methods', async () => {
    const { ctx, provider } = setup();
    ctx.oauth.seedBinding('disabled', 150);
    hydro.__users.set(150, { disabled: true });
    await assert.rejects(signIn(provider, ctx, 'good-disabled'), hydro.BlacklistedError);
    await ctx.serial('auth/before-login', handlerBase(ctx), { hasPriv: () => false });
});

test('the admin list requires the site administrator privilege', async () => {
    const { ctx } = setup();
    const Manage = ctx.routes.get('manage_cpoauth');
    const page = Object.assign(new Manage(), handlerBase(ctx));
    const checks = [];
    page.checkPriv = (...args) => checks.push(...args);
    await page.prepare();
    assert.deepEqual(checks, [hydro.PRIV.PRIV_EDIT_SYSTEM]);
});

test('admin list paginates and CSV keeps both sync times and a warning for retained scores', async () => {
    const { ctx } = setup();
    for (let uid = 201; uid <= 251; uid++) {
        ctx.oauth.seedBinding(String(uid), uid);
        hydro.__users.set(uid, { _id: uid, uname: 'user' + uid });
    }
    await ctx.oauth.coll.updateOne({ platform: 'cpoauth', id: '251' }, {
        $set: { cpoauthData: {
            stats: { accounts: [{ resource: 'ac', rating: 1700 }] },
            syncedAt: new Date('2026-01-01Z'), linkedSyncedAt: new Date('2026-01-03Z'),
            ratingUnavailable: { message: 'Unavailable' },
        } },
    });
    const Manage = ctx.routes.get('manage_cpoauth');
    const admin = Object.assign(new Manage(), handlerBase(ctx));
    admin.request.query.page = '2';
    await admin.get();
    assert.equal(admin.response.body.pages, 2);
    assert.deepEqual(admin.response.body.rows.map((r) => r.uid), [251]);
    assert.equal(admin.response.body.rows[0].syncedAt.toISOString(), '2026-01-03T00:00:00.000Z');
    admin.request.query.format = 'csv';
    const batches = [];
    const loadRows = admin.rows.bind(admin);
    admin.rows = (bindings) => {
        batches.push(bindings.length);
        return loadRows(bindings);
    };
    await admin.get();
    assert.deepEqual(batches, [], 'no users loaded until the CSV stream is consumed');
    const lines = (await buffer(admin.response.body)).toString().trimEnd().split('\r\n');
    assert.deepEqual(batches, [50, 1]);
    assert.equal(lines.length, 52);
    assert.match(lines.at(-1), /1700.*2026-01-03.*2026-01-01.*Rating is unavailable/);
});

test('sync results are ordered by authorization start, including a legitimate rating drop', async () => {
    const { ctx } = setup();
    ctx.oauth.seedBinding('member', 50);
    const older = accountPage(ctx, 50);
    const newer = accountPage(ctx, 50);
    await older.postSync();
    await newer.postSync();
    const finish = async (page, rating, username) => {
        userinfoExtra = { cp_summary: { highest_rating: rating }, linked_accounts: [{ platform: 'luogu', username }] };
        await completeFrom(ctx, page, 'good-member');
        await page.get();
        return page.response.body.data;
    };
    const expected = await finish(newer, 2000, 'new');
    assert.deepEqual(await finish(older, 1000, 'old'), expected);
    await newer.postSync();
    assert.equal((await finish(newer, 1500, 'latest')).stats.highestRating, 1500);
    await newer.postSync();
    const result = await finish(newer, 'n/a', 'fresh');
    assert.equal(result.stats.highestRating, 1500);
    assert.equal(result.linked[0].username, 'fresh');
    assert.match(result.ratingUnavailable.message, /Invalid/);
});

test('a delayed result may only fill the other claim after a newer partial sync', async () => {
    const { ctx } = setup();
    ctx.oauth.seedBinding('member', 51);
    const older = accountPage(ctx, 51), newer = accountPage(ctx, 51);
    await older.postSync();
    await newer.postSync();
    userinfoExtra = { cp_summary: { highest_rating: 1999 } };
    await completeFrom(ctx, newer, 'good-member');
    userinfoExtra = { cp_summary: { highest_rating: 2000 }, linked_accounts: [{ platform: 'luogu', username: 'name' }] };
    await completeFrom(ctx, older, 'good-member');
    await newer.get();
    assert.equal(newer.response.body.data.stats.highestRating, 1999);
    assert.equal(newer.response.body.data.linked[0].username, 'name');
});

test('failed provider calls offer a new authorization without replaying the callback', async () => {
    const { ctx, provider } = setup();
    for (const link of [false, true]) {
        const handler = link ? await startLink(ctx, 90) : (await authorize(provider, ctx)).handler;
        const state = new URL(handler.response.redirect).searchParams.get('state');
        beforeUserInfo = () => { throw Object.assign(new Error(), { name: link ? 'TimeoutError' : 'TypeError' }); };
        const { response } = await complete(ctx, handler.session, handler.user, { state, code: 'good-member' }, { onerror() {} });
        assert.equal(response.status, link ? 504 : 503);
        assert.equal(response.body.retryLink, link);
        assert.equal(response.headers['Referrer-Policy'], link ? 'strict-origin' : 'no-referrer');
        assert.doesNotMatch(response.body.retryUrl, /callback/);
        assert.match(render(response.template, response.body), /Authorize again/);
        assert.ok(!hydro.__tokens.has(state));
        assert.equal((await ctx.oauth.list(90)).length, 0);
    }
});

test('a same-host HTTP request starts HTTPS before issuing a state', async () => {
    const { ctx, provider } = setup();
    const { url } = await authorize(provider, ctx, {}, { _id: 0 }, {
        request: { host: 'oj.example.com' }, context: { request: { secure: false } },
    });
    assert.equal(url.origin, 'https://oj.example.com');
    assert.equal(hydro.__tokens.size, 0);
});

test('orphan and duplicate bindings are separated before counting, paging and export', async () => {
    const { ctx } = setup();
    for (let i = 10; i < 62; i++) {
        ctx.oauth.seedBinding('orphan' + i, i);
        hydro.__users.delete(i);
    }
    ctx.oauth.seedBinding('first', 70);
    ctx.oauth.seedBinding('second', 70);
    ctx.oauth.seedBinding('only', 71);
    const Manage = ctx.routes.get('manage_cpoauth');
    const page = Object.assign(new Manage(), handlerBase(ctx));
    await page.get();
    assert.deepEqual(page.response.body.rows.map((r) => r.uid), [71]);
    assert.equal(page.response.body.total, 1);
    assert.equal(page.response.body.pages, 1);
    assert.equal(page.response.body.summary.orphan, 52);
    assert.equal(page.response.body.summary.duplicate, 2);
    page.request.query.format = 'csv';
    await page.get();
    const csv = (await buffer(page.response.body)).toString().trimEnd().split('\r\n');
    assert.equal(csv.length, 2);
    assert.match(csv[1], /^71,/);
    page.request.query = { status: 'orphan' };
    await page.get();
    assert.equal(page.response.body.pages, 2);
    assert.match(page.response.body.nextUrl, /status=orphan.*page=2/);
    assert.match(render(page.response.template, page.response.body), /I verified this binding/);
});

test('admin removal rechecks ownership and only removes a reviewed abnormal binding', async () => {
    const { ctx } = setup();
    ctx.oauth.seedBinding('missing', 18);
    hydro.__users.delete(18);
    const Manage = ctx.routes.get('manage_cpoauth');
    const page = Object.assign(new Manage(), handlerBase(ctx, { user: { _id: 3 } }));
    page.request.query = { status: 'orphan' };
    await page.get();
    const [r] = page.response.body.rows;
    page.request.body = { uid: r.uid, issue: r.issue, key: r.reviewKey };
    await assert.rejects(page.postResolve(), /Verify/);
    page.request.body.reviewed = 'yes';
    hydro.__users.set(18, { _id: 18 });
    await assert.rejects(page.postResolve(), /Verify/);
    assert.equal(await ctx.oauth.get('cpoauth', 'missing'), 18);
    hydro.__users.delete(18);
    await page.postResolve();
    assert.equal(await ctx.oauth.get('cpoauth', 'missing'), null);
    ctx.oauth.seedBinding('a', 19);
    ctx.oauth.seedBinding('b', 19);
    page.request.query = { status: 'duplicate' };
    await page.get();
    for (const [index, row] of page.response.body.rows.entries()) {
        page.request.body = { uid: row.uid, issue: row.issue, key: row.reviewKey, reviewed: 'yes' };
        if (index === 0) await page.postResolve();
        else await assert.rejects(page.postResolve(), /Verify/);
    }
    assert.equal((await ctx.oauth.list(19)).length, 1);
});

test('search, platform and status filters use the same ordering as the CSV including zero and null', async () => {
    const { ctx } = setup();
    for (let uid = 80; uid < 84; uid++) {
        ctx.oauth.seedBinding('s' + uid, uid);
        const stats = { highestRating: [0, null, 700, 1000][uid - 80], highestRatingIsCurrent: true, totalContests: 90 - uid };
        hydro.__users.set(uid, { _id: uid, uname: 'u' + uid, studentId: '00' + uid, school: '学校',
            cpoauthData: { sub: 's' + uid, stats, linked: [{ platform: uid === 83 ? 'luogu' : 'atcoder', username: 'x' }],
                syncedAt: new Date(2026, 1, uid) } });
    }
    const Manage = ctx.routes.get('manage_cpoauth');
    const page = Object.assign(new Manage(), handlerBase(ctx));
    const query = { q: '学校', platform: 'ATCODER', status: 'success', sort: 'rating', order: 'desc' };
    page.request.query = query;
    await page.get();
    assert.deepEqual(page.response.body.rows.map((r) => r.uid), [82, 80, 81]);
    query.format = 'csv';
    await page.get();
    const csv = (await buffer(page.response.body)).toString().trimEnd().split('\r\n');
    assert.deepEqual(csv.slice(1).map((line) => line.split(',')[0]), ['82', '80', '81']);
    delete query.format;
    for (const [sort, uids] of [['contests', [80, 81, 82]], ['time', [82, 81, 80]]]) {
        query.sort = sort;
        await page.get();
        assert.deepEqual(page.response.body.rows.map((r) => r.uid), uids);
    }
    query.q = '００８１';
    await page.get();
    assert.equal(page.response.body.rows[0].uid, 81);
});

test('sync failure and missing linked accounts remain visible after a page refresh', async () => {
    const { ctx } = setup();
    ctx.oauth.seedBinding('member', 52);
    const page = accountPage(ctx, 52);
    for (const failed of [false, true]) {
        userinfoFailure = failed;
        userinfoExtra = { cp_summary: { highest_rating: 1200 } };
        await page.postSync();
        await completeFrom(ctx, page, 'good-member');
        await page.get();
        await page.get();
        assert.equal(page.response.body.status, failed ? 'failed' : 'partial');
        assert.equal(page.response.body.data.stats.highestRating, 1200);
        assert.equal(page.response.body.syncWarning, null);
        const html = render(page.response.template, page.response.body);
        assert.match(html, failed ? /sync failed/i : /were not refreshed/);
    }
});

test('subpath deployments keep login, binding and sync destinations under the configured site', async () => {
    global.__serverUrl = 'https://oj.example.com/oj/';
    const { ctx, provider } = setup();
    ctx.oauth.seedBinding('r', 123);
    for (const [oauthRedirect, expected] of [['/home/security', '/oj/home/security'], ['/oj/a', '/oj/a'], [null, '/oj/']]) {
        const result = await signIn(provider, ctx, 'good-r', { oauthRedirect });
        assert.equal(result.response.redirect, expected);
    }
    const link = await startLink(ctx, 125);
    assert.equal((await completeFrom(ctx, link, 'good-other')).response.redirect, '/oj/register-profile/cp');
    const page = accountPage(ctx, 125);
    await page.postSync();
    assert.equal((await completeFrom(ctx, page, 'good-other')).response.redirect, '/oj/register-profile/cp');
});

test('incomplete summaries retain the previous rating, count, and timestamp without blocking valid links', async () => {
    const { ctx } = setup();
    ctx.oauth.seedBinding('member', 75);
    const page = accountPage(ctx, 75);
    const sync = async (summary, username) => {
        userinfoExtra = { cp_summary: summary, linked_accounts: [{ platform: 'luogu', username }] };
        await page.postSync();
        await completeFrom(ctx, page, 'good-member');
        await page.get();
        return page.response.body.data;
    };
    const old = await sync({ highest_rating: 2200, total_contests: 12 }, 'old');
    for (const summary of [
        { accounts: [{ resource: 'missing', n_contests: 1 }] },
        { accounts: [{ resource: 'known', rating: 900 }, { rating: 2300 }] },
        { accounts: [{ resource: 'known', rating: 1600, totalContests: 'n/a' }] },
        { total_contests: 16 },
    ]) {
        const result = await sync(summary, 'new');
        assert.equal(result.linked[0].username, 'new');
        assert.deepEqual(result.stats, old.stats);
        assert.deepEqual(result.syncedAt, old.syncedAt);
        assert.ok(result.ratingUnavailable);
    }
});

test('an oversized provider response offers retry and revokes an access-only token', async () => {
    const { ctx, provider } = setup();
    refreshToken = undefined;
    userinfoResponse = Response.json({ sub: 'member', message: 'x'.repeat(1024 * 1024) });
    const { handler, url } = await authorize(provider, ctx);
    const { response } = await complete(ctx, handler.session, handler.user, {
        state: url.searchParams.get('state'), code: 'good-member',
    }, { onerror() {} });
    assert.equal(response.status, 503);
    assert.match(render(response.template, response.body), /Authorize again/);
    assert.equal(handler.session.uid, undefined);
    assert.equal(calls.length, 3);
    assert.ok(calls.every((call) => call.redirect === 'error'));
    const revoke = calls.at(-1);
    assert.equal(revoke.body.token_type_hint, 'access_token');
    assert.equal(revoke.body.token, 'at-member');
});

test('a normal sync repairs a malformed historical snapshot on the same binding', async () => {
    const { ctx } = setup();
    ctx.oauth.seedBinding('member', 75);
    await ctx.oauth.coll.updateOne({ platform: 'cpoauth', id: 'member' }, {
        $set: { cpoauthData: 'invalid prior data' },
    });
    const page = accountPage(ctx, 75);
    userinfoExtra = { cp_summary: { highest_rating: 2200 }, linked_accounts: [{ platform: 'luogu', uid: '42' }] };
    await page.postSync();
    await completeFrom(ctx, page, 'good-member');
    await page.get();
    assert.equal(page.response.body.data.stats.highestRating, 2200);
    assert.deepEqual(page.response.body.data.linked.map((account) => account.uid), ['42']);
    assert.equal(page.response.body.status, 'success');
});
