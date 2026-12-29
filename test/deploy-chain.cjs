// Opt-in, loopback-only integration. Run from the repository root with an
// isolated CCS_TEST_MONGO_URI and an empty, private temporary binary directory.
//   export HCB_DEPLOY_CHAIN_BIN="$(mktemp -d)" GOMAXPROCS=1
//   (cd desktop && go build -p 1 -o "$HCB_DEPLOY_CHAIN_BIN/hcb-worker" .)
//   (cd deploy && go build -p 1 -o "$HCB_DEPLOY_CHAIN_BIN/hcb-deploy" ./cmd/hcb-deploy)
//   (cd submit-client && go test -p 1 -c -o "$HCB_DEPLOY_CHAIN_BIN/hcb-agent-chain.test" .)
//   pnpm exec vitest run --dir test test/contest-mongo.test.ts -t 'native Desktop, Deploy and Agent' --maxWorkers=1 --reporter=verbose
// No boot executable is built or started. Synthetic boot clients exchange
// HTTP messages about three fictional PCs and a small text fixture.
const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { isAbsolute, join } = require('node:path');
const { createInterface } = require('node:readline');
const { promisify } = require('node:util');

const digest = data => createHash('sha256').update(data).digest('hex');
const opaque = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

async function port() {
    const s = createServer().listen(0, '127.0.0.1');
    await once(s, 'listening');
    const number = s.address().port;
    await new Promise(resolve => s.close(resolve));
    return number;
}

async function bounded(promise, phase, ms = 10000) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout during ' + phase)), ms);
    });
    try { return await Promise.race([promise, timeout]); }
    finally { clearTimeout(timer); }
}

function native(executable, args, env, children) {
    const child = spawn(executable, args, { cwd: env.HOME, env, stdio: ['pipe', 'pipe', 'ignore'], timeout: 70000 });
    const closed = new Promise(resolve => {
        child.once('close', resolve);
        child.once('error', () => resolve(-1));
    });
    child.stdin.on('error', () => { /* checked by the response or close event */ });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
    children.push(async () => {
        child.stdin.end();
        if (child.exitCode === null) child.kill('SIGTERM');
        try { await bounded(closed, 'shutdown', 4000); }
        catch { child.kill('SIGKILL'); await closed; }
    });
    return {
        send(input) { child.stdin.write(JSON.stringify(input) + '\n'); },
        async line(phase) {
            const { done, value } = await bounded(lines.next(), phase);
            assert.ok(!done, 'native process ended during ' + phase);
            return value;
        },
        async finish() {
            child.stdin.end();
            assert.equal(await bounded(closed, 'native exit'), 0);
        },
    };
}

// The Go bridge uses only static test messages. Do not forward arbitrary
// child output, which could contain a newly issued deployment credential.
async function verifyAgent(agent, marker, phase) {
    const line = await agent.line(phase);
    if (line === marker) return;
    if (line.startsWith('--- FAIL: TestDeployChain')) {
        const detail = (await agent.line(phase)).trim();
        if (/^chain_test\.go:\d+: [A-Za-z -]{1,100}$/.test(detail)) throw new Error(detail);
    }
    throw new Error('Agent did not confirm ' + phase);
}

async function controller(bin, env, children, secrets) {
    const home = env.HOME;
    const store = join(home, 'controller');
    const image = 'isolated deployment test data';
    const executable = join(bin, 'hcb-deploy');
    await promisify(execFile)(executable, ['init', '--data', store], { env, cwd: home, timeout: 10000 })
        .catch(() => { throw new Error('failed to initialize disposable Deploy state'); });
    const admin = (await readFile(join(store, 'admin.key'), 'utf8')).trim();
    assert.ok(opaque(admin));
    secrets.add(admin);
    for (const [name, text] of Object.entries({ 'trial.iso': image, vmlinuz: 'kernel', initrd: 'initrd',
        'boot.json': JSON.stringify({ sha256: digest(image), size: Buffer.byteLength(image),
            kernelSHA256: digest('kernel'), initrdSHA256: digest('initrd') }) }))
        await writeFile(join(home, name), text, { mode: 0o600, flag: 'wx' });
    const local = '127.0.0.1:' + await port();
    const origin = 'http://' + local;
    const service = native(executable, ['serve', '--listen', local, '--url', origin, '--data', store,
        '--boot', home, '--image', join(home, 'trial.iso')], env, children);
    assert.ok((await service.line('controller startup')).includes(origin));
    const call = async (route, key, body, expected = 200) => {
        const r = await fetch(origin + '/v1/' + route, {
            method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(8000),
            headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
            body: body && JSON.stringify(body),
        });
        assert.equal(r.status, expected, route + ' returned ' + r.status);
        if (expected !== 200) { await r.arrayBuffer(); return; }
        if (route.endsWith('/image')) {
            assert.ok(digest(Buffer.from(await r.arrayBuffer())) === digest(image), 'test image mismatch');
            return;
        }
        return r.json();
    };
    return { origin, call, admin: (path, body, status) => call('admin/' + path, admin, body, status) };
}

