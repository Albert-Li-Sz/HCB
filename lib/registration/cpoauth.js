const { createHash, randomBytes } = require('node:crypto');
const { applyCpManage, presentContestData, syncStatus, STATUS } = require('./cpoauth-manage');
const {
    BadRequestError, BlacklistedError, ForbiddenError, Handler, PRIV, SystemModel, TokenModel, UserModel,
} = require('hydrooj');
const {
    describeFields, normalizeCpData,
} = require('./cpdata');
const {
    PLATFORM, DATA_FIELD, ensureIndexes, bindingsForUser, reserveLink, finishLink,
    cancelLink, unlinkAll, bindingFilter, snapshotForBinding, nextSync, saveSnapshot,
} = require('./cpoauth-store');

const ISSUER = 'https://www.cpoauth.com';
const AUTHORIZE_URL = `${ISSUER}/oauth/authorize`;
const TOKEN_URL = `${ISSUER}/api/oauth/token`;
const USERINFO_URL = `${ISSUER}/api/oauth/userinfo`;
const REVOKE_URL = `${ISSUER}/api/oauth/revoke`;
const STATE_TTL_SECONDS = 600;
const REQUEST_TIMEOUT_MS = 10000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const PROMPT_TEMPLATE = 'hcb_registration/registration_profile_cpoauth.html';
const MINE_TEMPLATE = 'hcb_registration/registration_profile_cp.html';
const kLoginAuthorization = Symbol('CP OAuth login authorization');

class CpOAuthError extends BadRequestError {
    name = 'CpOAuthError';

    constructor(message, ...params) {
        super(...params);
        this.msg = () => message;
    }
}

class CpOAuthNotLinkedError extends ForbiddenError {
    name = 'CpOAuthNotLinkedError';
    nolog = true;

    constructor() {
        super();
        this.msg = () => 'This CP OAuth account is not linked to a local account. Register first, or sign in and link CP OAuth in Security.';
    }
}

class CpServiceError extends CpOAuthError {
    name = 'CpServiceError';
    nolog = true;

    constructor(timeout) {
        super(timeout ? 'CP OAuth timed out. Start authorization again.'
            : 'CP OAuth is temporarily unavailable. Try again later.');
        this.code = timeout ? 504 : 503;
    }
}

const LOG_PREFIX = '[hydro-registration-profile]';
const NOT_SET_UP = 'CP OAuth sign-in is not set up on this site yet. Please contact the administrator.';
const EXPIRED = 'CP OAuth sign-in has expired. Please try again.';
const UNLINK_FIRST = 'Unlink your current CP OAuth account before linking another.';
const BINDING_CHANGED = 'Your CP OAuth binding changed. Start again.';
const SYNC_FAILED = 'CP OAuth sync failed. Previously synced data is still available.';
const SYNC_PARTIAL = 'Some CP OAuth data is unavailable. Previously synced values are shown where available.';
const SYNC_WRONG_ACCOUNT = 'Sign in to the CP OAuth account already linked to sync its contest data.';
const SYNC_NEEDS_BINDING = 'Link exactly one CP OAuth account before syncing contest data.';

/** Only explicit loopback hosts can use HTTP with CP OAuth. */
function siteUrl(raw) {
    if (typeof raw !== 'string') return null;
    let url;
    try {
        url = new URL(raw.trim());
    } catch {
        return null;
    }
    const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((!localHttp && url.protocol !== 'https:') || !url.hostname || url.username || url.password
        || url.href.includes('?') || url.href.includes('#')) return null;
    return url.href.endsWith('/') ? url.href : `${url.href}/`;
}

/** The redirect URI to register at CP OAuth, or null while `server.url` cannot produce one. */
function callbackUrl(raw) {
    const base = siteUrl(raw);
    return base && `${base}oauth/${PLATFORM}/callback`;
}

