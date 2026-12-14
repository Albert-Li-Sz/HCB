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

export async function dumpAffected(db, config, dest) {
    fs.mkdirSync(dest, { mode: 0o700 });
    const manifest = [];
    for (const [name, filter] of Object.entries(affected)) {
        const logical = config.prefix ? config.prefix + '.' + name : name;
        const collection = config.collectionMap?.[logical] || logical;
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

export async function backupData(profile, backup) {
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
        const list = await dumpAffected(client.db(decodeURIComponent(database)), config, path.join(backup, 'data'));
        console.log('已校验迁移前备份，共 ' + list.reduce((sum, item) => sum + item.count, 0) + ' 条记录');
    } catch (e) {
        throw Error('数据备份失败，升级已停止。请检查 Hydro 数据库连接、读取权限与备份空间。' + (e.code || ''));
    } finally { await client?.close(); }
}
