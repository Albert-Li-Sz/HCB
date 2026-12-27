const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { dirname, join } = require('node:path');

async function checkPickers(host, signup, scenario) {
    const { chromium } = require('playwright-core');
    const chrome = await chromium.launch(process.env.CHROME_PATH
        ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
    try {
        const page = await chrome.newPage();
        page.setDefaultTimeout(6000);
        // The CLI fixture starts its HTTP server before the UI addon. Use its
        // installed theme for the shell, leaving the plugin's own assets to Hydro.
        const publicDir = join(dirname(require.resolve('@hydrooj/ui-default/package.json')), 'public');
        const theme = 'theme-' + require('@hydrooj/ui-default/package.json').version + '.css';
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (/\/theme-[^/]*\.css$/.test(url.pathname)) return route.fulfill({ path: join(publicDir, theme) });
            if (url.origin !== host) return route.abort();
            if (/^\/[a-zA-Z0-9/_-]+\.(woff2?|ttf|svg|png)$/.test(url.pathname)) {
                const file = join(publicDir, url.pathname);
                if (require('node:fs').existsSync(file)) return route.fulfill({ path: file });
            }
            return route.continue();
        });
        for (const width of [1280, 390]) {
            await page.setViewportSize({ width, height: 844 });
            await page.goto(signup, { waitUntil: 'domcontentloaded' });
            const school = page.locator('#registration-profile-school');
            await school.fill('南京 南大');
            await page.locator('[role=option][data-name="南京大学"]').click();
            assert.equal(await school.inputValue(), '南京大学');
            const major = page.locator('.registration-profile__major input');
            await major.fill(width === 390 ? '计科' : '080901');
            await page.locator('[role=option][data-name="计算机科学与技术"]').click();
            assert.equal(await page.locator('select[name=registrationMajor]').inputValue(), '计算机科学与技术');
            await page.locator('.registration-profile__major [role=listbox]').waitFor({ state: 'hidden' });
            assert.ok(await page.evaluate(() => [...document.styleSheets].some(s => s.href?.includes('/theme-'))));
            if (process.env.HCB_UI_CAPTURE_DIR) {
                const path = join(process.env.HCB_UI_CAPTURE_DIR, 'registration-' + scenario + '-' + width + '.png');
                await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
                await page.screenshot({ path, fullPage: true, animations: 'disabled' });
            }
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
        }
    } finally {
        await chrome.close();
    }
}

async function checkStandalone(request, browser, session, user) {
    const base = '/manage/xcpcio-users';
    const read = async (name) => (await request(base + '/data?q=' + name, browser))
        .users.find(row => row.uname === name).profile;
    const update = (operation, payload, status) => request(base, browser,
        { operation, payload: JSON.stringify(payload) }, status);
    // Only the standalone addon was configured for global uniqueness.
    const before = await read('Alpha');
    await update('update_user', { uid: 83, before, edit: { school: '东南大学', studentId: user.studentId } }, 409);
    assert.deepEqual(await read('Alpha'), before);
    await update('update_user', { uid: 83, before, edit: { school: '东南大学', studentId: 'S20240002' } }, 200);
    await update('profile_lock', { uid: user._id, before: await read(user.uname), locked: true }, 200);
    assert.equal((await request('/register-profile', session)).profile.locked, true);
    await request('/home/settings/account', session, { major: '软件工程' }, 400);
    await request('/manage/registration-profiles', browser,
        { operation: 'lock', uid: user._id, locked: '0' });
    assert.equal((await read(user.uname)).locked, false);
}

