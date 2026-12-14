import { normalizeIp, validIp } from '../onsite';
import { checkPassword, ManageError, MAX_BATCH } from './users';

export interface OnsiteRow {
    id: string; name: string; displayName?: string; password?: string; school?: string; members?: string[];
    coach?: string; seat?: string; rank?: boolean; ip?: string;
}
export interface OnsiteAccount { uid: number; mail: string; locked?: boolean }
export interface OnsiteContext {
    username(value: string): string;
    account(mail: string): Promise<OnsiteAccount | undefined>;
    named(name: string): Promise<number | undefined>;
    owner(ip: string): Promise<number | undefined>;
    contests(ids: string[]): Promise<boolean>;
    write(row: OnsiteRow, account: OnsiteAccount | undefined, contests: string[], ips?: string[]): Promise<void>;
}
interface ImportArgs { rows?: unknown; contests?: unknown; editUid?: unknown; ips?: unknown }
const fields = { displayName: 64, school: 128, coach: 128, seat: 96 } as const;
const message = (err: unknown) => err instanceof ManageError ? err.message : '写入失败，请重新预览后重试';
const address = (value: unknown) => {
    if (typeof value !== 'string' || !validIp(normalizeIp(value))) throw new ManageError('IP 地址无效');
    return normalizeIp(value);
};
/** Hydro removes dots and plus suffixes when comparing email addresses. */
export const onsiteMailKey = (id: string) => id.toLowerCase().split('+')[0].replace(/\./g, '') + '@onsite.local';

function readRow(value: unknown, normalizeName: OnsiteContext['username']): OnsiteRow {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ManageError('每一项应为队伍对象');
    const raw = value as Record<string, unknown>;
    const id = typeof raw.id === 'number' && Number.isSafeInteger(raw.id) ? String(raw.id) : typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!/^[\w.+-]{1,128}$/.test(id) || onsiteMailKey(id).startsWith('@')) throw new ManageError('名单编号 id 无效');
    if (typeof raw.name !== 'string' || !raw.name.trim()) throw new ManageError('缺少登录名 name');
    const row: OnsiteRow = { id, name: normalizeName(raw.name) };
    if (raw.password !== undefined && raw.password !== '') row.password = checkPassword(raw.password);
    for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
        if (raw[key] === undefined) continue;
        if (typeof raw[key] !== 'string' || raw[key].length > fields[key]) throw new ManageError(key + ' 的格式或长度无效');
        row[key] = raw[key].trim();
    }
    if (raw.members !== undefined && (!Array.isArray(raw.members) || raw.members.length > 50)) throw new ManageError('members 应为最多 50 人的数组');
    const members = [...(raw.members as unknown[] || []), ...['member1','member2','member3','member4'].filter(k => raw[k] !== undefined).map(k => raw[k])];
    if (members.some(v => typeof v !== 'string' || v.length > 100)) throw new ManageError('队员姓名无效');
    if (members.length || raw.members !== undefined) row.members = [...new Set((members as string[]).map(v => v.trim()).filter(Boolean))];
    if (raw.ip !== undefined && raw.ip !== '') row.ip = address(raw.ip);
    if (raw.rank !== undefined) {
        if (typeof raw.rank !== 'boolean') throw new ManageError('rank 应为 true 或 false');
        row.rank = raw.rank;
    }
    return row;
}

export async function importOnsite(input: ImportArgs, ctx: OnsiteContext, apply: boolean) {
    if (!input || typeof input !== 'object' || !Array.isArray(input.rows) || input.rows.length < 1 || input.rows.length > MAX_BATCH) throw new ManageError('请导入 1 至 ' + MAX_BATCH + ' 条 JSON 名单');
    const ids = input.contests ?? [];
    if (!Array.isArray(ids) || ids.length > 50 || ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id))) throw new ManageError('比赛编号无效');
    const contests = [...new Set<string>(ids)];
    if (contests.length && !await ctx.contests(contests)) throw new ManageError('所选比赛不存在于当前域');
    const edit = input.editUid === undefined ? undefined : Number(input.editUid);
    if (edit !== undefined && (!Number.isSafeInteger(edit) || edit < 2 || input.rows.length !== 1)) throw new ManageError('待修改的账号无效');
    if (input.ips !== undefined && (edit === undefined || !Array.isArray(input.ips) || input.ips.length > 64)) throw new ManageError('账号 IP 列表无效');
    const ips = Array.isArray(input.ips) ? [...new Set(input.ips.map(address))] : undefined;
    const seenIds = new Set<string>(), seenNames = new Set<string>(), seenIps = new Set<string>();
    const plan: { row: OnsiteRow; account?: OnsiteAccount; line: number }[] = [];
    const rows: { line: number; id?: string; name?: string; action?: string; error?: string }[] = [];
    async function check(row: OnsiteRow) {
        const mail = row.id + '@onsite.local';
        const [account, named, owners] = await Promise.all([ctx.account(mail), ctx.named(row.name),
            Promise.all((ips ?? (row.ip ? [row.ip] : [])).map(ip => ctx.owner(ip)))]);
        if (account && (account.locked || account.mail.toLowerCase() !== mail.toLowerCase())) throw new ManageError('名单编号与受保护账号或其他邮箱冲突');
        if (edit !== undefined && account?.uid !== edit) throw new ManageError('原账号已变更，请刷新');
        if (named !== undefined && named !== account?.uid) throw new ManageError('登录名已被其他账号使用');
        if (owners.some(uid => uid !== undefined && uid !== account?.uid)) throw new ManageError('IP 已绑定其他账号');
        return account;
    }
    for (const [index, value] of input.rows.entries()) {
        const line = index + 1;
        try {
            const row = readRow(value, ctx.username);
            const mailKey = onsiteMailKey(row.id), name = row.name.toLowerCase();
            if (seenIds.has(mailKey) || seenNames.has(name) || (row.ip && seenIps.has(row.ip))) throw new ManageError('名单内的编号、登录名或 IP 重复');
            seenIds.add(mailKey); seenNames.add(name); if (row.ip) seenIps.add(row.ip);
            const account = await check(row);
            plan.push({ row, account, line });
            rows.push({ line, id: row.id, name: row.name, action: account ? '更新' : '新建' });
        } catch (error) { rows.push({ line, error: message(error) }); }
    }
    let written = 0;
    if (apply && !rows.some(row => row.error)) {
        for (const item of plan) {
            try {
                const current = await check(item.row);
                if (current?.uid !== item.account?.uid) throw new ManageError('账号在导入期间已变更，请重新预览');
                await ctx.write(item.row, current, contests, ips);
                written++;
            } catch (error) { rows[item.line - 1].error = message(error); break; }
        }
    }
    return { rows, written, valid: !rows.some(row => row.error) };
}
