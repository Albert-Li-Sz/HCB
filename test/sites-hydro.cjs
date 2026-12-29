// Real Hydro handlers. The parent fixture supplies an ephemeral database,
// a loopback HTTP server, the domain administrator and a second Desktop login.
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');

function student(uid) {
    return { displayName: '测试学生' + uid, gender: uid % 2, school: '南京大学', major: '计算机科学与技术',
        enrollmentYear: '2024', studentId: '2024' + uid };
}

async function createCampus({ ctx, request, uid }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    assert.equal(ctx.db.db.databaseName, process.env.TRIAL_DB);
    const { ContestModel, DomainModel, ProblemModel, TokenModel, UserModel, PRIV, PERM } = require('hydrooj');
    await new Promise((resolve, reject) => {
        ctx.inject(['worker', 'setting'], context => require('hydrooj/src/handler/contest').apply(context).then(resolve, reject));
    });
    const domain = 'trial';
    const pid = 7301;
    await ProblemModel.addWithId(domain, pid, 'P7301', 'A', 'Example', 82);
    const session = async (id) => {
        const [token] = await TokenModel.add(TokenModel.TYPE_SESSION, 600, { uid: id, scope: PERM.PERM_ALL.toString() });
        return { cookie: 'sid=' + token };
    };
    const create = async (id) => {
        await UserModel.create('site' + id + '@example.invalid', 'site' + id, randomUUID(), id, '127.0.0.1', PRIV.PRIV_USER_PROFILE);
        await DomainModel.setUserRole(domain, id, 'default', true);
        const { displayName, ...fields } = student(id);
        await UserModel.setById(id, fields);
        await DomainModel.setUserInDomain(domain, id, { displayName });
        return session(id);
    };
    const [captain, member, remote, west, challenger, manager, localCC] = await Promise.all(
        [901, 902, 903, 904, 905, 906, 907].map(create));
    const domainAdmin = await create(908);
    await DomainModel.setUserRole(domain, 908, 'root', true);
    const eastAdmin = await session(uid);
    const website = '/contest/team';
    await request(website, captain, { operation: 'create', name: 'Site Team' });
    const [{ _id: vuid }] = (await request(website, captain)).mine;
    assert.ok(vuid < 0);
    await request(website, captain, { operation: 'invite', vuid, uid: 902 });
    await request(website, member, { operation: 'accept', vuid });
    await UserModel.updateGroup(domain, 'remote', [903]);
    await UserModel.updateGroup(domain, 'east', [901, 902, 907]);
    await UserModel.updateGroup(domain, 'eastcc', [907]);

    const future = new Date(Date.now() + 3600000);
    const end = new Date(Date.now() + 7200000);
    const section = (code, policy, capacity, kind = 'onsite') => ({ code, name: code + ' 区', policy, capacity, kind });
    const setup = {
        action: 'save', admins: [906], onlineGroups: ['remote'],
        sites: [
            { id: 'main', name: '东校区', admins: [uid], groups: ['east'], sections: [section('A', 'web', 1), section('B', 'web', 1)] },
            { id: 'west', name: '西校区', admins: [], groups: [], sections: [section('A', 'agent', 1)] },
            { id: 'net', name: '网络考点', admins: [], groups: [], sections: [section('R', 'cc', 2, 'online')] },
            { id: 'eastcc', name: '东校区二号楼', admins: [uid], groups: ['eastcc'],
                sections: [section('B', 'cc', 1), section('C', 'cc', 1)] },
        ],
    };

    return { ContestModel, UserModel, domain, pid, future, end, setup, vuid, captain, member,
        remote, west, challenger, manager, localCC, domainAdmin, eastAdmin };
}

