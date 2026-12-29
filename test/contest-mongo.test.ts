import {markDesk} from '../lib/workstations';
import { desktopClaims } from '../lib/desktop-print';
import { hashToken, REVIEW_AFTER_MS } from '../lib/print';
import { featureStore } from '../lib/feature-store';
import { builtIn } from '../lib/contest-features';
import { defaultBalloonSettings } from '../lib/balloons';
import { revisions } from '../lib/contest-ops';
import { ccsStore } from '../lib/ccs/store';
import { ccsFixture } from './ccs-fixture';
import { createSeatStore } from '../lib/seat-store';
import { it, expect, describe, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { applyBalloons } from '../lib/balloon-routes';
import { applyPrintServers } from '../lib/print-routes';
import { createReactionStore, videoKey } from '../lib/reactions-store';
import { defaultSettings } from '../lib/settings';
import { demoData } from './fixture';
import { createServer } from 'node:net';
import { applyCapture } from '../lib/live/capture-routes';
import { defaultCaptureSettings } from '../lib/live/capture';
import { applyRecording } from '../lib/recording-routes';
import { RecordingStore } from '../lib/recording-store';
import { juryStore } from '../lib/jury-routes';

vi.mock('hydrooj', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    const { ObjectId } = createRequire(require.resolve('hydrooj/package.json'))('mongodb');
    return {
        Handler: class {
            response: any = {};
            user = { _id: 99 };
        },
        ConnectionHandler: class {},
        ObjectId,
        param: () => () => {},
        Types: {},
        SystemModel: { get: () => 'https://oj.example.org' },
        ValidationError: class extends Error {},
        PRIV: { PRIV_EDIT_SYSTEM: 32 },
        PERM: {},
        ContestModel: {
            get: async () => ({ title: 'sample' }),
            getMultiStatus: () => ({ project() { return this; }, toArray: async () => [{ uid: 1 }, { uid: 2 }] }),
        },
        DocumentModel: { TYPE_CONTEST: 30 },
        RecordModel: {},
        UserModel: { getById: async () => ({ hasPriv: (priv: number) => priv === 32 }), getList: async () => ({ 1: { _id: 1, uname: 'a' }, 2: { _id: 2, uname: 'b' } }) },
    };
});
const hostRequire = createRequire(import.meta.url);
const { MongoClient, ObjectId } = createRequire(hostRequire.resolve('hydrooj/package.json'))('mongodb');
const uri = process.env.CCS_TEST_MONGO_URI || '';
const soak = Number(process.env.HCB_CC_LOAD && process.env.HCB_CC_SOAK_SECONDS || 0);
if (!Number.isInteger(soak) || soak < 0 || soak > 21600 || soak % 12)
    throw Error('HCB_CC_SOAK_SECONDS must be a multiple of 12 between 0 and 21600');
