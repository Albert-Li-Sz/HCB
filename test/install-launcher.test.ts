import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let dir: string;
const base = 'https://raw.githubusercontent.com/Albert-Li-Sz/HCB/';

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hcb launcher '));
    for (const script of ['install.sh', 'install-relay.sh']) fs.copyFileSync(script, path.join(dir, script));
    fs.writeFileSync(path.join(dir, 'curl'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const url = args.find(a => a.startsWith('https:'));
if (!url || !args.includes('--proto-redir') || !args.includes('=https')) process.exit(2);
const file = args[args.indexOf('-o') + 1];
fs.appendFileSync('urls', url + '\\n');
if (process.env.MISSING_FILE && url.endsWith(process.env.MISSING_FILE)) process.exit(22);
if (url.endsWith('manage-addon.mjs')) {
    const marker = process.env.LEGACY_MANAGER ? '' : '// --allow-contest-risk';
    fs.writeFileSync(file, marker + '\\nimport "./backup-addon.mjs"; console.log(JSON.stringify(process.argv.slice(2)))');
} else if (url.endsWith('install-relay.py')) {
    fs.writeFileSync(file, 'import json, sys, pathlib\\nassert (pathlib.Path(__file__).resolve().parents[1] / "docs/video-relay.compose.yaml").is_file()\\nprint(json.dumps(sys.argv[1:]))');
} else fs.writeFileSync(file, '');
`, { mode: 0o700 });
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function launch(script: string, args: string[], env: Record<string, string> = {}, pipe = false) {
    const result = spawnSync('bash', pipe ? ['-s', '--', ...args] : [script, ...args], {
        cwd: dir, input: pipe ? fs.readFileSync(script, 'utf8') : '', encoding: 'utf8', timeout: 5000,
        env: { ...process.env, HOME: dir, HYDRO_PROFILE: path.join(dir, 'profile'), TMPDIR: dir,
            PATH: dir + path.delimiter + process.env.PATH, ...env },
    });
    const log = path.join(dir, 'urls');
    const urls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
    fs.rmSync(log, { force: true });
    return { ...result, urls };
}

describe('独立安装器的发行版本', () => {
    it('文件和管道方式均从同一标签取得管理和备份程序，保留自定义路径及服务', () => {
        const args = ['--dir', 'path with spaces', 'preflight', '--service', 'hydro-campus', '--version', '0.10.0-rc.1'];
        for (const pipe of [false, true]) {
            const result = launch('install.sh', args, {}, pipe);
            expect(result.status, result.stderr).toBe(0);
            expect(result.urls).toEqual(['manage-addon.mjs', 'backup-addon.mjs'].map(file => base + 'v0.10.0-rc.1/scripts/' + file));
            expect(JSON.parse(result.stdout)).toEqual(args);
        }
    });
    it('未固定版本时仍可从 main 启动，损坏的固定版本不会退回 main', () => {
        const unpinned = launch('install.sh', ['install', '--latest']);
        expect(unpinned.status, unpinned.stderr).toBe(0);
        expect(unpinned.urls).toEqual([base + 'main/scripts/manage-addon.mjs', base + 'main/scripts/backup-addon.mjs']);
        const missing = launch('install.sh', ['upgrade', '--version', 'v0.10.0'], { MISSING_FILE: 'backup-addon.mjs' });
        expect(missing.status).toBe(22);
        expect(missing.stdout).toBe('');
        expect(missing.urls).toEqual([base + 'v0.10.0/scripts/manage-addon.mjs', base + 'v0.10.0/scripts/backup-addon.mjs']);
    });
    it('旧管理器没有赛程检查时阻止静默重启，确认后保留旧版参数', () => {
        const env = { LEGACY_MANAGER: '1' };
        const args = ['upgrade', '--version', 'v0.9.0', '--service', 'hydro-contest'];
        const refused = launch('install.sh', args, env);
        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain('无法确认比赛状态');
        const allowed = launch('install.sh', [...args, '--allow-contest-risk'], env);
        expect(allowed.status, allowed.stderr).toBe(0);
        expect(JSON.parse(allowed.stdout)).toEqual(args);
        expect(allowed.urls).toEqual([base + 'v0.9.0/scripts/manage-addon.mjs', base + 'v0.9.0/scripts/backup-addon.mjs']);
        const rollback = launch('install.sh', ['rollback', '--version', 'v0.9.0'], env);
        expect(rollback.status).toBe(0);
    });
    it('旧版首装无需解除赛时保护，重复安装可识别包名、其他路径和自定义目录', () => {
        const args = ['install', '--version', 'v0.9.0'];
        const env = { LEGACY_MANAGER: '1' };
        const profile = path.join(dir, 'profile');
        const custom = path.join(dir, 'custom target');
        const pkg = 'hydro-scoreboard-xcpcio-plus';
        fs.mkdirSync(profile);
        fs.mkdirSync(custom);
        const registry = (prior: string[]) => fs.writeFileSync(path.join(profile, 'addon.json'), JSON.stringify(prior));
        registry(['other']);
        const first = launch('install.sh', args, env);
        expect(first.status, first.stderr).toBe(0);
        expect(JSON.parse(first.stdout)).toEqual(args);
        fs.writeFileSync(path.join(custom, 'package.json'), JSON.stringify({ name: pkg }));
        expect(launch('install.sh', [...args, '--dir', custom], env).status).toBe(1);
        for (const entry of [custom, pkg]) {
            registry([entry]);
            expect(launch('install.sh', args, env).status).toBe(1);
        }
    });
    it('非法或冲突的版本在下载前报错', () => {
        for (const script of ['install.sh', 'install-relay.sh']) {
            const args = script === 'install.sh' ? ['--latest'] : ['--image', 'ghcr.io/albert-li-sz/hcb-relay:v0.9.0'];
            for (const input of [['--version', '../main'], ['--version', 'v0.10.0', ...args]]) {
                const result = launch(script, input);
                expect(result.status).toBe(1);
                expect(result.urls).toEqual([]);
            }
        }
    });
    it('Relay 固定标签、本地架构镜像和单独指定版本均取得同标签的 Python 与 Compose', () => {
        const image = 'ghcr.io/albert-li-sz/hcb-relay:v0.10.0-rc.1';
        for (const args of [['--image=' + image], ['--image', 'hcb-relay:0.10.0-rc.1-arm64'], ['--version', '0.10.0-rc.1']]) {
            const result = launch('install-relay.sh', args);
            expect(result.status, result.stderr).toBe(0);
            expect(result.urls).toEqual([base + 'v0.10.0-rc.1/scripts/install-relay.py', base + 'v0.10.0-rc.1/docs/video-relay.compose.yaml']);
            expect(JSON.parse(result.stdout)).toEqual(args[0] === '--image' ? args : ['--image', image]);
        }
    });
    it('Relay 重配沿用现场固定镜像，不执行或打印 .env 中的其他字段', () => {
        const relay = path.join(dir, 'relay instance');
        fs.mkdirSync(relay);
        fs.writeFileSync(path.join(relay, '.hcb-relay'), '');
        fs.writeFileSync(path.join(relay, '.env'), 'HCB_RELAY_KEY=$(touch injected)\nHCB_RELAY_IMAGE=ghcr.io/albert-li-sz/hcb-relay:v0.9.0');
        const result = launch('install-relay.sh', ['--dir', relay]);
        expect(result.status, result.stderr).toBe(0);
        expect(result.urls).toEqual([base + 'v0.9.0/scripts/install-relay.py', base + 'v0.9.0/docs/video-relay.compose.yaml']);
        expect(result.stdout + result.stderr).not.toContain('injected');
        expect(fs.existsSync(path.join(dir, 'injected'))).toBe(false);
    });
    it('解压包优先使用本地 Relay 安装器与配置，保留自定义镜像', () => {
        for (const file of ['scripts/install-relay.py', 'docs/video-relay.compose.yaml']) {
            fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
            fs.copyFileSync(file, path.join(dir, file));
        }
        const result = launch('install-relay.sh', ['--image', 'hcb-relay:local', '--help']);
        expect(result.status, result.stderr).toBe(0);
        expect(result.urls).toEqual([]);
        expect(result.stdout).toContain('Docker Compose');
    });
});
