import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const uri = process.env.CCS_TEST_MONGO_URI;
const hydro = createRequire(import.meta.url).resolve('hydrooj/package.json');
const { MongoClient } = createRequire(hydro)('mongodb');

const legacy = process.env.HCB_TEST_REGISTRATION_DIR;
const cases = ['default', 'disabled', 'cpoauth'];
if (legacy) cases.push('standalone-first', 'standalone-last');

it.skipIf(!uri).each(cases)('runs Hydro registration and account pages (%s)', async scenario => {
    if (!uri || !/^mongodb:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/.test(uri)) throw Error('Use an isolated localhost test instance');
    const client = new MongoClient(uri);
    const db = client.db('hcb_review_' + randomUUID().replaceAll('-', ''));
    const home = await mkdtemp(join(tmpdir(), 'hcb-registration-'));
    try {
        const addon = resolve(process.env.HCB_TEST_ADDON_DIR || join(import.meta.dirname, '..'));
        const profile = join(home, '.hydro', 'profiles', 'trial');
        await mkdir(profile, { recursive: true });
        await writeFile(join(profile, 'config.json'), JSON.stringify({ uri: new URL('/' + db.databaseName, uri).href }));
        const addons = [addon];
        if (legacy && scenario === 'standalone-first') addons.unshift(resolve(legacy));
        if (legacy && scenario === 'standalone-last') addons.push(resolve(legacy));
        await writeFile(join(profile, 'addon.json'), JSON.stringify(addons));
        // Credentials alone must never enable CP OAuth. Leave both switches at
        // their schema defaults in the first run, then explicitly opt out.
        const cpoauth = { clientId: randomUUID(), clientSecret: randomUUID(),
            ...(scenario === 'cpoauth' && { enabled: true }) };
        const registration = scenario === 'disabled' ? { enabled: false } : { cpoauth };
        await db.collection('system').insertOne({
            _id: 'config', value: JSON.stringify({
                'hydro-scoreboard-xcpcio-plus': { registration },
                ...(addons.length > 1 && { 'hydro-registration-profile': {
                    studentIdUniqueness: 'global', privacyNotice: 'Standalone registration notice',
                } }),
            }),
        });
        async function boot(migrated: boolean) {
            const script = `
                const ctx = await new Promise(resolve => global.app.inject(['db', 'server', 'worker', 'oauth', 'setting'], c => { resolve(c); }));
                const run = require(${JSON.stringify(join(import.meta.dirname, 'registration-hydro.cjs'))});
                if (${migrated}) await run.afterMigration(ctx);
                else await require(${JSON.stringify(join(import.meta.dirname, 'desktop-hydro.cjs'))})(ctx, data => run(data, ${JSON.stringify(scenario)}));
                return 'HCB_REGISTRATION_COMPLETE';
            `;
            const { stdout, stderr } = await promisify(execFile)(process.execPath,
                [join(dirname(hydro), 'bin', 'hydrooj.js'), 'cli', 'execute', script], {
                    cwd: home, timeout: 55000, maxBuffer: 4 << 20,
                    env: { HOME: home, TMPDIR: home, PATH: process.env.PATH, DEFAULT_STORE_PATH: join(home, 'storage'),
                        HYDRO_PROFILE: 'trial', TRIAL_DB: db.databaseName, HCB_ROOM_E2E: process.env.HCB_ROOM_E2E,
                        CHROME_PATH: process.env.CHROME_PATH,
                        HCB_UI_CAPTURE_DIR: process.env.HCB_UI_CAPTURE_DIR ? resolve(process.env.HCB_UI_CAPTURE_DIR) : undefined },
                });
            const errors = (stdout + stderr).replaceAll(cpoauth.clientId, '[redacted]').replaceAll(cpoauth.clientSecret, '[redacted]')
                .split('\n').filter(line => !line.includes(' [I] ')).join('\n');
            expect(stdout.includes('HCB_REGISTRATION_COMPLETE'), errors).toBe(true);
        }
        await boot(false);
        if (scenario === 'standalone-first') {
            // Stop the standalone addon, keeping its domain, accounts and database intact.
            await writeFile(join(profile, 'addon.json'), JSON.stringify([addon]));
            await boot(true);
        }
    } finally {
        await Promise.all([db.dropDatabase().finally(() => client.close()), rm(home, { recursive: true, force: true })]);
    }
}, 120000);