module.exports = async function sitesTrial(data) {
    const { ctx, host, request, browser, app, first, uid, connect } = data;
    const { ContestModel, UserModel, domain, pid, future, end, setup, vuid, captain, member,
        remote, west, challenger, manager, localCC, domainAdmin, eastAdmin } = await createCampus(data);
    // All sites and Desktop sessions share one loopback IP. A fast runner can
    // execute this entire scenario inside Hydro's 100-request/5-second window.
    // Pause only between phases, leaving the concurrent last-seat claims intact.
    async function nextPhase() {
        const bucket = await ctx.db.collection('opcount').findOne({
            op: 'global', expireAt: { $gt: new Date() }, opcount: { $gte: 45 },
        });
        if (bucket) await require('node:timers/promises').setTimeout(Math.max(0, +bucket.expireAt - Date.now()) + 10);
    }
    await nextPhase();
    const tid = await ContestModel.add(domain, 'Mixed campus', 'Trial', 82, 'acm', future, end, [pid], false,
        { _code: 'campus' });
    const { builtIn } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/contest-features.ts');
    await ContestModel.edit(domain, tid, { xcpcioProfile: { ...builtIn('onsite'), revision: 2 }, allowPrint: true });
    const path = '/contest/' + tid;
    const sites = path + '/sites';
    const read = (auth = browser) => request(sites + '/data', auth);
    const change = (state, patch, auth = browser, status = 200) => request(sites, auth, { revision: state.revision, ...patch }, status);
    const choices = async who => (await request(path, who)).hcbSiteRegistration;
    const attend = (who, site, data = {}, status = 200) => request(path + (site ? '?hcbSite=' + site : ''), who,
        { operation: 'attend', code: 'campus', ...data }, status);
    const cancel = (team) => request(path + '/user', browser, { operation: 'remove_user', uid: team });
    // The default remains usable without provisioning a lab or creating sites.
    const old = await read();
    assert.equal(old.enabled, false);
    assert.equal(old.allowTeam, false);
    const teams = await change(old, { action: 'enableTeam' }, app);
    assert.equal(teams.enabled, false);
    assert.equal(teams.allowTeam, true);
    assert.equal(teams.revision, old.revision);
    assert.equal((await ContestModel.get(domain, tid)).allowTeam, true);
    assert.equal((await change(teams, { action: 'enableTeam' })).allowTeam, true);
    assert.equal((await read(domainAdmin)).scope.contest, true);
    await request(sites + '/data', first, undefined, 403);
    await request(sites + '/data', member, undefined, 403);
    const configured = await change(old, setup, app);
    assert.equal(configured.enabled, true);
    assert.equal(configured.sites.length, 4);
    await change(old, setup, browser, 409);
    const invalid = structuredClone(setup);
    invalid.sites[2].sections[0].policy = 'web';
    await change(configured, invalid, browser, 400);
    assert.equal((await read(manager)).scope.contest, true);
    const managerDesktop = await connect(manager);
    assert.equal((await read(managerDesktop)).scope.contest, true);
    // Changes through Hydro's own editor must invalidate existing Desktop grants too.
    await ContestModel.edit(domain, tid, { maintainer: [] });
    await request(sites + '/data', manager, undefined, 403);
    await request(sites + '/data', managerDesktop, undefined, 403);
    await ContestModel.edit(domain, tid, { maintainer: [906] });
    assert.equal((await read(manager)).scope.contest, true);
    const settings = await request(path + '/control/data?view=settings', app);
    assert.equal(settings.participation.bySite, true);
    assert.equal(settings.participation.canSwitch, false);
    for (const operation of ['participation', 'emergency']) {
        await request(path + '/control', browser, {
            operation, payload: JSON.stringify({ mode: 'cc', editor: 'both', revision: settings.participation.revision }),
        }, 409);
    }
    const local = await read(first);
    await change(local, { action: 'enableTeam' }, first, 403);
    await change(configured, setup, browser, 409);
    assert.deepEqual(local.scope, { contest: false, siteIds: ['main', 'eastcc'] });
    assert.equal(local.services.balloons, true);
    assert.deepEqual(local.sites.map(s => s.id), ['main', 'eastcc']);
    assert.deepEqual(local.admins, []);
    assert.deepEqual((await read(eastAdmin)).sites, local.sites);
    const sitePage = await request(sites, eastAdmin);
    assert.equal(sitePage.tdoc.title, 'Mixed campus');
    assert.equal(sitePage.tdoc._code, undefined);
    const saved = await change(await read(), { action: 'save-template', name: '校际联赛考点' });
    const template = saved.templates.find(t => t.name === '校际联赛考点');
    assert.deepEqual(template.sites, setup.sites.map(({ name, sections }) => ({ name, sections })));
    const other = await ContestModel.add('elsewhere', 'Other campus', 'Trial', 82, 'acm', future, end, []);
    const otherPath = '/contest/' + other + '/sites';
    const otherState = await request(otherPath + '/data', browser, undefined, 200, 'elsewhere');
    assert.deepEqual(otherState.templates, []);
    const otherPlan = await request(otherPath, browser, {
        action: 'save', revision: otherState.revision, sites: otherState.sites,
    }, 200, 'elsewhere');
    await request(otherPath, browser, { action: 'remove-template', id: template.id, revision: otherPlan.revision }, 403, 'elsewhere');
    assert.deepEqual((await read()).templates, saved.templates);
    assert.deepEqual((await read(first)).templates, []);
    await change(local, { action: 'remove-template', id: template.id }, first, 403);
    assert.deepEqual((await change(saved, { action: 'remove-template', id: template.id })).templates, []);
    const deskContests = (await request('/hcb-desktop/contests', first)).contests;
    assert.deepEqual(deskContests.map(c => c.id), [String(tid)]);
    assert.equal(deskContests[0].manager, false);
    assert.equal(deskContests[0].siteManager, true);
    assert.deepEqual(deskContests[0].siteAccess.map(s => s.id), ['main', 'eastcc']);
    const profile = await request(path + '/control/data?view=profile', first);
    assert.equal(profile.manager, false);
    assert.equal(profile.siteManager, true);
    assert.deepEqual(profile.siteAccess, deskContests[0].siteAccess);
    assert.ok(!profile.participation && !profile.board);
    await request(path + '/control/data?view=settings', first, undefined, 403);
    await request(path + '/workstations/lab?siteId=west', first, undefined, 403);
    await change(local, { action: 'save', sites: setup.sites }, first, 403);
    await change(local, { action: 'save', sites: local.sites, admins: [uid] }, eastAdmin, 403);
    await change(local, { action: 'save', sites: local.sites, onlineUids: [901] }, eastAdmin, 403);
    const renamed = structuredClone(local.sites);
    renamed[0].name = '东校区一号楼';
    await change(local, { action: 'save', sites: renamed }, first);
    assert.equal((await read()).sites.find(s => s.id === 'west').name, '西校区');

    await nextPhase();
    // Use the original team/invitation flow, including a failed code after
    // reserving capacity. The applicant can choose a site, never a policy.
    assert.deepEqual((await choices(captain)).teams[vuid].map(s => s.id).sort(), ['main', 'west']);
    assert.deepEqual((await choices(remote)).sites.map(s => s.id), ['net']);
    assert.deepEqual((await choices(west)).sites.map(s => s.id), ['west']);
    const mixedTeam = await UserModel.createVuser('MixedEligibility', { members: [901, 903], displayName: 'Mixed Eligibility' });
    assert.deepEqual((await choices(captain)).teams[mixedTeam], []);
    assert.match((await choices(captain)).teamMessages[mixedTeam], /资格不一致/);
    const current = await read();
    const list = onlineUids => ({ action: 'save', sites: current.sites, onlineUids });
    await change(current, list([901, 987654321]), browser, 400);
    const pasted = await change(current, list([901]), app);
    assert.deepEqual(pasted.onlineUids, [901]);
    assert.deepEqual((await read(first)).onlineUids, []);
    assert.deepEqual((await choices(captain)).teams[mixedTeam].map(s => s.id), ['net']);
    assert.deepEqual((await choices(captain)).teams[vuid], []);
    await change(pasted, { ...list([903]), onlineGroups: [] });
    assert.deepEqual((await choices(remote)).sites.map(s => s.id), ['net']);
    assert.deepEqual((await choices(captain)).teams[mixedTeam], []);
    await attend(captain, 'main', { vuid: mixedTeam }, 403);
    await attend(remote, 'main', {}, 403);
    await attend(west, 'net', {}, 403);
    await attend(west, 'main', { vuid }, 403);
    await attend(captain, undefined, { vuid }, 403);
    const verifyInvite = await change(await read(), { action: 'preview-admission', uid: vuid }, app);
    const reserved = await change(verifyInvite, { action: 'reserve-team', uid: vuid, siteId: 'main', reason: '邀请赛预留',
        version: verifyInvite.admission.version, confirm: true, expires: Date.now() + 60000 }, app);
    assert.equal(reserved.roster.length, 0);
    assert.equal(reserved.reservations[0].uid, vuid);
    assert.equal((await read(first)).reservations, undefined);
    assert.deepEqual((await read(first)).reserved, [{ siteId: 'main', kind: 'onsite', count: 1 }]);
    assert.deepEqual((await choices(captain)).teams[vuid].map(s => s.id), ['main']);
    assert.equal((await choices(localCC)).sites.find(s => s.id === 'main').remaining, 1);
    await attend(captain, 'main', { vuid, code: 'wrong' }, 403);
    assert.equal((await choices(captain)).teams[vuid][0].reservedUntil, reserved.reservations[0].expires);
    assert.equal((await choices(captain)).teams[vuid].find(s => s.id === 'main').remaining, 2);
    await attend(captain, 'main', { vuid, section: 'R', mode: 'cc', siteId: 'net' });
    assert.equal((await read()).reservations, undefined);
    assert.equal(await ContestModel.getTeamVid(domain, tid, 902), vuid);
    assert.equal((await choices(member)).current.name, '东校区一号楼');
    await attend(member, 'main', {}, 403);
    await cancel(vuid);
    assert.equal(await ContestModel.getTeamVid(domain, tid, 901), null);
    assert.equal((await choices(member)).teams[vuid].find(s => s.id === 'main').remaining, 2);
    await attend(member, 'main', { vuid });
    await attend(remote); // Exactly one eligible site.
    await attend(localCC, 'eastcc');

    // Two individuals race for the final west-campus place. Only one may
    // appear both on the Hydro attendance list and in site management.
    const race = await Promise.all([west, challenger].map(who => attend(who, 'west', {}, [200, 403])));
    assert.deepEqual([...race].sort(), [200, 403]);
    const winner = race[0] === 200 ? 904 : 905;
    const loser = winner === 904 ? 905 : 904;
    assert.equal((await ContestModel.getStatus(domain, tid, winner)).attend, 1);
    assert.ok(!(await ContestModel.getStatus(domain, tid, loser))?.attend);
    assert.equal((await ContestModel.get(domain, tid)).attend, 4);
    const byUid = (state, id) => state.roster.find(r => r.uid === id);
    let state = await read();
    assert.equal(state.roster.length, 4);
    assert.equal(byUid(state, vuid).siteId, 'main');
    assert.equal(byUid(state, vuid).section, '');
    assert.equal(byUid(state, vuid).kind, 'onsite');
    assert.equal(byUid(state, 907).siteId, 'eastcc');
    assert.equal(byUid(state, 907).section, '');
    assert.equal(byUid(state, 903).kind, 'online');
    assert.equal(byUid(state, winner).siteId, 'west');
    const checks = () => request(path + '/control/checks?view=full', app);
    const center = path + '/control/center';
    const beforeAdmission = await request(center, app);
    assert.equal(beforeAdmission.summary.total, 4);
    assert.equal(beforeAdmission.teams.filter(t => t.mode === 'pending').length, 2);
    assert.equal(beforeAdmission.systemAdmin, true);
    assert.equal(beforeAdmission.host.platform, process.platform);
    assert.ok(beforeAdmission.host.sampledAt > 0);
    assert.equal((await request(center + '?view=host', app)).host.platform, process.platform);
    assert.equal(beforeAdmission.cc.enabled, true);
    assert.equal(beforeAdmission.cc.channels.length, 2);
    const localOrganizer = await request(center, domainAdmin);
    assert.equal(localOrganizer.systemAdmin, false);
    assert.equal(localOrganizer.host, null);
    assert.deepEqual(localOrganizer.labs, []);
    assert.equal((await request(center + '?view=page', domainAdmin)).base, '/d/trial' + path);
    assert.ok((await request(path + '/control', domainAdmin)).center.endsWith('/control/center?view=page'));
    await request(center + '?view=host', domainAdmin, undefined, 403);
    await request(center, first, undefined, 403);
    await request(center, eastAdmin, undefined, 403);
    await request(center, captain, undefined, 403);
    await request(center, browser, { channel: 'preview', action: 'release', beginAt: +future }, 400);
    await request(center, app, { channel: 'preview', action: 'freeze', beginAt: +future - 1 }, 409);
    assert.ok((await request(path + '/control/history', browser)).entries.some(r => r.action === '赛前冻结 CC 版本' && r.failed));
    assert.doesNotMatch(JSON.stringify(beforeAdmission), /"(?:token|password|ip|session|secret|digest|code|enrollment|ticket|credential)":/);
    const beforePlacement = await checks();
    assert.equal(beforePlacement.roster.count, 4);
    assert.equal(beforePlacement.roster.sites.pending, 2);
    assert.equal(beforePlacement.roster.sites.entered, 0);
    assert.equal(beforePlacement.report.items.find(item => item.title === '考点与分区').state, 'blocked');
    await request(path + '/overview/data', first, undefined, 403);
    await request(path + '/control/checks?view=full', first, undefined, 403);
    const east = await read(eastAdmin);
    assert.deepEqual(east.roster.map(r => r.uid).sort(), [vuid, 907].sort());
    const assign = (id, siteId, section) => ({ action: 'assign', uids: [id], siteId, section });
    await change(east, assign(winner, 'main', 'A'), eastAdmin, 403);
    await change(east, assign(vuid, 'west', 'A'), first, 403);
    await change(state, assign(903, 'main', 'A'), manager, 400);
    assert.equal(byUid(await read(), 903).siteId, 'net');
    state = await change(east, assign(vuid, 'main', 'A'), first);
    state = await change(state, { action: 'auto', siteId: 'main' }, eastAdmin);
    assert.equal(byUid(state, 907).section, '');
    state = await change(state, { action: 'auto', siteId: 'eastcc' }, eastAdmin);
    assert.equal(byUid(state, 907).section, 'B');
    state = await change(await read(), { action: 'auto' }, manager);
    assert.equal(byUid(state, winner).section, 'A');
    assert.equal(byUid(state, 903).section, 'R');
    assert.equal((await choices(member)).current.mode, 'web');
    assert.equal((await choices(localCC)).current.mode, 'cc');
    assert.equal((await choices(remote)).current.mode, 'cc');
    const download = path + '/submit-client';
    const agents = (await request(download, browser)).downloads;
    assert.ok(agents.length && agents.every(item => item.title.startsWith('西校区 · ')));
    await request(download + '?siteId=west', eastAdmin, undefined, 404);
    await request(download, member, undefined, 403);
    await request(download, remote, undefined, 403);

    await nextPhase();
    const seats = path + '/workstations/seats';
    const map = path + '/workstations/map';
    const place = async (siteId, auth, id, status = 200) => {
        const { revision } = await request(seats + '?siteId=' + siteId, auth);
        return request(seats, auth, { action: 'assign', siteId, revision, uid: id, room: 'R', zone: 'A', seat: 'A-01' }, status);
    };
    await request(seats + '?siteId=west', first, undefined, 403);
    await request(path + '/workstations/staff', first, undefined, 403);
    await place('net', browser, 903, 403);
    await place('main', first, 902);
    await place('west', browser, winner);
    const eastMap = await request(map + '?siteId=main', first);
    const previous = '&layout=' + encodeURIComponent(eastMap.layout);
    assert.equal((await request(map + '?siteId=main' + previous, first)).unchanged, true);
    const westMap = await request(map + '?siteId=west' + previous, browser);
    assert.notEqual(westMap.layout, eastMap.layout);
    assert.equal(eastMap.positions.find(row => row.seat === 'A-01').uid, 902);
    assert.equal(westMap.positions.find(row => row.seat === 'A-01').uid, winner);
    const awaitingDesk = await request(center, app);
    assert.equal(awaitingDesk.teams.find(team => team.uid === 907).checks.find(c => c.topic === 'seat').state, 'blocked');
    const placed = await checks();
    assert.equal(placed.roster.missing, 1); // Only the local CC participant needs another desk.
    assert.equal(placed.report.items.find(item => item.title === '考点与分区').state, 'ok');
    const overview = await request(path + '/overview/data', app);
    assert.deepEqual(overview.sites, placed.roster.sites);
    assert.deepEqual(['web', 'agent', 'onsiteCC', 'onlineCC', 'pending'].map(key => overview.sites[key]), [1, 1, 1, 1, 0]);

    // A-01 may exist in both buildings. A site grant may only synchronize
    // and publish its own teams. The Agent never sees the other A-01.
    const lab = path + '/workstations/lab';
    const room = (siteId, auth) => request(lab + '?siteId=' + siteId, auth);
    const run = async (siteId, auth, action, payload = {}, status = 200) =>
        request(lab, auth, { siteId, revision: (await room(siteId, auth)).revision, action, ...payload }, status);
    await run('main', first, 'roster-preview', { teams: [] }, 403);
    for (const [id, auth, expected] of [['main', first, [vuid]], ['eastcc', first, [907]], ['west', app, [winner]]]) {
        await run(id, auth, 'sync');
        const { draft, siteId } = await room(id, auth);
        assert.equal(siteId, id);
        assert.deepEqual(draft.teams.map(r => r.team).sort(), expected.sort());
        for (const team of draft.teams) await run(id, auth, 'manual', { teamId: team.id, seat: team.area + '-01' });
        await run(id, auth, 'publish', { confirmLegacy: true });
        const { published } = await room(id, auth);
        assert.equal(published.teams.find(r => r.seat === (id === 'eastcc' ? 'B-01' : 'A-01')).team, expected[0]);
    }
    const device = { 'X-HCB-Room': randomBytes(32).toString('hex') };
    const agent = (siteId, action, seat, status = 200) => request('/hcb-agent/room', device,
        { tid: String(tid), host: 'W-01', os: 'linux', siteId, action, seat }, status);
    await run('west', app, 'pairing', { minutes: 10 });
    await agent(undefined, 'register', '', 403);
    await agent('main', 'register', '', 403);
    const pending = await agent('west', 'register');
    assert.equal(pending.state, 'pending');
    await run('west', app, 'devices', { deviceAction: 'approve', ids: [pending.id], pairArea: 'A' });
    await agent('main', 'bind', 'A-01', 403);
    const waiting = await agent('west', 'bind', 'a1');
    const deskStatus = await request(center, app);
    const byTeam = uid => deskStatus.teams.find(team => team.uid === uid);
    assert.equal(byTeam(winner).mode, 'agent');
    assert.equal(byTeam(winner).seat, 'A-01');
    assert.equal(byTeam(vuid).seat, 'A-01');
    assert.equal(byTeam(winner).siteName, '西校区');
    assert.equal(byTeam(winner).checks.find(c => c.topic === 'device').state, 'ok');
    assert.equal(byTeam(vuid).checks.find(c => c.topic === 'device').state, 'off');
    assert.equal(byTeam(903).checks.find(c => c.topic === 'seat').state, 'off');
    assert.equal(byTeam(907).checks.find(c => c.topic === 'seat').state, 'ok');
    assert.equal(byTeam(907).seat, 'B-01');
    assert.equal(deskStatus.labs.find(lab => lab.siteId === 'west').operator, 82);
    assert.equal(waiting.siteName, '西校区');
    assert.equal(waiting.seat, 'A-01');
    assert.equal(waiting.state, 'waiting');
    assert.equal((await room('main', first)).devices.length, 0);
    await agent('west', 'enter', '', 403);
    await run('west', app, 'devices', { deviceAction: 'release', ids: [pending.id] });
    assert.equal((await agent('west', 'status')).state, 'released');
    const entry = await agent('west', 'enter');
    const exchange = async () => fetch(host + '/d/trial/hcb-agent/room/entry', {
        method: 'POST', redirect: 'manual',
        headers: { Accept: 'application/json', Referer: host + '/d/trial/hcb-agent/room/entry', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket: entry.ticket }),
    });
    const approved = await exchange();
    assert.equal(approved.status, 200);
    assert.equal((await approved.json()).path, '/d/trial' + path);
    const cookie = approved.headers.getSetCookie().find(s => s.startsWith('hcb_lab_' + tid + '='));
    assert.match(cookie, /HttpOnly/i);
    const roomBrowser = { cookie: cookie.split(';')[0] };
    const repeat = await exchange();
    assert.equal(repeat.status, 403);
    await repeat.arrayBuffer();
    assert.equal((await request(path, roomBrowser)).tsdoc.attend, 1);
    assert.equal((await agent('west', 'status')).state, 'opened');
    const agentAuth = { 'X-HCB-Agent': entry.proof };
    const heartbeat = await request('/hcb-agent', agentAuth, { action: 'heartbeat', tid: String(tid) });
    assert.equal(heartbeat.active, true);
    await request(path, winner === 904 ? west : challenger, undefined, 403);

    await nextPhase();
    // Contest-wide changes must not silently bypass the route that a section
    // assigns. Exercise the native Web problem list and actual CC approval.
    await ContestModel.edit(domain, tid, { beginAt: new Date(Date.now() - 30000) });
    assert.equal((await request(path + '/problems', roomBrowser)).tsdoc.attend, 1);
    const cli = await request('/xcpcio-submit/info', agentAuth);
    assert.deepEqual(cli.contests.map(c => c.tid), [String(tid)]);
    const receipt = await request('/xcpcio-submit/print', agentAuth, {
        tid: String(tid), filename: 'A.cpp', code: 'int main(){ return 0; }', nonce: randomBytes(16).toString('hex'),
    });
    assert.equal(receipt.seat, '西校区 · A-01');
    const station = path + '/station?siteId=';
    const westQueue = await request(station + 'west', app);
    assert.ok(westQueue.waiting.some(item => item.id === receipt.taskId && item.uid === winner));
    const eastQueue = await request(station + 'main', first);
    assert.equal(eastQueue.siteId, 'main');
    assert.ok(!eastQueue.waiting.some(item => item.uid === winner));
    await request(station + 'west', first, undefined, 403);
    let web = await request(path + '/problems', member);
    // Publishing a new seat table can retire a browser used before the
    // change. Follow the same explicit takeover flow as the seat holder.
    if (web.url) {
        assert.equal(web.url, '/d/trial' + path + '/machine');
        const machine = await request(path + '/machine', member);
        await request(path + '/machine', member, { revision: machine.old.revision, nonce: machine.nonce });
        web = await request(path + '/problems', member);
    }
    assert.equal(web.tsdoc.attend, 1);
    await request(path + '/cc', captain, undefined, 403);
    for (const who of [remote, localCC]) {
        await request(path + '/problems', who, undefined, 403);
        const { proof, code } = await request(path + '/cc/connect', {}, { client: '0.6.0', protocol: 2, build: '7.000000000abc', manual: true });
        const auth = { 'X-HCB-CC': proof };
        const { nonce } = await request(path + '/cc', who);
        await request(path + '/cc', who, { code, nonce });
        const confirm = await request(path + '/cc/status', auth, {});
        assert.equal(confirm.stage, 'confirm');
        const entered = await request(path + '/cc/enter', auth, { revision: confirm.revision, takeover: confirm.takeover });
        assert.equal(entered.stage, 'running');
        await request(path + '/cc/exit', auth, {});
    }
    state = await read();
    for (const id of [vuid, 903, 907, winner]) assert.ok(byUid(state, id).entered);
    await nextPhase();
    // A warm full-contest cache must never be returned for a site administrator.
    const presence = path + '/presence/data';
    assert.equal((await request(presence, app)).total, 4);
    const visible = snapshot => snapshot.zones.flatMap(zone => zone.teams.map(team => team.uid)).sort();
    assert.deepEqual(visible(await request(presence, first)), [vuid, 907].sort());
    assert.deepEqual(visible(await request(presence + '?siteId=west', app)), [winner]);
    await request(presence + '?siteId=west', first, undefined, 403);
    await change(state, assign(vuid, 'main', ''), browser, 400);
    const demoted = await change(state, { action: 'save', admins: [],
        sites: state.sites.map(site => site.id === 'west' ? { ...site, admins: [906] } : site) }, managerDesktop);
    assert.deepEqual(demoted.scope, { contest: false, siteIds: ['west'] });
    assert.deepEqual(demoted.roster.map(row => row.uid), [winner]);
    assert.deepEqual(demoted.onlineGroups, []);
    state = await change(demoted, { action: 'save', sites: state.sites, admins: [906] });
    const ended = await change(state, { action: 'save', sites: state.sites, admins: [] }, managerDesktop);
    assert.deepEqual(ended, { accessEnded: true, revision: state.revision + 1 });
    await request(sites + '/data', managerDesktop, undefined, 403);
    state = await read();
    const withoutEastAdmin = structuredClone(state.sites);
    for (const site of withoutEastAdmin) site.admins = site.admins.filter(id => id !== uid);
    await change(state, { action: 'save', sites: withoutEastAdmin, admins: [], onlineGroups: state.onlineGroups });
    await request(sites + '/data', first, undefined, 403);
    await request(sites + '/data', eastAdmin, undefined, 403);
    await request(sites + '/data', manager, undefined, 403);
    await request(lab + '?siteId=main', first, undefined, 403);
    await request(presence, first, undefined, 403);
    await request(station + 'main', first, undefined, 403);

    const spare = await ContestModel.add(domain, 'Venue retirement', 'Trial', 82, 'acm', future, end, [pid]);
    const sparePath = '/contest/' + spare + '/sites';
    const initial = await request(sparePath, browser, { ...setup, revision: 0 });
    const venues = ctx.db.collection('hcb.venues');
    const key = domain + '/' + spare;
    const staff = [{ uid: 906, jobs: ['documents'] }];
    await venues.insertOne({ _id: key, domain, tid: String(spare), staff, seats: [{ uid: 901 }] });
    const retire = { action: 'save', revision: initial.revision, sites: initial.sites.filter(site => site.id !== 'main') };
    await request(sparePath, browser, retire, 400);
    await venues.updateOne({ _id: key }, { $set: { seats: [], 'lab.devices': [{ id: 'bound' }] } });
    await request(sparePath, browser, retire, 400);
    await venues.updateOne({ _id: key }, { $set: { 'lab.devices': [] } });
    const remaining = await request(sparePath, browser, retire);
    assert.deepEqual(remaining.sites.map(site => site.id), ['west', 'net', 'eastcc']);
    assert.deepEqual((await venues.findOne({ _id: key })).staff, staff);
    await venues.insertOne({ _id: key + '/site/west', domain, tid: String(spare), siteId: 'west', staff, seats: [] });
    await request(sparePath, browser, { action: 'save', revision: remaining.revision,
        sites: remaining.sites.filter(site => site.id !== 'west') }, 400);

    // Only an anonymous room layout may be reused. A saved draft can contain
    // personal data and credentials which must stay in its own contest.
    await venues.updateOne({ _id: key + '/site/west' }, { $set: {
        'lab.draft': { areas: [{ code: 'A', name: '西楼', start: 8, count: 4, reserved: ['A-09'], disabled: ['A-11'] }],
            teams: [{ uid: 907, seat: 'A-08', name: 'not-in-the-template' }] },
    } });
    const layout = await request(sparePath, browser, { action: 'save-template', name: '西楼机位', revision: remaining.revision });
    const reusable = layout.templates.find(item => item.name === '西楼机位');
    assert.deepEqual(reusable.sites, [
        { name: '西校区', sections: [{ ...setup.sites[1].sections[0], desks: { start: 8, count: 4, reserved: [9], disabled: [11] } }] },
        { name: '网络考点', sections: setup.sites[2].sections },
        { name: '东校区二号楼', sections: setup.sites[3].sections },
    ]);
    console.log('OK multi-site Hydro registration, seat limits, scoped authority and Web/CC routing');
};

