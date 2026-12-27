const { Handler, PRIV } = require('hydrooj');
const { privateFormHeaders } = require('./manage-common');
const { loginDestination } = require('./cpoauth');
const { majorOptions, majorAliases, normalizeMajor } = require('./majors');
const { yearOptions, normalizeYear } = require('./enrollment');
const { RegistrationProfileError, parseImportGender } = require('./profile');
const { FIELDS, canFill, describeProfile, STALE } = require('./profile-store');
const { submitProfile, decideRequest, requestList } = require('./profile-requests');

const MINE = 'registration_profile_mine';
const kSignedIn = Symbol('profileLogin');

function prompt(handler, uid, next) {
    const path = loginDestination(next, handler.url('homepage'));
    handler.session.registrationNext = { uid, domainId: handler.args.domainId, path, until: Date.now() + 1800000 };
    handler.response.redirect = handler.url(MINE);
}

function destination(handler) {
    const next = handler.session.registrationNext;
    if (!next || next.uid !== handler.user._id || next.domainId !== handler.args.domainId || next.until < Date.now()) return '';
    return loginDestination(next.path, handler.url('homepage'));
}

function applyPersonalPage(ctx, store, mode = 'profile') {
    const requiresProfile = (user) => mode === 'required' && !user.hasPriv?.(PRIV.PRIV_EDIT_SYSTEM);

    // These prompts run outside any contest context. Exempt only a staff-marked
    // account or a completed provisioning claim in this domain. Registration
    // still verifies the claim for the specific contest independently.
    async function competitionAccount(domain, user) {
        if (domain && user._udoc?.contestMode === domain) return true;
        if (!domain || !user.uname || !/^hcb-lab\.[a-f0-9]{36}@contest\.invalid$/.test(user.mail)) return false;
        const claim = await ctx.db.collection('hcb.lab.account-claims').findOne({
            domain, uid: user._id, mail: user.mail, joined: true,
        }, { projection: { tid: 1 } });
        return !!claim?.tid && claim._id === domain + '/' + claim.tid + '/' + user.uname.trim().toLowerCase();
    }

    async function mine(h) {
        const uid = h.user._id;
        const row = (await store.load(h.args.domainId, [uid])).get(uid);
        if (!row) throw new RegistrationProfileError(STALE);
        return row;
    }

    async function renderPage(h, formError, editing = false) {
        const [profile, list, pending] = await Promise.all([
            mine(h), requestList(store, h, true),
            store.requests.findOne({ uid: h.user._id, domainId: h.args.domainId, status: 'pending' }),
        ]);
        const changing = profile.locked && !pending && (formError ? editing : h.request.query.change === '1');
        const fields = FIELDS.filter((k) => changing ? !canFill(profile, k) : canFill(profile, k));
        const values = {};
        // Rebuild from the current lock and user, never from posted IDs or old values.
        if (formError && changing === editing) {
            const body = h.request.body;
            for (const key of fields) {
                if (key === 'major') values.major = normalizeMajor(body.major);
                else if (key === 'enrollmentYear') values.enrollmentYear = normalizeYear(body.enrollmentYear);
                else if (key === 'gender') values.gender = parseImportGender(body.gender);
                else if (typeof body[key] === 'string') values[key] = body[key].slice(0, key === 'school' ? 100 : 64);
            }
            if (changing && typeof body.reason === 'string') values.reason = body.reason.slice(0, 300);
        }
        h.response.template = 'hcb_registration/registration_profile_mine.html';
        h.response.body = {
            profile, fields, changing, pending: !!pending, ...list, formError, values,
            required: requiresProfile(h.user) && !!profile.missing.length && !await competitionAccount(h.args.domainId, h.user),
            next: destination(h),
            ...(fields.includes('major') ? { majorOptions, majorAliases } : {}),
            ...(fields.includes('enrollmentYear') ? { yearOptions: yearOptions() } : {}),
        };
    }

    async function submit(h, editing) {
        try {
            await submitProfile(store, h, editing);
        } catch (error) {
            if (!(error instanceof RegistrationProfileError) || h.request.json || h.request.method !== 'post') throw error;
            h.response.status = 400;
            return renderPage(h, error.msg(), editing);
        }
        const next = destination(h);
        if (!editing && next && !(await mine(h)).missing.length) {
            h.session.registrationNext = null;
            h.response.redirect = next;
        } else h.response.redirect = h.url(MINE);
    }

    class MyRegistrationProfileHandler extends Handler {
        async prepare() {
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            privateFormHeaders(this.response);
        }

        async get() {
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            this.response.addHeader('Cache-Control', 'no-store');
            await renderPage(this);
        }

        async postComplete() {
            await submit(this, false);
        }

        async postRequest() {
            await this.limitRate('registration_profile_request', 3600, 10);
            await submit(this, true);
        }

        async postWithdraw() {
            await decideRequest(store, this, true);
            this.response.redirect = this.url(MINE);
        }

        async postContinue() {
            if (requiresProfile(this.user) && (await mine(this)).missing.length
                && !await competitionAccount(this.args.domainId, this.user)) {
                throw new RegistrationProfileError('Complete your profile before continuing.');
            }
            this.response.redirect = destination(this) || this.url('homepage');
            this.session.registrationNext = null;
        }
    }
    ctx.Route(MINE, '/register-profile', MyRegistrationProfileHandler, PRIV.PRIV_USER_PROFILE);
    ctx.injectUI('UserDropdown', MINE, { icon: 'user', displayName: 'My registration profile' }, PRIV.PRIV_USER_PROFILE);

    // Default mode does not install any authentication or navigation hooks.
    if (mode !== 'remind' && mode !== 'required') return;
    ctx.on('auth/login', (h, account) => {
        h[kSignedIn] = mode === 'remind' || requiresProfile(account) ? account : null;
    });
    for (const event of ['UserLogin#post', 'UserWebauthn#post', 'OauthCallback#get']) {
        ctx.on('handler/after/' + event, async (h) => {
            const account = h[kSignedIn];
            const uid = account?._id;
            if (!uid || uid !== h.session.uid || !h.response.redirect) return;
            try {
                if (await competitionAccount(h.args.domainId, account)) return;
                const row = (await store.load(h.args.domainId, [uid])).get(uid);
                if (row?.missing.length) prompt(h, uid, h.response.redirect);
            } catch (error) {
                // Optional navigation must not turn a completed sign-in into an error.
                console.warn('[hydro-registration-profile] completion check', error.name);
            }
        });
    }
    if (mode !== 'required') return;
    // Only gate normal browser pages. Never redirect an API, a submission,
    // an authentication callback or a route required to fix missing data.
    ctx.on('handler/before', async (h) => {
        const { request, user } = h;
        if (request.method !== 'get' || request.json || request.query?.noTemplate || request.query?.pjax
            || !request.headers?.accept?.includes('text/html')
            || !user?._id || user.hasPriv(PRIV.PRIV_EDIT_SYSTEM) || h instanceof MyRegistrationProfileHandler
            || /^\/(?:register-profile|login|logout|oauth|sudo|user\/sudo|home\/(?:settings|security))(?:\/|$)/.test(request.path)
            || !describeProfile(user).missing.length || await competitionAccount(h.args.domainId, user)) return;
        if (!destination(h)) prompt(h, user._id, (h.context.originalPath || request.path) + (h.context.search || ''));
        else h.response.redirect = h.url(MINE);
        return 'after';
    });
}

module.exports = { applyPersonalPage };
