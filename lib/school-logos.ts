import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Context } from 'hydrooj';
import { ManageError } from './manage/users';
import { schoolKey, schoolLogoUrl } from './school-logo-url';

interface PngInfo { width: number; height: number; md5: string }
interface School { id: string; asset: string; names: string[]; png?: PngInfo }
interface Catalog { _id: string; revision: number; edits: School[] }
declare module 'hydrooj' {
    interface Collections {
        'xcpcio.logos.catalog': Catalog;
        'xcpcio.logos.images': { _id: string; data: Buffer };
    }
}

const directory = path.join(__dirname, '../logos');
let originals: { schools: Map<string, School>; png: Record<string, PngInfo> } | undefined;
function bundled() {
    if (!originals) {
        const { names } = JSON.parse(fs.readFileSync(path.join(directory, 'index.json'), 'utf8'));
        const schools = new Map<string, School>();
        for (const [name, id] of Object.entries(names) as [string, string][]) {
            if (!schoolLogoUrl(id)) continue;
            if (!schools.has(id)) schools.set(id, { id, asset: id, names: [] });
            schools.get(id)!.names.push(name);
        }
        for (const school of schools.values()) school.names.sort((a, b) => Number(/\p{Script=Han}/u.test(b)) - Number(/\p{Script=Han}/u.test(a)));
        originals = { schools, png: JSON.parse(fs.readFileSync(path.join(directory, 'png/index.json'), 'utf8')) };
    }
    return originals;
}

function pngUpload(encoded: string) {
    if (typeof encoded !== 'string' || encoded.length > 2800000 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(encoded)) throw new ManageError('校徽图片无效或超过 2 MiB');
    const data = Buffer.from(encoded, 'base64');
    if (data.length < 45 || data.length > 2 * 1024 ** 2 || !data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
        || data.toString('ascii', 12, 16) !== 'IHDR' || data.subarray(-8, -4).toString('ascii') !== 'IEND') throw new ManageError('请选择有效的校徽图片');
    const width = data.readUInt32BE(16), height = data.readUInt32BE(20);
    if (!width || !height || Math.max(width, height) > 1024) throw new ManageError('校徽长边不能超过 1024 像素');
    return { data, asset: createHash('sha256').update(data).digest('hex'), png: { width, height, md5: createHash('md5').update(data).digest('hex') } };
}

export class SchoolLogos {
    private catalog;
    private images;
    private revision = -1;
    private cached?: ReturnType<SchoolLogos['merge']>;
    constructor(db: Context['db']) {
        this.catalog = db.collection('xcpcio.logos.catalog');
        this.images = db.collection('xcpcio.logos.images');
    }
    private async current() { return await this.catalog.findOne({ _id: 'schools' }) || { _id: 'schools', revision: 0, edits: [] }; }
    private merge(doc: Catalog) {
        const schools = new Map(bundled().schools);
        const png = { ...bundled().png };
        for (const row of doc.edits) {
            if (row.names.length) schools.set(row.id, row);
            else schools.delete(row.id);
            if (row.png) png[row.asset] = row.png;
        }
        const names: Record<string, string> = Object.create(null);
        for (const row of schools.values()) for (const name of row.names) names[schoolKey(name)] = row.asset;
        return { schools, names, png, revision: doc.revision };
    }
    async registry() {
        const doc = await this.current();
        if (!this.cached || this.revision !== doc.revision) { this.cached = this.merge(doc); this.revision = doc.revision; }
        return this.cached;
    }
    async list(q = '', page = 1) {
        const { schools, revision } = await this.registry();
        const query = schoolKey(q);
        const rows = [...schools.values()].filter(row => row.names.some(name => schoolKey(name).includes(query)))
            .sort((a, b) => a.names[0].localeCompare(b.names[0], 'zh-CN'));
        const pages = Math.max(1, Math.ceil(rows.length / 30));
        const current = Math.max(1, Math.min(pages, Math.floor(page) || 1));
        return { revision, page: current, pages, total: rows.length, rows: rows.slice((current - 1) * 30, current * 30).map(row => ({ id: row.id, names: row.names, url: schoolLogoUrl(row.asset) })) };
    }
    /** Store a public image without changing a single global school or alias. */
    async storeImage(encoded: string) {
        const { data, asset, png } = pngUpload(encoded);
        await this.images.updateOne({ _id: asset }, { $setOnInsert: { data } }, { upsert: true });
        return { asset, png };
    }
    async save(input: { id?: string; names?: string[]; image?: string; revision: number }, remove = false) {
        const doc = await this.current();
        const conflict = () => new ManageError('校徽库已更新，请刷新后重试', 409);
        if (!input || typeof input !== 'object') throw new ManageError('请求格式无效');
        if (input.revision !== doc.revision) throw conflict();
        const { schools } = this.merge(doc);
        const old = input.id ? schools.get(input.id) : undefined;
        if ((input.id || remove) && !old) throw new ManageError('校徽不存在', 404);
        let row: School;
        if (remove) row = { id: old!.id, asset: '', names: [] };
        else {
            if (!Array.isArray(input.names) || !input.names.length || input.names.length > 50 || input.names.some(s => typeof s !== 'string' || !s.trim() || s.length > 160)) throw new ManageError('请填写学校名称，别名最多 49 个');
            const names = [...new Map(input.names.map(name => [schoolKey(name), name.trim()])).values()];
            const keys = new Set(names.map(schoolKey));
            for (const school of schools.values()) if (school.id !== old?.id && school.names.some(name => keys.has(schoolKey(name)))) throw new ManageError('学校名称或别名已被使用', 409);
            if (!old && !input.image) throw new ManageError('请选择校徽图片');
            row = { ...old, id: old?.id || randomUUID(), names, asset: old?.asset || '' };
            if (input.image) {
                Object.assign(row, await this.storeImage(input.image));
            }
        }
        const edits = doc.edits.filter(item => item.id !== row.id);
        if (!remove || bundled().schools.has(row.id)) edits.push(row);
        const next = { _id: 'schools', revision: doc.revision + 1, edits };
        if (!doc.revision) {
            try { await this.catalog.insertOne(next); }
            catch (error) { if ((error as { code?: number }).code === 11000) throw conflict(); throw error; }
        } else if (!(await this.catalog.updateOne({ _id: 'schools', revision: doc.revision }, { $set: { edits, revision: next.revision } })).matchedCount) throw conflict();
        return { id: row.id, revision: next.revision };
    }
    async png(id: string): Promise<Buffer> {
        if (/^[a-f0-9]{12}$/.test(id)) return fs.promises.readFile(path.join(directory, 'png', id + '.png'));
        const row = /^[a-f0-9]{64}$/.test(id) && await this.images.findOne({ _id: id });
        if (!row) throw new ManageError('校徽不存在', 404);
        const raw = row.data as Uint8Array | { value?: () => Uint8Array; buffer: Uint8Array };
        return Buffer.from(raw instanceof Uint8Array ? raw : typeof raw.value === 'function' ? raw.value() : raw.buffer);
    }
}

const registries = new WeakMap<Context['db'], SchoolLogos>();
export function schoolLogos(db: Context['db']) {
    if (!registries.has(db)) registries.set(db, new SchoolLogos(db));
    return registries.get(db)!;
}
