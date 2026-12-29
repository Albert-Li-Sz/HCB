import fs from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import pkg from '../package.json';
import { resolverCodeBase } from '../lib/resolver-data';

const packageName = 'hydro-scoreboard-xcpcio-plus';
let directory: string;
let profile: string;
let binaries: string;
let target: string;
let source: string;

function write(file: string, content: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}

function registry(entries?: string[]) {
    const file = path.join(profile, 'addon.json');
    if (entries) fs.writeFileSync(file, JSON.stringify(entries));
    return JSON.parse(fs.readFileSync(file, 'utf8')) as string[];
}

function makePackage(folder: string, version = '0.8.1', resolverAssetSuffix = '', boardBase = version + resolverAssetSuffix) {
    const files = ['index.ts', 'public', 'scripts/manage-addon.mjs', 'scripts/backup-addon.mjs', 'install.sh', 'README.md'];
    write(path.join(folder, 'package.json'), JSON.stringify({ name: packageName, version, main: 'index.ts', files,
        ...(resolverAssetSuffix && { resolverAssetSuffix }) }));
    write(path.join(folder, 'index.ts'), `export const version = '${version}';`);
    write(path.join(folder, 'README.md'), 'Fixture');
    for (const file of ['install.sh', 'scripts/manage-addon.mjs', 'scripts/backup-addon.mjs']) write(path.join(folder, file), fs.readFileSync(file, 'utf8'));
    write(path.join(folder, 'public/hydro-xcpcio/manifest.json'), JSON.stringify({ base: boardBase, js: 'app.js', css: 'app.css' }));
    for (const file of [
        `public/hydro-xcpcio/${boardBase}/app.js`, `public/hydro-xcpcio/${boardBase}/app.css`,
        `public/hydro-xcpcio/${boardBase}/award-policy.mjs`, `public/hydro-xcpcio/${boardBase}/standings.js`, `public/hydro-xcpcio/${boardBase}/trophies.js`,
        `public/hydro-resolver/${version}${resolverAssetSuffix}/js/play.js`, 'public/hydro-resolver/logos/index.json',
        'public/hydro-live/admin/index.html', 'public/hydro-live/overlay/index.html',
    ]) write(path.join(folder, file), '{}');
}

function invoke(action: string, args: string[] = [], extraEnv: Record<string, string> = {}, packageDirectory = source) {
    return spawnSync('bash', [path.join(packageDirectory, 'install.sh'), action, ...args], {
        encoding: 'utf8', timeout: 15_000,
        env: { ...process.env, PATH: `${binaries}${path.delimiter}${process.env.PATH}`, HYDRO_PROFILE: profile, ...extraEnv },
    });
}

function calls() {
    const file = path.join(profile, 'commands.jsonl');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
}

function backups() {
    const root = path.join(path.dirname(target), '.hydro-addon-backups', packageName);
    return fs.existsSync(root) ? fs.readdirSync(root).map((name) => path.join(root, name)) : [];
}

beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hydro-addon-test-'));
    profile = path.join(directory, 'isolated profile');
    binaries = path.join(directory, 'bin');
    target = path.join(profile, 'addons', packageName);
    source = path.join(directory, 'download with spaces', 'package');
    fs.mkdirSync(profile, { recursive: true });
    fs.mkdirSync(binaries);
    registry(['other-plugin']);
    write(path.join(profile, 'config.json'), '{"uri":"mongodb://localhost/hydro"}');
    write(path.join(binaries, 'node_modules/mongodb/index.js'), `
exports.MongoClient = class {
  async connect() { if (process.env.TEST_BACKUP_FAILURE) throw Error('offline'); }
  async close() {}
  db() { return { collection() { return { find() { return [Buffer.from([5,0,0,0,0])]; } }; } }; }
};`);
    makePackage(source);
    const fakeCommand = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const root = process.env.HYDRO_PROFILE;
