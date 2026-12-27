import type { Context, Tdoc } from 'hydrooj';
import { describe, expect, it, vi } from 'vitest';
import { createLabRoster } from '../lib/lab-roster';
import { checkRosterSeats } from '../lib/lab-roster-merge';

type Row = Record<string, unknown>;
type Filter = Record<string, unknown>;

function match(row: Row, condition: Filter): boolean {
    const equals = (value: unknown, wanted: unknown) => Array.isArray(value) ? value.includes(wanted) : value === wanted;
    return Object.entries(condition).every(([field, wanted]) => {
        if (field === '$or') return (wanted as Filter[]).some(part => match(row, part));
        if (field === '$and') return (wanted as Filter[]).every(part => match(row, part));
        const value = row[field];
        if (wanted !== null && typeof wanted === 'object') {
            const op = wanted as Filter;
            if (Array.isArray(op.$in)) return op.$in.some(candidate => equals(value, candidate));
            if (typeof op.$gt === 'number') return typeof value === 'number' && value > op.$gt;
            if (typeof op.$exists === 'boolean') return Object.hasOwn(row, field) === op.$exists;
            if (Object.hasOwn(op, '$ne')) return !equals(value, op.$ne);
        }
        return equals(value, wanted);
    });
}

function cursor(rows: Row[], filter: Filter) {
    const found = rows.filter(row => match(row, filter));
    return { project: () => cursor(found, {}), toArray: async () => found.map(row => ({ ...row })) };
}

