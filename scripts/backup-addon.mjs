import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

// Mirror Hydro's MongoService.collection(), including the order of prefix and mapping.
export const affected = {
    'xcpcio.certificates': {},
    'xcpcio.certificates.issued': {},
    'xcpcio.certificates.assets': {},
    'xcpcio.enhanced.settings': { 'settings.manualOnly': { $ne: true } },
    'xcpcio.screens': { linkKey: { $exists: false } },
    'xcpcio.live': { stateEntries: { $exists: false } },
};

function driver() {
    // Resolve from the native Hydro CLI, not from a possibly unrelated working directory.
    for (const dir of process.env.PATH.split(path.delimiter)) {
        const bin = path.resolve(dir, 'hydrooj');
        if (!fs.existsSync(bin)) continue;
        const resolve = createRequire(fs.realpathSync(bin));
        try { return resolve('mongodb'); } catch {}
        try { return createRequire(resolve.resolve('hydrooj/package.json'))('mongodb'); } catch {}
    }
    try { return createRequire(import.meta.url)('mongodb'); }
    catch { throw new Error('无法加载 Hydro 的 MongoDB 驱动，请检查 hydrooj 命令路径'); }
}

function collectionName(config, name) {
    const logical = config.prefix ? config.prefix + '.' + name : name;
    return config.collectionMap?.[logical] || logical;
}

export async function dumpAffected(db, config, dest) {
    fs.mkdirSync(dest, { mode: 0o700 });
    const manifest = [];
    for (const [name, filter] of Object.entries(affected)) {
        const collection = collectionName(config, name);
        const file = path.join(dest, name + '.bson');
        const fd = fs.openSync(file, 'wx', 0o600);
        const hash = createHash('sha256');
        let count = 0;
        try {
            // Keep exact BSON types, including binary certificate assets and 64-bit identifiers.
            for await (const raw of db.collection(collection).find(filter, { raw: true, batchSize: 64 })) {
                if (!Buffer.isBuffer(raw) || raw.readInt32LE(0) !== raw.length) throw Error('备份数据格式不正确');
                let offset = 0;
                while (offset < raw.length) {
                    const n = fs.writeSync(fd, raw, offset, raw.length - offset);
                    if (!n) throw Error('无法写入数据库备份');
                    offset += n;
                }
                hash.update(raw);
                count++;
            }
            fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        const sha256 = hash.digest('hex');
        const verify = createHash('sha256');
        for await (const chunk of fs.createReadStream(file)) verify.update(chunk);
        if (verify.digest('hex') !== sha256) throw Error('备份回读校验失败');
        manifest.push({ collection, file: path.basename(file), count, sha256 });
    }
    fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 });
    return manifest;
}

async function withDatabase(profile, work) {
    const config = JSON.parse(fs.readFileSync(path.join(profile, 'config.json'), 'utf8'));
    const auth = config.username ? encodeURIComponent(config.username) + ':' + encodeURIComponent(config.password ?? '') + '@' : '';
    if (!(config.url || config.uri || (config.host && config.port && config.name))) throw Error('Hydro 数据库配置不完整');
    const uri = config.url || config.uri || (config.protocol || 'mongodb') + '://' + auth + config.host + ':' + config.port + '/' + config.name;
    const { MongoClient } = driver();
    let client;
    try {
        client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
        await client.connect();
        const database = uri.split('?')[0].split('/').slice(3).join('/') || 'hydro';
        return await work(client.db(decodeURIComponent(database)), config);
    } finally { await client?.close(); }
}

export const noticeMinutes = 60;

// Hydro 5 stores all domains' contests in DocumentModel.TYPE_CONTEST (30).
// Do not boot Hydro to inspect them: starting plugins could run migrations.
export function readContests(profile) {
    return withDatabase(profile, async (db, config) => {
        const name = collectionName(config, 'document');
        // A find against a missing database/collection silently yields an empty cursor.
        const collections = db.listCollections({ name }, { nameOnly: true, authorizedCollections: true, maxTimeMS: 8000 });
        if (!(await collections.toArray()).length) throw Error('未找到 Hydro 文档集合');
        const now = new Date();
        const until = new Date(+now + noticeMinutes * 60000);
        const cursor = db.collection(name).find({
            docType: 30, rule: { $ne: 'homework' },
            $and: [
                { $or: [{ beginAt: { $lte: until } }, { beginAt: { $not: { $type: 'date' } } }] },
                { $or: [{ endAt: { $gt: now } }, { endAt: { $not: { $type: 'date' } } }] },
            ],
        }, {
            projection: { _id: 0, domainId: 1, docId: 1, title: 1, beginAt: 1, endAt: 1 },
            batchSize: 64, maxTimeMS: 8000,
        });
        const result = { now, running: 0, upcoming: 0, unknown: 0, examples: [] };
        for await (const contest of cursor) {
            const { beginAt, endAt } = contest;
            if (!(beginAt instanceof Date && endAt instanceof Date && beginAt < endAt)) {
                result.unknown++;
                continue;
            }
            const running = beginAt <= now;
            if (++result[running ? 'running' : 'upcoming'] <= 5) result.examples.push(contest);
        }
        return result;
    });
}

export async function backupData(profile, backup) {
    try {
        const list = await withDatabase(profile, (db, config) => dumpAffected(db, config, path.join(backup, 'data')));
        console.log('已校验迁移前备份，共 ' + list.reduce((sum, item) => sum + item.count, 0) + ' 条记录');
    } catch (e) {
        throw Error('数据备份失败，升级已停止。请检查 Hydro 数据库连接、读取权限与备份空间。' + (e.code || ''));
    }
}
