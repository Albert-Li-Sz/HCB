import { describe, expect, it, vi } from 'vitest';
import { importOnsite, onsiteMailKey, type OnsiteContext } from '../lib/manage/onsite-import';

const contest = '6740a0000000000000000001';
function host() {
    const accounts = new Map<string, { uid: number; mail: string; locked?: boolean }>();
    const named = new Map<string, number>(), ips = new Map<string, number>(), registrations = new Set<string>();
    const context: OnsiteContext = {
        username: s => s.trim(), account: async mail => accounts.get(onsiteMailKey(mail.split('@')[0])),
        named: async name => named.get(name), owner: async ip => ips.get(ip), contests: async ids => ids.every(id => id === contest),
        write: vi.fn(async (row, account, ids) => {
            const uid = account?.uid || accounts.size + 10, mail = row.id + '@onsite.local';
            accounts.set(onsiteMailKey(row.id), { uid, mail }); named.set(row.name, uid);
            if (row.ip) ips.set(row.ip, uid);
            ids.forEach((id: string) => registrations.add(id + '/' + uid));
        }),
    };
    return { context, accounts, named, ips, registrations };
}
describe('Onsite Toolkit 名单', () => {
    it('预览不写入、不返回密码，按官方字段合并成员，重试时按邮箱定位账号', async () => {
        const h = host(), row = { id: 12, name: ' team12 ', members: ['张三'], member1: '李四', member4: '张三', rank: false, ip: '::ffff:192.0.2.12', password: 'abc-123-' };
        const input = { rows: [row], contests: [contest] };
        expect(JSON.stringify(await importOnsite(input, h.context, false))).not.toContain(row.password);
        expect(h.context.write).not.toHaveBeenCalled();
        expect((await importOnsite(input, h.context, true)).written).toBe(1);
        expect(h.context.write).toHaveBeenCalledWith(expect.objectContaining({ id: '12', name: 'team12', members: ['张三','李四'], rank: false, ip: '192.0.2.12', password: 'abc-123-' }), undefined, [contest], undefined);
        const repeated = await importOnsite({ rows: [{ id: '12', name: 'team12' }], contests: [contest] }, h.context, true);
        expect(repeated.rows[0].action).toBe('更新');
        expect(h.registrations.size).toBe(1);
        expect(vi.mocked(h.context.write).mock.lastCall![0]).not.toHaveProperty('password');
    });
    it('任何一行无效先整批拦截，检查现有账号、映射、别名、管理员及跨域比赛', async () => {
        const h = host(); h.named.set('ordinary', 90); h.ips.set('192.0.2.1', 90);
        h.accounts.set(onsiteMailKey('root'), { uid: 2, mail: 'root@onsite.local', locked: true });
        const rows = [{ id: 'a.b', name: 'alpha' }, { id: 'ab', name: 'beta' }, { id: '3', name: 'ordinary' },
            { id: '4', name: 'delta', ip: '192.0.2.1' }, { id: 'root', name: 'protected' }, { id: '6', name: 'test', rank: 'false' }];
        const data = await importOnsite({ rows }, h.context, true);
        expect(data.rows.filter(r => r.error).map(r => r.line)).toEqual([2,3,4,5,6]);
        expect(h.context.write).not.toHaveBeenCalled();
        await expect(importOnsite({ rows, contests: ['111111111111111111111111'] }, h.context, true)).rejects.toThrow('当前域');
        h.accounts.set(onsiteMailKey('a.b'), { uid: 15, mail: 'ab@onsite.local' });
        expect((await importOnsite({ rows: rows.slice(0,1) }, h.context, true)).valid).toBe(false);
    });
    it('只有同一账号能提交 IP 替换，报告中途失败位置与已写入数', async () => {
        const h = host();
        const rows = [{ id: '1', name: 'alpha' }, { id: '2', name: 'beta' }];
        const original = h.context.write;
        h.context.write = async (...args) => { if (args[0].id === '2') throw Error('internal'); await original(...args); };
        const result = await importOnsite({ rows }, h.context, true);
        expect(result.written).toBe(1); expect(result.rows[1].error).toBeTruthy();
        expect((await importOnsite({ rows: [rows[0]], editUid: 20, ips: [] }, h.context, true)).valid).toBe(false);
        expect((await importOnsite({ rows: [rows[0]], editUid: 10, ips: [] }, h.context, true)).written).toBe(1);
    });
});
