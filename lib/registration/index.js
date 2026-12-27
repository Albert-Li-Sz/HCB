const { AsyncLocalStorage } = require('node:async_hooks');
const {
    Handler, PERM, PRIV, SettingModel, Types, UserModel,
    USER_GENDER_MALE, USER_GENDER_FEMALE,
} = require('hydrooj');
const { applyCpOAuth, isConfigured } = require('./cpoauth');
const { createProfiles, DUPLICATE } = require('./profile-store');
const { applyProfilePages } = require('./profile-manage');
const { majorOptions, normalizeMajor, majorAliases } = require('./majors');
const { normalizeYear, yearOptions } = require('./enrollment');
const { loadSchools } = require('./schools');

const DEFAULT_PRIVACY_NOTICE = 'registration_privacy_notice';

const TEMPLATE = 'hcb_registration/registration_profile.html';
const kRegistration = Symbol('registrationProfile');
const {
    readProfile, keptValues, checkSettings, settingsFields, parseImportGender, validateImport, lineMessage,
    normalizeDisplayName, normalizeSchool, normalizeStudentNumber,
} = require('./profile');

function privacyNotice(config) {
    if (config.showPrivacyNotice === false) return '';
    return (typeof config.privacyNotice === 'string' && config.privacyNotice.trim()) || DEFAULT_PRIVACY_NOTICE;
}