module.exports = async function registrationTrial({ ctx, host, browser, request, tid }, scenario) {
    const { PRIV, Service, UserModel, SystemModel } = require('hydrooj');
    const enabled = scenario !== 'disabled';
    const standalone = scenario.startsWith('standalone-');
    await UserModel.setPriv(0, PRIV.PRIV_REGISTER_USER);
    await require('hydrooj/src/handler/user').apply(ctx);
    require('hydrooj/src/handler/home').apply(ctx);
    const ui = dirname(require.resolve('@hydrooj/ui-default/package.json'));
    global.addons['@hydrooj/ui-default'] = ui;
    global.Hydro.version['ui-default'] = require('@hydrooj/ui-default/package.json').version;
    await require('hydrooj/src/entry/common').locale({ '@hydrooj/ui-default': ui }, []);
    const { presetRenderers } = require('@hydrooj/ui-default/backendlib/contentRenderer');
    for (const [ext, renderer] of Object.entries(presetRenderers)) ctx.provideModule('contentRenderer', ext, renderer);
    const { TemplateService } = require('@hydrooj/ui-default/backendlib/template');
    await new TemplateService(ctx)[Service.init]();

    const base = host + '/d/trial';
    async function page(path, headers = {}, form, status = 200) {
        const response = await fetch(base + path, {
            redirect: 'manual', headers: { ...headers, Accept: 'text/html', Referer: base + path },
            method: form ? 'POST' : 'GET', body: form ? new URLSearchParams(form) : undefined,
        });
        const html = await response.text();
        assert.equal(response.status, status, path + ' ' + response.status + ' ' + html.replace(/<[^>]+>/g, '').trim().slice(0, 1200));
        return { html, headers: response.headers };
    }
    async function signIn(uname, password) {
        const redirect = '/d/trial/contest/' + tid;
        const auth = await page('/login', {}, { uname, password, rememberme: 'off', redirect }, 302);
        assert.equal(auth.headers.get('location'), redirect);
        return { cookie: auth.headers.getSetCookie().find(c => c.startsWith('sid=')).split(';')[0] };
    }
    async function asset(html, name, type) {
        const version = global.Hydro.version['hydro-scoreboard-xcpcio-plus'];
        const url = '/hcb-registration-profile/' + name + '?v=' + version;
        assert.ok(html.includes(url), 'Missing ' + url);
        const resource = await fetch(host + url);
        assert.equal(resource.status, 200);
        assert.match(resource.headers.get('content-type'), type);
        assert.ok((await resource.text()).length);
    }
    assert.ok(ctx.oauth.providers.mail);
    if (scenario === 'cpoauth') {
        const provider = ctx.oauth.providers.cpoauth;
        assert.ok(provider);
        assert.equal(provider.canRegister, false);
        await SystemModel.set('server.url', host + '/oj/', false);
        assert.equal(provider.hidden, false);
        assert.match((await page('/login')).html, /\/oauth\/cpoauth\/login/);
        const password = randomUUID();
        await UserModel.setPassword(83, password);
        const session = await signIn('Alpha', password);
        await request('/manage/cpoauth', session, undefined, 403);
        const admin = await page('/manage/cpoauth', browser);
        assert.match(admin.html, /class="rp-summary"/);
        assert.match(admin.headers.get('cache-control'), /no-store/);
        const mine = await page('/register-profile/cp', session);
        assert.match(mine.html, /name="operation" value="link"/);
        assert.match(mine.headers.get('cache-control'), /no-store/);
        // Inspect only Hydro's local redirect. Never follow it to the issuer.
        const response = await fetch(base + '/oauth/cpoauth/login', { redirect: 'manual', headers: { Accept: 'text/html' } });
        assert.equal(response.status, 302);
        const target = new URL(response.headers.get('location'));
        assert.equal(target.origin + target.pathname, 'https://www.cpoauth.com/oauth/authorize');
        assert.equal(target.searchParams.get('redirect_uri'), host + '/oj/oauth/cpoauth/callback');
        assert.ok(target.searchParams.has('client_id') && !target.searchParams.has('client_secret'));
        return;
    }
    assert.ok(!ctx.oauth.providers.cpoauth);
    for (const endpoint of ['/register-profile/cp', '/register-profile/cpoauth', '/manage/cpoauth'])
        await request(endpoint, browser, undefined, 404);
    const login = await page('/login');
    assert.match(login.html, /name="login_submit"/);
    assert.doesNotMatch(login.html, /\/oauth\/cpoauth\/login/);
    const mail = 'signup@example.org';
    const registration = await page('/register', {}, { mail }, 302);
    const path = registration.headers.get('location').replace('/d/trial', '');
    assert.match(path, /^\/register\//);
    const signup = await page(path);
    assert.match(signup.html, /name="verifyPassword"/);
    assert.equal(signup.html.match(/id="registration-profile-form"/g)?.length || 0, enabled ? 1 : 0);
    const password = randomUUID();
    const account = { uname: 'ProfileUser', password, verifyPassword: password };
    const profile = {
        displayName: '测试同学', registrationGender: 'male', registrationSchoolName: '南京大学',
        registrationMajor: '080901', registrationEnrollmentYear: '2024', registrationStudentNumber: 'S20240001',
    };
    if (standalone) {
        assert.match(signup.html, /Standalone registration notice/);
        if (process.env.HCB_UI_CAPTURE_DIR) await checkPickers(host, base + path, scenario);
        assert.match(signup.html, /\/hydro-registration-profile\/form\.js/);
        assert.doesNotMatch(signup.html, /\/hcb-registration-profile\//);
        assert.equal(signup.html.match(/name="registrationMajor"/g)?.length, 1);
    } else if (enabled) {
        const schools = await request('/register-profile/schools?q=' + encodeURIComponent('南京 南大'), {});
        assert.equal(schools.schools[0].name, '南京大学');
        assert.match(signup.headers.get('cache-control'), /no-store/);
        assert.match(signup.html, /value="未分专业"/);
        assert.match(signup.html, /value="其他"/);
        await asset(signup.html, 'form.js', /javascript/);
        await asset(signup.html, 'form.css', /text\/css/);
        if (process.env.HCB_ROOM_E2E === '1') await checkPickers(host, base + path, scenario);
        for (const field of Object.keys(profile)) {
            const rejected = await page(path, {}, { ...account, ...profile, [field]: '' }, 400);
            assert.match(rejected.html, /id="registration-profile-error"/);
            assert.ok(!rejected.html.includes(password));
        }
        assert.equal(await UserModel.getByUname('trial', account.uname), null);
    }
    await page(path, {}, enabled ? { ...account, ...profile } : account, 302);
    const user = await UserModel.getByUname('trial', account.uname);
    assert.ok(user);
    const session = await signIn(account.uname, password);
    const settings = await page('/home/settings/account', session);
    assert.equal(settings.html.includes('name="major"'), enabled);
    assert.equal(settings.html.includes('data-account-settings'), enabled);
    if (standalone) {
        await checkStandalone(request, browser, session, user);
        if (scenario === 'standalone-first') {
            // Prepare this account with the original plugin before its removal.
            await request('/manage/registration-profiles', browser, { operation: 'lock', uid: user._id, locked: '1' });
            await request('/register-profile', session, { operation: 'request', major: '软件工程', reason: '转专业' });
            await ctx.oauth.coll.insertOne({ platform: 'cpoauth', uid: user._id, id: 'synthetic-cp-binding' });
        }
        return;
    }
    const manage = '/manage/registration-profiles';
    if (!enabled) {
        for (const endpoint of ['/register-profile', '/register-profile/schools', manage]) await request(endpoint, browser, undefined, 404);
        return;
    }
    assert.equal(user.major, '计算机科学与技术');
    assert.equal(user.school, profile.registrationSchoolName);
    assert.equal(user.displayName, profile.displayName);
    assert.equal(user.studentId, profile.registrationStudentNumber);
    assert.equal(user.enrollmentYear, profile.registrationEnrollmentYear);
    assert.equal(user.gender, 0);
    await request('/home/settings/account', session, { major: 'invalid' }, 400);
    await request('/home/settings/account', session, { major: '软件工程' });
    assert.equal((await UserModel.getById('trial', user._id)).major, '软件工程');
    const mine = await page('/register-profile', session);
    assert.match(mine.html, /软件工程/);
    assert.doesNotMatch(mine.html, /\/register-profile\/(?:cp|cpoauth)\b/);
    await request(manage, session, undefined, 403);
    const admin = await page(manage, browser);
    await asset(admin.html, 'manage.css', /text\/css/);
    assert.match(admin.headers.get('cache-control'), /no-store/);
    assert.match(admin.html, /S20240001/);
    await page(manage, browser, { operation: 'lock', uid: user._id, locked: '1' }, 302);
    await request('/home/settings/account', session, { major: '其他' }, 400);
    assert.equal((await UserModel.getById('trial', user._id)).major, '软件工程');

    // The fixture's existing contestant can sign in directly and complete just one missing field.
    const previousPassword = randomUUID();
    await UserModel.setPassword(83, previousPassword);
    const previous = await signIn('Alpha', previousPassword);
    await page('/register-profile', previous, { operation: 'complete', major: '未分专业' }, 302);
    assert.equal((await UserModel.getById('trial', 83)).major, '未分专业');
};

// Boot the integrated module alone on the same temporary Hydro database.
module.exports.afterMigration = async function afterMigration(ctx) {
    const { createRequire } = require('node:module');
    const { once } = require('node:events');
    const { PERM, TokenModel, UserModel } = require('hydrooj');
    await require('./hydro-http.cjs')(ctx);
    assert.ok(!global.addons['hydro-registration-profile']);
    assert.ok(!ctx.oauth.providers.cpoauth);
    const user = await UserModel.getByUname('trial', 'ProfileUser');
    const uid = user._id;
    const pending = await ctx.db.collection('registration.profile.request').findOne({ domainId: 'trial', uid, status: 'pending' });
    assert.equal(pending.reason, '转专业');
    const server = createRequire(require.resolve('hydrooj/package.json'))('@hydrooj/framework').httpServer.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        const base = 'http://127.0.0.1:' + server.address().port + '/d/trial';
        async function visit(id, path, payload) {
            const [token] = await TokenModel.add(TokenModel.TYPE_SESSION, 600, { uid: id, scope: PERM.PERM_ALL.toString() });
            const res = await fetch(base + path, {
                method: payload ? 'POST' : 'GET', redirect: 'manual',
                headers: { Accept: 'application/json', Referer: base + path, cookie: 'sid=' + token,
                    'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
                body: payload ? JSON.stringify(payload) : undefined,
            });
            const text = await res.text();
            assert.equal(res.status, 200, path + ' returned ' + res.status + ': ' + text.slice(0, 220));
            return JSON.parse(text);
        }
        const before = await visit(uid, '/register-profile');
        assert.equal(before.profile.locked, true);
        assert.equal(before.profile.major, '计算机科学与技术');
        assert.equal(before.profile.studentId, 'S20240001');
        assert.equal(before.pending, true);
        await visit(82, '/manage/registration-profiles', { operation: 'review', requestId: pending._id, decision: 'approved' });
        const after = await visit(uid, '/register-profile');
        assert.equal(after.profile.major, '软件工程');
        assert.equal(after.profile.locked, true);
        assert.equal(after.pending, false);
        assert.equal(await ctx.oauth.coll.countDocuments({ platform: 'cpoauth', uid, id: 'synthetic-cp-binding' }), 1);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
};
