import type { Context, Tdoc } from 'hydrooj';
import { describe, expect, it, vi } from 'vitest';
import { ContestLinks } from '../lib/links';
import { previewDatabase } from '../preview/resolver-memory-db';

const { get, status, sessions } = vi.hoisted(() => ({ get: vi.fn(), status: vi.fn(), sessions: vi.fn() }));
vi.mock('hydrooj', () => ({
    ContestModel: { get, getMultiStatus: status }, UserModel: {}, TokenModel: { TYPE_SESSION: 0, coll: { deleteMany: sessions } }, Handler: class {}, NotFoundError: Error,
    ObjectId: class {}, param: () => () => {}, Types: { ObjectId: true, String: true }, PERM: { PERM_EDIT_CONTEST: 1n }, PRIV: { PRIV_USER_PROFILE: 1, PRIV_EDIT_SYSTEM: 2, PRIV_JUDGE: 4 },
}));
import { applyIpCollection } from '../lib/ip-collect-routes';

describe('public IP collection handler', () => {
    it('scopes permitted accounts, applies per-IP rate limits before lookup, and revokes the public link', async () => {
        let H: any;
        const db = previewDatabase().db;
        const links = new ContestLinks<Tdoc>();
        const { save } = applyIpCollection({ db, on: vi.fn(), Route: (_name: string, _path: string, handler: unknown) => { H = handler; } } as unknown as Context, links, '/code');
        const tdoc = { domainId: 'system', docId: 'c', rule: 'acm', beginAt: new Date(Date.now() + 3600_000), title: '校赛' } as unknown as Tdoc;
        get.mockResolvedValue(tdoc);
        const ip = '192.0.2.10', nonce = 'b'.repeat(48);
        await save(tdoc, true, '192.0.2.0/24');
        const h = Object.assign(new H(), { args: {}, user: { _id: 0 }, session: {}, url: () => '/login', request: { ip, path: '/contest/c/ip-collect' }, response: { addHeader: vi.fn() }, limitRate: vi.fn(),
            context: { cookies: { get: () => nonce, set: vi.fn() } } });
        await h.prepare('system', 'c');
        await h.get();
        expect(h.noCheckPermView).toBe(true);
        expect(h.response.body.loginUrl).toBe('/login');
        await expect(h.post('system', nonce)).rejects.toThrow('先使用本人');
        await expect(h.post('system', 'wrong')).rejects.toThrow('重新打开');
        h.limitRate.mockRejectedValueOnce(new Error('限流'));
        await expect(h.post('system', nonce)).rejects.toThrow('限流');
        expect(h.limitRate).toHaveBeenCalledWith('xcpcio_ip_collect', 60, 8, ip);
        const player = { _id: 70, uname: 'team', displayName: '星火', hasPriv: (flag: number) => flag === 1, hasPerm: () => false, own: () => false };
        h.user = player;
        h.session = { ipLoggedIn: ip };
        await expect(h.post('system', nonce)).rejects.toThrow('先使用本人');
        h.session = {};
        await h.get();
        expect(h.response.body.account).toBe('team');
        expect(h.context.cookies.set).toHaveBeenCalledWith('xcpcio_collect', expect.stringMatching(/^[a-f0-9]{48}$/), expect.objectContaining({ httpOnly: true, sameSite: 'strict' }));
        h.args.account = 'other';
        await expect(h.post('system', nonce)).rejects.toThrow('只能登记当前');
        delete h.args.account;
        expect(status).not.toHaveBeenCalled();
        const next = vi.fn().mockResolvedValue(null);
        status.mockReturnValue({ next });
        await expect(h.post('system', nonce)).rejects.toThrow('参赛账号');
        expect(status).toHaveBeenCalledWith('system', { docId: 'c', attend: { $gte: 1 }, $or: [{ uid: 70 }, { members: 70 }] });
        next.mockResolvedValue({ uid: 70 });
        await h.post('system', nonce);
        expect(h.response.body).toEqual({ name: '星火', account: 'team', ip });
        const bindings = db.collection('iplogin' as never) as any;
        expect(await bindings.findOne({ _id: ip })).toMatchObject({ uid: 70, xcpcioCollect: { verified: true } });
        next.mockResolvedValue({ uid: -7, displayName: '队伍' });
        await h.post('system', nonce);
        expect(h.response.body).toEqual({ name: '队伍', account: 'team', ip });
        expect(await links.status(tdoc)).toMatchObject([{ id: 'ip-collect', count: 1 }]);
        await links.revoke(tdoc);
        await expect(h.prepare('system', 'c')).rejects.toThrow('关闭');
    });
    it('retires only old self-registration bindings and sessions issued for those accounts at those IPs', async () => {
        const db = previewDatabase().db;
        const bindings = db.collection('iplogin' as never) as any;
        const hooks = new Map<string, () => Promise<void>>();
        applyIpCollection({ db, on: (event: string, run: () => Promise<void>) => hooks.set(event, run), Route: vi.fn() } as unknown as Context,
            new ContestLinks<Tdoc>(), '/code');
        const old = { contest: 'd/c', uid: 70 };
        await bindings.insertMany([
            { _id: '192.0.2.10', uid: 70, xcpcioCollect: old }, { _id: '192.0.2.11', uid: 70 },
            { _id: '192.0.2.12', uid: 70, xcpcioCollect: { ...old, verified: true } }, { _id: '192.0.2.13', uid: 71, xcpcioCollect: old },
        ]);
        await hooks.get('app/started')!();
        await hooks.get('app/started')!();
        expect(await bindings.countDocuments({})).toBe(3);
        expect(await bindings.findOne({ _id: '192.0.2.10' })).toBeNull();
        expect(sessions).toHaveBeenCalledTimes(1);
        expect(sessions).toHaveBeenCalledWith({ tokenType: 0, uid: 70, ipLoggedIn: { $in: ['192.0.2.10', '::ffff:192.0.2.10'] },
            xcpcioCollectLoginUid: { $ne: 70 } });
    });
});