// Hydro copies the requested post-login destination into the session. Validate
// both before saving state and when consuming state issued by older versions.
function loginDestination(value, fallback) {
    const site = siteUrl(SystemModel.get('server.url'));
    if (!site) return fallback;
    const base = new URL(site);
    function localPath(path) {
        const prefix = base.pathname.slice(0, -1);
        return path === prefix || path.startsWith(base.pathname) ? path : prefix + path;
    }
    if (typeof value !== 'string' || !value.trim()) return localPath(fallback);
    try {
        const target = new URL(value, site);
        if (target.origin !== base.origin || target.username || target.password
            || !target.pathname.startsWith('/') || target.pathname.startsWith('//')) return localPath(fallback);
        return localPath(target.pathname) + target.search + target.hash;
    } catch {
        return localPath(fallback);
    }
}

// Logs once per server.url value, so a wrong setting is reported without flooding the log.
let reportedFor;
function checkSiteUrl() {
    const raw = SystemModel.get('server.url');
    const redirectUri = callbackUrl(raw);
    if (raw !== reportedFor) {
        reportedFor = raw;
        if (redirectUri) {
            console.info(`${LOG_PREFIX} CP OAuth callback URL: ${redirectUri}`);
        } else {
            console.warn(`${LOG_PREFIX} CP OAuth is hidden: server.url must be an HTTPS site address `
                + 'such as https://oj.example.com/ (HTTP is only supported on loopback). '
                + 'Set it in System Settings, then register <server.url>oauth/cpoauth/callback as the CP OAuth callback URL.');
        }
    }
    return redirectUri;
}

async function fetchJson(url, options) {
    try {
        const response = await fetch(url, {
            ...options, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (response.status >= 500 || response.status === 429) {
            await response.body?.cancel();
            throw new CpServiceError(response.status === 504);
        }
        if (!response.body) return { ok: response.ok, data: null };
        // Limit decoded bytes too, since the HTTP length may describe compressed data.
        const chunks = [];
        let bytes = 0;
        for await (const chunk of response.body) {
            bytes += chunk.byteLength;
            if (bytes > MAX_RESPONSE_BYTES) throw new CpServiceError(false);
            chunks.push(chunk);
        }
        const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)));
        return { ok: response.ok, data };
    } catch (error) {
        if (error instanceof CpServiceError) throw error;
        throw new CpServiceError(error?.name === 'TimeoutError' || error?.name === 'AbortError');
    }
}

function postForm(url, fields) {
    return fetchJson(url, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields),
    });
}

function isConfigured(config) {
    return config?.enabled === true && typeof config.clientId === 'string' && !!config.clientId.trim()
        && typeof config.clientSecret === 'string' && !!config.clientSecret.trim();
}

function browserCookieName(handler) {
    return handler.context?.request?.secure ? '__Host-hydro-cpoauth' : 'hydro-cpoauth';
}

// The browser cookie proving possession of state is host-only. Start on the
// callback host, without copying session identifiers or replaying a POST there.
function moveToCallbackHost(handler, redirectUri, operation, next) {
    const host = handler.request.host?.toLowerCase();
    const target = new URL(redirectUri);
    const port = target.port || (target.protocol === 'https:' ? 443 : 80);
    const insecure = target.protocol === 'https:' && handler.context?.request?.secure === false;
    if (!insecure && (!host || host === target.host || host === `${target.hostname}:${port}`)) return false;
    if (handler.request.query?.cpoauthCanonical === '1') throw new CpOAuthError(NOT_SET_UP);
    if (operation === 'login') {
        const login = new URL('login', target);
        login.searchParams.set('redirect', next);
        login.searchParams.set('cpoauthCanonical', '1');
        handler.response.redirect = login.href;
    } else {
        const page = operation === 'sync' || next.endsWith('/register-profile/cp')
            ? 'register-profile/cp' : 'home/security';
        handler.response.redirect = new URL(`../../${page}`, target).href;
    }
    return true;
}