module.exports.transfer = async function transferTrial(data, legacy = false) {
    const { ctx, request, browser, first } = data;
    const { ContestModel, domain, pid, future, end, setup, localCC, manager, remote, eastAdmin } = await createCampus(data);
    const { PERM, ProblemModel } = require('hydrooj');
    ctx.Route('problem_submit', '/p/:pid/submit', require('hydrooj/src/handler/problem').ProblemSubmitHandler, PERM.PERM_SUBMIT_PROBLEM);
    ctx.Route('record_detail', '/record/:rid', require('hydrooj/src/handler/record').RecordDetailHandler);
    await ProblemModel.edit(domain, pid, { config: 'time: 1s\nmemory: 256m\nlangs: [cc]\n' });
    const tid = await ContestModel.add(domain, 'Emergency', 'Trial', 82, 'acm', future, end, [pid], false);
    const { builtIn } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/contest-features.ts');
    await ContestModel.edit(domain, tid, { xcpcioProfile: { ...builtIn('onsite'), revision: 2 } });
    const base = '/contest/' + tid;
    const sites = base + '/sites';
    const read = () => request(sites + '/data', browser);
    const actor = legacy ? first : browser;
    const change = (state, patch, who = actor, expected = 200) =>
        request(sites, who, { revision: state.revision, ...patch }, expected);
    setup.sites[1].groups = ['remote'];
    const plans = ctx.db.collection('hcb.sites');
    const key = domain + '/' + tid;
    await change(await read(), setup, browser);
    // The previous schema allowed CC and Web rooms under one site. Only
    // pre-existing documents may still use that configuration.
    if (legacy) {
        await plans.updateOne({ _id: key }, { $set: { 'sites.0.sections.1.policy': 'cc' } });
        const previous = await read();
        await change(previous, { action: 'save', sites: previous.sites }, browser, 400);
    }
    const origin = legacy ? 'main' : 'eastcc';
    const machineKey = legacy ? key : key + '/site/eastcc';
    await request(base + '?hcbSite=' + origin, localCC, { operation: 'attend' });
    await request(base + '?hcbSite=net', remote, { operation: 'attend' });
    await change(await read(), { action: 'assign', uids: [907], siteId: origin, section: 'B' }, first);
    const preview = { action: 'preview-transfer', uid: 907, siteId: 'main', section: 'A' };
    await change(await read(), preview, actor, 400);
    if (!legacy) await change(await read(), preview, first, 403);
    await ContestModel.edit(domain, tid, { beginAt: new Date(Date.now() - 30000) });
    const enter = async (who, expected = 200) => {
        const { proof, code } = await request(base + '/cc/connect', {}, { client: '0.6.0', protocol: 2, build: '7.000000000abc', manual: true });
        const auth = { 'X-HCB-CC': proof };
        const { nonce } = await request(base + '/cc', who);
        await request(base + '/cc', who, { code, nonce });
        const { revision, takeover } = await request(base + '/cc/status', auth, {});
        const result = await request(base + '/cc/enter', auth, { revision, takeover }, expected);
        if (expected === 200) assert.equal(result.stage, 'running');
        return auth;
    };
    const oldAuth = await enter(localCC);
    const netAuth = await enter(remote);
    const state = await read();
    const local = { domain, tid: String(tid), team: 907 };
    const grant = await ctx.db.collection('hcb.cc.grants').findOne(local);
    assert.equal(grant.siteId, origin);
    const send = () => request(base + '/cc/submit', oldAuth,
        { nonce: randomBytes(16).toString('hex'), problem: 'A', lang: 'cc', code: 'int main() {}', origin: 'internal' });
    const received = await send();
    assert.equal(received.state, 'received');
    const receipts = ctx.db.collection('hcb.cc.receipts');
    const historic = await receipts.findOne({ ...local, state: 'received' });
    assert.ok(historic);
    const proto = Object.getPrototypeOf(plans);
    const find = proto.findOne;
    proto.findOne = async function(filter, ...rest) {
        if (this.collectionName === 'hcb.sites' && filter.$or && filter.assignments?.$elemMatch?.entered)
            throw new Error('simulated admission lookup failure');
        return find.call(this, filter, ...rest);
    };
    try {
        const failed = await send();
        assert.equal(failed.state, 'rejected');
        assert.match(failed.reason, /无法核对分区/);
        assert.equal(await receipts.countDocuments({ ...local, state: 'pending' }), 0);
    } finally {
        proto.findOne = find;
    }
    // Model deletion and re-entry between reading the current machine and
    // writing a takeover. The replacement has the same _id and revision.
    const machines = ctx.db.collection('hcb.machines');
    const original = await machines.findOne({ key: machineKey, team: 907 });
    const replacement = { ...original, siteVersion: original.siteVersion + 1, device: randomUUID() };
    const bind = proto.findOneAndUpdate;
    proto.findOneAndUpdate = async function(filter, ...rest) {
        if (this.collectionName === 'hcb.machines' && filter._id === original._id)
            await machines.replaceOne({ _id: original._id }, replacement);
        return bind.call(this, filter, ...rest);
    };
    try {
        await enter(localCC, 403);
        assert.deepEqual(await machines.findOne({ _id: original._id }), replacement);
    } finally {
        proto.findOneAndUpdate = bind;
        await machines.replaceOne({ _id: original._id }, original);
    }
    await change(state, { ...preview, siteId: 'west' }, first, 403);
    await change(state, { ...preview, siteId: 'west' }, manager, 400); // Target eligibility
    await change(state, { ...preview, uid: 903 }, eastAdmin, 403);
    await change(state, { ...preview, siteId: 'net', section: 'R' }, manager, 400);
    const confirm = p => ({ ...preview, action: 'transfer', reason: '机房断电', confirm: true, expires: p.expires, version: p.version });
    const initial = (await change(state, preview)).transfer;
    assert.deepEqual([initial.machines, initial.pending, initial.cameras], [1, 0, 0]);
    assert.match(initial.from, /东校区.*B.*CC/);
    assert.match(initial.to, /东校区.*A.*Web/);
    await change(state, confirm(initial), manager, 409);
    await change(state, { ...confirm(initial), reason: '  ' }, actor, 400);
    await change(state, { ...confirm(initial), reason: '甲\n乙' }, actor, 400);
    await change(state, { ...confirm(initial), expires: 0 }, actor, 409);
    await receipts.insertOne({ ...local, _id: 'unconfirmed', digest: 'example', state: 'pending', created: new Date() });
    const blocked = (await change(state, preview)).transfer;
    assert.equal(blocked.pending, 1);
    await change(state, confirm(blocked), actor, 409);
    await receipts.deleteOne({ _id: 'unconfirmed' });
    await change(state, confirm(blocked), actor, 409);
    const cameras = ctx.db.collection('hcb.cc.cameras');
    await cameras.insertOne({ _id: randomUUID(), contest: key, team: 907, grant: grant._id, slot: 'main',
        channel: randomUUID(), health: { backlog: 2 }, expires: end });
    await change(state, confirm(initial), actor, 409);
    const ready = (await change(state, preview)).transfer;
    assert.deepEqual([ready.pending, ready.cameras, ready.backlog], [0, 1, 1]);
    // Pause the move between taking the short hold and checking the receipt
    // store. A new submission must not reach Hydro while this hold is active.
    const remove = proto.deleteOne;
    proto.deleteOne = async function(filter, ...rest) {
        if (this.collectionName === 'hcb.cc.cameras') throw new Error('simulated camera cleanup failure');
        return remove.call(this, filter, ...rest);
    };
    const update = proto.updateOne;
    let late;
    proto.updateOne = async function(filter, patch, ...rest) {
        const result = await update.call(this, filter, patch, ...rest);
        if (this.collectionName === 'hcb.sites' && patch?.$set?.transferHold) late = await send();
        return result;
    };
    try {
        const moved = await change(state, confirm(ready));
        assert.match(moved.warning, /旧授权已失效/);
        assert.equal(moved.revision, state.revision + 1);
        assert.equal(moved.roster.length, legacy ? 1 : 2);
        const row = moved.roster.find(item => item.uid === 907);
        assert.equal(row.entered, false);
        assert.equal(row.siteId, 'main');
        assert.equal(row.section, 'A');
        assert.equal(row.kind, 'onsite');
    } finally {
        proto.updateOne = update;
        proto.deleteOne = remove;
    }
    assert.equal(late?.state, 'rejected');
    assert.match(late.reason, /分区/);
    assert.equal(await receipts.countDocuments({ ...local, state: 'received' }), 1);
    assert.equal(await receipts.countDocuments({ ...local, state: 'pending' }), 0);
    assert.deepEqual(await receipts.findOne({ _id: historic._id }), historic);
    assert.equal((await plans.findOne({ _id: key })).transferHold, undefined);
    assert.equal(await ctx.db.collection('hcb.cc.grants').countDocuments(local), 0);
    assert.equal(await ctx.db.collection('hcb.machines').countDocuments({ key: machineKey, team: 907 }), 0);
    await change(state, confirm(ready), actor, 409);
    await request(base + '/cc/status', oldAuth, {}, 403);
    assert.equal((await request(base + '/cc/status', netAuth, {})).stage, 'running');
    assert.equal((await request(base + '/problems', localCC)).tsdoc.attend, 1);
    assert.equal((await read()).roster.find(r => r.uid === 907).entered, true);
    assert.ok(await ctx.db.collection('xcpcio.control.history').findOne({ contestId: String(tid), action: '应急调区', reason: '机房断电' }));
    console.log('OK emergency re-entry, race with CC receipt, permissions, history and isolation');
};

