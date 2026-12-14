import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { ResolverOpenings } from '../lib/resolver-opening';
import { imageBytes } from '../lib/screens-data';
import { usableAsset } from '../resolver/server/lib/engine.js';
import { previewDatabase } from '../preview/resolver-memory-db';

it('将开场照片按比赛保存，恢复默认后旧会话仍可读取原照片', async () => {
    const { db } = previewDatabase();
    const store = new ResolverOpenings(db), key = 'system/demo', base = '/d/system/contest/demo/resolver';
    expect(await store.url(key, base)).toBeUndefined();
    const jpeg = fs.readFileSync('resolver/public/assets/reaction-template/landscape-demo.jpg');
    const legacyId = createHash('sha256').update(jpeg).digest('hex');
    await db.collection('xcpcio.resolver.openingFiles').insertOne({ _id: `${key}/${legacyId}`, contestKey: key, data: jpeg });
    await db.collection('xcpcio.resolver.openings').insertOne({ _id: key, image: legacyId });
    expect(await store.url(key, base)).toBe(`${base}/opening/${legacyId}.jpg`);

    const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBZkAAAAASUVORK5CYII=';
    const url = await store.save(key, base, image);
    expect(url).toMatch(/\.png$/);
    expect(usableAsset(url)).toBe(url);
    const filename = url!.split('/').pop()!;
    expect(await store.url(key, base)).toBe(url);
    // Switching back to a normal JPEG photo saves as .jpg while keeping earlier PNG and legacy JPEG readable.
    const jpegUrl = await store.save(key, base, jpeg.toString('base64'));
    expect(jpegUrl).toBe(`${base}/opening/${legacyId}.jpg`);
    expect(usableAsset(jpegUrl)).toBe(jpegUrl);
    expect(await store.url(key, base)).toBe(jpegUrl);
    await expect(store.save(key, base, 'invalid')).rejects.toThrow();
    await store.save(key, base);
    expect(await store.url(key, base)).toBeUndefined();
    const png = await store.get(key, filename);
    const legacy = await store.get(key, `${legacyId}.jpg`);
    expect(png?.mime).toBe('image/png');
    expect(imageBytes(png!.data)).toEqual(Buffer.from(image, 'base64'));
    expect(legacy?.mime).toBe('image/jpeg');
    expect(imageBytes(legacy!.data)).toEqual(jpeg);
    expect(await store.get(key, filename.replace(/\.png$/, '.jpg'))).toBeNull();
    expect(await store.get(key, `${legacyId}.png`)).toBeNull();
    expect(await store.get('other/demo', filename)).toBeNull();
    await store.remove(key);
    expect(await store.get(key, filename)).toBeNull();
});