async function beginAuthorization(handler, config, operation, destination, binding = null) {
    const redirectUri = checkSiteUrl();
    if (!redirectUri) throw new CpOAuthError(NOT_SET_UP);
    if (operation !== 'login') handler.checkPriv(PRIV.PRIV_USER_PROFILE);
    const next = loginDestination(destination, handler.url('homepage'));
    if (moveToCallbackHost(handler, redirectUri, operation, next)) return;
    const sessionId = handler.session._id || null;
    // Hydro also accepts session IDs from headers and query parameters. The
    // independent HTTP-only cookie identifies the browser that started OAuth.
    if (sessionId && handler.request.cookies?.get('sid') !== sessionId) throw new CpOAuthError(EXPIRED);
    const cookieName = browserCookieName(handler);
    let browserNonce = handler.request.cookies.get(cookieName);
    if (!browserNonce || !/^[a-zA-Z0-9_-]{43}$/.test(browserNonce)) {
        browserNonce = randomBytes(32).toString('base64url');
        handler.request.cookies.set(cookieName, browserNonce, {
            httpOnly: true, sameSite: 'lax', secure: cookieName.startsWith('__Host-'), path: '/',
        });
    }
    // Hydro assigns the session ID only when it sends the first redirect. Seed
    // a server-side nonce so even a first-time visitor can prove that session.
    if (!sessionId) handler.session.cpoauthSessionNonce = browserNonce;
    if (handler.session.oauthBind === PLATFORM) handler.session.oauthBind = null;
    const verifier = randomBytes(32).toString('base64url');
    const sequence = binding ? await nextSync(handler.ctx, binding) : null;
    if (binding && !sequence) throw new CpOAuthError(BINDING_CHANGED);
    const [state, token] = await TokenModel.add(TokenModel.TYPE_OAUTH, STATE_TTL_SECONDS, {
        platform: PLATFORM,
        operation,
        uid: handler.user._id,
        sessionId,
        browserNonce,
        verifier,
        next,
        redirectUri,
        binding: binding ? bindingFilter(binding) : null,
        sequence,
    });
    if (operation === 'link') {
        try {
            if (!(await reserveLink(handler.ctx, token))) throw new CpOAuthError(UNLINK_FIRST);
        } catch (error) {
            await TokenModel.del(state, TokenModel.TYPE_OAUTH);
            throw error;
        }
    }
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: operation === 'sync' ? 'openid cp:linked cp:summary' : 'openid',
        state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
    }).toString();
    handler.response.redirect = url.toString();
}

async function consumeAuthorization(handler, state) {
    const { _id: sessionId, cpoauthSessionNonce: sessionNonce } = handler.session;
    const browserNonce = handler.request.cookies?.get(browserCookieName(handler));
    if (typeof state !== 'string' || !state || typeof sessionId !== 'string' || !sessionId
        || handler.request.cookies?.get('sid') !== sessionId || !browserNonce) {
        throw new CpOAuthError(EXPIRED);
    }
    const sessions = [{ sessionId }];
    if (sessionNonce === browserNonce) sessions.push({ sessionId: null });
    const token = await TokenModel.coll.findOneAndDelete({
        _id: state,
        platform: PLATFORM,
        tokenType: TokenModel.TYPE_OAUTH,
        uid: handler.user._id,
        browserNonce,
        expireAt: { $gt: new Date() },
        $or: sessions,
    });
    if (!token) throw new CpOAuthError(EXPIRED);
    if (token.sessionId === null) handler.session.cpoauthSessionNonce = null;
    return token;
}

