import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const packageName = 'hydro-scoreboard-xcpcio-plus';
const sourceDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = process.env.HYDRO_PROFILE;
const hydroDirectory = profile
    ? path.resolve(os.homedir(), '.hydro/profiles', profile)
    : path.join(os.homedir(), '.hydro');
const addonFile = path.join(hydroDirectory, 'addon.json');
const staticNames = ['hydro-xcpcio', 'hydro-resolver', 'hydro-live', 'hydro-print-client', 'hydro-submit-client'];

function help() {
    console.log(`HCB · 原生 Hydro 插件管理
  bash install.sh                                交互安装或维护
  bash install.sh install|upgrade [--version vX.Y.Z]
  bash install.sh status|rollback|uninstall
  --dir <目录>         自定义安装目录
  --service <名称>     PM2 进程名，默认 hydrooj
  --version <版本>     从 GitHub 下载指定 HCB 发行版
  --latest             强制使用 GitHub 最新正式版
  --help               显示帮助

使用 Hydro 运行账号。解压包默认从本地安装，独立脚本默认从 GitHub 下载。
明确指定操作即无人值守执行。升级会自动重启 Hydro，回滚保留数据库现状。`);
}

function options(args) {
    const result = { action: '', target: path.join(hydroDirectory, 'addons', packageName), service: 'hydrooj', restart: true };
    while (args.length) {
        const arg = args.shift();
        if (arg === '--help' || arg === '-h') return null;
        if (['install', 'upgrade', 'uninstall', 'status', 'rollback'].includes(arg) && !result.action) result.action = arg;
        else if (arg === '--no-restart') result.restart = false;
        else if (arg === '--latest') result.version = 'latest';
        else if (['--dir', '--service', '--version'].includes(arg)) {
            const value = args.shift();
            if (!value || value.startsWith('-')) throw Error(arg + ' 缺少参数');
            if (arg === '--dir') result.target = path.resolve(value);
            if (arg === '--service') result.service = value;
            if (arg === '--version') {
                if (!/^v?\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(value)) throw Error('请指定 HCB 版本，例如 v0.5.0 或 v0.6.0-rc.4');
                result.version = 'tags/v' + value.replace(/^v/, '');
            }
        } else throw Error('未知参数 ' + arg);
    }
    return result;
}

function interactive(target) {
    const installed = fs.existsSync(path.join(target, 'package.json')) ||
        (fs.existsSync(addonFile) && readAddons().some(entry => isPlugin(entry, target)));
    const menu = installed ? ['upgrade', 'rollback', 'uninstall', 'status'] : ['install'];
    console.log('HCB · ' + (installed ? '插件维护' : '首次安装') + '\n目录 ' + target);
    console.log(installed ? '1 升级    2 回滚    3 卸载    4 状态检查    0 退出' : '1 安装    0 退出');
    console.log('修改操作将重启 Hydro，卸载保留比赛数据。');
    process.stdout.write('选择操作 [0] > ');
    const buf = Buffer.alloc(1);
    let choice = '';
    while (fs.readSync(0, buf, 0, 1, null) && buf[0] !== 10) choice += buf.toString();
    if (!choice.trim() || choice.trim() === '0') return '';
    const action = menu[Number(choice.trim()) - 1];
    if (!action) throw Error('无效的菜单选项');
    return action;
}