const name = path.basename(process.argv[1]);
fs.appendFileSync(path.join(root, 'commands.jsonl'), JSON.stringify([name, ...args]) + '\\n');
if (name === 'hydrooj') {
  const file = path.join(root, 'addon.json');
  let entries = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (args[1] === 'add' && !process.env.TEST_SILENT_ADD_FAILURE) entries = [...new Set([...entries, args[2]])];
  if (args[1] === 'add' && process.env.TEST_CONCURRENT_ADD) entries.push('new-plugin');
  if (args[1] === 'remove' && !process.env.TEST_SILENT_REMOVE_FAILURE) entries = entries.filter(entry => entry !== args[2]);
  fs.writeFileSync(file, JSON.stringify(entries));
} else if (args[0] === 'jlist') {
  console.log(JSON.stringify(['hydrooj','hydro-contest'].map(name => ({name, pm2_env:{status:'online'}}))));
} else if (args[0] === 'restart' && process.env.TEST_RESTART_FAILURE) {
  const marker = path.join(root, 'restart-failed-once');
  if (!fs.existsSync(marker)) {
    fs.writeFileSync(marker, '1');
    process.exit(1);
  }
}
`;
    for (const name of ['hydrooj', 'pm2']) {
        write(path.join(binaries, name), fakeCommand);
        fs.chmodSync(path.join(binaries, name), 0o755);
    }
});

afterEach(() => { fs.rmSync(directory, { recursive: true, force: true }); });

describe('安装脚本', () => {
    it('ships the retained licenses and current assets without the retired material', () => {
        const cache = path.join(directory, 'npm-cache');
        const pack = spawnSync('npm', ['pack', '--ignore-scripts', '--offline', '--json', '--pack-destination', directory], {
            cwd: path.resolve(__dirname, '..'), encoding: 'utf8', timeout: 80_000, maxBuffer: 4 * 1024 * 1024,
            env: { ...process.env, npm_config_cache: cache },
        });
        expect(pack.status, pack.stderr || pack.error?.message).toBe(0);
        const [manifest] = JSON.parse(pack.stdout) as { filename: string; files: { path: string }[] }[];
        const names = manifest.files.map(entry => entry.path);
        const boardBase = pkg.version + pkg.resolverAssetSuffix;
        expect(names).toEqual(expect.arrayContaining([
            'scripts/backup-addon.mjs', 'install-relay.sh', 'scripts/install-relay.py', 'video-relay/pair.go',
            'docs/video-relay.compose.yaml', 'templates/xcpcio_manage_relay.html',
            'licenses/Resolver-Web-Apache-2.0.txt', 'licenses/Resolver-original-MIT.txt',
            'public/hydro-resolver/assets/font/ContestHeros-Regular.otf', 'licenses/GUST-FONT-LICENSE.txt',
            'licenses/ICPC-Software-License.txt',
            'templates/hcb_code_entry.html', 'docs/registration.md',
            'lib/registration/index.js', 'lib/registration/data/schools.json', 'lib/registration/data/majors.json',
            'locales/zh.yaml', 'locales/en.yaml', 'templates/hcb_registration/registration_profile.html',
            'public/hcb-registration-profile/form.js', 'public/hcb-registration-profile/form.css',
            'public/hcb-registration-profile/manage.css', `public${resolverCodeBase(pkg.version)}/hydro-manage-profile.css`,
            `public${resolverCodeBase(pkg.version)}/hydro-approval.css`,
            `public${resolverCodeBase(pkg.version)}/js/hydro-approval.js`,
            `public${resolverCodeBase(pkg.version)}/js/short-code.js`,
            `public${resolverCodeBase(pkg.version)}/js/play.js`,
            `public/hydro-xcpcio/${boardBase}/board-ui.js`,
        ]));
        const untar = spawnSync('tar', ['-xzf', path.join(directory, manifest.filename), '-C', directory], {
            encoding: 'utf8', timeout: 45_000,
        });
        expect(untar.status, untar.stderr || untar.error?.message).toBe(0);
        // An old installer reads package.json directly, without npm's glob expansion.
        const packed = JSON.parse(fs.readFileSync(path.join(directory, 'package/package.json'), 'utf8'));
        // Keep the illustrated instructions readable after unpacking offline,
        // without including the full handbook or its source screenshots.
        for (const file of ['README.md', 'docs/contest-image.md', 'docs/registration.md']) {
            const markdown = fs.readFileSync(path.join(directory, 'package', file), 'utf8');
            const figures = [...markdown.matchAll(/!\[[^\]]*\]\(([^)]+\.png)\)/g)];
            expect(figures.length, file).toBeGreaterThan(0);
            for (const [, image] of figures) {
                expect(names).toContain(path.posix.join(path.posix.dirname(file), image));
            }
        }
        for (const entry of packed.files) {
            expect(entry).not.toMatch(/[!*?]/);
            expect(fs.existsSync(path.join(directory, 'package', entry)), entry).toBe(true);
        }
        const agent = fs.readdirSync(path.resolve(__dirname, '../submit-client'))
            .filter(name => /^[\w-]+\.go$/.test(name)).map(name => 'submit-client/' + name);
        expect(packed.files).toEqual(expect.arrayContaining(agent));
        const boardManifest = JSON.parse(fs.readFileSync(path.join(directory, 'package/public/hydro-xcpcio/manifest.json'), 'utf8'));
        expect(boardManifest.base).toBe(boardBase);
        expect(names.filter(name => /(?:Helvetica[^/]*\.(?:ttf|otf)|tools-logo\.png|icpc-balloon[^/]*\.gif|world-map\.jpg)$/i.test(name))).toEqual([]);
        expect(names.filter(name => /rejudge[-_.]|manage_rejudge/i.test(name))).toEqual([]);
        const assets = path.join(directory, 'package/public/hydro-resolver/assets/img');
        const supplied = fs.readFileSync(path.resolve(__dirname, '../resolver/public/assets/img/id.png'));
        for (const name of ['id.png', 'icpc-logo.png']) expect(fs.readFileSync(path.join(assets, name)).equals(supplied)).toBe(true);
    }, 140_000);

    it('兼容旧版 Agent 源码清单，只安装该目录内的 Go 文件', () => {
        const file = path.join(source, 'package.json');
        const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
        manifest.files.push('submit-client/*.go');
        write(file, JSON.stringify(manifest));
        const client = path.join(source, 'submit-client');
        for (const name of ['main.go', 'kiosk_linux.go', 'dist/temp.go', 'config.json', '.hidden.go']) {
            write(path.join(client, name), name);
        }
        const result = invoke('install');
        expect(result.status, result.stderr).toBe(0);
        expect(fs.readdirSync(path.join(target, 'submit-client')).sort()).toEqual(['kiosk_linux.go', 'main.go']);
    });

    it('不展开其他文件匹配规则，失败时保留原有注册', () => {
        const file = path.join(source, 'package.json');
        const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
        manifest.files.push('submit-client/*');
        write(file, JSON.stringify(manifest));
        expect(invoke('install').stderr).toContain('不支持的路径');
        expect(registry()).toEqual(['other-plugin']);
        expect(fs.existsSync(target)).toBe(false);
    });

    it('兼容仅滚榜带修订号的历史包，同版本升级时替换两个静态目录', () => {
        const first = path.join(directory, 'first');
        const reissue = path.join(directory, 'reissue');
        makePackage(first, '1.0.0', '-r1', '1.0.0');
        makePackage(reissue, '1.0.0', '-r2');
        expect(invoke('install', [], {}, first).status).toBe(0);
        expect(invoke('upgrade', [], {}, reissue).status).toBe(0);
        expect(registry().filter(entry => entry === target)).toHaveLength(1);
        expect(fs.existsSync(path.join(target, 'public/hydro-resolver/1.0.0-r2/js/play.js'))).toBe(true);
        expect(fs.existsSync(path.join(target, 'public/hydro-resolver/1.0.0-r1/js/play.js'))).toBe(false);
        expect(fs.existsSync(path.join(target, 'public/hydro-xcpcio/1.0.0-r2/app.js'))).toBe(true);
        expect(fs.existsSync(path.join(target, 'public/hydro-xcpcio/1.0.0/app.js'))).toBe(false);
    });

    it('增强榜清单指定了不匹配的修订号时拒绝安装', () => {
        makePackage(source, '1.0.0', '-r1', '1.0.0-r2');
        const result = invoke('install');
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('安装包版本与静态资源版本不一致');
    });

    it('从解压目录安装并注册绝对路径，按指定进程名重启', () => {
        const result = invoke('install', ['--service', 'hydro-contest']);
        expect(result.status, result.stderr).toBe(0);
        expect(registry()).toEqual(['other-plugin', target]);
        expect(fs.readFileSync(path.join(target, 'index.ts'), 'utf8')).toContain('0.8.1');
        expect(calls()).toContainEqual(['pm2', 'restart', 'hydro-contest']);
        expect(fs.existsSync(path.join(profile, '.xcpcio-install.lock'))).toBe(false);
    });

    it('升级归档旧目录并替换旧文件，只部署发布清单中的文件', () => {
        makePackage(target, '0.7.8');
        write(path.join(target, 'obsolete.js'), 'old');
        registry(['other-plugin', target]);
        write(path.join(source, '.env'), 'private');
        write(path.join(source, 'node_modules/private/index.js'), 'private');
        const result = invoke('upgrade');
        expect(result.status, result.stderr).toBe(0);
        expect(fs.existsSync(path.join(target, 'obsolete.js'))).toBe(false);
        expect(fs.existsSync(path.join(target, '.env'))).toBe(false);
        expect(fs.existsSync(path.join(target, 'node_modules'))).toBe(false);
        expect(fs.readFileSync(path.join(backups()[0], 'plugin/index.ts'), 'utf8')).toContain('0.7.8');
        expect(registry()).toEqual(['other-plugin', target]);
    });

    it('将旧 Yarn 包名和旧路径注册迁移到唯一的目录注册', () => {
        const previousPath = path.join(directory, 'previous-addon');
        makePackage(previousPath, '0.7.8');
        registry(['other-plugin', packageName, previousPath]);
        const result = invoke('upgrade');
        expect(result.status, result.stderr).toBe(0);
        expect(registry()).toEqual(['other-plugin', target]);
        expect(fs.existsSync(path.join(previousPath, 'index.ts'))).toBe(true);
    });

    it('在手动安装目录内重复安装可以补齐注册且不重复添加', () => {
        makePackage(target);
        registry(['other-plugin', packageName, target]);
        const result = invoke('install', [], {}, target);
        expect(result.status, result.stderr).toBe(0);
        expect(registry()).toEqual(['other-plugin', target]);
        expect(fs.existsSync(path.join(target, 'index.ts'))).toBe(true);
    });

    it('卸载归档文件及静态资源并保留其他插件和数据，可重复执行', () => {
        makePackage(target);
        registry(['other-plugin', target]);
        write(path.join(profile, 'database-data'), 'persistent');
        write(path.join(profile, 'static/other-plugin/logo.png'), 'other');
        for (const name of ['hydro-xcpcio', 'hydro-resolver', 'hydro-live']) write(path.join(profile, 'static', name, 'asset.js'), name);
        const result = invoke('uninstall', [], {}, target);
        expect(result.status, result.stderr).toBe(0);
        expect(registry()).toEqual(['other-plugin']);
        expect(fs.existsSync(target)).toBe(false);
        for (const name of ['hydro-xcpcio', 'hydro-resolver', 'hydro-live']) {
            expect(fs.existsSync(path.join(profile, 'static', name))).toBe(false);
            expect(fs.existsSync(path.join(backups()[0], name, 'asset.js'))).toBe(true);
        }
        expect(fs.readFileSync(path.join(profile, 'database-data'), 'utf8')).toBe('persistent');
        expect(fs.existsSync(path.join(profile, 'static/other-plugin/logo.png'))).toBe(true);
        expect(invoke('uninstall').status).toBe(0);
    });

    it.each([['print-client', 'hydro-print-client'], ['submit-client', 'hydro-submit']])(
        'R22 rejects missing or empty %s programs before registration', (client, prefix) => {
            const file = path.join(source, 'package.json');
            const metadata = JSON.parse(fs.readFileSync(file, 'utf8'));
            metadata.files.push(client + '/go.mod');
            write(file, JSON.stringify(metadata));
            write(path.join(source, client, 'go.mod'), 'module test');
            const programs = ['windows-amd64.exe', 'windows-arm64.exe', 'darwin-amd64', 'darwin-arm64', 'linux-amd64', 'linux-arm64']
                .filter(platform => client !== 'submit-client' || !platform.startsWith('darwin-'))
                .map(platform => path.join(source, 'public', 'hydro-' + client, prefix + '-' + platform));
            for (const program of programs.slice(1)) write(program, 'program');
            expect(invoke('install').stderr).toContain(path.basename(programs[0]));
            write(programs[0], '');
            expect(invoke('install').stderr).toContain(path.basename(programs[0]));
            expect(registry()).toEqual(['other-plugin']);
            expect(fs.existsSync(target)).toBe(false);
            write(programs[0], 'program');
            expect(invoke('install').status).toBe(0);
        },
    );
    it('独立安装器拒绝被替换的发行包，正确校验后才可重启并切换版本', () => {
        const release = path.join(directory, 'release');
        const name = packageName + '-0.8.1.tgz';
        const archive = path.join(release, name);
        write(path.join(release, 'latest'), JSON.stringify({ tag_name: 'v0.3.0', assets: [{ name }, { name: name + '.sha256' }] }));
        const tar = spawnSync('tar', ['-czf', archive, '-C', path.dirname(source), 'package']);
        expect(tar.status).toBe(0);
        const fake = path.join(binaries, 'curl');
        write(fake, `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2);