// Each trial gets a fresh Hydro process and HTTP rate window. The cases must
// remain independent of the speed of the Mongo host.
module.exports.points = async function pointsTrial(data) {
    const { ctx, request, browser, app, first } = data;
    const { ContestModel, domain, pid, future, end, setup, vuid, captain, member, remote } = await createCampus(data);
    // Repeat the same registration on both points rules, with real Hydro virtual
    // teams and an individual joining from home. Neither rule may revive ACM UI.
    for (const rule of ['ioi', 'strictioi']) {
        const scored = await ContestModel.add(domain, 'Mixed ' + rule, 'Trial', 82, rule, future, end, [pid]);
        const base = '/contest/' + scored;
        const endpoint = base + '/sites';
        const info = await request(endpoint + '/data', browser);
        await request(endpoint, browser, { action: 'enableTeam', revision: info.revision });
        const activated = await request(endpoint, app, { ...setup, revision: info.revision });
        assert.equal(activated.rule, rule);
        assert.equal(activated.allowTeam, true);
        const control = await request(base + '/control/data?view=settings', app);
        assert.equal(control.rule, rule);
        assert.equal(control.canVerdict, false);
        assert.ok(control.links.board.endsWith('/scoreboard'));
        for (const link of ['jury', 'balloons', 'resolver', 'screens', 'publicBoard', 'audience'])
            assert.equal(control.links[link], null);
        assert.deepEqual((await request(base, remote)).hcbSiteRegistration.sites.map(s => s.id), ['net']);
        await request(base + '?hcbSite=main', captain, { operation: 'attend', vuid });
        await request(base, remote, { operation: 'attend' });
        const pending = await request(endpoint + '/data', first);
        assert.deepEqual(pending.roster.map(r => r.uid), [vuid]);
        await request(endpoint, first, { action: 'auto', revision: pending.revision });
        assert.equal((await request(base, member)).hcbSiteRegistration.current.mode, 'web');
        assert.equal((await request(base, remote)).hcbSiteRegistration.current.mode, 'cc');
        await request(base + '/results', first, undefined, 403);
    }

    // An interrupted first save must not let participants fall back to the Web.
    // A full administrator can repair the missing configuration on this same page.
    const repair = await ContestModel.add(domain, 'Repair', 'Trial', 82, 'acm', future, end, [pid]);
    await ContestModel.edit(domain, repair, { hcbSitesRequired: true });
    const recover = '/contest/' + repair + '/sites';
    await request(recover + '/data', member, undefined, 409);
    const repairData = await request(recover + '/data', browser);
    assert.equal(repairData.enabled, false);
    const repaired = await request(recover, browser, { action: 'save', revision: 0, sites: repairData.sites });
    assert.equal(repaired.enabled, true);
    assert.equal((await request(recover + '/data', browser)).revision, 1);

    // A process may stop on either side of the native registration write.
    // The first expired lease has a stale team snapshot. An unrelated visitor
    // must still recover the confirmed individual and the abandoned lease.
    const plans = ctx.db.collection('hcb.sites');
    const key = { _id: domain + '/' + repair };
    await request(recover, browser, { action: 'enableTeam', revision: repaired.revision });
    await request('/contest/' + repair, captain, { operation: 'attend', vuid });
    const interrupted = [903, 904].map(id => ({ uid: id, siteId: 'main', section: 'A', kind: 'onsite',
        version: 2, lease: randomUUID(), expires: Date.now() - 1000 }));
    interrupted.unshift({ ...interrupted[0], uid: vuid, members: [901, 905], lease: randomUUID() });
    await plans.updateOne(key, { $set: { assignments: interrupted }, $inc: { revision: 1 } });
    await ContestModel.attend(domain, repair, 903);
    const { TokenModel, PERM } = require('hydrooj');
    const [visitor] = await TokenModel.add(TokenModel.TYPE_SESSION, 600, { uid: 907, scope: PERM.PERM_ALL.toString() });
    assert.ok((await request('/contest/' + repair, { cookie: 'sid=' + visitor })).hcbSiteRegistration.sites.length);
    const accepted = (await plans.findOne(key)).assignments;
    assert.deepEqual(accepted.map(r => r.uid), [903]);
    assert.equal(accepted[0].lease, undefined);
    assert.equal(accepted[0].expires, undefined);
    const recovered = await request(recover + '/data', browser);
    assert.deepEqual(recovered.roster.map(r => r.uid).sort(), [vuid, 903].sort());

    // A signup after opening the editor must survive a label edit. Keep
    // stricter revision checks for quotas and for another operator's rename.
    const labels = { action: 'save', revision: recovered.revision, settingsKey: recovered.settingsKey,
        admins: recovered.admins, onlineGroups: recovered.onlineGroups, sites: structuredClone(recovered.sites) };
    labels.sites[0].name = '新校区';
    labels.sites[0].sections[0].name = '一号楼';
    await request('/contest/' + repair, { cookie: 'sid=' + visitor }, { operation: 'attend' });
    const enrolled = await plans.findOne(key);
    assert.deepEqual(enrolled.assignments.map(row => row.uid).sort(), [903, 907]);
    const quota = structuredClone(labels);
    quota.sites[0].sections[0].capacity++;
    await request(recover, browser, quota, 409);
    await request(recover, browser, { ...labels, settingsKey: undefined }, 409);
    const renamed = await request(recover, browser, labels);
    assert.equal(renamed.sites[0].name, '新校区');
    assert.equal(renamed.sites[0].sections[0].name, '一号楼');
    assert.equal(renamed.revision, enrolled.revision + 1);
    assert.deepEqual((await plans.findOne(key)).assignments, enrolled.assignments);
    assert.notEqual(renamed.settingsKey, recovered.settingsKey);
    labels.sites[0].name = '不同的名称';
    await request(recover, browser, labels, 409);

    // No venue requirements should leak into a different contest.
    const weekly = await ContestModel.add(domain, '周赛', 'Trial', 82, 'acm', new Date(Date.now() - 1000), end, [pid]);
    const basic = '/contest/' + weekly;
    assert.equal((await request(basic, member)).hcbSiteRegistration, undefined);
    await request(basic, member, { operation: 'attend' });
    assert.equal((await request(basic + '/problems', member)).tsdoc.attend, 1);
    console.log('OK points-rule registration, setup recovery and weekly compatibility');
};

