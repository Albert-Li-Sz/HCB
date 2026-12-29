import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { affected, backupData, noticeMinutes, readContests } from './backup-addon.mjs';

const packageName = 'hydro-scoreboard-xcpcio-plus';
const sourceDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = process.env.HYDRO_PROFILE;
const hydroDirectory = profile
    ? path.resolve(os.homedir(), '.hydro/profiles', profile)
    : path.join(os.homedir(), '.hydro');
const addonFile = path.join(hydroDirectory, 'addon.json');
const staticNames = ['hydro-xcpcio', 'hydro-resolver', 'hydro-live', 'hydro-print-client', 'hydro-submit-client'];
const lock = path.join(hydroDirectory, '.xcpcio-install.lock');

function help() {
    console.log(`HCB · 原生 Hydro 插件管理
  bash install.sh                                交互安装或维护
  bash install.sh preflight [--version vX.Y.Z]    只读检查升级环境和全站赛程
  bash install.sh install|upgrade [--version vX.Y.Z]
  bash install.sh status|rollback|uninstall
  --dir <目录>         自定义安装目录
  --service <名称>     PM2 进程名，默认 hydrooj
  --version <版本>     从 GitHub 下载指定 HCB 发行版
  --latest             强制使用 GitHub 最新正式版
  --allow-contest-risk 已获授权在有比赛或赛程未知时继续安装或升级
  --help               显示帮助

使用 Hydro 运行账号。解压包默认从本地安装，独立脚本默认从 GitHub 下载。
明确指定操作即无人值守执行。升级会自动重启 Hydro，回滚保留数据库现状。
遇到进行中、未来 ${noticeMinutes} 分钟内开赛的比赛或无法确认赛程，默认停止。
风险授权不会跳过备份或重启检查。请另行保存可恢复的全库备份。`);
}

function options(args) {
    const result = { action: '', target: path.join(hydroDirectory, 'addons', packageName), service: 'hydrooj', restart: true };
    while (args.length) {
        const arg = args.shift();
        if (arg === '--help' || arg === '-h') return null;
        if (['install', 'upgrade', 'uninstall', 'status', 'rollback', 'preflight'].includes(arg) && !result.action) result.action = arg;
        else if (arg === '--no-restart') result.restart = false;
        else if (arg === '--allow-contest-risk') result.allowContestRisk = true;
        else if (arg === '--latest') {
            if (result.version) throw Error('只能指定一个发行版本');
            result.version = 'latest';
        } else if (['--dir', '--service', '--version'].includes(arg)) {
            const value = args.shift();
            if (!value || value.startsWith('-')) throw Error(arg + ' 缺少参数');
            if (arg === '--dir') result.target = path.resolve(value);
            if (arg === '--service') result.service = value;
            if (arg === '--version') {
                if (result.version) throw Error('只能指定一个发行版本');
                if (!/^v?\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(value)) throw Error('请指定 HCB 版本，例如 v0.9.0 或 v0.10.0-rc.1');
                result.version = 'tags/v' + value.replace(/^v/, '');
            }
        } else throw Error('未知参数 ' + arg);
    }
    return result;
}