async function prepareLab({ tid, request, app, path }) {
    const { ContestModel, DomainModel } = require('hydrooj');
    const { builtIn } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/contest-features.ts');
    await DomainModel.setUserRole('trial', 83, 'default', true);
    await ContestModel.edit('trial', tid, {
        beginAt: new Date(Date.now() + 3600000), endAt: new Date(Date.now() + 10800000),
        xcpcioProfile: { ...builtIn('onsite'), revision: 1 },
    });
    const siteId = 'main';
    const setup = await request(path + 'sites', app, {
        action: 'save', revision: 0, admins: [], onlineGroups: [],
        sites: [{ id: siteId, name: '试验场馆', groups: [], admins: [],
            sections: ['A', 'B'].map(code => ({ code, name: code, kind: 'onsite', policy: 'agent', capacity: 3 })) }],
    });
    await request(path + 'sites', app, { action: 'assign', revision: setup.revision, siteId, section: 'A', uids: [83] });
    const endpoint = path + 'workstations/lab';
    const read = () => request(endpoint + '?siteId=main', app);
    for (const action of ['sync', 'manual', 'publish', 'pairing']) {
        const lab = await read();
        await request(endpoint, app, { action, siteId, revision: lab.revision, siteRevision: lab.siteRevision,
            ...(action === 'manual' ? { teamId: lab.draft.teams[0].id, seat: 'A-01' } : {}),
            ...(action === 'pairing' ? { minutes: 10 } : {}),
        });
    }
}

async function bootLab(deploy, scope, secrets) {
    const boots = [];
    for (const n of [1, 2, 3]) {
        const key = randomBytes(32).toString('hex');
        secrets.add(key);
        const plan = await deploy.call('boot/register', key, {
            mac: '02:48:43:42:00:0' + n, serial: 'TRIAL-' + n, cpu: 'Trial', firmware: 'UEFI', ram: 16 * 2 ** 30, nic: 'enp0s3',
            disks: [{ name: '/dev/vda', serial: 'TRIAL-DISK-' + n, size: 64 * 2 ** 30, sector: 512 }],
        });
        assert.equal(plan.machineId, 'PC-02484342000' + n);
        assert.ok(plan.state === 'pending' && !plan.claim && !plan.token);
        boots.push({ key, path: 'boot/' + plan.machineId + '/' });
    }
    const { images } = await deploy.admin('state');
    const batch = await deploy.admin('batches', {
        ...scope, name: '隔离测试', area: 'A', imageId: images[0].id,
        pool: { mode: 'sequential', start: '10.3.1.101', end: '10.3.1.103', prefix: 24 },
    });
    const targets = async () => (await deploy.admin('state')).machines.map(({ machineId, revision, disks }) =>
        ({ machineId, revision, disk: disks[0] }));
    await deploy.admin('stage', { batchId: batch.id, targets: await targets() });
    return {
        batchID: batch.id,
        async start() {
            await deploy.admin('action', { batchId: batch.id, targets: await targets(), action: 'start', confirm: 'ERASE 3' }, 204);
        },
        async claim(index, expectGrant = true) {
            const { key, path } = boots[index];
            const plan = await deploy.call(path + 'plan', key);
            assert.ok(plan.state === 'approved' && !plan.token && !plan.credential && plan.claim);
            assert.equal(plan.network.address, '10.3.1.10' + (index + 1) + '/24');
            assert.ok(plan.image.url === deploy.origin + '/v1/' + path + 'image', 'unexpected image URL');
            await deploy.call(path + 'image', key);
            const claim = { batchId: batch.id, disk: plan.disk, sha256: plan.image.sha256, claim: plan.claim };
            const issued = await deploy.call(path + 'claim', key, claim);
            assert.ok(issued.state === 'installing' && opaque(issued.credential) && !issued.claim);
            assert.equal(opaque(issued.token), expectGrant);
            secrets.add(issued.credential);
            if (issued.token) secrets.add(issued.token);
            await deploy.call(path + 'claim', key, claim, 409);
            const spent = await deploy.call(path + 'plan', key);
            assert.ok(!spent.token && !spent.credential && !spent.claim);
            await deploy.call(path + 'report', issued.credential,
                { batchId: batch.id, phase: 'ready', ip: issued.network.address.split('/')[0] }, 204);
            const { server, tid, siteId, machineId, token, expiresAt, seat, trustedLAN } = issued;
            assert.deepEqual({ server, tid, siteId }, scope);
            return { server, tid, siteId, machineId, token, expiresAt, seat, trustedLAN };
        },
    };
}