module.exports.legacyDesks = async function legacyDesks(data) {
    const { ctx, browser, request } = data;
    const { ContestModel, domain, pid, future, end, setup, west } = await createCampus(data);
    const { builtIn } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/contest-features.ts');
    const tid = await ContestModel.add(domain, 'Legacy desks', 'Trial', 82, 'acm', future, end, [pid]);
    await ContestModel.edit(domain, tid, { xcpcioProfile: { ...builtIn('onsite'), revision: 2 } });
    const base = '/contest/' + tid, endpoint = base + '/sites';
    const read = () => request(endpoint + '/data', browser);
    const sections = ['A', 'B'].map(code => ({ code, name: code + ' 区', capacity: 2, kind: 'onsite', policy: 'agent' }));
    await request(endpoint, browser, { action: 'save', revision: (await read()).revision, sites: [{ ...setup.sites[1], sections }] });
    const key = domain + '/' + tid;
    const plans = ctx.db.collection('hcb.sites');
    await ctx.db.collection('hcb.venues').insertOne({
        _id: key + '/site/west', domain, tid: String(tid), siteId: 'west', revision: 1, staff: [], seats: [],
        lab: { draft: { teams: [], areas: [
            { code: 'A', name: 'A 区', start: 1, count: 2, reserved: ['A-01'], disabled: ['A-02'] },
            { code: 'B', name: 'B 区', start: 1, count: 2, reserved: [], disabled: [] },
        ] } },
    });
    assert.equal((await request(base, west)).hcbSiteRegistration.sites[0].remaining, 2);
    await request(base + '?hcbSite=west', west, { operation: 'attend' });
    const state = await read();
    assert.deepEqual(state.sites[0].sections.map(s => s.capacity), [0, 2]);
    const placed = await request(endpoint, browser, { action: 'auto', siteId: 'west', revision: state.revision });
    assert.equal(placed.roster[0].section, 'B');
    const target = { revision: placed.revision, siteId: 'west', section: 'A' };
    await request(endpoint, browser, { ...target, action: 'assign', uids: [904] }, 400);
    assert.equal((await read()).roster[0].section, 'B');
    const stored = await plans.findOne({ _id: key });
    assert.deepEqual(stored.sites[0].sections, sections);
    await plans.updateOne({ _id: key }, { $set: { 'assignments.0.entered': true } });
    await request(endpoint, browser, { ...target, action: 'preview-transfer', uid: 904 }, 400);
    assert.equal((await read()).revision, placed.revision);
};