async function exchangeUserInfo(config, authorization, { code, error }) {
    if (error === 'access_denied') throw new CpOAuthError('CP OAuth authorization was cancelled.');
    if (error || typeof code !== 'string' || !code) {
        throw new CpOAuthError('CP OAuth sign-in failed: {0}', String(error || 'missing code'));
    }
    const token = await postForm(TOKEN_URL, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: authorization.redirectUri,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code_verifier: authorization.verifier,
    });
    if (!token.ok || typeof token.data?.access_token !== 'string' || !token.data.access_token) {
        throw new CpOAuthError('CP OAuth sign-in failed: {0}', String(token.data?.error || 'token request failed'));
    }

    let response;
    let info;
    try {
        response = await fetchJson(USERINFO_URL, {
            headers: { Accept: 'application/json', Authorization: `Bearer ${token.data.access_token}` },
        });
        info = response.data;
    } finally {
        const refreshToken = typeof token.data.refresh_token === 'string' && token.data.refresh_token;
        postForm(REVOKE_URL, {
            token: refreshToken || token.data.access_token,
            token_type_hint: refreshToken ? 'refresh_token' : 'access_token',
            client_id: config.clientId,
            client_secret: config.clientSecret,
        }).catch(() => { });
    }
    const sub = typeof info?.sub === 'string' && info.sub.trim() ? info.sub
        : Number.isSafeInteger(info?.sub) ? String(info.sub) : '';
    if (!response.ok || !sub) throw new CpOAuthError('CP OAuth sign-in failed: {0}', 'userinfo request failed');
    return { sub, info };
}

// Logged once per process: which fields CP OAuth returned (names only), to confirm the format.
let fieldsReported = false;
function reportFields(info, data) {
    if (fieldsReported) return;
    fieldsReported = true;
    const found = data
        ? `linked accounts: ${data.linked ? data.linked.length : 'none'}, stats: ${data.stats ? 'yes' : 'none'}`
        : 'no linked-account or stats fields recognised; stored data left unchanged';
    console.info(`${LOG_PREFIX} CP OAuth userinfo fields: ${describeFields(info)} (${found})`);
}

async function completeLink(ctx, config, authorization, args) {
    try {
        const { sub } = await exchangeUserInfo(config, authorization, args);
        const result = await finishLink(ctx, authorization, sub);
        if (result === 'already-owned') throw new CpOAuthError('Already bound to another account');
        if (result === 'expired') throw new CpOAuthError(BINDING_CHANGED);
    } catch (error) {
        await cancelLink(ctx, authorization).catch(() => { });
        throw error;
    }
}

async function completeSync(ctx, config, authorization, args) {
    const { binding } = authorization;
    try {
        if (!(await ctx.oauth.coll.findOne(binding))) return BINDING_CHANGED;
        const { sub, info } = await exchangeUserInfo(config, authorization, args);
        if (sub !== binding.id) return SYNC_WRONG_ACCOUNT;
        const data = normalizeCpData(info);
        reportFields(info, data);
        const result = await saveSnapshot(ctx, binding, data, authorization.sequence);
        if (!result) return BINDING_CHANGED;
        if (result === 'obsolete') return 'A newer sync has already completed.';
        if (!data) return SYNC_FAILED;
        return data.ratingUnavailable || (data.linked && data.stats) ? null : SYNC_PARTIAL;
    } catch (error) {
        if (args.error === 'access_denied') return 'CP OAuth authorization was cancelled.';
        await saveSnapshot(ctx, binding, null, authorization.sequence).catch(() => {});
        console.warn(`${LOG_PREFIX} Could not sync CP OAuth contest data: ${error.name}`);
        return SYNC_FAILED;
    }
}

/**
 * Registers CP OAuth as a Hydro login method. It never registers new users and never
 * uses the CP OAuth e-mail address: an account must be linked first, and sign-in then
 * works through the stable CP OAuth account ID (`sub`).
 */