function apply(ctx, config = {}) {
    // Register the field with Hydro so user loading, native settings and
    // serialization obey the same private-field policy as school/studentId.
    ctx.effect(() => SettingModel.AccountSetting(SettingModel.Setting(
        'setting_info', 'major', '', majorOptions, 'Major', '', SettingModel.FLAG_PRIVATE,
        (value) => value === '' || !!normalizeMajor(value),
    )));
    ctx.effect(() => SettingModel.AccountSetting(SettingModel.Setting(
        'setting_info', 'enrollmentYear', '', yearOptions(), 'Enrollment year', '', SettingModel.FLAG_PRIVATE,
        (value) => value === '' || !!normalizeYear(value),
    )));
    const schools = loadSchools();
    const profiles = createProfiles(ctx, config.studentIdUniqueness);
    const activeRegistration = new AsyncLocalStorage();

    class RegistrationSchoolsHandler extends Handler {
        noCheckPermView = true;

        async get() {
            // Hydro grants registration to guests and profile access to members.
            this.checkPriv(PRIV.PRIV_REGISTER_USER, PRIV.PRIV_USER_PROFILE);
            this.response.body = schools.search(this.request.query.q);
        }
    }

    ctx.Route('registration_profile_schools', '/register-profile/schools', RegistrationSchoolsHandler);

    // Hydro gives the default domain role access to other users' private fields.
    // Its user layer creates a private copy for each request, including WebSockets.
    // Narrow that copy only, leaving role definitions and cached users untouched.
    ctx.on('handler/create', (handler) => {
        const user = handler.context.HydroContext.user;
        if (user.role !== 'root' && !user.hasPriv(PRIV.PRIV_EDIT_SYSTEM, PRIV.PRIV_MANAGE_ALL_DOMAIN)) {
            user.perm &= ~PERM.PERM_VIEW_USER_PRIVATE_INFO;
        }
    });

    // Hydro's Ghost scoreboard includes school even when it hides the full name.
    ctx.on('handler/before/ContestScoreboard#get', (handler) => {
        if (handler.args.view === 'ghost') handler.checkPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO);
    });

    ctx.on('handler/after/UserDetail#get', (handler) => {
        const { body, template } = handler.response;
        if (handler.request.json || handler.request.query?.noTemplate || template !== 'user_detail.html'
            || body?.udoc?.gender !== USER_GENDER_MALE) return;
        // The default template tests truthiness before indexing its icon table.
        // Supply the equivalent string key only to that view, not to the API.
        const { udoc } = body;
        body.udoc = Object.assign(Object.create(Object.getPrototypeOf(udoc)), udoc, { gender: String(USER_GENDER_MALE) });
    });

    ctx.on('handler/after/UserRegisterWithCode#get', (handler) => {
        if (handler.response.template === 'user_register_with_code.html') {
            handler.response.template = TEMPLATE;
            handler.response.body = { ...handler.response.body, majorOptions, majorAliases, yearOptions: yearOptions(), privacyNotice: privacyNotice(config) };
            handler.response.addHeader('Cache-Control', 'no-store');
        }
    });

    // The settings page uses the same rules as sign-up for the profile fields.
    ctx.on('handler/before/HomeSettings#post', (handler) => {
        checkSettings(handler.args, handler.user);
        const fields = settingsFields(handler.args.category);
        if (!fields.some((key) => Object.hasOwn(handler.args, key))) return;
        const post = handler.post;
        handler.post = function (...args) {
            return profiles.saveSettings(this, () => post.apply(this, args));
        };
    });
    ctx.on('handler/after/HomeSettings#get', (handler) => {
        const { body } = handler.response;
        if (handler.request.json || handler.request.query?.noTemplate || body?.category !== 'account'
            || !Array.isArray(body.settings)) return;
        handler.response.addHeader('Cache-Control', 'no-store');
        if (handler.response.template === 'home_settings.html') {
            handler.response.template = 'hcb_registration/registration_profile_settings.html';
            body.majorAliases = majorAliases;
        }
        // Keep the selector next to school without reordering Hydro's shared settings.
        // The stock select uses current.gender || setting.value, so preserve zero here.
        body.settings = body.settings.map((setting) => {
            if (setting.key === 'gender' && body.current?.gender === USER_GENDER_MALE) {
                return { ...setting, value: USER_GENDER_MALE };
            }
            if (setting.key !== 'major' && setting.key !== 'enrollmentYear') return setting;
            const range = setting.key === 'major' ? majorOptions : yearOptions();
            let current = body.current?.[setting.key];
            if (setting.key === 'enrollmentYear' && Number.isSafeInteger(current)) current = String(current);
            // Retain existing values outside the catalogue and recalculate the
            // year range in processes that have been running since last year.
            if (typeof current === 'string' && current && !range.some(([value]) => value === current)) {
                return { ...setting, range: [[current, current], ...range] };
            }
            return { ...setting, range };
        });
        const school = body.settings.findIndex((s) => s.key === 'school');
        if (school !== -1) {
            const extra = (s) => s.key === 'major' || s.key === 'enrollmentYear';
            const ordered = body.settings.filter((s) => !extra(s));
            const position = ordered.findIndex((s) => s.key === 'school') + 1;
            ordered.splice(position, 0, ...body.settings.filter(extra));
            body.settings = ordered;
        }
    });

    // Include the account fields in Hydro's initial insert. Domain fields such as
    // displayName use Hydro's native registration metadata path below.
    ctx.effect(() => {
        const collection = UserModel.coll;
        const insertOne = collection.insertOne;
        const insertWithProfile = function (document, options) {
            const registration = activeRegistration.getStore();
            if (!registration || registration.saved) return insertOne.call(this, document, options);
            const expectedAccount = registration.mail
                ? document.mail === registration.mail : document.mail?.endsWith('@invalid.local');
            if (!expectedAccount) {
                return insertOne.call(this, document, options);
            }
            return insertOne.call(this, { ...document, ...registration.userFields }, options).then((result) => {
                registration.saved = true;
                return result;
            });
        };
        collection.insertOne = insertWithProfile;
        return () => {
            if (collection.insertOne === insertWithProfile) collection.insertOne = insertOne;
        };
    });

    ctx.on('handler/before/UserRegisterWithCode#post', (handler) => {
        const { tdoc } = handler;
        const registration = { mail: tdoc.mail, userFields: null, saved: false };
        handler[kRegistration] = registration;
        const { displayName, userFields } = readProfile(handler.request.body, schools);
        registration.userFields = userFields;
        tdoc.setInDomain = { ...tdoc.setInDomain, displayName };
        if (tdoc.set) {
            tdoc.set = { ...tdoc.set };
            for (const key of Object.keys(userFields)) delete tdoc.set[key];
        }
        const post = handler.post;
        handler.post = function (...args) {
            return profiles.withNumbers([userFields], () =>
                activeRegistration.run(registration, () => post.apply(this, args)));
        };
    });

    // When a submission is rejected before the account exists, show the form again with the
    // message and the entered values instead of Hydro's generic error page.
    ctx.on('handler/error/UserRegisterWithCode', (handler) => {
        const registration = handler[kRegistration];
        if (handler.request.method !== 'post' || handler.request.json || !handler.tdoc || !registration
            || registration.saved) return;
        const onerror = handler.onerror;
        handler.onerror = async function (error) {
            await onerror.call(this, error);
            const body = this.response.body;
            if (this.response.redirect || this.response.template !== 'error.html' || !body?.error) return;
            const provider = this.ctx.oauth?.providers?.[this.tdoc.identity?.provider];
            const lockUsername = !!provider?.lockUsername;
            const values = keptValues(this.request.body, schools);
            if (lockUsername) delete values.uname;
            this.response.template = TEMPLATE;
            this.response.body = {
                ...this.tdoc,
                lockUsername,
                values,
                majorOptions, majorAliases,
                yearOptions: yearOptions(),
                privacyNotice: privacyNotice(config),
                profileError: { message: body.error.message, params: body.error.params || [] },
            };
            this.response.addHeader('Cache-Control', 'no-store');
        };
    });

    // Validate the original extension before Hydro discards malformed JSON.
    ctx.on('handler/before/SystemUserImport#post', (handler) => {
        if (typeof handler.args.users !== 'string') return;
        handler.response.addHeader('Cache-Control', 'no-store');
        const input = validateImport(handler.args.users, (key) => handler.translate(key));
        const draft = Types.Boolean[0](handler.args.draft);
        const blocked = (messages) => ({
            users: [], messages,
            ...(!draft && { error: { message: messages.join('\n') } }),
        });
        if (input.messages.length) {
            handler.response.body = blocked(input.messages);
            return 'after';
        }
        handler.args.users = input.users;
        const post = handler.post;
        handler.post = function (...args) {
            return profiles.withNumbers(input.records, () => post.apply(this, args), (conflicts) => {
                this.response.body = blocked(conflicts.map((r) =>
                    lineMessage(r.line, DUPLICATE, (key) => this.translate(key))));
            });
        };
    });

    ctx.on('handler/after/SystemUserImport#post', (handler) => {
        // The native import UI needs the row count and diagnostics, never the submitted passwords.
        const { users } = handler.response.body || {};
        if (Array.isArray(users)) handler.response.body.users = users.map(({ password, ...row }) => row);
    });

    // Hydro's user import only stores school and studentId from the extra JSON column.
    ctx.on('user/import/parse', (payload, messages) => {
        if (!Object.hasOwn(payload, 'gender')) return;
        const value = payload.gender;
        delete payload.gender;
        if (value === undefined || value === null || value === '') return;
        const gender = parseImportGender(value);
        if (gender === undefined) {
            messages.push(`${payload.email}: Invalid gender ${JSON.stringify(value)}. Use male, female, 男 or 女.`);
        } else payload.gender = gender;
    });

    ctx.on('user/import/create', async (uid, udoc) => {
        const fields = {};
        const major = normalizeMajor(udoc.major);
        if (major) fields.major = major;
        const year = normalizeYear(udoc.enrollmentYear);
        if (year) fields.enrollmentYear = year;
        if (udoc.gender === USER_GENDER_MALE || udoc.gender === USER_GENDER_FEMALE) fields.gender = udoc.gender;
        if (Object.keys(fields).length) await UserModel.setById(uid, fields);
    });

    if (isConfigured(config.cpoauth)) {
        ctx.inject(['oauth'], (oauthCtx) => applyCpOAuth(oauthCtx, config.cpoauth, profiles));
    }
    applyProfilePages(ctx, profiles, config.profileCompletion);
    return profiles;
}

module.exports = {
    apply,
    // Exposed for tests.
    checkSettings, normalizeDisplayName, normalizeSchool, normalizeStudentNumber,
};