async function fromRelease(version, dir) {
    const repo = 'Albert-Li-Sz/HCB';
    const json = path.join(dir, 'release.json');
    const curl = (url, dest) => run('curl', ['-fsSL', '--proto', '=https', '--proto-redir', '=https',
        '--retry', '3', '--connect-timeout', '15', '--max-time', '900', '-o', dest, url]);
    curl('https://api.github.com/repos/' + repo + '/releases/' + version, json);
    const release = readJson(json);
    const name = release.assets?.find(item => /^hydro-scoreboard-xcpcio-plus-\d+\.\d+\.\d+(?:-rc\.\d+)?\.tgz$/.test(item.name))?.name;
    if (!name || !release.assets.some(item => item.name === name + '.sha256') || !/^v\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(release.tag_name)
        || (version !== 'latest' && version !== 'tags/' + release.tag_name)
        || release.draft || Boolean(release.prerelease) !== (version !== 'latest' && version.includes('-rc.'))
        || name.includes('-rc.') !== Boolean(release.prerelease)) throw Error('发行版缺少插件包或校验文件');
    const url = 'https://github.com/' + repo + '/releases/download/' + release.tag_name + '/' + name;
    console.log('正在下载 ' + release.tag_name + ' · ' + name);
    const archive = path.join(dir, name);
    curl(url + '.sha256', archive + '.sha256');
    curl(url, archive);
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(archive)) hash.update(chunk);
    const expected = fs.readFileSync(archive + '.sha256', 'utf8').trim().split(/\s+/);
    if (expected.length !== 2 || expected[1] !== name || expected[0] !== hash.digest('hex')) throw Error('安装包 SHA-256 校验失败');
    run('tar', ['-xzf', archive, '-C', dir]);
    return path.join(dir, 'package');
}
function readJson(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readAddons() {
    const addons = readJson(addonFile);
    if (!Array.isArray(addons) || addons.some((item) => typeof item !== 'string')) throw new Error(`无效的 addon 列表 ${addonFile}`);
    return addons;
}

function isPlugin(entry, target) {
    if (entry === packageName || entry === target) return true;
    if (!path.isAbsolute(entry)) return false;
    try { return readJson(path.join(entry, 'package.json')).name === packageName; } catch { return false; }
}

function run(command, args, quiet = false) {
    const result = spawnSync(command, args, { stdio: quiet ? 'pipe' : 'inherit', encoding: 'utf8' });
    if (result.error) throw new Error(`${command} 执行失败，请检查运行环境`, { cause: result.error });
    if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} 执行失败${quiet ? `\n${result.stderr || result.stdout}` : ''}`);
}

export function resolverAssetDirectory(pkg) {
    const suffix = pkg.resolverAssetSuffix ?? '';
    if (typeof suffix !== 'string' || !/^(?:-r[1-9]\d*)?$/.test(suffix)) throw new Error('无效的静态资源修订号');
    return pkg.version + suffix;
}

export function checkPackage(directory) {
    const pkg = readJson(path.join(directory, 'package.json'));
    if (pkg.name !== packageName || pkg.main !== 'index.ts' || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(pkg.version)) {
        throw new Error(`不是本插件的安装包 ${directory}`);
    }
    const manifest = readJson(path.join(directory, 'public/hydro-xcpcio/manifest.json'));
    const assetDirectory = resolverAssetDirectory(pkg);
    // Earlier releases applied the revision to Resolver only.
    if (manifest.base !== assetDirectory && manifest.base !== pkg.version) throw new Error('安装包版本与静态资源版本不一致，请重新打包');
    const board = `public/hydro-xcpcio/${manifest.base}`;
    const resolver = `public/hydro-resolver/${assetDirectory}`;
    const files = [
        'index.ts', 'install.sh', 'scripts/manage-addon.mjs',
        `${board}/${manifest.js}`, `${board}/${manifest.css}`,
        `${board}/award-policy.mjs`, `${board}/standings.js`, `${board}/trophies.js`,
        `${resolver}/js/play.js`,
        'public/hydro-resolver/logos/index.json',
        'public/hydro-live/admin/index.html', 'public/hydro-live/overlay/index.html',
    ];
    const [major, minor] = pkg.version.split('.').map(Number);
    if (major > 1 || (major === 1 && minor >= 21) || pkg.files?.includes('lib')) {
        files.push(
            'lib/recording-routes.ts', 'lib/reactions-routes.ts',
            `${resolver}/js/hydro-capture-recorder.js`, `${resolver}/js/hydro-recording-buffer.js`, `${resolver}/js/hydro-recording-media.js`,
            `${resolver}/js/vendor/fix-webm-duration.js`, `${resolver}/js/hydro-recordings.js`, `${resolver}/hydro-recordings.css`,
            `${resolver}/js/hydro-reactions.js`, `${resolver}/js/hydro-reaction-layout.js`, `${resolver}/js/hydro-reactions-public.js`, `${resolver}/hydro-reactions.css`,
            'public/hydro-resolver/assets/font/NotoSansSC-VF.ttf', 'public/hydro-resolver/assets/reaction-samples/screen.mp4',
            'public/hydro-resolver/assets/reaction-samples/webcam.mp4', 'licenses/fix-webm-duration-MIT.txt',
        );
    }
    for (const [source, name] of [['print-client', 'hydro-print-client'], ['submit-client', 'hydro-submit']]) {
        if (!pkg.files?.includes(`${source}/go.mod`)) continue;
        for (const platform of ['windows-amd64.exe', 'windows-arm64.exe', 'darwin-amd64', 'darwin-arm64', 'linux-amd64', 'linux-arm64']) {
            if (source === 'submit-client' && platform.startsWith('darwin-')) continue;
            const file = `public/hydro-${source}/${name}-${platform}`;
            if (!fs.statSync(path.join(directory, file), { throwIfNoEntry: false })?.size) throw new Error(`安装包缺少有效的 ${file}，请重新打包`);
            files.push(file);
        }
    }
    if (pkg.files?.includes('docs/registration.md')) {
        files.push('lib/registration-plugin.ts', 'lib/registration-service.ts', 'lib/registration-attendance.ts',
            'lib/registration/index.js', 'lib/registration/profile-store.js', 'lib/registration/profile-mine.js',
            'lib/registration/cpoauth.js', 'lib/registration/data/schools.json', 'lib/registration/data/majors.json',
            `${resolver}/hydro-manage-profile.css`, `${resolver}/js/hydro-manage-users.js`,
            'locales/zh.yaml', 'locales/en.yaml', 'templates/hcb_registration/registration_profile.html',
            'public/hcb-registration-profile/form.js', 'public/hcb-registration-profile/form.css', 'public/hcb-registration-profile/manage.css');
    }
    if (pkg.files?.includes('install-relay.sh')) {
        files.push('scripts/backup-addon.mjs', 'scripts/install-relay.py', 'docs/video-relay.compose.yaml',
            'templates/xcpcio_manage_relay.html', 'lib/live/relay-admin.ts', 'lib/live/relay-pairing.ts');
    }
    if (pkg.files?.includes('video-relay/go.mod')) {
        files.push('lib/live/video-relay.ts', ...pkg.files.filter(file => file.startsWith('video-relay/')));
    }
    for (const file of files) {
        if (!fs.statSync(path.join(directory, file), { throwIfNoEntry: false })?.isFile()) {
            throw new Error(`安装包缺少 ${file}，请下载 0.8.1 起的完整安装包`);
        }
    }
    return pkg;
}

function installEntries(pkg, source) {
    const entries = new Set(['package.json']);
    for (const entry of pkg.files) {
        // Earlier Agent packages retained this literal pnpm pattern in package.json.
        // Accept only their direct Go files, never arbitrary patterns or a full checkout.
        if (entry === 'submit-client/*.go') {
            const root = path.join(source, 'submit-client');
            if (!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) throw Error('安装包缺少 submit-client 目录');
            for (const file of fs.readdirSync(root, { withFileTypes: true })) {
                if (file.isFile() && /^[\w-]+\.go$/.test(file.name)) entries.add('submit-client/' + file.name);
            }
            if (!entries.has('submit-client/main.go')) throw Error('安装包缺少 submit-client/main.go');
            continue;
        }
        if (path.isAbsolute(entry) || entry.split(/[\\/]/).includes('..') || /[!*?]/.test(entry)) {
            throw new Error(`安装包文件列表包含不支持的路径 ${entry}`);
        }
        entries.add(entry);
    }
    return entries;
}

function stagePackage(target, pkg, source) {
    const directory = fs.mkdtempSync(path.join(path.dirname(target), '.xcpcio-stage-'));
    try {
        // Copy the published files only, so running from a development checkout does not copy
        // node_modules, Git metadata, local credentials or preview data into the deployment.
        for (const entry of installEntries(pkg, source)) {
            fs.cpSync(path.join(source, entry), path.join(directory, entry), { recursive: true });
        }
        checkPackage(directory);
        return directory;
    } catch (error) {
        fs.rmSync(directory, { recursive: true, force: true });
        throw error;
    }
}

function restoreAddons(previous, target) {
    // Keep unrelated addons that may have been added while the installation was running.
    const current = readAddons().filter((entry) => !isPlugin(entry, target));
    const restored = [...new Set([
        ...previous.filter((entry) => isPlugin(entry, target) || current.includes(entry)),
        ...current,
    ])];
    const temporary = `${addonFile}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(restored, null, 2)}\n`);
    fs.renameSync(temporary, addonFile);
}

function changeRegistration(action, target, previous) {
    if (action !== 'uninstall') {
        run('hydrooj', ['addon', 'add', target]);
        // Hydro 5 can print an add failure and still exit 0. Read back its actual registry.
        if (!readAddons().includes(target)) throw new Error('Hydro 未成功注册插件目录');
    }
    for (const entry of previous.filter((item) => isPlugin(item, target))) {
        if (action === 'uninstall' || entry !== target) run('hydrooj', ['addon', 'remove', entry]);
    }
    const actual = readAddons().filter((entry) => isPlugin(entry, target));
    if (action === 'uninstall' ? actual.length !== 0 : actual.length !== 1 || actual[0] !== target) {
        throw new Error('Hydro addon 注册结果与预期不一致');
    }
}

function pm2State(service) {
    const result = spawnSync('pm2', ['jlist'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (result.status !== 0) throw Error('PM2 不可用，请检查 Hydro 运行账号');
    let list;
    try { list = JSON.parse(result.stdout); } catch { throw Error('无法读取 PM2 进程状态'); }
    const matches = list.filter(item => item.name === service);
    if (!matches.length) throw Error('找不到 PM2 进程 ' + service);
    return matches.map(item => item.pm2_env?.status);
}

function verifyPm2Online(service, expected) {
    // Hydro can take a while to boot on a busy server; only a crashed instance fails early.
    for (let i = 0; i < 60; i++) {
        const states = pm2State(service);
        if (states.length === expected && states.every(status => status === 'online')) return;
        if (states.includes('errored')) break;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
    throw Error('重启后部分 Hydro 实例未正常上线');
}

function lastBackup(root, target) {
    for (const name of fs.readdirSync(root).sort().reverse()) {
        const dir = path.join(root, name);
        if (!fs.existsSync(path.join(dir, 'complete')) || fs.existsSync(path.join(dir, 'restored'))) continue;
        const op = readJson(path.join(dir, 'operation.json'));
        if (op.target !== target || op.action === 'rollback') continue;
        const plugin = path.join(dir, 'plugin');
        if (!fs.existsSync(plugin) && !op.previous.some(entry => isPlugin(entry, target))) continue;
        if (op.previous.includes(target) && !fs.existsSync(plugin)) throw Error('备份缺少插件文件');
        return { dir, plugin, previous: readJson(path.join(dir, 'addon.json')) };
    }
    throw Error('没有可回滚的插件备份');
}

async function install(config) {
    const { action, target, service, restart } = config;
    if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('需要 Node.js 22 或以上版本');
    if (!fs.existsSync(hydroDirectory)) throw new Error(`请先完成 Hydro 安装并确认运行用户，未找到 ${hydroDirectory}`);
    if (action === 'status') {
        const registered = readAddons().filter(entry => isPlugin(entry, target));
        const installed = registered.find(entry => path.isAbsolute(entry)) || target;
        console.log('插件', fs.existsSync(path.join(installed, 'package.json')) ? readJson(path.join(installed, 'package.json')).version : '未找到安装目录');
        console.log('注册', registered.join(', ') || '未注册');
        console.log(service, pm2State(service).join(', '));
        return;
    }
    if (action === 'upgrade' && !restart) throw Error('升级会自动重启 Hydro，不支持 --no-restart');
    const lock = path.join(hydroDirectory, '.xcpcio-install.lock');
    try { fs.mkdirSync(lock, { mode: 0o700 }); } catch (error) {
        if (error.code === 'EEXIST') throw new Error(`另一个安装操作持有锁 ${lock}，请等它结束。若进程已异常退出，请核对备份后移除此锁目录。`);
        throw error;
    }
    fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
    let staged, download;
    const cleanupLock = () => {
        if (download) fs.rmSync(download, { recursive: true, force: true });
        if (staged) try { fs.rmSync(staged, { recursive: true, force: true }); } catch { /* ignore */ }
        try { fs.rmSync(lock, { recursive: true, force: true }); } catch { /* ignore */ }
    };
    const onSignal = (signal) => {
        cleanupLock();
        process.exit(signal === 'SIGINT' ? 130 : 143);
    };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    try {
        run('hydrooj', ['addon', 'list'], true);
        const previous = readAddons();
        const instances = restart ? pm2State(service).length : 0;

        let targetInfo = fs.lstatSync(target, { throwIfNoEntry: false });
        // An empty directory (for example made by the manual steps' mkdir) is free to use.
        if (targetInfo?.isDirectory() && !targetInfo.isSymbolicLink() && fs.readdirSync(target).length === 0) {
            fs.rmdirSync(target);
            targetInfo = undefined;
        }
        const ownPackage = () => {
            try { return readJson(path.join(target, 'package.json')).name === packageName; } catch { return false; }
        };
        if (targetInfo && (targetInfo.isSymbolicLink() || !targetInfo.isDirectory() || !ownPackage())) {
            throw new Error(`安装目录已被其他文件占用 ${target}`);
        }
        const cached = staticNames.map((name) => path.join(hydroDirectory, 'static', name)).filter((file) => fs.existsSync(file));
        if (action === 'uninstall' && !targetInfo && !previous.some((entry) => isPlugin(entry, target)) && !cached.length) {
            console.log('插件已经卸载。');
            return;
        }
        const backupRoot = path.join(path.dirname(target), '.hydro-addon-backups', packageName);
        fs.mkdirSync(backupRoot, { recursive: true, mode: 0o700 });
        const restore = action === 'rollback' ? lastBackup(backupRoot, target) : null;
        let pkg;
        if (restore) {
            if (fs.existsSync(restore.plugin)) {
                if (readJson(path.join(restore.plugin, 'package.json')).name !== packageName) throw Error('插件备份无效');
                staged = fs.mkdtempSync(path.join(path.dirname(target), '.hcb-rollback-'));
                fs.cpSync(restore.plugin, staged, { recursive: true, verbatimSymlinks: true });
            }
        } else if (action !== 'uninstall') {
            let source = sourceDirectory;
            if (config.version || !fs.existsSync(path.join(source, 'install.sh')) || (source === target && action === 'upgrade')) {
                download = fs.mkdtempSync(path.join(os.tmpdir(), 'hcb-release-'));
                source = await fromRelease(config.version || 'latest', download);
            }
            pkg = checkPackage(source);
            const relative = path.relative(source, target);
            if (relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
                throw Error('安装目录应位于当前解压目录之外');
            if (source !== target) staged = stagePackage(target, pkg, source);
        }
        const backup = fs.mkdtempSync(path.join(backupRoot, `${new Date().toISOString().replace(/[:.]/g, '-')}-`));
        fs.copyFileSync(addonFile, path.join(backup, 'addon.json'));
        fs.writeFileSync(path.join(backup, 'operation.json'), JSON.stringify({ action, target, service, previous, version: pkg?.version }, null, 2));
        console.log(`备份目录 ${backup}`);
        if (pkg && (action === 'upgrade' || targetInfo || previous.some(entry => isPlugin(entry, target)) || fs.existsSync(path.join(hydroDirectory, 'config.json')))) {
            const { backupData } = await import('./backup-addon.mjs');
            await backupData(hydroDirectory, backup);
        }
        let oldDirectoryMoved = false;
        let newDirectoryPlaced = false;
        let restartAttempted = false;
        const movedStatic = [];
        try {
            if (targetInfo && (staged || restore || action === 'uninstall')) {
                fs.renameSync(target, path.join(backup, 'plugin'));
                oldDirectoryMoved = true;
            }
            if (staged) {
                fs.renameSync(staged, target);
                staged = undefined;
                newDirectoryPlaced = true;
            }
            if (restore) restoreAddons(restore.previous, target);
            else changeRegistration(action, target, previous);
            if (action === 'uninstall') {
                for (const file of cached) {
                    const saved = path.join(backup, path.basename(file));
                    fs.cpSync(file, saved, { recursive: true });
                    movedStatic.push([file, saved]);
                    fs.rmSync(file, { recursive: true, force: true });
                }
            }
            if (restart) {
                restartAttempted = true;
                run('pm2', ['restart', service]);
                verifyPm2Online(service, instances);
            }
            fs.writeFileSync(path.join(backup, 'complete'), '');
            if (restore) fs.writeFileSync(path.join(restore.dir, 'restored'), backup);
        } catch (error) {
            // Execute each rollback step independently so one failure cannot leave addon.json or old files unrestored.
            if (newDirectoryPlaced) try { fs.rmSync(target, { recursive: true, force: true }); } catch (e) { console.error('回滚删除新目录失败:', e.message); }
            if (oldDirectoryMoved) try { fs.renameSync(path.join(backup, 'plugin'), target); } catch (e) { console.error('回滚恢复旧目录失败:', e.message); }
            for (const [file, saved] of movedStatic) try { fs.cpSync(saved, file, { recursive: true }); } catch (e) { console.error(`回滚恢复静态资源 ${file} 失败:`, e.message); }
            try { restoreAddons(previous, target); } catch (e) { console.error('回滚恢复 addon.json 失败:', e.message); }
            console.error(`操作失败，已恢复插件目录与 addon 注册。备份位于 ${backup}`);
            if (restartAttempted) {
                try { run('pm2', ['restart', service]); } catch { console.error(`请检查并手动重启 PM2 进程 ${service}`); }
            }
            throw error;
        }
        console.log(restore ? '已恢复上一版文件和注册，数据库保留现状。' : action === 'uninstall' ? '插件已卸载，文件已归档到备份，MongoDB 数据保留。' : `插件 ${pkg.version} 已安装到 ${target}`);
        if (!restart) console.log('请通过当前部署的服务管理器重启 Hydro，使更改生效。');
    } finally {
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
        cleanupLock();
    }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const config = options(process.argv.slice(2));
        if (!config) help();
        else {
            config.action ||= interactive(config.target);
            if (config.action) await install(config);
        }
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