function fixture() {
    const permissions = {
        PERM_VIEW: 1n,
        PERM_VIEW_CONTEST: 2n,
        PERM_ATTEND_CONTEST: 4n,
        PERM_EDIT_DOMAIN: 8n,
        PERM_EDIT_CONTEST: 16n,
        PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD: 32n,
        PERM_REJUDGE_PROBLEM: 64n,
        PERM_REJUDGE: 128n,
        PERM_EDIT_PROBLEM: 256n,
        PERM_READ_PROBLEM_DATA: 512n,
        PERM_READ_RECORD_CODE: 1024n,
        PERM_VIEW_PROBLEM_HIDDEN: 2048n,
        PERM_VIEW_HIDDEN_CONTEST: 4096n,
        PERM_DEFAULT: 7n,
        PERM_BASIC: 3n,
    };
    const privileges = {
        PRIV_USER_PROFILE: 1,
        PRIV_DEFAULT: 1,
        PRIV_EDIT_SYSTEM: 2,
        PRIV_SET_PERM: 4,
        PRIV_MANAGE_ALL_DOMAIN: 8,
        PRIV_VIEW_ALL_DOMAIN: 16,
        PRIV_VIEW_USER_SECRET: 32,
        PRIV_JUDGE: 64,
        PRIV_REJUDGE: 128,
        PRIV_READ_PROBLEM_DATA: 256,
        PRIV_READ_RECORD_CODE: 512,
        PRIV_VIEW_HIDDEN_RECORD: 1024,
    };
    const t = { domainId: 'lab', docId: 'contest-1', docType: 30, owner: 50, allowTeam: true, maintainer: [51], endAt: new Date('2099-01-01') } as unknown as Tdoc;
    const domain = { _id: 'lab', owner: 52, roles: { helper: '39' } as Record<string, string> };
    const users: Row[] = [], memberships: Row[] = [], virtual: Row[] = [], registrations: Row[] = [], groups: Row[] = [], claims: Row[] = [];
    const venues: Row[] = [{ _id: 'lab/contest-1', staff: [{ uid: 34 }] }];
    const addAccount = (uid: number, uname: string, priv = 1, role = 'default', domainId = 'lab') => {
        users.push({ _id: uid, uname, unameLower: uname.toLowerCase(), school: 'Example U', priv, regat: new Date('2026-01-01') });
        memberships.push({ domainId, uid, join: true, role, displayName: `姓名 ${uid}` });
    };
    const addRegistration = (uid: number, patch: Row = {}) => registrations.push({ domainId: 'lab', docId: 'contest-1', uid, attend: 1, ...patch });
    class AlreadyAttended extends Error {}
    const create = vi.fn(async (mail: string, uname: string, _pw: string, _uid: undefined, _ip: undefined, priv: number) => {
        if (users.some(row => row.unameLower === uname.toLowerCase())) throw new Error('taken');
        const uid = 100 + users.length;
        users.push({ _id: uid, uname, unameLower: uname.toLowerCase(), mailLower: mail, priv, regat: new Date() });
        return uid;
    });
    const setJoin = vi.fn(async (domainId: string, uid: number, join: boolean) => { memberships.push({ domainId, uid, join }); });
    const attend = vi.fn(async (domainId: string, docId: unknown, uid: number, patch: Row) => {
        if (registrations.some(row => match(row, { domainId, docId, uid, attend: { $gt: 0 } }))) throw new AlreadyAttended();
        registrations.push({ domainId, docId, uid, attend: 1, ...patch });
    });
    const setMultiStatus = vi.fn(async (domainId: string, _docType: number, query: Filter, changes: Row) => {
        const found = registrations.filter(row => match(row, { domainId, ...query }));
        found.forEach(row => Object.assign(row, changes));
        return { matchedCount: found.length };
    });
    const host = {
        ContestModel: {
            isDone: (doc: Tdoc) => doc.endAt < new Date(),
            get: async () => t,
            getMultiStatus: (domainId: string, query: Filter) => cursor(registrations, { domainId, ...query }),
            attend,
        },
        ContestAlreadyAttendedError: AlreadyAttended,
        DomainModel: {
            get: async () => domain,
            getDomainUserMulti: (domainId: string, uids: number[]) => cursor(memberships, { domainId, uid: { $in: uids } }),
            setJoin,
        },
        DocumentModel: { setMultiStatus },
        UserModel: { create, _handleMailLower: (mail: string) => mail.toLowerCase() },
        Types: { Username: [(value: string) => value.trim(), (value: string) => /^[a-z\d_-]{3,31}$/i.test(value)] },
        PRIV: privileges,
        PERM: permissions,
    } as unknown as typeof import('hydrooj');
    const collections = new Map([['user', users], ['vuser', virtual], ['user.group', groups], ['hcb.lab.account-claims', claims], ['hcb.venues', venues]]);
    const ctx = { db: { collection: (name: string) => {
        const table = collections.get(name);
        if (!table) throw new Error(`Unexpected test collection ${name}`);
        return {
            find: (filter: Filter) => cursor(table, filter),
            findOne: async (filter: Filter) => table.find(row => match(row, filter)),
            findOneAndUpdate: async ({ _id }: Filter, { $setOnInsert }: { $setOnInsert: Row }) => {
                let row = table.find(item => match(item, { _id }));
                if (!row) {
                    row = { _id, ...$setOnInsert };
                    table.push(row);
                }
                return { ...row };
            },
            updateOne: async (filter: Filter, { $set }: { $set: Row }) => {
                const row = table.find(item => match(item, filter));
                if (row) Object.assign(row, $set);
                return { matchedCount: row ? 1 : 0 };
            },
        };
    } } } as unknown as Context;
    const roster = createLabRoster(host, ctx);
    const confirm = async (input: unknown, options: Omit<Parameters<typeof roster.apply>[2], 'revision'> = {}) => {
        const { revision } = await roster.preview(t, input, options);
        return roster.apply(t, input, { ...options, revision });
    };
    return { t, domain, users, memberships, virtual, registrations, groups, claims, roster, addAccount, addRegistration, create, setJoin, attend, setMultiStatus, confirm };
}