module.exports.options = async function optionsTrial(data) {
    const { request, browser, first, ctx } = data;
    const { ContestModel, domain, pid, future, end, setup, remote, localCC, west, challenger } = await createCampus(data);
    const { ProblemModel } = require('hydrooj');
    const { builtIn } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/contest-features.ts');
    const warmup = pid + 1;
    await ProblemModel.addWithId(domain, warmup, 'P7302', 'Warmup', 'Example', 82);
    for (const id of [pid, warmup])
        await ProblemModel.edit(domain, id, { config: 'time: 1s\nmemory: 256m\nlangs: [cc]\n', hidden: false });
    const tid = await ContestModel.add(domain, 'Per-site settings', 'Trial', 82, 'ioi', future, end, [pid]);
    await ContestModel.edit(domain, tid, { xcpcioProfile: { ...builtIn('xcpc-onsite', 'ioi'), revision: 1 }, allowPrint: true });
    const base = '/contest/' + tid;
    const endpoint = base + '/sites';
    const read = (who = browser) => request(endpoint + '/data', who);
    const save = (state, patch, who = browser, status = 200) => request(endpoint, who, {
        action: 'save', revision: state.revision, sites: state.sites, ...patch,
    }, status);
    setup.ccDefaults = { warmup, retention: '赛后 30 天' };
    const [, physical, network, onsite] = setup.sites;
    physical.sections[0].desks = { start: 1, count: 3, reserved: [2], disabled: [3] };
    network.printEnabled = true;
    const initial = await read();
    for (const [siteId, patch] of [['main', { policy: 'agent' }], [onsite.id, { kind: 'online' }]]) {
        const mixed = structuredClone(setup);
        Object.assign(mixed.sites.find(site => site.id === siteId).sections[1], patch);
        await save(initial, mixed, browser, 400);
    }
    const overflow = structuredClone(setup);
    overflow.sites[1].sections[0].capacity = 2;
    await save(initial, overflow, browser, 400);
    await save(initial, { ...setup, ccDefaults: { warmup: pid } }, browser, 400);
    assert.equal((await read()).enabled, false);
    const configured = await save(initial, setup);
    assert.deepEqual(configured.ccDefaults, setup.ccDefaults);
    assert.equal(configured.sites.find(s => s.id === network.id).printEnabled, undefined);
    const scoped = await read(first);
    await save(scoped, { ccDefaults: {} }, first, 403);
    await save(scoped, { sites: [{ ...onsite, cc: { warmup: pid } }] }, first, 400);
    const cc = { retention: '赛后 7 天' };
    const changed = await save(scoped, { sites: [{ ...onsite, cc, printEnabled: false }] }, first);
    assert.deepEqual(changed.sites.find(s => s.id === onsite.id).cc, cc);
    const updated = await read();
    assert.deepEqual(updated.ccDefaults, setup.ccDefaults);
    assert.deepEqual(updated.sites.find(s => s.id === network.id), configured.sites.find(s => s.id === network.id));
    assert.equal(updated.sites.find(s => s.id === onsite.id).printEnabled, false);

    // One physical place, even though the diagram has three numbered desks.
    const attend = (who, id, status = 200) => request(base + '?hcbSite=' + id, who, { operation: 'attend' }, status);
    await attend(west, physical.id);
    const full = (await request(base, challenger)).hcbSiteRegistration;
    assert.deepEqual(full.sites, []);
    assert.match(full.message, /已满/);
    await attend(challenger, physical.id, 403);
    assert.ok(!(await ContestModel.getStatus(domain, tid, 905))?.attend);
    const plan = await ctx.db.collection('hcb.sites').findOne({ _id: domain + '/' + tid });
    assert.deepEqual(plan.assignments.map(a => a.uid), [904]);
    await attend(localCC, onsite.id);
    await attend(remote, network.id);
    await request(endpoint, browser, { action: 'auto', revision: (await read()).revision });
    const sessions = [];
    for (const [who, retention] of [[localCC, cc.retention], [remote, setup.ccDefaults.retention]]) {
        const { proof, code } = await request(base + '/cc/connect', {}, {
            client: '0.9.0', protocol: 2, build: '5.000000000abc', manual: true,
        });
        const auth = { 'X-HCB-CC': proof };
        const { nonce } = await request(base + '/cc', who);
        await request(base + '/cc', who, { code, nonce });
        const status = await request(base + '/cc/status', auth, {});
        assert.equal(status.stage, 'confirm');
        assert.equal(status.retention, retention);
        assert.equal(status.warmup, warmup);
        assert.equal(status.testPrintEnabled, false);
        await request(base + '/cc/trialPrint', auth, {}, 403);
        const entered = await request(base + '/cc/enter', auth, { revision: status.revision });
        assert.equal(entered.stage, 'waiting');
        sessions.push(auth);
    }
    const locked = await read();
    await save(locked, { ccDefaults: { warmup } }, browser, 400);
    await save(locked, { sites: [{ ...onsite, cc: {} }] }, first, 400);
    assert.deepEqual(await read(), locked);

    // Printing may be reopened after entry without changing CC credentials.
    // The same participant can still check old tasks while intake is closed.
    await ContestModel.edit(domain, tid, { beginAt: new Date(Date.now() - 30000) });
    const status = auth => request(base + '/cc/status', auth, {});
    const [localAuth, remoteAuth] = sessions;
    const before = await status(localAuth);
    assert.equal(before.can.print, false);
    assert.equal(before.can.printStatus, true);
    await ContestModel.addPrintTask(domain, tid, 907, 'local.cpp', 'int main() {}');
    await ContestModel.addPrintTask(domain, tid, 904, 'west.cpp', 'int main() {}');
    const history = await request(base + '/cc/printStatus', localAuth, {});
    assert.deepEqual(history.tasks.map(task => task.title), ['local.cpp']);
    await request(base + '/cc/printStatus', remoteAuth, {}, 403);
    await request(base + '/cc/print', localAuth, {
        nonce: randomBytes(16).toString('hex'), filename: 'new.cpp', code: 'int main() {}',
    }, 403);
    await save(locked, { sites: [{ ...onsite, printEnabled: true }] }, first);
    const reopened = await status(localAuth);
    assert.equal(reopened.can.print, true);
    assert.equal(reopened.retention, cc.retention);
    assert.equal((await status(remoteAuth)).can.print, false);

    // This is a throwaway Hydro database with synthetic users. No monitor
    // page is open and neither team has a camera attached.
    const { applyCaptureAlerts } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/live/capture-alerts.ts');
    const selector = { _id: domain + '/' + tid };
    const alerts = ctx.db.collection('hcb.capture.alerts');
    const messages = ctx.db.collection('message');
    const notifications = () => messages.find({ from: 1, content: /监考画面缺失/ }).toArray();
    await ctx.db.collection('xcpcio.live.capture.config').updateOne(selector,
        { $set: { settings: { enabled: true, webcam: true } } }, { upsert: true });
    const scan = applyCaptureAlerts(ctx);
    await scan();
    assert.equal((await notifications()).length, 0);
    const held = await alerts.findOne(selector);
    assert.deepEqual(held.sites.map(s => s.id).sort(), [onsite.id, network.id].sort());
    // Advance only the sampling timestamps in this fixture. The real Hydro
    // model, recipient lookup and stored unread message remain in use.
    for (const s of held.sites) for (const k of Object.keys(s.faults)) s.faults[k] -= 7000;
    await alerts.updateOne(selector, { $set: { next: 0, sites: held.sites } });
    await scan();
    await alerts.updateOne(selector, { $set: { next: 0 } });
    await scan();
    const sent = await notifications();
    assert.equal(sent.length, 2);
    for (const [site, recipient] of [[onsite, data.uid], [network, 82]]) {
        const notice = sent.find(m => JSON.parse(m.content).params[0] === site.name);
        assert.deepEqual(notice.to, [recipient]);
        assert.deepEqual(JSON.parse(notice.content).params.slice(1, 4), [1, 1, 1]);
        assert.equal(JSON.parse(notice.content).url, '/d/trial' + base + '/presence?siteId=' + site.id);
        assert.doesNotMatch(notice.content, /测试学生|202490[0-9]|site90[0-9]/);
    }
    assert.equal((await status(localAuth)).can.print, true);
};