const tid = new ObjectId();
const tdoc: any = {
    domainId: 'demo',
    docId: tid,
    title: 'Test',
    rule: 'acm',
    pids: [100, 101, 102],
    beginAt: new Date(0),
    endAt: new Date(18000000),
};
const key = 'demo/' + tid;
describe.skipIf(!uri)('Contest workflows on isolated MongoDB', () => {
    let client: any, db: any;
    beforeAll(async () => {
        if (!/^mongodb:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/.test(uri)) throw Error('Use an isolated localhost test instance');
        client = await MongoClient.connect(uri);
        db = client.db('hcb_review_' + randomUUID().replaceAll('-', ''));
    });
    beforeEach(async () => {
        await db.dropDatabase();
    });
    afterAll(async () => {
        await db?.dropDatabase();
        await client?.close();
    });
    // Use Hydro's real loader, event dispatch and contest model, outside the mocks in this process.
    async function hydroTrial(script: string, source = process.env.HCB_TEST_ADDON_DIR, timeout = 35000) {
        const home = await mkdtemp(join(tmpdir(), 'hcb-contest-test-'));
        try {
            const profile = join(home, '.hydro', 'profiles', 'trial');
            await mkdir(profile, { recursive: true });
            const database = new URL(uri);
            database.pathname = '/' + db.databaseName;
            await writeFile(join(profile, 'config.json'), JSON.stringify({ uri: database.href }));
            // Release rehearsals can point to the extracted pnpm pack archive
            // while using the same disposable Hydro profile, DB and scenarios.
            const addon = source ? resolve(source) : resolve(import.meta.dirname, '..');
            await writeFile(join(profile, 'addon.json'), JSON.stringify([addon]));
            const cli = join(dirname(hostRequire.resolve('hydrooj/package.json')), 'bin', 'hydrooj.js');
            const createContests = `
                const ctx = await new Promise(resolve => global.app.inject(['db', 'server'], c => { resolve(c); }));
                if (ctx.db.db.databaseName !== process.env.TRIAL_DB) throw Error('Wrong test database');
                const addon = global.addons['hydro-scoreboard-xcpcio-plus'];
                const { realpathSync } = require('node:fs');
                if (realpathSync(addon) !== realpathSync(${JSON.stringify(addon)})) throw Error('Wrong test addon');
                const fixtures = ${JSON.stringify(import.meta.dirname + '/')};
                ${script}
                return 'HCB_TRIAL_COMPLETE';
            `;
            const { stdout, stderr } = await promisify(execFile)(process.execPath, [cli, 'cli', 'execute', createContests], {
                cwd: home, timeout: process.env.HCB_CC_LOAD ? 480000 + soak * 1000 : process.env.HCB_UI_CAPTURE_DIR || process.env.HCB_PROFILE_SAMPLE ? 75000 : timeout,
                maxBuffer: soak ? 32 << 20 : 1 << 20,
                env: { HOME: home, TMPDIR: home, PATH: process.env.PATH, DEFAULT_STORE_PATH: join(home, 'storage'),
                    HYDRO_PROFILE: 'trial', TRIAL_DB: db.databaseName,
                    CC_REVIEW_DIR: process.env.CC_REVIEW_DIR ? resolve(process.env.CC_REVIEW_DIR) : undefined, HCB_CC_LOAD: process.env.HCB_CC_LOAD,
                    HCB_CC_CONCURRENCY: process.env.HCB_CC_CONCURRENCY, HCB_CC_CONNECT_BATCH: process.env.HCB_CC_CONNECT_BATCH,
                    HCB_CC_CLIENT_WORKER: process.env.HCB_CC_CLIENT_WORKER,
                    HCB_CC_KEEPALIVE_MS: process.env.HCB_CC_KEEPALIVE_MS,
                    HCB_CC_RETRY_READS: process.env.HCB_CC_RETRY_READS,
                    HCB_CC_STAGGER: process.env.HCB_CC_STAGGER,
                    HCB_CC_MONITOR: process.env.HCB_CC_MONITOR,
                    HCB_CC_CAMERA_RECOVERY: process.env.HCB_CC_CAMERA_RECOVERY,
                    HCB_CC_SOAK_SECONDS: String(soak),
                    HCB_ROOM_E2E: process.env.HCB_ROOM_E2E, HCB_LAB_CAPTURE: process.env.HCB_LAB_CAPTURE,
                    CHROME_PATH: process.env.CHROME_PATH, HCB_PROFILE_SAMPLE: process.env.HCB_PROFILE_SAMPLE,
                    HCB_UI_CAPTURE_DIR: process.env.HCB_UI_CAPTURE_DIR ? resolve(process.env.HCB_UI_CAPTURE_DIR) : undefined },
            });

            expect(stdout + stderr).toContain('HCB_TRIAL_COMPLETE');
            if (process.env.HCB_CC_LOAD || process.env.HCB_UI_CAPTURE_DIR || process.env.HCB_PROFILE_SAMPLE) {
                for (const line of stdout.split('\n')) {
                    if (/^(OK |Profile HTTP )/.test(line)) console.log(line);
                }
            }
            return stdout;
        } finally {
            await rm(home, { recursive: true, force: true });
        }
    }
    // Each pass boots an independent Hydro process against the same temporary database.
    // No published client, update feed or live contest is used.
    for (const [release, version, path] of [
        ['0.8.1', '2.7.1', process.env.HCB_TEST_STABLE_DIR],
        ['0.9.0-rc.1', '2.8.0-rc.1', process.env.HCB_TEST_RC1_DIR],
        ['0.9.0-rc.2', '2.8.0-rc.2', process.env.HCB_TEST_RC2_DIR],
        ['0.9.0-rc.3', '2.8.0-rc.3', process.env.HCB_TEST_RC3_DIR],
        ['0.9.0-rc.4', '2.8.0-rc.4', process.env.HCB_TEST_RC4_DIR],
        ['0.9.0-rc.5', '2.8.0-rc.5', process.env.HCB_TEST_RC5_DIR],
        ['0.9.0-rc.6', '2.8.0-rc.6', process.env.HCB_TEST_RC6_DIR],
        ['0.9.0-rc.7', '2.8.0-rc.7', process.env.HCB_TEST_RC7_DIR],
        ['0.9.0-rc.8', '2.8.0-rc.8', process.env.HCB_TEST_RC8_DIR],
        ['0.9.0', '2.8.0', process.env.HCB_TEST_090_DIR],
    ] as const) {
        it.runIf(!!path)(`keeps a running ${release} contest through upgrade, rollback and re-upgrade`, async () => {
            for (const phase of ['prepare', 'upgrade', 'rollback', 'resume'] as const) {
                const previous = phase === 'prepare' || phase === 'rollback';
                const candidate = hostRequire('../package.json').version;
                await hydroTrial(`await require(fixtures + 'upgrade-hydro.cjs')(ctx, '${phase}', '${version}', ${JSON.stringify(candidate)});`,
                    previous ? path : process.env.HCB_TEST_ADDON_DIR);
            }
        }, 180000);
    }
    it.runIf(process.env.HCB_WATCH_PROFILE === '1')('profiles the current watch list with fresh roles and partial attendance', async () => {
        await hydroTrial(`
            await require(fixtures + 'desktop-hydro.cjs')(ctx, async data => {
                const { path, browser, request, uid, first } = data;
                await request(path + 'workstations/data', browser, { action: 'grant', uid, jobs: ['watch'], revision: 0 });
                await require(fixtures + 'profile-workstations.cjs')({ ...data, watch: first, watchOnly: true });
            });
        `);
    }, 75000);
    it('authorizes a native workstation, scopes and revokes it, and runs staff HTTP controls', async () => {
        // Includes real revocation intervals, the CC flows and browser approval forms.
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx);`, undefined, 60000);
    }, process.env.HCB_CC_LOAD ? 495000 + soak * 1000 : process.env.HCB_UI_CAPTURE_DIR || process.env.HCB_PROFILE_SAMPLE ? 80000 : 65000);
    it('runs managed lab enrollment, concurrent seat claim, browser entry and handover on real Hydro', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, require(fixtures + 'lab-hydro.cjs'));`, undefined, 55000);
    }, 60000);
    it('redeems a single-use Deploy grant through Desktop and Agent on real Hydro', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, require(fixtures + 'deploy-lab.cjs'));`);
    }, 40000);
    it.runIf(!!process.env.HCB_DEPLOY_CHAIN_BIN)('runs the native Desktop, Deploy and Agent chain on real Hydro', async () => {
        const binaries = JSON.stringify(resolve(process.env.HCB_DEPLOY_CHAIN_BIN!));
        const stdout = await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, data =>
            require(fixtures + 'deploy-chain.cjs')(data, ${binaries}));`, undefined, 90000);
        const receipt = stdout.split('\n').find(line => line.startsWith('OK native Desktop and Hydro approvals,'));
        expect(receipt, 'the native Agent and controller did not complete the chain').toBeTruthy();
        console.log(receipt);
    }, 95000);
    it('creates and switches five competition scenarios on real Hydro', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, require(fixtures + 'scenario-hydro.cjs'));`);
    }, 40000);
    it('serves the contest operations center, scopes hardware readings and audits scheduled CC version changes', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, require(fixtures + 'ops-center-hydro.cjs'));`);
    }, 45000);
    it('isolates sites, native registration, Web and CC entry on real Hydro', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, require(fixtures + 'sites-hydro.cjs'));`, undefined, 55000);
    }, 60000);
    it('checks profile completeness before reserving seats and limits profile reads to current site rosters', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, require(fixtures + 'sites-hydro.cjs').profiles);`, undefined, 55000);
    }, 60000);
    it('applies per-site CC defaults, printing and physical seat limits on real Hydro', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, require(fixtures + 'sites-hydro.cjs').options);`, undefined, 55000);
    }, 60000);
    it('uses venue-only layouts for registration, management, allocation and emergency transfers', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, require(fixtures + 'sites-hydro.cjs').legacyDesks);`);
    }, 40000);
    it('previews an emergency section move, protects receipts and retires only the previous team credentials', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, require(fixtures + 'sites-hydro.cjs').transfer);`, undefined, 55000);
    }, 60000);
    it('keeps scoped emergency transfers working on stored mixed-policy sites', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, data => require(fixtures + 'sites-hydro.cjs').transfer(data, true));`, undefined, 55000);
    }, 60000);
    it('uses native team registration across mixed IOI sites, recovers first saves and keeps ordinary weekly contests simple', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, require(fixtures + 'sites-hydro.cjs').points);`, undefined, 55000);
    }, 60000);
    it.runIf(process.env.HCB_ROOM_E2E === '1')('saves a mixed contest through the points control panel in Chrome', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, require(fixtures + 'site-pages-hydro.cjs'));`, undefined, 55000);
    }, 60000);
    it('keeps CC grants section-bound and uses native IOI scores and visibility', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, require(fixtures + 'site-cc-hydro.cjs'));`, undefined, 55000);
    }, 60000);
    it('keeps IOI staff reports and CSV aligned with Hydro after rejudging', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, require(fixtures + 'points-hydro.cjs'));`, undefined, 55000);
    }, 60000);
    it('tracks mixed Web and CC announcements by Hydro team and current revision', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, require(fixtures + 'site-notices-hydro.cjs'));`, undefined, 55000);
    }, 60000);
    it('isolates physical printers, balloon tickets and volunteer links on real Hydro', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, require(fixtures + 'site-delivery-hydro.cjs'));`, undefined, 55000);
    }, 60000);
    it('runs the RC1 management workspace through real Hydro handlers and a private desktop grant', async () => {
        await hydroTrial(`await require(fixtures + 'desktop-hydro.cjs')(ctx, require(fixtures + 'management-hydro.cjs'));`);
    }, 40000);
    it('loads the addon in Hydro CLI, defaults only ACM to training and migrates old boards once on simultaneous reads', async () => {
        await hydroTrial(`
                const now = new Date(), end = new Date(+now + 3600000);
                await ContestModel.add('trial', 'oi', '', 2, 'oi', now, end, [1]);
                const tid = await ContestModel.add('trial', 'acm', '', 2, 'acm', now, end, [1]);
                const tdoc = await ContestModel.get('trial', tid);
                const { defaultSettings } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/settings.ts');
                await ctx.db.collection('document.status').insertMany([23, 24].map(uid => ({
                    uid, unrank: uid === 24, domainId: 'trial', docType: tdoc.docType, docId: tid, attend: 1, journal: [],
                })));
                await ctx.db.collection('xcpcio.enhanced.settings').insertOne({
                    _id: 'trial/' + tid, revision: 7,
                    settings: { ...defaultSettings, participationBoards: true, schoolBoards: true,
                        boardAwards: { official: { medals: { gold: 1, silver: 0, bronze: 0 } } } },
                });
                let settingsHandler;
                ctx.server.withHandlerClass('SettingsHandler', handler => { settingsHandler = handler; });
                const read = () => settingsHandler.prototype.get.call({ tdoc, response: {} });
                await Promise.all([read(), read()]);
        `);
        const documents = db.collection('document');
        expect(await documents.findOne({ domainId: 'trial', rule: 'acm' })).toMatchObject({
            allowPrint: false, xcpcioProfile: { ...builtIn('training'), revision: 1 },
        });
        const oi = await documents.findOne({ domainId: 'trial', rule: 'oi' });
        expect(oi).toBeTruthy();
        expect(oi).not.toHaveProperty('xcpcioProfile');
        const migrated = await db.collection('xcpcio.enhanced.settings').findOne({});
        expect(migrated).toMatchObject({ revision: 8, settings: {
            manualOnly: true, participationBoards: false, schoolBoards: false,
            boardAwards: { 'manual-legacy-official': { medals: { gold: 1 } } },
        } });
        expect(migrated.settings.manualBoards).toHaveLength(3);
        expect(migrated.settings.manualBoards).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'legacy-official', teamIds: ['23'] }),
            expect.objectContaining({ id: 'legacy-unofficial', teamIds: ['24'] }),
            expect.objectContaining({ id: expect.stringMatching(/^legacy-school-/), teamIds: expect.arrayContaining(['23', '24']) }),
        ]));
    }, 40000);
    function context() {
        const routes: any = {};
        const ctx: any = {
            db,
            Route: (name: string, _url: string, handler: any) => {
                routes[name] = handler;
            },
            Connection: vi.fn(),
            on: vi.fn(),
            broadcast: vi.fn(),
            i18n: { load: vi.fn() },
            injectUI: vi.fn(),
            storage: { del: vi.fn(async () => undefined) },
        };
        return { ctx, routes };
    }
    it('isolates presets per domain, snapshots applied flags, detects competing edits and rolls back failed sync', async () => {
        const { ctx } = context();
        const profiles = featureStore(ctx);
        await ctx.on.mock.calls.find(([name]: string[]) => name === 'app/started')[1]();
        const input = { action: 'create', name: '现场', ...builtIn('onsite'), token: 'forbidden', award: 'excluded' };
        await profiles.editPreset('demo', input);
        await expect(profiles.editPreset('demo', input)).rejects.toMatchObject({ code: 11000 });
        expect((await profiles.read({ ...tdoc, domainId: 'other' }, true)).presets).toHaveLength(0);
        const [preset] = (await profiles.read(tdoc, false)).presets;
        const stored = await db.collection('xcpcio.contest.presets').findOne({ _id: preset.id });
        expect(stored).not.toHaveProperty('token');
        expect(stored).not.toHaveProperty('award');
        await expect(profiles.editPreset('other', { ...preset, action: 'delete' })).rejects.toMatchObject({ status: 409 });
        const contests = db.collection('document');
        const doc = { ...tdoc, allowPrint: true, xcpcioProfile: { ...builtIn('training'), revision: 1 } };
        await contests.insertOne({ ...doc, docType: 30 });
        const balloons = { ...defaultBalloonSettings(), enabled: true };
        const versions = { print: revisions({ allowPrint: true }), balloons: revisions(balloons) };
        const request = { ...preset, revision: 1 };
        await expect(profiles.apply(doc, request, versions, balloons, async () => { throw Error('conflict'); })).rejects.toThrow('conflict');
        expect(await contests.findOne({ docId: tid })).toMatchObject({ xcpcioProfile: doc.xcpcioProfile, allowPrint: true });
        const set = vi.fn(async () => undefined);
        const profile = await profiles.apply(doc, request, versions, balloons, set);
        expect(set).toHaveBeenCalledWith(false);
        await expect(profiles.apply(doc, request, versions, balloons, set)).rejects.toMatchObject({ status: 409 });
        await profiles.editPreset('demo', { ...preset, ...builtIn('training'), action: 'update' });
        await expect(profiles.editPreset('demo', { ...preset, action: 'delete' })).rejects.toMatchObject({ status: 409 });
        await profiles.editPreset('demo', { ...preset, revision: 2, action: 'delete' });
        expect(await contests.findOne({ docId: tid })).toMatchObject({ xcpcioProfile: profile, allowPrint: false });
        expect(profile.features.balloons).toBe(true);
    });
    it('enables a single service without resuming other jobs, guards revisions and rolls back only its own writes', async () => {
        const profiles = featureStore(context().ctx);
        const docs = db.collection('document');
        const profile = { ...builtIn('training'), revision: 1 };
        profile.features.balloons = true; // enabled service, paused dispatch
        const doc = { ...tdoc, docType: 30, xcpcioProfile: profile, allowPrint: false };
        await docs.insertOne(doc);
        const getDoc = () => docs.findOne({ docId: tid });
        const set = vi.fn(async () => undefined);
        const versions = { print: revisions({ allowPrint: false }) };
        const request = { feature: 'print', revision: 1, start: true };
        await expect(profiles.apply(doc, request, {}, undefined, set, 'enable')).rejects.toMatchObject({ status: 409 });
        await profiles.apply(doc, request, versions, undefined, set, 'enable');
        expect(set).not.toHaveBeenCalled();
        expect(await getDoc()).toMatchObject({ allowPrint: true, xcpcioProfile: { revision: 2, features: { print: true, balloons: true } } });
        await expect(profiles.apply(doc, { feature: 'desk', revision: 1 }, {}, undefined, set, 'enable')).rejects.toMatchObject({ status: 409 });
        const before = await getDoc();
        await docs.updateOne({ docId: tid }, { $set: { allowPrint: false } });
        await profiles.apply(before, { feature: 'recording', revision: 2 }, {}, undefined, set, 'enable');
        expect(await getDoc()).toMatchObject({ allowPrint: false, xcpcioProfile: { revision: 3, features: { recording: true, capture: true } } });
        await docs.updateOne({ docId: tid }, { $set: { 'xcpcioProfile.features.balloons': false } });
        const balloons = defaultBalloonSettings();
        const next = await getDoc();
        await expect(profiles.apply(next, { feature: 'balloons', revision: 3, start: true }, { balloons: revisions(balloons) }, balloons, async () => {
            await docs.updateOne({ docId: tid }, { $set: { allowPrint: true } });
            throw Error('dispatch changed');
        }, 'enable')).rejects.toThrow('dispatch changed');
        expect(await getDoc()).toMatchObject({ allowPrint: true, xcpcioProfile: next.xcpcioProfile });
    });
    async function printers() {
        const { ctx, routes } = context();
        applyPrintServers(ctx);
        const servers = db.collection('xcpcio.print.servers');
        const main = {
            _id: new ObjectId(),
            enabled: true,
            lastSeen: new Date(),
            contests: [],
            seatPrefixes: [] as string[],
            printers: [{ name: 'X', status: 'idle' }],
            preferences: {},
            tests: [],
        };
        await db.collection('user').insertMany([
            { _id: 1, seat: 'A01' },
            { _id: 2, seat: 'B02' },
        ]);
        const task = (owner: number) => ({
            _id: new ObjectId(),
            docId: new ObjectId(),
            domainId: 'demo',
            docType: 32,
            parentType: 30,
            parentId: tid,
            owner,
            status: 'pending',
            title: 'a.cpp',
            content: 'int main(){}',
        });
        const poll = async (doc: any, slots = 1) => {
            const h = new routes.xcpcio_print_next();
            h.doc = doc;
            h.request = { body: { slots, receipts: true } };
            await h.post();
            return h.response.body.jobs;
        };
        return { servers, main, poll, task, docs: db.collection('document'), routes };
    }
    it('pairs a desktop exactly once, invalidates the previous connection and enforces expiry', async () => {
        const { main, servers, routes } = await printers();
        await servers.insertOne({ ...main, tokenHash: hashToken('original') });
        const admin = new routes.manage_xcpcio_printers();
        const issue = async () => {
            await admin.postPair('', JSON.stringify({ id: String(main._id) }));
            expect(admin.response.body.code).toMatch(/^hcb-pair:/);
            return JSON.parse(Buffer.from(admin.response.body.code.slice(9), 'base64url').toString()).token;
        };
        const make = async (token: string, action = 'pair') => {
            const h = new routes['xcpcio_print_' + action]();
            h.response.addHeader = vi.fn();
            h.request = { headers: { authorization: 'Bearer ' + token } };
            await h.prepare('', String(main._id));
            return h;
        };
        const token = await issue();
        await expect(make(token, 'next')).rejects.toMatchObject({ status: 401 });
        const both = await Promise.all([make(token), make(token)]);
        const results = await Promise.allSettled(both.map(h => h.post()));
        expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
        await expect(make('original', 'next')).rejects.toMatchObject({ status: 401 });
        const active = both.find(h => h.response.body?.token);
        await make(active.response.body.token, 'next');
        const expired = await issue();
        await servers.updateOne({ _id: main._id }, { $set: { 'pairing.until': new Date(0) } });
        await expect((await make(expired)).post()).rejects.toMatchObject({ status: 401 });
    });
    it('keeps newly discovered Desktop queues disabled until assigned while retaining CLI defaults', async () => {
        const { main, servers, routes, docs, task, poll } = await printers();
        await servers.insertOne({ ...main, tokenHash: hashToken('active') });
        await docs.insertOne(task(1));
        const heartbeat = async (capabilities: string[]) => {
            const h = new routes.xcpcio_print_heartbeat();
            h.response.addHeader = vi.fn();
            h.request = { headers: { authorization: 'Bearer active' }, body: { capabilities, printers: main.printers } };
            await h.prepare('', String(main._id));
            await h.post();
            return h.response.body;
        };
        expect((await heartbeat(['receipt'])).preferences.X.enabled).toBe(true);
        const desktop = ['receipt', 'guard-v1'];
        const reply = await heartbeat(desktop);
        expect(reply.guardVersion).toBe(1);
        expect(reply.preferences.X.enabled).toBe(false);
        const server = () => servers.findOne({ _id: main._id });
        expect(await poll(await server())).toHaveLength(0);
        const admin = new routes.manage_xcpcio_printers();
        await admin.postPrinter('', JSON.stringify({ id: String(main._id), printer: 'X', preference: { kind: 'document', enabled: true } }));
        expect((await heartbeat(desktop)).preferences.X.enabled).toBe(true);
        expect(await poll(await server())).toHaveLength(1);
    });
    it('locks physical dispatch across timeouts and permits only one audited manual settlement', async () => {
        const { main, poll, servers, task, docs, routes } = await printers();
        await servers.insertOne(main);
        const row = task(1);
        await docs.insertOne(row);
        const [job] = await poll(main);
        const call = async (action: string, status?: string) => {
            const h = new routes['xcpcio_print_' + action]();
            h.doc = main;
            h.request = { body: { id: job.id, printer: 'X', status } };
            await h.post();
            return h.response.body;
        };
        const results = await Promise.allSettled([call('start'), call('start')]);
        expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
        expect(await call('check')).toEqual({ guarded: true });
        await expect(call('report', 'failed')).rejects.toMatchObject({ status: 404 });
        await docs.updateOne({ _id: row._id }, { $set: { xcpcioClaimedAt: new Date(0), 'xcpcioGuard.at': new Date(0) } });
        expect(await poll(main)).toHaveLength(0);
        const guards = desktopClaims(name => db.collection(name));
        expect(await guards.pending()).toHaveLength(1);
        await guards.resolve(job.id, 'retry', '已检查出纸口和系统队列', 99);
        await expect(guards.resolve(job.id, 'printed', '晚到的操作', 99)).rejects.toMatchObject({ status: 409 });
        expect((await docs.findOne({ _id: row._id })).xcpcioResolutions).toHaveLength(1);
        expect(await call('check')).toEqual({ guarded: false });
        const [next] = await poll(main);
        expect(next.id).not.toBe(job.id);
        await expect(call('report', 'printed')).rejects.toMatchObject({ status: 404 });
        job.id = next.id;
        await call('start');
        await call('report', 'printed');
        await call('report', 'printed');
        expect(await guards.pending()).toHaveLength(0);
        expect((await servers.findOne({ _id: main._id })).stats.printed).toBe(1);
    });
    it('never dispatches held or delivered balloon tickets, even after the client has claimed one', async () => {
        const guards = desktopClaims(name => db.collection(name));
        const balloons = db.collection('xcpcio.balloons');
        const _id = new ObjectId(), claim = String(new ObjectId()), id = 'balloon-' + _id + '.' + claim;
        await db.collection('xcpcio.balloon.settings').insertOne({ _id: 'test', settings: { enabled: true, tickets: { enabled: true } } });
        await balloons.insertOne({ _id, state: 'active', contest: 'test', held: true, delivered: null,
            ticket: { server: 'A', status: 'printing', claim, printer: 'T', claimedAt: new Date(), prints: 0 } });
        const start = () => guards.start(id, 'A', 'T');
        await expect(start()).rejects.toMatchObject({ status: 409 });
        await balloons.updateOne({ _id }, { $set: { held: false } });
        await start();
        await expect(start()).rejects.toMatchObject({ status: 409 });
        await balloons.updateOne({ _id }, { $set: { delivered: {}, 'xcpcioGuard.at': new Date(Date.now() - REVIEW_AFTER_MS - 100) } });
        await expect(guards.resolve(id, 'retry', '已送达', 99)).rejects.toMatchObject({ status: 409 });
        await guards.resolve(id, 'printed', '核对完成', 99);
        expect((await balloons.findOne({ _id })).ticket.prints).toBe(1);
    });
    it('stops a previously claimed ticket at the freeze even before reconciliation, until unlock', async () => {
        const { ContestModel } = await import('hydrooj');
        const contest = { lockAt: new Date(Date.now() - 10), unlocked: false };
        const get = vi.spyOn(ContestModel, 'get').mockResolvedValue(contest as any);
        try {
            const guards = desktopClaims(name => db.collection(name));
            const balloons = db.collection('xcpcio.balloons');
            const _id = new ObjectId(), claim = String(new ObjectId()), key = 'demo/' + tid;
            await db.collection('xcpcio.balloon.settings').insertOne({
                _id: key, settings: { enabled: true, afterFreeze: 'stop', tickets: { enabled: true } },
            });
            await balloons.insertOne({ _id, state: 'active', contest: key, held: false, delivered: null,
                ticket: { server: 'A', status: 'printing', claim, printer: 'T', claimedAt: new Date(Date.now() - 1000) } });
            const start = () => guards.start('balloon-' + _id + '.' + claim, 'A', 'T');
            await expect(start()).rejects.toMatchObject({ status: 409 });
            expect(get).toHaveBeenCalledWith('demo', tid);
            expect((await balloons.findOne({ _id })).xcpcioGuard).toBeUndefined();
            contest.unlocked = true;
            await expect(start()).resolves.toEqual({ ok: true });
            await expect(start()).rejects.toMatchObject({ status: 409 });
        } finally { get.mockRestore(); }
    });
    it('R07 lets a document printer take over when the only seat-specific PC only prints receipts', async () => {
        const { servers, main, poll, task, docs } = await printers();
        const receipt = {
            ...main,
            _id: new ObjectId(),
            seatPrefixes: ['A'],
            preferences: { X: { enabled: true, kind: 'receipt' } },
        };
        await servers.insertMany([main, receipt]);
        await docs.insertOne(task(1));
        expect(await poll(receipt, 0)).toHaveLength(0);
        expect(await poll(main)).toHaveLength(1);
    });
    it('R07 reserves the area even when a document device is offline or disabled', async () => {
        const { servers, main, poll, task, docs } = await printers();
        const named = { ...main, _id: new ObjectId(), seatPrefixes: ['A'] };
        await servers.insertMany([main, named]);
        for (const patch of [{ 'printers.0.status': 'offline' }, { 'printers.0.status': 'idle', 'preferences.X.enabled': false }]) {
            await servers.updateOne({ _id: named._id }, { $set: patch });
            await docs.insertOne(task(1));
            expect(await poll(main)).toHaveLength(0);
        }
        await servers.updateOne({ _id: named._id }, { $set: { preferences: {} } });
        await docs.insertOne(task(1));
        expect(await poll(main)).toHaveLength(0);
        expect(await poll(named)).toHaveLength(1);
    });
    it('R08 reaches the first matching seat beyond 2000 older requests in repeated polls', async () => {
        const { servers, main, poll, task, docs } = await printers();
        const other = { ...main, _id: new ObjectId(), seatPrefixes: ['A'] };
        main.seatPrefixes = ['B'];
        await servers.insertMany([main, other]);
        await docs.insertMany([...Array.from({ length: 2000 }, () => task(1)), task(2)]);
        const jobs = [...(await poll(main)), ...(await poll(main))];
        expect(jobs).toHaveLength(1);
    });
    it('R09 rejects an old acknowledgement after reallocation to the same PC', async () => {
        const { servers, main, poll, task, docs, routes } = await printers();
        await servers.insertOne(main);
        const row = task(1);
        await docs.insertOne(row);
        const first = (await poll(main))[0];
        await docs.updateOne({ _id: row._id }, { $set: { xcpcioClaimedAt: new Date(0) } });
        const second = (await poll(main))[0];
        expect(second.id).not.toBe(first.id);
        expect(second.id.split('.')[0]).toBe(first.id.split('.')[0]);
        const h = new routes.xcpcio_print_report();
        h.doc = main;
        h.request = { body: { id: first.id, status: 'printed', printer: 'X' } };
        await expect(h.post()).rejects.toMatchObject({ status: 404 });
        expect((await docs.findOne({ _id: row._id })).status).toEqual('printing');
        h.request.body.id = second.id;
        await h.post();
        await h.post();
        expect((await servers.findOne({ _id: main._id })).stats.printed).toBe(1);
    });
    it('R09 refuses a stale report on a different PC and accepts a pre-upgrade job once', async () => {
        const { servers, main, poll, task, docs, routes } = await printers();
        const other = { ...main, _id: new ObjectId() };
        await servers.insertMany([main, other]);
        const row = task(1);
        await docs.insertOne(row);
        const first = (await poll(main))[0];
        await docs.updateOne({ _id: row._id }, { $set: { xcpcioClaimedAt: new Date(0) } });
        const second = (await poll(other))[0];
        const report = (doc: any, id: string) => {
            const h = new routes.xcpcio_print_report();
            h.doc = doc;
            h.request = { body: { id, status: 'printed', printer: 'X' } };
            return h.post();
        };
        await expect(report(main, first.id)).rejects.toMatchObject({ status: 404 });
        await expect(report(other, String(row.docId))).rejects.toMatchObject({ status: 404 });
        await report(other, second.id);
        const legacy = { ...task(1), status: 'printing', xcpcioServer: String(main._id) };
        await docs.insertOne(legacy);
        await report(main, String(legacy.docId));
        expect((await servers.findOne({ _id: main._id })).stats.printed).toBe(1);
        expect((await servers.findOne({ _id: other._id })).stats.printed).toBe(1);
    });
    it('R09 also binds balloon ticket reports to the exact attempt and counts a replay once', async () => {
        const { ctx } = context();
        let dispose = () => {};
        ctx.effect = (factory: () => () => void) => { dispose = factory(); };
        const { receipts } = applyBalloons(ctx, { loadSettings: async () => defaultSettings });
        try {
            const _id = new ObjectId(), claim = String(new ObjectId()), server = String(new ObjectId());
            const tickets = db.collection('xcpcio.balloons');
            await tickets.insertOne({ _id, contest: key, ticket: { server, status: 'printing', claim, prints: 0 } });
            const report = (id: string) => receipts.report(id, server, 'printed', 'receipt', '');
            expect(await report(`balloon-${_id}`)).toBe(false);
            expect(await report(`balloon-${_id}.${new ObjectId()}`)).toBe(false);
            expect(await report(`balloon-${_id}.${claim}`)).toBe(true);
            expect(await report(`balloon-${_id}.${claim}`)).toBe('duplicate');
            expect((await tickets.findOne({ _id })).ticket.prints).toBe(1);
        } finally { dispose(); }
    });
    function videoSetup() {
        const { ctx } = context(),
            data = demoData();
        const later = { ...data.submissions[0], team_id: '1', timestamp: 120000, submission_id: 'a'.repeat(24) };
        const earlier = { ...later, team_id: '2', timestamp: 60000, submission_id: 'b'.repeat(24) };
        data.submissions = [later];
        const store = createReactionStore(ctx, {
            loadData: async () => data,
            loadSettings: async () => ({ ...defaultSettings, firstSolve: true }),
        });
        const clip = (run: typeof later, time: number) =>
            db
                .collection('xcpcio.recording.clips')
                .insertOne({
                    _id: key + '/' + run.submission_id,
                    contestKey: key,
                    rid: run.submission_id,
                    teamUid: +run.team_id,
                    pid: 100,
                    state: 'ready',
                    readyAt: time,
                    judgedAt: time - 2000,
                    submittedAt: run.timestamp,
                });
        const video = (_rid: string) => store.videos.findOne({ _id: videoKey(key, _rid, 'portrait') });
        return { store, earlier, later, data, clip, video };
    }
    it('R10 never recreates an explicitly removed product after temporarily losing a verdict', async () => {
        const { store, later, data, clip, video } = videoSetup();
        await clip(later, Date.now());
        await store.sync(tdoc, true);
        const row = (await video(later.submission_id))!;
        await store.videos.updateOne({ _id: row._id }, { $set: { state: 'removed', hidden: { by: 1, at: Date.now() } } });
        data.submissions = [];
        await store.sync(tdoc, true);
        data.submissions = [later];
        await store.sync(tdoc, true);
        expect((await video(later.submission_id))?.state).toEqual('removed');
    });
    it('R11 recomputes the previous first solve when a slower earlier submission is accepted', async () => {
        const { store, later, data, earlier, clip, video } = videoSetup();
        await clip(later, Date.now() - 60_000);
        await store.sync(tdoc);
        expect((await video(later.submission_id))?.firstSolve).toBe(true);
        data.submissions.push(earlier);
        await clip(earlier, Date.now());
        store.invalidate(key);
        await store.sync(tdoc);
        expect((await video(earlier.submission_id))?.firstSolve).toBe(true);
        expect((await video(later.submission_id))?.firstSolve).toBe(false);
    });
    const normalSchedule = process.env.HCB_RELAY_TIMED_TEST === '1';
    it.skipIf(!process.env.HCB_RELAY_TEST_BIN)('switches a live contest between two relays, pins existing recordings and never falls back to direct', async () => {
        const { ctx, routes } = context();
        const disposers: (() => void)[] = [];
        ctx.effect = (factory: () => () => void) => disposers.push(factory());
        const root = await mkdtemp(join(tmpdir(), 'hcb-relay-mongo-'));
        const freePort = () => new Promise<number>((resolve, reject) => {
            const socket = createServer();
            socket.once('error', reject);
            socket.listen(0, '127.0.0.1', () => {
                const address = socket.address();
                if (!address || typeof address === 'string') throw Error('no port');
                socket.close(() => resolve(address.port));
            });
        });
        const runner = '../scripts/check-video-relay.mjs';
        const { testRelay } = await import(runner);
        vi.stubEnv('HCB_RELAY_INTERNAL_URL', '');
        vi.stubEnv('HCB_RELAY_KEY', '');
        vi.stubEnv('HCB_RELAY_URL', '');
        vi.stubEnv('HCB_RELAY_REQUIRED', '');
        const { configuredRegistry, setRelayConnection, relayId } = await import('../lib/live/video-relay');
        let service, spare;
        try {
            service = await testRelay(process.env.HCB_RELAY_TEST_BIN, 'http://localhost:9999', root, freePort);
            const primary = configuredRegistry()!;
            spare = await testRelay(process.env.HCB_RELAY_TEST_BIN, 'http://localhost:9999', join(root, 'spare'), freePort);
            const node = relayId(spare.url);
            setRelayConnection({ ...primary, nodes: { [node]: configuredRegistry()! } });
            const { probeRecordingStorage } = await import('../lib/recording-tests');
            const probe = await probeRecordingStorage(node);
            expect(probe.bytes).toBe(50 << 20);
            expect(probe.writeMBps).toBeGreaterThan(0);
            expect(probe.readMBps).toBeGreaterThan(0);
            const config = db.collection('xcpcio.live.capture.config');
            const settings = defaultCaptureSettings();
            settings.enabled = settings.recording.archive.enabled = true;
            await config.insertOne({ _id: key, settings });
            const app = applyCapture(ctx, { key: () => key, stunPort: 0 } as any);
            const device = { _id: new ObjectId().toString(), teamUid: 1 };
            const h = new routes.contest_xcpcio_recording_own_upload();
            h.limitRate = vi.fn();
            h.request = {};
            const blob = Buffer.from('0000ftypmp42test-data');
            h.args = { deviceId: device._id, teamUid: 1, kind: 'archive', stream: 'screen', startMs: 1000, endMs: 8000,
                bytes: blob.length, mime: 'video/mp4', relayStage: 'begin' };
            const upload = () => h.upload(tdoc, device, 1);
            await upload();
            expect(await config.findOne({ _id: key })).toMatchObject({ relayRequired: true });
            const { ticket, url } = h.response.body;
            const response = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + ticket }, body: blob });
            expect(response.status).toBe(200);
            expect(new URL(url).origin).toBe(service.url);
            // A switch can arrive between the direct upload and Hydro's commit.
            const admin = new routes.contest_xcpcio_live_capture();
            // This direct call bypasses CaptureAdminHandler.prepare. Supply the
            // same contest-wide scope as an administrator without site overrides.
            const { observationScope } = await import('../lib/presence-scope');
            admin.scope = observationScope(null, { contest: true, siteIds: [] }, false, undefined, undefined);
            admin.tdoc = { ...tdoc, endAt: new Date(Date.now() + 120000) };
            const switchToSpare = () => admin.postRelay('demo', JSON.stringify({ previous: 'default', id: node }));
            await switchToSpare();
            await expect(switchToSpare()).rejects.toMatchObject({ status: 409 });
            expect(await config.findOne({ _id: key })).toMatchObject({ relayId: node });
            Object.assign(h.args, { relayStage: 'commit', ticket });
            await config.updateOne({ _id: key }, { $set: { 'settings.monitorOnly': true } });
            await expect(upload()).rejects.toMatchObject({ status: 403 });
            await config.updateOne({ _id: key }, { $set: { 'settings.monitorOnly': false } });
            await upload();
            await upload();
            const segments = db.collection('xcpcio.recording.segments');
            expect(await segments.countDocuments({})).toBe(1);
            const doc = await segments.findOne({ contestKey: key });
            expect(doc.path).toMatch(/^relay\/[a-f0-9]{32}\/[a-f0-9]{64}$/);
            const play = new routes.contest_xcpcio_recording_media();
            play.args = {};
            play.response.addHeader = vi.fn();
            play.tdoc = tdoc;
            play.request={headers:{range:'bytes=4-7'}};
            await expect(play.get('demo',doc._id)).rejects.toMatchObject({status:403});
            markDesk(play,String(tid),['replay'],'test',async()=>true);
            await play.get('demo', doc._id);
            expect(play.response.redirect).toBeUndefined();
            expect(play.response.status).toBe(206);
            const frames=[];
            for await(const bytes of play.response.body) frames.push(bytes);
            expect(Buffer.concat(frames).toString()).toBe('ftyp');

            // Go through the real status endpoint and fail the primary between segments.
            // Accelerate due times in CI. HCB_RELAY_TIMED_TEST=1 exercises the controller's real timer.
            const { ContestModel } = await import('hydrooj');
            const ongoing = vi.spyOn(ContestModel, 'get').mockResolvedValue(admin.tdoc);
            try {
                await admin.postRelay('demo', JSON.stringify({ previous: node, id: 'default', revision: 1,
                    plan: { primary:'default', standby:node, automatic:true } }));
                ctx.broadcast.mockClear();
                await service.stop('SIGKILL');
                const outage = Date.now();
                let last = 0;
                const poll = async () => {
                    if (!normalSchedule) {
                        await config.updateOne({_id:key}, {$set:{relayCheckAt:new Date(0)}});
                        await app.checkRelays();
                    }
                    const until = Date.now() + 18000;
                    do {
                        const current = await config.findOne({_id:key});
                        const at = +current.relayProbe?.at;
                        if (at > last || !normalSchedule) {
                            if (normalSchedule) console.log('Relay probe after outage',at-outage,'ms',
                                current.relayProbe.failures,'failures',current.relayId===node?'backup':'primary');
                            last = at;
                            return current;
                        }
                        await new Promise(resolve => setTimeout(resolve,200));
                    } while (Date.now()<until);
                    throw Error('No scheduled probe within 18s');
                };
                for (const failures of [1, 2]) expect(await poll()).toMatchObject({
                    relayId: 'default', relayProbe:{primaryOnline:false,standbyOnline:true,failures},
                });
                expect(await poll()).toMatchObject({relayId: node, relayAutomatic:true, relayRequired:true});
                await service.start();
                expect(await poll()).toMatchObject({relayId: node,relayProbe:{primaryOnline:true,failures:0}});
                const events = ctx.broadcast.mock.calls.filter(([name,envelope]: [string,any]) =>
                    name === 'xcpcio/live-capture' && envelope.message?.type === 'reroute');
                expect(events).toHaveLength(1);
                expect(events[0][1]).toMatchObject({id:key,message:{previous:'default'}});
                await play.get('demo', doc._id);
                const old = [];
                for await (const bytes of play.response.body) old.push(bytes);
                expect(Buffer.concat(old).toString()).toBe('ftyp');
            } finally { ongoing.mockRestore(); }
            Object.assign(h.args, { startMs: 8000, endMs: 15000, relayStage: 'begin' });
            await upload();
            const next = h.response.body;
            expect(new URL(next.url).origin).toBe(spare.url);
            const second = await fetch(next.url, { method: 'POST', headers: { Authorization: 'Bearer ' + next.ticket }, body: blob });
            expect(second.status).toBe(200);
            Object.assign(h.args, { relayStage: 'commit', ticket: next.ticket });
            await upload();
            const store = new RecordingStore(ctx);
            const { installRelaySessions, nodePath } = await import('../lib/live/relay-session');
            expect(await segments.countDocuments({ path: nodePath(node) })).toBe(1);
            expect(await segments.countDocuments({ path: nodePath('default') })).toBe(1);
            // The panel's cleanup must consume one current preview, scoped to the logged-in node.
            const sessions = installRelaySessions(ctx);
            const grant = 'e'.repeat(64);
            await sessions.issue(grant, node, 99, 'demo');
            const call = async (action: string, confirmation?: string) => {
                const handler = new routes.hcb_relay_session();
                handler.request = { headers: { 'x-hcb-relay-grant': grant }, body: { action, key, confirmation } };
                handler.response.addHeader = vi.fn();
                await handler.post();
                return handler.response;
            };
            const match = vi.spyOn(ContestModel, 'get').mockResolvedValue(tdoc);
            try {
                const preview = await call('preview');
                expect(preview.body).toMatchObject({ count: 1, bytes: blob.length, ended: true });
                await db.collection('hcb.relay.sessions').updateOne({ node }, { $set: { 'preview.until': 0 } });
                expect((await call('cleanup', preview.body.confirmation)).status).toBe(409);
                expect(await segments.countDocuments({})).toBe(2);
                const current = (await call('preview')).body.confirmation;
                expect((await call('cleanup', current)).body).toMatchObject({ deleted: 1, failed: 0, changed: false });
                expect((await call('cleanup', current)).status).toBe(409);
                await call('logout');
                expect((await call('verify')).status).toBe(403);
            } finally { match.mockRestore(); }
            expect(await segments.countDocuments({})).toBe(1);
            await store.removeSegments({ contestKey: key });
            await expect(play.get('demo',doc._id)).rejects.toMatchObject({status:404});
            expect(ctx.storage.del).not.toHaveBeenCalled();
            delete process.env.HCB_RELAY_URL;
            delete process.env.HCB_RELAY_KEY;
            setRelayConnection();
            await expect(upload()).rejects.toMatchObject({ status: 403 });
            await expect(app.settings.save(tdoc, { enabled: true }, 1)).rejects.toMatchObject({ status: 503 });
        } finally {
            for (const dispose of disposers.reverse()) dispose?.();
            setRelayConnection();
            await Promise.all([service?.stop(), spare?.stop()]);
            vi.unstubAllEnvs();
            await rm(root, { recursive: true, force: true });
        }
    }, normalSchedule ? 90000 : 30000);
    it('pages the end-of-contest recording report without file paths, including teams with no receipts', async () => {
        const { ctx, routes } = context();
        const settings = defaultCaptureSettings();
        settings.recording.archive.enabled = true;
        settings.webcam = false;
        applyRecording(ctx, { key: () => key, devices: db.collection('demo.devices'), contestBase: () => '/demo', loadSettings: async () => settings } as any);
        const h = new routes.contest_xcpcio_recordings_data();
        h.args = { view: 'integrity' };
        h.tdoc = { ...tdoc, endAt: new Date(Date.now() + 300000) };
        await expect(h.get()).rejects.toThrow(/赛后/);
        h.tdoc = tdoc;
        const rows = Array.from({ length: 40 }, (_, i) => ({
            teamUid: i + 2, startAt: 0, endAt: +tdoc.endAt, stream: 'screen', kind: 'archive', contestKey: key,
            bytes: 1200, path: 'private-object', createdAt: +tdoc.endAt + 100,
        }));
        await db.collection('xcpcio.recording.segments').insertMany(rows);
        await h.get();
        expect(h.response.body.integrity).toHaveLength(40);
        expect(h.response.body.integrity[0]).toMatchObject({ teamUid: 1, count: 0, missingMs: +tdoc.endAt });
        expect(h.response.body.next).toBe(40);
        expect(JSON.stringify(h.response.body)).not.toContain('private-object');
        h.args.after = '40';
        await h.get();
        expect(h.response.body.next).toBeNull();
        expect(h.response.body.integrity).toMatchObject([{ teamUid: 41, count: 1, missingMs: 0 }]);
        settings.recording.archive.enabled = false;
        h.user.hasPriv = () => false;
        h.args = { view: 'replay' };
        await h.get();
        expect(h.response.body.integrity.some((row: any) => row.teamUid === 2)).toBe(true);
        expect(h.response.body.usage).toEqual([]);
        expect(h.response.body).not.toHaveProperty('estimate');
        expect(h.response.body).not.toHaveProperty('presets');
        expect(JSON.stringify(h.response.body)).not.toContain('private-object');
    });

    it('R12 deletes only the exact files listed by the confirmed recording cleanup', async () => {
        const { ctx, routes } = context();
        applyRecording(ctx, { key: () => key } as any);
        const h = new routes.contest_xcpcio_recordings();
        h.tdoc = tdoc;
        const segments = db.collection('xcpcio.recording.segments');
        const initial = { _id: 's1', contestKey: key, kind: 'archive', path: 'old', bytes: 100 };
        await segments.insertOne(initial);
        h.args = { payload: JSON.stringify({ kind: 'archive' }) };
        h.user.hasPriv = () => false;
        await expect(h.postPreviewDelete()).rejects.toMatchObject({ status: 403 });
        h.user.hasPriv = (priv: number) => priv === 32;
        h.tdoc = { ...tdoc, endAt: new Date(Date.now() + 60000) };
        await expect(h.postPreviewDelete()).rejects.toMatchObject({ status: 409 });
        h.tdoc = tdoc;
        await h.postPreviewDelete();
        const confirmation = h.response.body.confirmation;
        h.args.payload = JSON.stringify({ kind: 'archive', confirmation });
        h.user.hasPriv = () => false;
        await expect(h.postDelete()).rejects.toMatchObject({ status: 403 });
        h.user.hasPriv = (priv: number) => priv === 32;
        const original = RecordingStore.prototype.removeSegments;
        const hook = vi.spyOn(RecordingStore.prototype, 'removeSegments').mockImplementationOnce(async function (
            this: RecordingStore,
            filter,
            refresh,
        ) {
            await segments.deleteOne({ _id: 's1' });
            await segments.insertOne({ ...initial, path: 'new' });
            return original.call(this, filter, refresh);
        });
        try {
            await h.postDelete();
        } finally {
            hook.mockRestore();
        }
        expect(ctx.storage.del.mock.calls.flat(2)).not.toContain('new');
        expect(h.response.body).toMatchObject({ deleted: 0, bytes: 0, skipped: 1 });
        expect(await segments.findOne({ _id: 's1' })).toMatchObject({ path: 'new' });
        h.args.payload = JSON.stringify({ kind: 'archive' });
        await h.postPreviewDelete();
        h.args.payload = JSON.stringify({ kind: 'archive', confirmation: h.response.body.confirmation });
        ctx.storage.del.mockRejectedValueOnce(new Error('storage offline'));
        await h.postDelete();
        expect(h.response.body).toMatchObject({ deleted: 0, bytes: 0, failed: 1, skipped: 0 });
        expect(await segments.findOne({ _id: 's1' })).toMatchObject({ path: 'new' });
        await h.postDelete();
        expect(h.response.body).toMatchObject({ deleted: 1, bytes: 100, failed: 0, skipped: 0 });
    });
    it('ignores legacy credits without erasing history and releases overlapping holds independently', async () => {
        const jury = juryStore(db);
        const credits = [{ teamId: '1', from: 60, minutes: 20 }];
        await db.collection('xcpcio.jury').insertOne({ _id: key, credits, holds: [] });
        expect(await jury.load(tdoc)).toEqual({ holds: [], revision: 0 });
        const hold = { pid: 100, since: 0, at: Date.now(), reason: 'data check', by: 1 };
        for (const [index, id] of ['manual', 'a', 'b'].entries()) {
            await jury.addHold(tdoc, { ...hold, id });
            expect((await jury.load(tdoc)).revision).toBe(index + 1);
        }
        expect((await db.collection('xcpcio.jury').findOne({ _id: key })).credits).toEqual(credits);
        const concurrent = await Promise.all([jury.removeHold(tdoc, 'a'), jury.removeHold(tdoc, 'a')]);
        expect(concurrent.filter(Boolean)).toEqual([{ ...hold, id: 'a' }]);
        const remaining = await jury.load(tdoc);
        expect(remaining.holds.map((x) => x.id)).toEqual(['manual', 'b']);
        expect(remaining.revision).toBe(4);
        await jury.removeHold(tdoc, 'b');
        expect(await jury.load(tdoc)).toEqual({ holds: [{ ...hold, id: 'manual' }], revision: 5 });
    });
    it('R16 keeps a newly reassigned address if the owner changes after selecting the rows', async () => {
        const { ctx } = context();
        const store = createSeatStore(ctx);
        const ip = '192.0.2.88';
        const bindings = db.collection('iplogin');
        await bindings.insertOne({ _id: ip, uid: 11 });
        const rows: any = [{ uid: 11, kind: 'user', ips: [ip], missing: false, seat: '01' }];
        await bindings.updateOne({ _id: ip }, { $set: { uid: 12 } });
        const users = db.collection('user');
        const { UserModel } = await import('hydrooj');
        (UserModel as any).coll = users;
        await users.insertMany([{ _id: 11, seat: '02' }, { _id: 12, seat: 3 }]);
        rows.push({ uid: 12, kind: 'user', ips: [], missing: false, seat: '3' });
        const result = await store.clear(rows, { seats: true, ips: true, sessions: false }, {}, 99);
        expect(result).toMatchObject({ seats: 1, ips: 0, conflicts: 2 });
        expect((await bindings.findOne({ _id: ip }))?.uid).toBe(12);
        expect((await users.findOne({ _id: 11 })).seat).toBe('02');
        expect(await store.backup(result.backup)).toMatchObject({ ips: [], seats: [{ uid: 12 }] });
    });
    it.each([249998, 249999, 250000])('R17 preserves Unicode across multiple BSON boundaries at offset %i', async offset => {
        const { ctx } = context();
        const store = ccsStore(ctx);
        const source = ccsFixture();
        source.full.teams[0].name = 'XYZ_MARK';
        const serialize = () => JSON.stringify({ ...source, teamOfUser: [...source.teamOfUser] });
        const index = serialize().indexOf('XYZ_MARK');
        source.contest.title += 'A'.repeat(offset - index);
        source.full.teams[0].name = '𠮷' + '文'.repeat(249997) + '😊';
        expect(serialize().indexOf('𠮷')).toBe(offset);
        await store.freezeSource(key, source);
        const restored = await store.frozenSource(key);
        expect(restored).toEqual(source);
        const contests = db.collection('xcpcio.ccs.contests');
        if (offset === 249999) {
            await db.collection('xcpcio.ccs.snapshots').updateOne({ key, part: 1 }, { $set: { data: 'x' } });
            await expect(store.frozenSource(key)).rejects.toThrow('校验失败');
        } else {
            await contests.updateOne({ _id: key }, { $unset: { snapshotHash: '' } });
            expect(await store.frozenSource(key)).toEqual(source);
        }
    });

    it('R18 keeps a renewed team subscription and persists its hashes beyond idle pruning', async () => {
        const { ctx } = context();
        const store = ccsStore(ctx);
        const contests = db.collection('xcpcio.ccs.contests');
        await contests.insertOne({ _id: key, feedTeams: ['1'], feedTeamSeen: { '1': 5 } });
        await store.updateHashes(key, 'team-1', { 'judgements/run': 'hash' }, []);
        await store.registerTeamView(key, '1');
        expect(await store.pruneTeamViews(key, ['1'], { '1': 5 })).toBe(false);
        const renewed = await contests.findOne({ _id: key });
        expect(renewed.feedTeams).toEqual(['1']);
        expect(await store.pruneTeamViews(key, ['1'], renewed.feedTeamSeen)).toBe(true);
        expect((await contests.findOne({ _id: key })).feedTeams).toEqual([]);
        expect((await ccsStore(ctx).hashes(key, 'team-1')).get('judgements/run')).toBe('hash');
    });
});