function applyCpOAuth(ctx, config, profiles) {
    if (!isConfigured(config)) return;
    const syncData = config.syncCompetitiveData !== false;
    // Report the callback URL (or the problem) when the plugin loads, and again whenever server.url changes.
    reportedFor = undefined;
    checkSiteUrl();
    ensureIndexes(ctx).catch((error) => {
        console.warn(`${LOG_PREFIX} Could not create CP OAuth indexes: ${error.message}`);
    });

    ctx.oauth.provide(PLATFORM, {
        text: 'Login with CP OAuth',
        name: 'CP OAuth',
        canRegister: false,
        // Hydro reads this on every request to build the login and link buttons.
        get hidden() {
            return !checkSiteUrl();
        },
        async get() {
            const next = this.session.oauthRedirect;
            this.session.oauthRedirect = null;
            await beginAuthorization(this, config, 'login', next);
        },
        async callback(args) {
            const login = this[kLoginAuthorization];
            if (!login) throw new CpOAuthError(EXPIRED);
            const { sub } = await exchangeUserInfo(config, login.authorization, args);
            const uid = await this.ctx.oauth.get(PLATFORM, sub);
            if (uid == null) throw new CpOAuthNotLinkedError();
            if (!Number.isSafeInteger(uid) || uid <= 0
                || !(await UserModel.coll.findOne({ _id: uid }, { projection: { _id: 1 } }))) {
                const error = new CpOAuthNotLinkedError();
                error.orphan = true;
                throw error;
            }
            login.uid = uid;
            // Let Hydro establish the session for the bound identity. Its e-mail
            // fallback must also stop if a binding was removed during the exchange.
            return {
                _id: sub,
                get email() {
                    throw new CpOAuthNotLinkedError();
                },
            };
        },
    });

    ctx.on('handler/before/OauthCallback#get', async (handler) => {
        if (handler.args.type !== PLATFORM) return;
        handler.response.addHeader('Cache-Control', 'no-store');
        handler.response.addHeader('Referrer-Policy', 'no-referrer');
        // A lab may share one public address. Keep an aggregate guard and
        // charge individual callbacks only after verifying the browser and state.
        await handler.limitRate('cpoauth_callback_ip', 60, 600, '{{ip}}');
        const authorization = await consumeAuthorization(handler, handler.args.state);
        handler.cpOperation = authorization.operation;
        const rateKey = authorization.uid > 0 ? 'cp-user:{{user}}'
            : `cp-browser:${createHash('sha256').update(authorization.browserNonce).digest('hex')}`;
        await handler.limitRate('cpoauth_callback', 60, 5, rateKey);
        if (authorization.operation === 'login') {
            // Hydro also limits OAuth login callbacks. Use the same key on this
            // one handler, leaving other providers and their limits alone.
            const { limitRate } = handler;
            handler[kLoginAuthorization] = { authorization, limitRate };
            handler.limitRate = function (op, period, max, key) {
                return limitRate.call(this, op, period, max, op === 'oauth_callback' ? key ?? rateKey : key);
            };
            handler.session.oauthBind = null;
            handler.session.oauthRedirect = loginDestination(authorization.next, handler.url('homepage'));
            return;
        }
        handler.checkPriv(PRIV.PRIV_USER_PROFILE);
        if (authorization.operation === 'link') {
            await completeLink(ctx, config, authorization, handler.args);
            if (syncData) {
                handler.session.cpLinkSuccess = { uid: handler.user._id, next: authorization.next, until: Date.now() + 600000 };
                handler.response.redirect = loginDestination(handler.url('registration_profile_cp'), handler.url('homepage'));
                return 'after';
            }
        } else if (authorization.operation === 'sync' && syncData) {
            handler.session.cpoauthSyncWarning = await completeSync(ctx, config, authorization, handler.args);
        } else {
            throw new CpOAuthError(EXPIRED);
        }
        handler.response.redirect = loginDestination(authorization.next, handler.url('homepage'));
        return 'after';
    });

    // Match Hydro's password sign-in check for the account resolved by Hydro.
    ctx.on('auth/before-login', (handler, account) => {
        const login = handler[kLoginAuthorization];
        if (!login) return;
        if (login.uid !== account._id) throw new CpOAuthNotLinkedError();
        if (!account.hasPriv(PRIV.PRIV_USER_PROFILE)) {
            throw new BlacklistedError(account.uname, account.banReason);
        }
    });

    const clearCoreLogin = (handler) => {
        if (!handler[kLoginAuthorization]) return;
        handler.limitRate = handler[kLoginAuthorization].limitRate;
        delete handler[kLoginAuthorization];
        handler.session.oauthBind = null;
        handler.session.oauthRedirect = null;
    };
    ctx.on('handler/after/OauthCallback#get', clearCoreLogin);
    ctx.on('handler/error/OauthCallback', (handler, error) => {
        const next = handler[kLoginAuthorization]?.authorization.next;
        clearCoreLogin(handler);
        if (error instanceof CpServiceError) {
            const login = handler.cpOperation === 'login';
            console.warn(`${LOG_PREFIX} CP OAuth ${handler.cpOperation} unavailable (${error.code})`);
            handler.onerror = async function () {
                // A binding retry uses a same-site POST. Keep the callback path and
                // parameters private while allowing the browser to send its origin.
                if (!login) this.response.addHeader('Referrer-Policy', 'strict-origin');
                this.response.status = error.code;
                this.response.template = 'hcb_registration/registration_profile_cpoauth_denied.html';
                this.response.body = {
                    error: { message: error.msg(), code: error.code, name: error.name },
                    retryUrl: loginDestination(login ? this.url('user_oauth', { type: PLATFORM, query: { redirect: next } })
                        : this.url('home_security'), this.url('homepage')),
                    retryLink: !login,
                };
            };
            return;
        }
        if (!(error instanceof CpOAuthNotLinkedError)) return;
        const onerror = handler.onerror;
        handler.onerror = async function (err) {
            await onerror.call(this, err);
            const canRegister = SystemModel.get('server.login') !== false && this.user.hasPriv(PRIV.PRIV_REGISTER_USER);
            const sitePath = (url) => loginDestination(url, this.url('homepage'));
            const securityUrl = sitePath(this.url('home_security'));
            const { error: details } = this.response.body;
            if (error.orphan) {
                details.message = 'The linked local account no longer exists. Contact an administrator to review this binding.';
            } else if (this.user._id) {
                details.message = 'This CP OAuth account is not linked. Link it in Security before using it to sign in.';
            } else if (!canRegister) {
                details.message = 'This CP OAuth account is not linked. Registration is closed. Sign in with an existing account or contact the administrator to register.';
            }
            this.response.status = 403;
            this.response.template = 'hcb_registration/registration_profile_cpoauth_denied.html';
            this.response.body = {
                error: details,
                registerUrl: !error.orphan && !this.user._id && canRegister ? sitePath(this.url('user_register')) : null,
                loginUrl: this.user._id ? null : sitePath(this.url('user_login', { query: { redirect: securityUrl } })),
                securityUrl: this.user._id ? securityUrl : null,
            };
        };
    });

    ctx.on('handler/before/HomeSecurity#post', (handler) => {
        if (handler.args.platform !== PLATFORM) return;
        // Let Hydro dispatch the operation to the stock method names, including aliases.
        handler.postLinkAccount = () => beginAuthorization(handler, config, 'link', handler.url('home_security'));
        handler.postUnlinkAccount = async () => {
            await unlinkAll(ctx, handler.user._id);
            if (handler.session.oauthBind === PLATFORM) handler.session.oauthBind = null;
            handler.session.cpoauthSyncWarning = null;
            handler.session.cpLinkSuccess = null;
            handler.back();
        };
    });

    if (syncData) {
        applyDataPages(ctx, config);
        applyCpManage(ctx, profiles);
    }

    if (config.promptAfterRegister === false) return;

    class CpOAuthPromptHandler extends Handler {
        // Hydro saves sessions with $set, so a deleted key would come back; clear it with null instead.
        next() {
            return loginDestination(this.session.cpoauthPromptNext, this.url('homepage'));
        }

        async get() {
            const linked = (await bindingsForUser(this.ctx, this.user._id)).length;
            if (linked || !this.ctx.oauth.providers[PLATFORM] || !checkSiteUrl()) {
                this.response.redirect = this.next();
                this.session.cpoauthPromptNext = null;
                return;
            }
            this.response.template = PROMPT_TEMPLATE;
            this.response.body = { next: this.next() };
            this.response.addHeader('Cache-Control', 'no-store');
        }

        async postLink() {
            await beginAuthorization(this, config, 'link', this.next());
            this.session.cpoauthPromptNext = null;
        }

        async postSkip() {
            this.response.redirect = this.next();
            this.session.cpoauthPromptNext = null;
        }
    }

    ctx.Route('registration_profile_cpoauth', '/register-profile/cpoauth', CpOAuthPromptHandler, PRIV.PRIV_USER_PROFILE);

    // After a successful sign-up, show the link prompt before going on to Hydro's usual page.
    ctx.on('handler/after/UserRegisterWithCode#post', (handler) => {
        // Hydro's successfulAuth updates the session, not handler.user, during this request.
        if (handler.request.json || !handler.response.redirect || !(handler.session.uid > 1)) return;
        if (handler.tdoc?.identity?.platform === PLATFORM || !checkSiteUrl()) return;
        handler.session.cpoauthPromptNext = handler.response.redirect;
        handler.response.redirect = loginDestination(handler.url('registration_profile_cpoauth'), handler.url('homepage'));
    });
}

