import { createHash } from 'node:crypto';
import type { Context } from 'hydrooj';
import { decodePoster } from './screens-data';
import { ResolverError } from './resolver-data';

declare module 'hydrooj' {
    interface Collections {
        'xcpcio.resolver.openings': { _id: string; image: string; format?: 'jpg' | 'png' };
        'xcpcio.resolver.openingFiles': { _id: string; contestKey: string; data: Buffer; format?: 'jpg' | 'png' };
    }
}

function jpegDimensions(data: Buffer) {
    for (let i = 2; i < data.length;) {
        if (data[i] !== 0xff) break;
        while (i < data.length && data[i] === 0xff) i++;
        if (i >= data.length) break;
        const marker = data[i++];
        if (marker === 0xd9 || marker === 0xda) break;
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
        if (i + 2 > data.length) break;
        const size = data.readUInt16BE(i);
        if (size < 2 || i + size > data.length) break;
        if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 7) {
            return { height: data.readUInt16BE(i + 3), width: data.readUInt16BE(i + 5) };
        }
        i += size;
    }
    return { width: 0, height: 0 };
}

/** A session embeds the selected file URL. Replacing the selection never rewrites a session. */
export class ResolverOpenings {
    private selections;
    private files;
    constructor(db: Context['db']) {
        this.selections = db.collection('xcpcio.resolver.openings');
        this.files = db.collection('xcpcio.resolver.openingFiles');
    }
    async url(key: string, base: string) {
        const selection = await this.selections.findOne({ _id: key });
        return selection ? `${base}/opening/${selection.image}.${selection.format ?? 'jpg'}` : undefined;
    }
    async save(key: string, base: string, image?: string) {
        if (!image) { await this.selections.deleteOne({ _id: key }); return null; }
        let decoded;
        try { decoded = decodePoster(image, 1024 ** 2); }
        catch (error) { throw new ResolverError((error as Error).message); }
        const { data, mime } = decoded;
        let format: 'jpg' | 'png', width = 0, height = 0;
        if (mime === 'image/png') {
            if (data.length < 45 || data.readUInt32BE(8) !== 13
                || data.toString('ascii', 12, 16) !== 'IHDR' || data.subarray(-8, -4).toString('ascii') !== 'IEND') {
                throw new ResolverError('开场照片须使用有效的 PNG 或 JPEG 图片');
            }
            width = data.readUInt32BE(16);
            height = data.readUInt32BE(20);
            format = 'png';
        } else if (mime === 'image/jpeg') {
            ({ width, height } = jpegDimensions(data));
            format = 'jpg';
        } else {
            throw new ResolverError('开场照片须使用有效的 PNG 或 JPEG 图片');
        }
        if (!width || !height || Math.max(width, height) > 1600) throw new ResolverError('请选择长边不超过 1600 像素的 PNG 或 JPEG 图片');
        const id = createHash('sha256').update(data).digest('hex');
        await this.files.updateOne({ _id: key + '/' + id }, { $setOnInsert: { data, contestKey: key, format } }, { upsert: true });
        await this.selections.updateOne({ _id: key }, { $set: { image: id, format } }, { upsert: true });
        return `${base}/opening/${id}.${format}`;
    }
    async get(key: string, file: string) {
        const match = /^([a-f0-9]{64})\.(jpg|png)$/.exec(file);
        if (!match) return null;
        const [, id, extension] = match;
        const photo = await this.files.findOne({ _id: key + '/' + id });
        if (!photo || (photo.format ?? 'jpg') !== extension) return null;
        return { ...photo, mime: extension === 'png' ? 'image/png' : 'image/jpeg' };
    }
    remove(key: string | RegExp) {
        return Promise.all([this.selections.deleteMany({ _id: key }), this.files.deleteMany({ contestKey: key })]);
    }
}
