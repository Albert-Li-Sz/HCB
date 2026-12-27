import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { onsiteMailKey, saveOnsiteAccount, type OnsiteAccount, type OnsiteContext } from '../lib/manage/onsite-account';
import { createManagePreview } from '../preview/manage';

const contest = '6740a0000000000000000001';
function host() {
    const accounts = new Map<string, OnsiteAccount>();
    const named = new Map<string, number>(), ips = new Map<string, number>(), registrations = new Set<string>();
    const context: OnsiteContext = {
        username: s => s.trim(), account: async mail => accounts.get(onsiteMailKey(mail.split('@')[0])),
        named: async name => named.get(name), owner: async ip => ips.get(ip), contests: async ids => ids.every(id => id === contest),
        write: vi.fn<OnsiteContext['write']>(async (row, account, ids, replacements) => {
            const uid = account?.uid ?? accounts.size + 10;
            accounts.set(onsiteMailKey(row.id), { uid, mail: row.id + '@onsite.local' });
            named.set(row.name, uid);
            for (const ip of replacements ?? (row.ip ? [row.ip] : [])) ips.set(ip, uid);
            if (replacements) for (const [ip, owner] of ips) if (owner === uid && !replacements.includes(ip)) ips.delete(ip);
            ids.forEach(id => registrations.add(id + '/' + uid));
        }),
    };
    return { context, accounts, named, ips, registrations };
}

describe('Onsite 单账号保存', () => {
    it('保留建号、报名、队员资料及历史账号的指定 UID 编辑', async () => {
        const h = host();
        const row = { id: 12, name: ' team12 ', members: ['张三', '李四 ', '张三'], rank: false, ip: '::ffff:192.0.2.12', password: 'abc-123-' };
        const result = await saveOnsiteAccount({ row, contests: [contest, contest.toUpperCase()] }, h.context);
        expect(result).toEqual({ saved: true });
        expect(h.context.write).toHaveBeenCalledWith(expect.objectContaining({
            id: '12', name: 'team12', members: ['张三', '李四'], rank: false, ip: '192.0.2.12', password: 'abc-123-',
        }), undefined, [contest], undefined);
        await expect(saveOnsiteAccount({ row: { id: '12', name: 'team12-new' } }, h.context)).rejects.toMatchObject({ status: 409 });
        await expect(saveOnsiteAccount({ row: { id: '12', name: 'team12-new' }, editUid: 20 }, h.context)).rejects.toThrow('原账号已变更');
        await saveOnsiteAccount({ row: { id: '12', name: 'team12-new', password: '' }, contests: [contest], editUid: 10, ips: ['192.0.2.15', '::ffff:192.0.2.15'] }, h.context);
        expect(h.context.write).toHaveBeenLastCalledWith(expect.not.objectContaining({ password: expect.anything() }), { uid: 10, mail: '12@onsite.local' }, [contest], ['192.0.2.15']);
        expect(h.accounts.size).toBe(1);
        expect(h.registrations.size).toBe(1);
        expect(h.ips).toEqual(new Map([['192.0.2.15', 10]]));
        await saveOnsiteAccount({ row: { id: '12', name: 'team12-new' }, editUid: 10, ips: [] }, h.context);
        expect(h.ips.size).toBe(0);
    });

    it('单账号入口拒绝旧批量请求、跨域比赛和无效的字段', async () => {
        const h = host(), row = { id: '12', name: 'team12' };
        await expect(saveOnsiteAccount({ rows: [row] }, h.context)).rejects.toThrow('单个 Onsite 账号');
        await expect(saveOnsiteAccount({ row: [row] }, h.context)).rejects.toThrow('单个 Onsite 账号');
        await expect(saveOnsiteAccount({ row, ips: [] }, h.context)).rejects.toThrow('IP 列表');
        await expect(saveOnsiteAccount({ row, contests: ['111111111111111111111111'] }, h.context)).rejects.toThrow('当前域');
        await expect(saveOnsiteAccount({ row: { ...row, rank: 'false' } }, h.context)).rejects.toThrow('rank');
        expect(h.context.write).not.toHaveBeenCalled();
    });

    it('继续检查受保护账号、邮箱别名、登录名及 IP 冲突', async () => {
        const h = host();
        h.accounts.set(onsiteMailKey('root'), { uid: 2, mail: 'root@onsite.local', locked: true });
        h.accounts.set(onsiteMailKey('ab'), { uid: 15, mail: 'ab@onsite.local' });
        h.named.set('ordinary', 90);
        h.ips.set('192.0.2.1', 90);
        await expect(saveOnsiteAccount({ row: { id: 'root', name: 'edit' }, editUid: 2 }, h.context)).rejects.toThrow('受保护');
        await expect(saveOnsiteAccount({ row: { id: 'a.b', name: 'edit' }, editUid: 15 }, h.context)).rejects.toThrow('邮箱冲突');
        await expect(saveOnsiteAccount({ row: { id: '3', name: 'ordinary' } }, h.context)).rejects.toThrow('登录名');
        await expect(saveOnsiteAccount({ row: { id: '4', name: 'delta', ip: '192.0.2.1' } }, h.context)).rejects.toThrow('IP 已绑定');
        expect(h.context.write).not.toHaveBeenCalled();
    });

    it('保存前重查账号和 IP，内部写入错误提示刷新核对', async () => {
        const h = host(), row = { id: '12', name: 'team12', ip: '192.0.2.12' };
        h.context.contests = async () => { h.ips.set(row.ip, 80); return true; };
        await expect(saveOnsiteAccount({ row, contests: [contest] }, h.context)).rejects.toThrow('IP 已绑定');
        expect(h.context.write).not.toHaveBeenCalled();
        h.ips.clear();
        vi.mocked(h.context.write).mockRejectedValueOnce(Error('内部错误'));
        await expect(saveOnsiteAccount({ row }, h.context)).rejects.toMatchObject({ message: '保存失败，请刷新后核对账号资料', status: 500 });
    });

    it('预览站拒绝已退役操作，仍可保存并列出账号', async () => {
        const app = createManagePreview({} as Parameters<typeof createManagePreview>[0], '0.0.0');
        async function request(path: string, operation?: string, payload?: unknown) {
            const stream = Readable.from(operation ? [JSON.stringify({ operation, payload: JSON.stringify(payload) })] : []);
            const incoming = Object.assign(stream, { method: operation ? 'POST' : 'GET' }) as unknown as IncomingMessage;
            let status = 0, body: any;
            const response = {
                writeHead(code: number) { status = code; return this; },
                end(value: string) { body = JSON.parse(value); },
            };
            expect(await app(incoming, response as unknown as ServerResponse, new URL(path, 'https://preview.invalid'))).toBe(true);
            return { status, body };
        }
        const path = '/manage/xcpcio-onsite', row = { id: '001', name: 'team001' };
        for (const operation of ['preview_onsite', 'import_onsite']) expect((await request(path, operation, { rows: [row] })).status).toBe(405);
        expect((await request(path + '/data')).body.rows).toEqual([]);
        expect(await request(path, 'save_onsite', { row })).toEqual({ status: 200, body: { saved: true } });
        expect((await request(path + '/data')).body.rows).toMatchObject([{ id: '001', name: 'team001' }]);
    });
});