const url = new URL(args.at(-1));
if (url.protocol !== 'https:') process.exit(1);
fs.copyFileSync(path.join(process.env.TEST_RELEASE, path.basename(url.pathname)), args[args.indexOf('-o') + 1]);
`);
        fs.chmodSync(fake, 0o755);
        makePackage(target, '0.7.8');
        registry(['other-plugin', target]);
        write(archive + '.sha256', '0'.repeat(64) + '  ' + name);
        const upgrade = () => invoke('upgrade', ['--latest'], { TEST_RELEASE: release });
        expect(upgrade().stderr).toContain('SHA-256 校验失败');
        expect(fs.readFileSync(path.join(target, 'index.ts'), 'utf8')).toContain('0.7.8');
        expect(calls().filter(call => call[1] === 'restart')).toHaveLength(0);
        write(archive + '.sha256', createHash('sha256').update(fs.readFileSync(archive)).digest('hex') + '  ' + name);
        const ok = upgrade();
        expect(ok.status, ok.stderr).toBe(0);
        expect(fs.readFileSync(path.join(target, 'index.ts'), 'utf8')).toContain('0.8.1');
        expect(calls().filter(call => call[1] === 'restart')).toHaveLength(1);
    }, 30_000); // Two independent installer processes, each limited to 15 seconds by invoke().

    it('交互式状态检查不写入或重启，备份异常中止升级', () => {
        makePackage(target, '0.7.8');
        registry(['other-plugin', target]);
        const menu = spawnSync('bash', [path.join(source, 'install.sh')], {
            input: '4\n', encoding: 'utf8', env: { ...process.env, PATH: binaries + ':' + process.env.PATH, HYDRO_PROFILE: profile },
        });
        expect(menu.stdout).toContain('0.7.8');
        expect(menu.stdout).not.toContain('预下载');
        expect(backups()).toEqual([]);
        expect(invoke('upgrade', [], { TEST_BACKUP_FAILURE: '1' }).stderr).toContain('数据备份失败');
        expect(calls().some(([, op]) => op === 'restart')).toBe(false);
        expect(registry()).toEqual(['other-plugin', target]);
        expect(fs.readFileSync(path.join(target, 'index.ts'), 'utf8')).toContain('0.7.8');
    });
    it('升级写入已校验的选择性备份，显式回滚保留新增的插件与成绩', () => {
        makePackage(target, '0.7.8');
        registry(['other-plugin', target]);
        expect(invoke('upgrade').status).toBe(0);
        const manifest = JSON.parse(fs.readFileSync(path.join(backups()[0], 'data/manifest.json'), 'utf8'));
        expect(manifest).toHaveLength(6);
        expect(manifest[0]).toMatchObject({ count: 1, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
        registry([...registry(), 'added']);
        write(path.join(profile, 'scores'), 'new');
        const result = invoke('rollback');
        expect(result.status, result.stderr).toBe(0);
        expect(registry()).toEqual(['other-plugin', target, 'added']);
        expect(fs.readFileSync(path.join(target, 'index.ts'), 'utf8')).toContain('0.7.8');
        expect(fs.readFileSync(path.join(profile, 'scores'), 'utf8')).toBe('new');
        expect(invoke('rollback').status).toBe(1);
    });
    it('安装包缺少校徽时在修改已安装版本之前退出', () => {
        makePackage(target, '0.7.8');
        registry(['other-plugin', target]);
        fs.rmSync(path.join(source, 'public/hydro-resolver/logos'), { recursive: true });
        expect(invoke('upgrade').status).toBe(1);
        expect(fs.readFileSync(path.join(target, 'index.ts'), 'utf8')).toContain('0.7.8');
        expect(registry()).toEqual(['other-plugin', target]);
        expect(calls().some(([command, operation]) => command === 'pm2' && operation === 'restart')).toBe(false);
    });

    it('声明内置注册资料却缺文件时保留旧版本和加载顺序', () => {
        makePackage(target, '0.7.8');
        registry(['other-plugin', target]);
        const file = path.join(source, 'package.json');
        const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
        manifest.files.push('docs/registration.md');
        write(file, JSON.stringify(manifest));
        write(path.join(source, 'docs/registration.md'), '# 注册资料');
        const result = invoke('upgrade');
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('lib/registration-plugin.ts');
        expect(fs.readFileSync(path.join(target, 'index.ts'), 'utf8')).toContain('0.7.8');
        expect(registry()).toEqual(['other-plugin', target]);
    });

    it('1.x 完整包缺少录像或反应模块文件时拒绝安装', () => {
        makePackage(source, pkg.version);
        const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
        manifest.files.push('lib');
        write(path.join(source, 'package.json'), JSON.stringify(manifest));
        write(path.join(source, 'lib/placeholder.ts'), '');
        const result = invoke('install', ['--no-restart']);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('lib/recording-routes.ts');
        expect(registry()).toEqual(['other-plugin']);
    });

    it('识别 Hydro 静默注册失败并恢复旧目录及包名注册', () => {
        makePackage(target, '0.7.8');
        registry(['other-plugin', packageName]);
        expect(invoke('upgrade', [], { TEST_SILENT_ADD_FAILURE: '1' }).status).toBe(1);
        expect(fs.readFileSync(path.join(target, 'index.ts'), 'utf8')).toContain('0.7.8');
        expect(registry()).toEqual(['other-plugin', packageName]);
    });

    it('重启失败时回滚升级并重新启动原版本', () => {
        makePackage(target, '0.7.8');
        registry(['other-plugin', target]);
        expect(invoke('upgrade', [], { TEST_RESTART_FAILURE: '1' }).status).toBe(1);
        expect(fs.readFileSync(path.join(target, 'index.ts'), 'utf8')).toContain('0.7.8');
        expect(registry()).toEqual(['other-plugin', target]);
        expect(calls().filter(([command, operation]) => command === 'pm2' && operation === 'restart')).toHaveLength(2);
        expect(fs.existsSync(path.join(profile, '.xcpcio-install.lock'))).toBe(false);
    });

    it('回滚保留原有加载顺序和期间新增的其他插件', () => {
        registry([packageName, 'other-plugin']);
        expect(invoke('install', [], { TEST_SILENT_ADD_FAILURE: '1', TEST_CONCURRENT_ADD: '1' }).status).toBe(1);
        expect(registry()).toEqual([packageName, 'other-plugin', 'new-plugin']);
        expect(fs.existsSync(target)).toBe(false);
    });

    it('卸载重启失败时恢复注册、插件和静态资源', () => {
        makePackage(target);
        registry(['other-plugin', target]);
        write(path.join(profile, 'static/hydro-live/asset.js'), 'asset');
        expect(invoke('uninstall', [], { TEST_RESTART_FAILURE: '1' }).status).toBe(1);
        expect(fs.existsSync(path.join(target, 'index.ts'))).toBe(true);
        expect(fs.readFileSync(path.join(profile, 'static/hydro-live/asset.js'), 'utf8')).toBe('asset');
        expect(registry()).toEqual(['other-plugin', target]);
    });

    it('解除注册静默失败时恢复安装目录', () => {
        makePackage(target);
        registry(['other-plugin', target]);
        expect(invoke('uninstall', [], { TEST_SILENT_REMOVE_FAILURE: '1' }).status).toBe(1);
        expect(registry()).toEqual(['other-plugin', target]);
        expect(fs.existsSync(path.join(target, 'index.ts'))).toBe(true);
        expect(calls().some(([command, operation]) => command === 'pm2' && operation === 'restart')).toBe(false);
    });

    it('拒绝占用其他应用的目录', () => {
        write(path.join(target, 'package.json'), JSON.stringify({ name: 'unrelated-app' }));
        expect(invoke('install').status).toBe(1);
        expect(JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8')).name).toBe('unrelated-app');
        expect(registry()).toEqual(['other-plugin']);
    });

    it('安装到已存在的空目录，非空且不是本插件的目录给出明确提示', () => {
        fs.mkdirSync(target, { recursive: true });
        const result = invoke('install', ['--no-restart']);
        expect(result.status, result.stderr).toBe(0);
        expect(registry()).toEqual(['other-plugin', target]);
        expect(fs.existsSync(path.join(target, 'index.ts'))).toBe(true);
        const other = path.join(directory, 'not-a-plugin');
        write(path.join(other, 'notes.txt'), 'keep');
        const refused = invoke('install', ['--dir', other, '--no-restart']);
        expect(refused.status).not.toBe(0);
        expect(refused.stderr).toContain('安装目录已被其他文件占用');
        expect(fs.readFileSync(path.join(other, 'notes.txt'), 'utf8')).toBe('keep');
    });

    it('并发调用保留现有锁和注册', () => {
        const lock = path.join(profile, '.xcpcio-install.lock');
        write(path.join(lock, 'pid'), 'another-process');
        expect(invoke('install').status).toBe(1);
        expect(fs.readFileSync(path.join(lock, 'pid'), 'utf8')).toBe('another-process');
        expect(registry()).toEqual(['other-plugin']);
    });

    it('支持带空格的自定义目录与容器延后重启', () => {
        target = path.join(directory, 'custom target');
        const result = invoke('install', ['--dir', target, '--no-restart']);
        expect(result.status, result.stderr).toBe(0);
        expect(registry()).toEqual(['other-plugin', target]);
        expect(calls().some(([command]) => command === 'pm2')).toBe(false);
        expect(invoke('uninstall', ['--dir', target, '--no-restart']).status).toBe(0);
        expect(registry()).toEqual(['other-plugin']);
    });
});