module.exports = async function chain(data, bin) {
    const { ctx, tid, host, request, browser, path } = data;
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    assert.equal(ctx.db.db.databaseName, process.env.TRIAL_DB);
    assert.match(host, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(isAbsolute(bin));
    const home = await mkdtemp(join(tmpdir(), 'deploy-chain-'));
    const env = { HOME: home, TMPDIR: home, XDG_CONFIG_HOME: home, APPDATA: home, GOMAXPROCS: '1' };
    const children = [];
    const secrets = new Set();
    const privateView = raw => {
        for (const key of secrets) assert.ok(!raw.includes(key), 'credential appeared in an operator response');
    };
    try {
        await prepareLab(data);
        const scope = { server: host + '/d/trial', tid: String(tid), siteId: 'main' };
        const deploy = await controller(bin, env, children, secrets);
        const boot = await bootLab(deploy, scope, secrets);
        const worker = native(join(bin, 'hcb-worker'), ['--desk'], env, children);
        const call = async (action, input = {}) => {
            worker.send({ Action: action, Argument: JSON.stringify(input) });
            const line = await worker.line(action);
            privateView(line);
            let result;
            try { result = JSON.parse(line); }
            catch { throw new Error('invalid Desktop response to ' + action); }
            assert.ok(!result.error, action + ' failed with code ' + result.code);
            return result.data;
        };
        const start = await call('start', { site: host, domain: 'trial' });
        const page = await request('/hcb-desktop', browser);
        await request('/hcb-desktop', browser, { code: start.code, nonce: page.nonce });
        assert.ok((await call('poll')).active);
        const endpoint = path + 'workstations/lab';
        const lab = () => call('api', { path: endpoint + '?siteId=main' });
        const desk = (action, body) => call(action, { path: scope.tid, siteId: scope.siteId, body });
        await desk('labScope');
        const current = await lab();
        const pairing = await deploy.admin('pair', { ...scope, minutes: 30 });
        assert.ok(opaque(pairing.token));
        secrets.add(pairing.token);
        const { session, machines } = await desk('labDeployConnect', {
            origin: deploy.origin, token: pairing.token, operator: current.operator, siteRevision: current.siteRevision,
        });
        assert.deepEqual(machines.map(m => m.network.address), ['10.3.1.101/24', '10.3.1.102/24', '10.3.1.103/24']);
        const issued = await desk('labDeployEnroll', {
            session, revision: current.revision, deployBatchId: boot.batchID, pairArea: 'A', minutes: 30,
            targets: machines.map(({ machineId, revision }) => ({ machineId, revision })),
        });
        assert.ok(issued.accepted === 3 && issued.expiresAt === current.pairingUntil && !issued.tokens);
        const list = async () => (await desk('labDeployList', { session })).machines;
        assert.ok((await list()).every(row => row.enrollment === 'pending'));
        await boot.start();
        const first = await boot.claim(0), held = await boot.claim(1);
        assert.ok(first.token !== held.token);
        privateView(JSON.stringify(issued));
        assert.deepEqual((await list()).map(m => m.enrollment), ['delivered', 'delivered', 'pending']);
        const agent = native(join(bin, 'hcb-agent-chain.test'), ['-test.run=^TestDeployChain$', '-test.timeout=50s'],
            { ...env, HCB_DEPLOY_CHAIN_AGENT: '1' }, children);
        agent.send(first);
        await verifyAgent(agent, 'HCB_CHAIN_BOUND', 'seat binding');
        const bound = await lab();
        assert.equal(bound.deployBatches[0].remaining, 2);
        const active = bound.devices.find(d => d.machineId === first.machineId);
        assert.ok(active?.seat === 'A-01' && active.state === 'waiting');
        const withdrawn = await desk('labDeployRevoke', { session, revision: bound.revision, batchId: issued.batchId });
        assert.ok(withdrawn.cleared && !(await list())[2].enrollment);
        await boot.claim(2, false);
        const remaining = await lab();
        assert.ok(!remaining.deployBatches.length && remaining.devices[0].state === 'waiting');
        await call('api', { path: endpoint, body: { action: 'devices', deviceAction: 'revoke', ids: [active.id],
            siteId: scope.siteId, revision: remaining.revision, siteRevision: remaining.siteRevision } });
        agent.send(held);
        await verifyAgent(agent, 'HCB_CHAIN_REVOKED', 'withdrawal');
        await agent.finish();
        const final = await lab();
        assert.deepEqual(final.devices.map(d => d.state).sort(), ['pending', 'revoked']);
        assert.ok(final.devices.every(d => !d.machineId && !d.seat));
        const installed = await deploy.admin('state');
        privateView(JSON.stringify(installed));
        assert.deepEqual(installed.machines.map(m => m.state), ['done', 'done', 'done']);
        assert.deepEqual(installed.machines.map(m => m.report.ip), ['10.3.1.101', '10.3.1.102', '10.3.1.103']);
        const audit = await ctx.db.collection('hcb.audit').find({ tid: String(tid) }).toArray();
        privateView(JSON.stringify(audit));
        const records = audit.filter(row => row.scope === 'seats' && row.target?.startsWith(issued.batchId));
        assert.deepEqual(records.map(row => row.action).sort(),
            ['签发装机配机凭据', '使用装机凭据批准设备', '撤销装机配机凭据'].sort());
        await desk('labDeployDisconnect', { session });
        await call('end');
        await worker.finish();
        console.log('OK native Desktop and Hydro approvals, 3 sequential addresses, loopback image verification, ' +
            'one-use claims, Agent binding, withdrawal before and after delivery, manual fallback, active device revocation ' +
            'and a credential-free issue, use and withdrawal audit');
    } finally {
        await Promise.all(children.reverse().map(stop => stop()));
        await rm(home, { recursive: true, force: true });
    }
};
