import { describe, expect, it } from 'vitest';
import { previewDatabase } from '../preview/resolver-memory-db';
import { SchoolLogos } from '../lib/school-logos';
import { schoolLogoUrl } from '../lib/school-logo-url';
import { normalizeContest, usableAsset } from '../resolver/server/lib/engine.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBZkAAAAASUVORK5CYII=';

describe('校徽库', () => {
    it('替换内置图，保留旧文件，按所有别名查找，并跨进程读取删除结果', async () => {
        const { db } = previewDatabase();
        const writer = new SchoolLogos(db), reader = new SchoolLogos(db);
        const original = (await reader.list('南京晓庄学院')).rows[0];
        expect(original.url).toMatch(/\.webp$/);
        await writer.save({ id: original.id, revision: 0, names: ['南京晓庄学院', '校徽测试'], image: png });
        const registry = await reader.registry(), id = registry.names['校徽测试'];
        expect(usableAsset(schoolLogoUrl(id))).toBe(schoolLogoUrl(id));
        const url = schoolLogoUrl(id);
        const contest = normalizeContest({ name: '校赛', problems: [], teams: [{ id: '1', name: '一队', logo: url }], submissions: [] });
        expect(contest.teams[0].logo).toBe(url);
        expect(registry.png[id].width).toBe(1);
        expect((await reader.png(id)).toString('base64')).toBe(png);
        await expect(writer.save({ revision: 1, names: ['校徽测试'], image: png })).rejects.toThrow('已被使用');
        await expect(writer.save({ revision: 0, id: original.id }, true)).rejects.toThrow('已更新');
        await writer.save({ revision: 1, id: original.id }, true);
        expect((await reader.list('南京晓庄学院')).total).toBe(0);
        expect((await reader.png(id)).toString('base64')).toBe(png);
        const added = await writer.save({ revision: 2, names: ['校徽测试'], image: png });
        await writer.save({ id: added.id, revision: 3, names: ['新校名'] });
        expect((await reader.list('校徽测试')).total).toBe(0);
        expect((await reader.list('新校名')).total).toBe(1);
    });
});