module.exports.profiles = async function profilesTrial(data) {
    const { ctx, request, browser, first, host } = data;
    const { ContestModel, UserModel, domain, pid, future, end, setup, vuid, captain, member,
        remote, localCC, manager, domainAdmin, eastAdmin } = await createCampus(data);
    const { DomainModel } = require('hydrooj');
    const tid = await ContestModel.add(domain, 'Registration profiles', 'Trial', 82, 'ioi', future, end, [pid],
        false, { allowTeam: true });
    const path = '/contest/' + tid;
    const sites = path + '/sites';
    const read = (who = browser) => request(sites + '/data', who);
    const profile = (who, id, status = 200) => request(sites + '/data?profile=' + id, who, undefined, status);
    const attend = (who, site, fields = {}, status = 200) =>
        request(path + '?hcbSite=' + site, who, { operation: 'attend', ...fields }, status);
    const registration = async who => (await request(path, who)).hcbSiteRegistration;
    const configured = await request(sites, browser, { ...setup, revision: 0 });
    assert.equal(configured.canViewProfiles, true);

    // A name in another domain cannot complete the current domain's registration.
    await DomainModel.setUserInDomain('elsewhere', 903, { displayName: '外域姓名' });
    await DomainModel.setUserInDomain(domain, 903, { displayName: '' });
    await UserModel.setById(902, {}, { studentId: '' });
    const individual = await registration(remote);
    assert.match(individual.profile.message, /真实姓名/);
    assert.ok(individual.profile.url);
    const team = await registration(captain);
    assert.equal(team.profile.message, undefined);
    assert.match(team.profile.teamMessages[vuid], /有队员尚未补齐/);
    assert.doesNotMatch(JSON.stringify(team.profile), /测试学生|studentId|2024902|学号/);
    assert.match((await registration(member)).profile.message, /学号/);
    const lookup = { action: 'preview-admission', uid: vuid };
    await request(sites, browser, { ...lookup, revision: configured.revision }, 400);
    await attend(remote, 'net', {}, 403);
    await attend(captain, 'main', { vuid }, 403);
    await request(path + '/user', browser, { operation: 'add_user', uids: [907, 903] }, 403);
    const plans = ctx.db.collection('hcb.sites');
    const key = { _id: domain + '/' + tid };
    assert.deepEqual((await plans.findOne(key)).assignments, []);
    assert.equal((await read()).revision, configured.revision);
    assert.equal((await ContestModel.get(domain, tid)).attend, 0);
    assert.equal((await registration(remote)).sites[0].remaining, 2);
    assert.equal((await registration(captain)).teams[vuid].find(site => site.id === 'main').remaining, 2);

    await DomainModel.setUserInDomain(domain, 903, { displayName: student(903).displayName });
    await UserModel.setById(902, { studentId: student(902).studentId });
    assert.equal((await registration(captain)).profile, undefined);
    const closed = await request(sites, browser, { ...setup, revision: configured.revision, registrationDeadline: Date.now() - 1000 });
    assert.match((await registration(remote)).message, /已截止/);
    await attend(captain, 'main', { vuid }, 403);
    await request(sites, eastAdmin, { ...lookup, revision: closed.revision }, 403);
    const checked = await request(sites, browser, { ...lookup, revision: closed.revision });
    assert.equal(checked.admission.memberCount, 2);
    assert.equal(checked.admission.members, undefined);
    const supplement = { action: 'admit-team', uid: vuid, siteId: 'west', reason: '核实资料后补录', confirm: true };
    const reserved = await request(sites, browser, { ...supplement, action: 'reserve-team', expires: Date.now() + 60000,
        revision: checked.revision, version: checked.admission.version });
    assert.equal((await registration(captain)).teams[vuid][0].id, 'west');
    const cancelled = await request(sites, browser, { action: 'cancel-reservation', id: reserved.reservations[0].id,
        revision: reserved.revision, confirm: true });
    assert.deepEqual((await registration(captain)).teams[vuid], []);
    const ready = await request(sites, browser, { ...lookup, revision: cancelled.revision });
    const admitted = await request(sites, browser, { ...supplement, revision: ready.revision, version: ready.admission.version });
    assert.equal(admitted.roster[0].siteId, 'west');
    assert.equal(admitted.roster[0].section, 'A');
    assert.equal(await ContestModel.getTeamVid(domain, tid, 902), vuid);
    assert.deepEqual((await ContestModel.getStatus(domain, tid, vuid)).members, [901, 902]);
    await request(sites, browser, { ...lookup, revision: admitted.revision }, 400);
    await request(path + '/user', browser, { operation: 'remove_user', uid: vuid });
    const invited = await request(sites, browser, { ...setup, revision: (await read()).revision, invitedTeams: [vuid] });
    assert.deepEqual((await registration(captain)).invited, [vuid]);
    assert.equal((await read(eastAdmin)).invitedTeams, undefined);
    await attend(remote, 'net', {}, 403);
    await attend(captain, 'main', { vuid });
    await request(sites, browser, { ...setup, revision: (await read()).revision, registrationDeadline: 0, invitedTeams: [] });
    assert.deepEqual(invited.invitedTeams, [vuid]);
    await attend(remote, 'net');
    await attend(localCC, 'eastcc');
    for (const who of [manager, domainAdmin, first, eastAdmin]) {
        const state = await read(who);
        assert.equal(state.canViewProfiles, true);
        assert.doesNotMatch(JSON.stringify(state), /"profiles"|studentId|enrollmentYear|gender|school|major|南京大学|测试学生|外域姓名/i);
    }
    const expected = (...ids) => ({ profiles: ids.map(uid => ({ uid, uname: 'site' + uid, ...student(uid) })) });
    for (const who of [manager, domainAdmin]) {
        assert.deepEqual(await profile(who, 903), expected(903));
        assert.deepEqual(await profile(who, vuid), expected(901, 902));
    }
    for (const who of [first, eastAdmin]) {
        assert.deepEqual(await profile(who, vuid), expected(901, 902));
        assert.deepEqual(await profile(who, 907), expected(907));
        await profile(who, 903, 403);
        await profile(who, 901, 403);
    }
    await profile(captain, 901, 403);
    await profile(captain, vuid, 403);
    const response = await fetch(host + '/d/trial' + sites + '/data?profile=' + vuid,
        { headers: { ...eastAdmin, Accept: 'application/json' } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /private.*no-store/);
    assert.deepEqual(await response.json(), expected(901, 902));

    // Check the same credentials again immediately after each roster change.
    await request(sites, manager, { action: 'assign', revision: (await read()).revision,
        uids: [vuid], siteId: 'west', section: 'A' });
    await profile(first, vuid, 403);
    await profile(eastAdmin, vuid, 403);
    assert.deepEqual(await profile(manager, vuid), expected(901, 902));
    await request(path + '/user', browser, { operation: 'remove_user', uid: 907 });
    await profile(first, 907, 403);
    await profile(eastAdmin, 907, 403);
    await profile(manager, 907, 403);
    await profile(domainAdmin, 907, 403);

    // Ordinary events always retain native registration, even with an incomplete profile.
    await UserModel.setById(903, {}, { major: '' });
    assert.equal((await registration(remote)).current.mode, 'cc');
    const ordinary = await ContestModel.add(domain, 'Ordinary IOI', 'Trial', 82, 'ioi', future, end, [pid]);
    const plain = '/contest/' + ordinary;
    const detail = await request(plain, remote);
    assert.equal(detail.hcbSiteRegistration, undefined);
    await request(plain, remote, { operation: 'attend' });
    assert.equal((await request(plain, remote)).tsdoc.attend, 1);
};