function interactive(target) {
    const installed = fs.existsSync(path.join(target, 'package.json')) ||
        (fs.existsSync(addonFile) && readAddons().some(entry => isPlugin(entry, target)));
    const menu = installed ? ['upgrade', 'rollback', 'uninstall', 'status', 'preflight'] : ['install'];
    console.log('HCB · ' + (installed ? '插件维护' : '首次安装') + '\n目录 ' + target);
    console.log(installed ? '1 升级    2 回滚    3 卸载    4 状态检查    5 升级前检查    0 退出' : '1 安装    0 退出');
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
    const pkg = readJson(path.join(dir, 'package/package.json'));
    if (name !== `${packageName}-${pkg.version}.tgz`) throw Error('插件版本与发行包文件名不一致');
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

function isPluginDirectory(entry) {
    if (!path.isAbsolute(entry)) return false;
    try { return readJson(path.join(entry, 'package.json')).name === packageName; } catch { return false; }
}

function isPlugin(entry, target) {
    return entry === packageName || entry === target || isPluginDirectory(entry);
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
    // Earlier packages have no center. For a package that declares it, verify
    // both the Hydro templates and the versioned assets before replacing an installation.
    if (pkg.files?.includes('resolver/public/hcb-center.css')) {
        files.push('frontend/center.page.js', 'templates/hcb_center.html', 'templates/hcb_center_list.html',
            'templates/partials/hcb_center_host.html', 'lib/ops-center-routes.ts', 'lib/ops-center.ts',
            'lib/ops-center-devices.ts', 'lib/ops-center-checks.ts', 'lib/ops-center-media.ts', 'lib/ops-host.ts',
            'lib/site-admission.ts', 'lib/site-name-edits.ts', 'lib/site-reservations.ts',
            `${resolver}/hcb-center.css`, `${resolver}/js/hcb-center.js`, `${resolver}/js/hcb-center-list.js`,
            `${resolver}/js/hcb-center-host.js`, `${resolver}/js/hcb-site-admission.js`);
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

function pm2State(service, readOnly = false) {
    if (/^(?:all|\d+|\/.*\/)$/i.test(service)) throw Error('请指定唯一的 PM2 服务名，不能使用 all、进程编号或正则表达式');
    if (readOnly) {
        // Even a PM2 list command starts a daemon if none exists.
        const pidFile = process.env.PM2_PID_FILE_PATH || path.join(process.env.PM2_HOME || path.join(os.homedir(), '.pm2'), 'pm2.pid');
        try {
            const pid = Number(fs.readFileSync(pidFile, 'utf8'));
            if (!Number.isSafeInteger(pid) || pid <= 0) throw Error();
            process.kill(pid, 0);
        } catch {
            throw Error('未确认 PM2 守护进程正在运行，请核对运行账号和 PM2_HOME。只读检查不会启动 PM2');
        }
    }
    const result = spawnSync('pm2', ['jlist'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 15000 });
    if (result.status !== 0) throw Error('PM2 不可用，请检查 Hydro 运行账号');
    let list;
    try { list = JSON.parse(result.stdout); } catch { throw Error('无法读取 PM2 进程状态'); }
    const matches = list.filter(item => item.name === service);
    if (!matches.length) throw Error('找不到 PM2 进程 ' + service);
    for (const { pm2_env: env } of matches) {
        const pmProfile = env?.HYDRO_PROFILE ?? env?.env?.HYDRO_PROFILE;
        if (pmProfile !== undefined) {
            const home = env.HOME || env.env?.HOME || os.homedir();
            const dir = pmProfile ? path.resolve(home, '.hydro/profiles', pmProfile) : path.join(home, '.hydro');
            if (dir !== hydroDirectory) throw Error('PM2 服务 ' + service + ' 的 HYDRO_PROFILE 与当前配置不一致');
        }
    }
    return matches.map(item => item.pm2_env?.status);
}

function targetState(target) {
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!stat) return 'absent';
    if (stat.isDirectory()) {
        if (!fs.readdirSync(target).length) return 'empty';
        if (isPluginDirectory(target)) return 'plugin';
    }
    throw Error(`安装目录已被其他文件占用 ${target}`);
}

function releaseSource({ version, action, target }) {
    if (version) return version;
    if (!fs.existsSync(path.join(sourceDirectory, 'install.sh')) ||
        (action !== 'install' && fs.existsSync(target) && fs.realpathSync(target) === sourceDirectory)) return 'latest';
    return null;
}

function backupDirectory(target) {
    return path.join(path.dirname(target), '.hydro-addon-backups', packageName);
}

function existingAncestor(directory) {
    while (!fs.existsSync(directory)) {
        const parent = path.dirname(directory);
        if (parent === directory) throw Error('无法访问目录 ' + directory);
        directory = parent;
    }
    return directory;
}

function needsStaging(source, target) {
    // Node resolves symlinks in the manager's filename, while --dir and
    // HYDRO_PROFILE may still contain the user's alias for a parent directory.
    const ancestor = existingAncestor(target);
    const resolved = path.join(fs.realpathSync(ancestor), path.relative(ancestor, target));
    const relative = path.relative(fs.realpathSync(source), resolved);
    if (relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
        throw Error('安装目录应位于当前解压目录之外');
    return !!relative;
}

function requireCommand(name) {
    for (const dir of process.env.PATH.split(path.delimiter)) {
        try {
            const file = path.resolve(dir, name);
            fs.accessSync(file, fs.constants.X_OK);
            if (fs.statSync(file).isFile()) return file;
        } catch { /* Search the next PATH entry. */ }
    }
    throw Error('找不到可执行命令 ' + name);
}

async function checkSchedule(allow) {
    let schedule;
    try { schedule = await readContests(hydroDirectory); }
    catch {
        // Driver errors and malformed JSON may include credentials.
        console.error('无法确认比赛状态，请核对 Hydro 数据库配置、MongoDB 驱动、集合映射和读取权限。');
    }
    if (schedule) {
        const { now, running, upcoming, unknown, examples } = schedule;
        console.log(`全站赛程 ${now.toISOString()} · 进行中 ${running} 场 · 未来 ${noticeMinutes} 分钟内开赛 ${upcoming} 场`);
        if (unknown) console.error(`有 ${unknown} 场比赛时间异常，无法确认比赛状态。`);
        if (!running && !upcoming && !unknown) return;
        for (const { domainId, docId, title, beginAt, endAt } of examples) {
            const label = `${domainId}/${docId} ${title ?? ''}`.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 160);
            console.log(beginAt <= now ? '进行中' : '即将开始', label, beginAt.toISOString(), '至', endAt.toISOString());
        }
        if (examples.length < running + upcoming) console.log('每类最多列出 5 场，请在 Hydro 核对全部比赛。');
    }
    if (!allow) throw Error('比赛可能受到影响，已停止。请避开比赛时段。已获授权的维护可在安装或升级命令中显式加 --allow-contest-risk。');
    console.warn('已指定 --allow-contest-risk，将在存在赛时风险的情况下继续。');
}

async function preflight(config) {
    const { target, service, restart, action } = config;
    const backup = backupDirectory(target);
    const release = releaseSource(config);
    const problems = [];
    const inspect = (fn) => {
        try { fn(); } catch (error) { problems.push(error.message); }
    };
    console.log('Hydro 配置', hydroDirectory, '· Node.js', process.version);
    console.log('目标目录', target);
    inspect(() => {
        console.log('Hydro 命令', requireCommand('hydrooj'));
        const registered = fs.existsSync(addonFile) ? readAddons().filter(entry => isPlugin(entry, target)) : [];
        const installed = registered.find(entry => path.isAbsolute(entry)) || target;
        console.log('注册', registered.join(', ') || '未注册');
        if (isPluginDirectory(installed)) console.log('当前插件', readJson(path.join(installed, 'package.json')).version);
        if (registered.some(entry => entry !== target)) console.log('将改为唯一的目标目录注册，保留其他路径的旧文件。');
        if (fs.existsSync(addonFile)) fs.accessSync(addonFile, fs.constants.W_OK);
    });
    inspect(() => {
        if (release) {
            console.log('计划从 GitHub 下载', release === 'latest' ? '最新正式版' : release.slice(5), '并校验 SHA-256');
            requireCommand('curl');
            requireCommand('tar');
        } else {
            needsStaging(sourceDirectory, target);
            console.log('本地安装包', sourceDirectory, '· 插件', checkPackage(sourceDirectory).version);
        }
    });
    console.log(`备份计划 ${backup} · addon.json、原插件目录及迁移涉及的 ${Object.keys(affected).length} 个集合中的记录。请另行备份全库。`);
    inspect(() => {
        targetState(target);
        fs.accessSync(hydroDirectory, fs.constants.W_OK | fs.constants.X_OK);
        const parent = existingAncestor(backup);
        fs.accessSync(parent, fs.constants.W_OK | fs.constants.X_OK);
        const { bavail, bsize } = fs.statfsSync(parent);
        console.log('备份分区可用空间', Math.floor(bavail * bsize / 1048576), 'MiB');
        if (!bavail) throw Error('备份分区没有剩余空间');
    });
    if (fs.existsSync(lock)) problems.push('另一个安装操作持有锁 ' + lock);
    if (restart) inspect(() => {
        console.log('计划重启 PM2 服务', service);
        const states = pm2State(service, true);
        console.log(service, states.join(', '));
        if (states.some(status => status !== 'online')) throw Error('部分 Hydro 实例未上线，请先检查 PM2 状态');
    });
    else console.log('当前操作不会自动重启 Hydro。');
    try { await checkSchedule(action !== 'preflight' && config.allowContestRisk); }
    catch (error) { problems.push(error.message); }
    if (problems.length) throw Error(problems.join('\n'));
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
        if (op.registrationOnly) {
            if (targetState(target) !== 'plugin') throw Error('原地注册的插件目录已不存在');
            return { dir, registrationOnly: true, previous: readJson(path.join(dir, 'addon.json')) };
        }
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
    if (['upgrade', 'preflight'].includes(action) && !restart) throw Error('升级会自动重启 Hydro，不支持 --no-restart');
    if (action === 'preflight') {
        await preflight(config);
        console.log('升级前只读检查通过，未下载插件包、创建备份、修改注册或重启。');
        return;
    }
    // A repeat install can replace the same files as an upgrade. Keep the
    // initial, no-restart registration of an unconfigured container usable.
    const protectedChange = action === 'upgrade' || (action === 'install' && (restart ||
        fs.existsSync(path.join(target, 'package.json')) ||
        (fs.existsSync(addonFile) && readAddons().some(entry => isPlugin(entry, target)))));
    if (protectedChange) await preflight(config);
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

        const state = targetState(target);
        const targetInfo = state === 'plugin';
        const cached = staticNames.map((name) => path.join(hydroDirectory, 'static', name)).filter((file) => fs.existsSync(file));
        if (action === 'uninstall' && !targetInfo && !previous.some((entry) => isPlugin(entry, target)) && !cached.length) {
            console.log('插件已经卸载。');
            return;
        }
        const backupRoot = backupDirectory(target);
        fs.mkdirSync(backupRoot, { recursive: true, mode: 0o700 });
        const restore = action === 'rollback' ? lastBackup(backupRoot, target) : null;
        let pkg;
        if (restore) {
            if (!restore.registrationOnly && fs.existsSync(restore.plugin)) {
                if (readJson(path.join(restore.plugin, 'package.json')).name !== packageName) throw Error('插件备份无效');
                staged = fs.mkdtempSync(path.join(path.dirname(target), '.hcb-rollback-'));
                fs.cpSync(restore.plugin, staged, { recursive: true, verbatimSymlinks: true });
            }
        } else if (action !== 'uninstall') {
            let source = sourceDirectory;
            const release = releaseSource(config);
            if (release) {
                download = fs.mkdtempSync(path.join(os.tmpdir(), 'hcb-release-'));
                source = await fromRelease(release, download);
            }
            pkg = checkPackage(source);
            if (needsStaging(source, target)) staged = stagePackage(target, pkg, source);
        }
        const backup = fs.mkdtempSync(path.join(backupRoot, `${new Date().toISOString().replace(/[:.]/g, '-')}-`));
        fs.copyFileSync(addonFile, path.join(backup, 'addon.json'));
        fs.writeFileSync(path.join(backup, 'operation.json'), JSON.stringify({
            action, target, service, previous, version: pkg?.version, allowContestRisk: config.allowContestRisk,
            registrationOnly: action === 'install' && targetInfo && !staged,
        }, null, 2));
        console.log(`备份目录 ${backup}`);
        if (pkg && (protectedChange || targetInfo || previous.some(entry => isPlugin(entry, target)) || fs.existsSync(path.join(hydroDirectory, 'config.json')))) {
            await backupData(hydroDirectory, backup);
        }
        // The download and backup may have taken minutes. A new contest can
        // now be in the window, or staff may have edited the schedule.
        if (protectedChange) await checkSchedule(config.allowContestRisk);
        let oldDirectoryMoved = false;
        let newDirectoryPlaced = false;
        let restartAttempted = false;
        const movedStatic = [];
        try {
            if (targetInfo && (staged || (restore && !restore.registrationOnly) || action === 'uninstall')) {
                fs.renameSync(target, path.join(backup, 'plugin'));
                oldDirectoryMoved = true;
            }
            if (staged) {
                if (state === 'empty') fs.rmdirSync(target);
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