describe('contest lab roster', () => {
    it('validates any selected eligible team member and a solo participant in the current contest', async () => {
        const f = fixture();
        f.addAccount(30, 'first');
        f.addAccount(31, 'second');
        f.addAccount(32, 'solo');
        f.addAccount(33, 'other');
        f.addRegistration(-1001, { members: [30, 31] });
        f.addRegistration(32);
        f.addRegistration(33, { docId: 'contest-2' });
        f.addRegistration(33, { domainId: 'other' });
        await expect(f.roster.validateParticipants(f.t, [])).resolves.toBeUndefined();
        await expect(f.roster.validateParticipants(f.t, [{ uid: 31, team: -1001 }, { uid: 32, team: 32 }])).resolves.toBeUndefined();
        await expect(f.roster.validateParticipants(f.t, [{ uid: 33, team: 33 }])).rejects.toMatchObject({ status: 409 });
        await expect(f.roster.validateParticipants(f.t, [{ uid: 31, team: -1002 }])).rejects.toThrow(/本场报名/);
        f.t.allowTeam = false;
        await expect(f.roster.validateParticipants(f.t, [{ uid: 31, team: -1001 }])).rejects.toThrow(/本场报名/);
    });

    it('rejects duplicates and ambiguous competition enrollment for the same login UID', async () => {
        const f = fixture();
        f.addAccount(30, 'first');
        f.addAccount(31, 'second');
        f.addRegistration(-1001, { members: [30, 31] });
        await expect(f.roster.validateParticipants(f.t, [{ uid: 30, team: -1001 }, { uid: 31, team: -1001 }])).rejects.toThrow(/重复/);
        await expect(f.roster.validateParticipants(f.t, [{ uid: 30, team: -1001 }, { uid: 30, team: -1002 }])).rejects.toThrow(/重复/);
        await expect(f.roster.validateParticipants(f.t, [{ uid: 0, team: -1001 }])).rejects.toThrow(/有效的参赛身份/);
        f.addRegistration(-1002, { attend: 0, members: [31] });
        await expect(f.roster.validateParticipants(f.t, [{ uid: 31, team: -1001 }])).rejects.toThrow(/唯一且有效/);
        f.registrations[0].attend = 0;
        await expect(f.roster.validateParticipants(f.t, [{ uid: 30, team: -1001 }])).rejects.toThrow(/唯一且有效/);
    });

    it('rechecks domain membership, groups, and privileged or disabled accounts on each call', async () => {
        const f = fixture();
        f.addAccount(30, 'participant');
        f.addAccount(31, 'site-secret', 257);
        f.addAccount(32, 'domain-secret', 1, 'staff');
        f.addAccount(34, 'contest-staff');
        f.domain.roles.staff = '519';
        for (const uid of [30, 31, 32, 34]) f.addRegistration(uid);
        for (const uid of [31, 32, 34]) {
            await expect(f.roster.validateParticipants(f.t, [{ uid, team: uid }])).rejects.toMatchObject({ status: 409 });
        }
        const identities = [{ uid: 30, team: 30 }];
        f.t.assign = ['ready'];
        await expect(f.roster.validateParticipants(f.t, identities)).rejects.toThrow(/允许的分组/);
        f.groups.push({ domainId: 'lab', name: 'ready', uids: [30] });
        await expect(f.roster.validateParticipants(f.t, identities)).resolves.toBeUndefined();
        f.memberships[0].join = false;
        await expect(f.roster.validateParticipants(f.t, identities)).rejects.toThrow(/未加入当前比赛域/);
        f.memberships[0].join = true;
        f.users[0].priv = 0;
        await expect(f.roster.validateParticipants(f.t, identities)).rejects.toThrow(/已停用/);
    });

    it('synchronizes this contest by enrollment identity and chooses the first eligible physical member', async () => {
        const f = fixture();
        f.addAccount(30, 'judge', 65);
        f.addAccount(31, 'first', 1, 'default', 'other');
        f.addAccount(32, 'second');
        f.addAccount(33, 'third');
        f.addAccount(34, 'operator');
        f.addAccount(35, 'solo');
        f.addRegistration(-1001, { members: [30, 31, 34, 32, 33], displayName: 'Alpha Team' });
        f.addRegistration(35);
        f.addRegistration(32, { docId: 'contest-2' });
        f.addRegistration(31, { domainId: 'other' });
        expect(await f.roster.sync(f.t)).toMatchObject([
            { id: '-1001', team: -1001, uid: 32, username: 'second', name: 'Alpha Team' },
            { id: '35', team: 35, uid: 35, name: '姓名 35', school: 'Example U' },
        ]);
        expect(f.create).not.toHaveBeenCalled();
        expect(f.attend).not.toHaveBeenCalled();
    });

    it('classifies explicit accounts, preserves the original lines and catches competing references', async () => {
        const f = fixture();
        f.addAccount(40, 'One');
        f.addAccount(41, 'Two');
        f.addAccount(42, 'Three');
        f.addRegistration(-1001, { members: [40, 41] });
        const input = [{ line: 12, name: 'Alpha', username: 'ONE' }, { line: 13, name: 'Beta', username: 'Two' },
            { line: 21, name: 'Gamma', username: 'Three', area: 'A', seat: 'a-01' },
            { line: 22, name: 'New', username: 'newone', account: '新建并报名', seat: 'A-01' }, { line: 23, name: 'One' }];
        const { rows } = await f.roster.preview(f.t, input, { allowCreate: true });
        expect(rows.map(row => [row.line, row.action, row.message])).toEqual([
            [12, 'conflict', '本场参赛身份重复，涉及第 12、13 行'], [13, 'conflict', '本场参赛身份重复，涉及第 12、13 行'],
            [21, 'conflict', '指定座位号重复，涉及第 21、22 行'], [22, 'conflict', '指定座位号重复，涉及第 21、22 行'],
            [23, 'conflict', '请填写明确的参赛账号'],
        ]);
        expect(f.claims).toEqual([]);
        expect(f.attend).not.toHaveBeenCalled();
    });

    it('limits association to enabled ordinary accounts in the domain and uses the stronger creation permission', async () => {
        const f = fixture();
        f.addAccount(31, 'member');
        f.addAccount(32, 'disabled', 0);
        f.addAccount(34, 'operator');
        f.addAccount(52, 'domainowner');
        f.addAccount(43, 'director', 1, 'helper');
        f.addAccount(45, 'external', 1, 'default', 'other');
        f.virtual.push({ _id: -1111, unameLower: 'virtual' });
        const rows = ['member', 'disabled', 'operator', 'domainowner', 'director', 'external', 'virtual'].map(username => ({ username }));
        const result = await f.confirm([...rows, { username: 'newone', account: '新建并报名' }]);
        expect(result.rows.map(row => row.status)).toEqual(['applied', 'conflict', 'conflict', 'conflict', 'conflict', 'conflict', 'conflict', 'conflict']);
        expect(f.create).not.toHaveBeenCalled();
        expect(f.attend).toHaveBeenCalledExactlyOnceWith('lab', 'contest-1', 31, { subscribe: 1 });
        f.t.assign = ['verified'];
        const groupInput = [{ username: 'member' }, { username: 'newone', account: 'create' }];
        expect((await f.roster.preview(f.t, groupInput, { allowCreate: true })).rows.map(row => row.action)).toEqual(['conflict', 'conflict']);
        f.groups.push({ domainId: 'lab', name: 'verified', uids: [31] });
        expect((await f.roster.preview(f.t, groupInput, { allowCreate: true })).rows.map(row => row.action)).toEqual(['associate', 'conflict']);
    });

    it('requires the confirmed preview to match the current account, rank and request', async () => {
        const f = fixture();
        f.addAccount(40, 'one');
        const input = [{ username: 'one', name: 'Example' }];
        const { revision } = await f.roster.preview(f.t, input);
        await expect(f.roster.apply(f.t, [{ ...input[0], name: 'Changed' }], { revision })).rejects.toMatchObject({ status: 409 });
        f.users[0].regat = new Date('2026-12-25');
        await expect(f.roster.apply(f.t, input, { revision })).rejects.toMatchObject({ status: 409 });
        expect(f.attend).not.toHaveBeenCalled();
        f.addRegistration(40, { unrank: true });
        const before = await f.roster.preview(f.t, input);
        f.registrations[0].unrank = false;
        await expect(f.roster.apply(f.t, input, { revision: before.revision })).rejects.toMatchObject({ status: 409 });
    });

    it('preserves existing rank unless explicitly changed and never duplicates a registration', async () => {
        const f = fixture();
        f.addAccount(40, 'one');
        f.addRegistration(-1002, { members: [40], unrank: true, displayName: 'Original' });
        const base = { username: 'one', english: 'Alpha', school: 'New School', area: 'b', seat: 'b-03', members: ['One'], coach: 'Coach' };
        const first = await f.confirm([base]);
        expect(first).toMatchObject({ rows: [{ status: 'applied', action: 'associate', row: { members: ['One'], coach: 'Coach' } }],
            teams: [{ id: '-1002', uid: 40, team: -1002, name: 'Original', english: 'Alpha', school: 'New School', seat: 'B-03', fixed: true }] });
        expect(f.setMultiStatus).not.toHaveBeenCalled();
        await f.confirm([{ ...base, rank: '正式' }]);
        expect(f.registrations[0].unrank).toBe(false);
        expect(f.setMultiStatus).toHaveBeenCalledTimes(1);
        expect(f.attend).not.toHaveBeenCalled();
        expect(f.users[0].school).toBe('Example U');
    });

    it('recovers partial creation and registration using the original account claim', async () => {
        const f = fixture();
        const input = [{ name: '星河队', username: 'team-new', account: '新建并报名', rank: '打星' }];
        f.setJoin.mockRejectedValueOnce(new Error('join interrupted'));
        f.attend.mockRejectedValueOnce(new Error('register interrupted'));
        expect((await f.confirm(input, { allowCreate: true })).rows[0].status).toBe('failed');
        expect((await f.confirm(input, { allowCreate: true })).rows[0].status).toBe('failed');
        const completed = await f.confirm(input, { allowCreate: true });
        expect(completed).toMatchObject({ rows: [{ status: 'applied', credential: 'reset-required' }], teams: [{ uid: 100, name: '星河队' }] });
        expect(f.create).toHaveBeenCalledTimes(1);
        expect(f.attend).toHaveBeenCalledTimes(2);
        expect(f.registrations).toMatchObject([{ uid: 100, unrank: true, domainId: 'lab', docId: 'contest-1' }]);
        const repeated = await f.confirm(input, { allowCreate: true });
        expect(repeated.rows[0]).toMatchObject({ status: 'applied', action: 'associate' });
        const secret = f.create.mock.calls[0][2];
        expect(JSON.stringify([completed, repeated, f.claims])).not.toContain(secret);
        f.memberships[0].join = false;
        expect((await f.confirm(input, { allowCreate: true })).rows[0]).toMatchObject({ status: 'conflict', message: '账号未加入当前比赛域' });
    });

    it('keeps an existing same-name account out of create or resume and isolates credential delivery', async () => {
        const f = fixture();
        f.addAccount(40, 'oldname');
        const input = [{ username: 'oldname', account: 'create' }, { username: 'newname', account: 'create' }];
        const delivered = vi.fn(async (_credential: { uid: number; username: string; password: string }) => {});
        const result = await f.confirm(input, { allowCreate: true, deliverCredential: delivered });
        expect(result.rows.map(row => row.status)).toEqual(['conflict', 'applied']);
        expect(delivered).toHaveBeenCalledTimes(1);
        const { password } = delivered.mock.calls[0][0];
        expect(JSON.stringify(result)).not.toContain(password);
        expect(JSON.stringify(f.claims)).not.toContain(password);
        expect(result.rows[1].credential).toBe('delivered');
        const account = f.users.find(row => row.uname === 'newname')!;
        delete account.mailLower;
        expect((await f.confirm(input, { allowCreate: true })).rows.map(row => row.status)).toEqual(['conflict', 'conflict']);
        expect(f.create).toHaveBeenCalledTimes(1);
    });

    it('creates at most one matching account and one registration for simultaneous confirms', async () => {
        const f = fixture();
        const input = [{ username: 'newname', account: 'create' }];
        const { revision } = await f.roster.preview(f.t, input, { allowCreate: true });
        const results = await Promise.allSettled([
            f.roster.apply(f.t, input, { revision, allowCreate: true }),
            f.roster.apply(f.t, input, { revision, allowCreate: true }),
        ]);
        expect(f.users).toHaveLength(1);
        expect(f.claims).toHaveLength(1);
        expect(f.registrations).toHaveLength(1);
        expect(results.some(result => result.status === 'fulfilled' && result.value.rows[0].status === 'applied')).toBe(true);
    });

    it('checks draft conflicts before creating accounts, registering, or changing rank', async () => {
        const f = fixture();
        f.addAccount(40, 'joined');
        f.addAccount(41, 'waiting');
        f.addAccount(42, 'valid');
        f.addRegistration(40, { unrank: true });
        const input = [{ line: 2, username: 'newname', account: 'create', seat: 'A-01' },
            { line: 2, username: 'valid' }, { line: 3, username: 'waiting', seat: 'A-02' },
            { line: 4, username: 'joined', rank: 'official', area: 'X' }];
        const result = await f.confirm(input, {
            allowCreate: true,
            validateRows: rows => checkRosterSeats({
                areas: [{ code: 'A', name: 'Room', start: 1, count: 2, reserved: ['A-02'], disabled: [] }], teams: [],
            }, rows, ['A-01']),
        });
        expect(result.rows.map(row => [row.line, row.status])).toEqual([[2, 'conflict'], [2, 'applied'], [3, 'conflict'], [4, 'conflict']]);
        expect(result.rows[0].message).toContain('已配机');
        expect(result.teams.map(team => team.uid)).toEqual([42]);
        expect(f.create).not.toHaveBeenCalled();
        expect(f.claims).toEqual([]);
        expect(f.attend).toHaveBeenCalledExactlyOnceWith('lab', 'contest-1', 42, { subscribe: 1 });
        expect(f.setMultiStatus).not.toHaveBeenCalled();
    });
});