/** "My contest accounts" for the signed-in user. */
function applyDataPages(ctx, config) {
    class CpMineHandler extends Handler {
        async get() {
            const bindings = await bindingsForUser(this.ctx, this.user._id);
            const binding = bindings.length === 1 ? bindings[0] : null;
            const legacy = binding && !binding.cpoauthLinkVersion
                ? await UserModel.coll.findOne({ _id: this.user._id }, { projection: { [DATA_FIELD]: 1 } }) : null;
            const data = binding ? presentContestData(snapshotForBinding(binding, binding[DATA_FIELD], legacy?.[DATA_FIELD])) : null;
            const status = syncStatus(data, binding?.cpoauthLastSync);
            const prompt = this.session.cpLinkSuccess;
            const justLinked = !!binding && prompt?.uid === this.user._id && prompt.until > Date.now();
            this.response.template = MINE_TEMPLATE;
            this.response.body = {
                linked: !!bindings.length,
                canSync: !!binding,
                available: !!checkSiteUrl(),
                data, status, statusLabel: STATUS[status], justLinked,
                lastAttempt: binding?.cpoauthLastSync || null,
                continueUrl: justLinked ? loginDestination(prompt.next, this.url('homepage')) : null,
                syncWarning: this.session.cpoauthSyncWarning,
            };
            if (this.session.cpoauthSyncWarning) this.session.cpoauthSyncWarning = null;
            if (prompt) this.session.cpLinkSuccess = null;
            this.response.addHeader('Cache-Control', 'no-store');
        }

        async postLink() {
            await beginAuthorization(this, config, 'link', this.url('registration_profile_cp'));
        }

        async postSync() {
            const bindings = await bindingsForUser(this.ctx, this.user._id);
            if (bindings.length !== 1) throw new CpOAuthError(SYNC_NEEDS_BINDING);
            await beginAuthorization(this, config, 'sync', this.url('registration_profile_cp'), bindings[0]);
        }
    }

    ctx.Route('registration_profile_cp', '/register-profile/cp', CpMineHandler, PRIV.PRIV_USER_PROFILE);
    ctx.injectUI('UserDropdown', 'registration_profile_cp', { icon: 'user', displayName: 'My contest accounts' },
        PRIV.PRIV_USER_PROFILE, () => !!checkSiteUrl());
}

module.exports = {
    applyCpOAuth, callbackUrl, isConfigured, PLATFORM, siteUrl, loginDestination,
};
