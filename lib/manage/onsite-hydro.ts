import { randomBytes } from 'node:crypto';
import { ContestModel, type Context, DomainModel, type Handler, ObjectId, Types, UserModel } from 'hydrooj';
import { IP_LOGIN } from '../onsite';
import { managedProfiles } from '../registration-service';
import { type OnsiteContext } from './onsite-account';
import { onsiteProfilePatch, saveProfileEdit } from './registration';
import { ManageError, PRIV_EDIT_SYSTEM, PRIV_JUDGE, searchPattern } from './users';

export function onsiteHydro(ctx: Context, domainId: string, handler: Handler) {
    const raw = (name: string): any => ctx.db.collection(name as never);
    const accounts = raw('user'), addresses = raw(IP_LOGIN), memberships = raw('domain.user');
    const locked = (doc: { _id: number; priv: number; xcpcioRetiring?: boolean }) => !!doc.xcpcioRetiring || doc._id < 2 || doc.priv === -1 || !!(doc.priv & (PRIV_EDIT_SYSTEM | PRIV_JUDGE));
    const adapter: OnsiteContext = {
        username(value) {
            if (!Types.Username[1](value)) throw new ManageError('登录名不符合 Hydro 的用户名规则');
            return Types.Username[0](value);
        },
        async account(mail) {
            const doc = await accounts.findOne({ mailLower: UserModel._handleMailLower(mail) }, { projection: { priv: 1, mail: 1, xcpcioRetiring: 1 } });
            return doc ? { uid: doc._id, mail: doc.mail, locked: locked(doc) } : undefined;
        },
        async named(name) {
            const selector = { unameLower: name.toLowerCase() }, options = { projection: { _id: 1 } };
            return (await accounts.findOne(selector, options) || await raw('vuser').findOne(selector, options))?._id;
        },
        async owner(ip) { return (await addresses.findOne({ _id: ip }, { projection: { uid: 1 } }))?.uid; },
        async contests(ids) { return (await Promise.all(ids.map(id => ContestModel.get(domainId, new ObjectId(id))))).every(Boolean); },
        async write(row, account, contests, ips) {
            const create = () => UserModel.create(row.id + '@onsite.local', row.name, row.password || randomBytes(24).toString('base64url'));
            const profiles = managedProfiles(ctx);
            let uid: number;
            if (profiles && (row.school !== undefined || row.displayName !== undefined)) {
                const { normalizeFields, RegistrationProfileError } = require('../registration/profile');
                const { studentKey } = require('../registration/profile-store');
                const before = account && (await profiles.load(domainId, [account.uid])).get(account.uid);
                if (account && !before) throw new ManageError('原账号已变更，请刷新', 409);
                let validated = false;
                try {
                    const patch = onsiteProfilePatch(row, before, normalizeFields);
                    validated = true;
                    uid = account?.uid ?? await create();
                    if (patch) {
                        const snapshot = before ?? (await profiles.load(domainId, [uid])).get(uid);
                        await saveProfileEdit(profiles, handler, uid, snapshot, patch, studentKey);
                    }
                } catch (error) {
                    if (!(error instanceof RegistrationProfileError)) throw error;
                    throw new ManageError(handler.translate((error as { msg(): string }).msg()), validated ? 409 : 400);
                }
            } else uid = account?.uid ?? await create();
            if (domainId !== 'system') await DomainModel.setJoin(domainId, uid, true);
            if (account) {
                await UserModel.setUname(uid, row.name);
                if (row.password) await UserModel.setPassword(uid, row.password);
            }
            const fields = profiles ? ['members', 'coach', 'seat'] : ['school', 'members', 'coach', 'seat'];
            const profile = Object.fromEntries(Object.entries(row).filter(([key]) => fields.includes(key)));
            await UserModel.setById(uid, { ...profile, contestMode: domainId } as never);
            if (!profiles && row.displayName !== undefined) await DomainModel.setUserInDomain(domainId, uid, { displayName: row.displayName });
            for (const id of contests) {
                const tid = new ObjectId(id);
                const status = await ContestModel.getStatus(domainId, tid, uid);
                if (!status?.attend) {
                    try { await ContestModel.attend(domainId, tid, uid, { subscribe: 1, ...(row.rank !== undefined ? { unrank: !row.rank } : {}) }); }
                    catch (error) { if (!(await ContestModel.getStatus(domainId, tid, uid))?.attend) throw error; }
                }
                if (row.rank !== undefined) await ContestModel.setStatus(domainId, tid, uid, { unrank: !row.rank });
            }
            for (const ip of ips ?? (row.ip ? [row.ip] : [])) {
                // An intervening owner makes this upsert fail on the IP's unique primary key.
                try { await addresses.updateOne({ _id: ip, uid }, { $setOnInsert: { uid }, $unset: { xcpcioCollect: '' } }, { upsert: true }); }
                catch (error) { if ((error as { code?: number }).code === 11000) throw new ManageError('IP 已绑定其他账号'); throw error; }
            }
            if (ips) await addresses.deleteMany({ uid, _id: { $nin: ips } });
        },
    };
    async function list(q: string, page: number) {
        const pattern = searchPattern(q);
        const filter: Record<string, unknown> = { mailLower: /@onsite\.local$/ };
        if (pattern) {
            const [byName, byIp] = await Promise.all([memberships.find({ domainId, displayName: pattern }).project({ uid: 1 }).limit(1000).toArray(),
                addresses.find({ _id: pattern }).project({ uid: 1 }).limit(1000).toArray()]);
            filter.$or = [...['mail','uname','school','seat','coach','members'].map(k => ({ [k]: pattern })), { _id: { $in: [...byName, ...byIp].map(v => v.uid) } }];
        }
        const total = await accounts.countDocuments(filter), pages = Math.max(1, Math.ceil(total / 50));
        page = Math.max(1, Math.min(pages, page || 1));
        const docs = await accounts.find(filter).sort({ _id: 1 }).skip((page - 1) * 50).limit(50)
            .project({ _id: 1, uname: 1, mail: 1, school: 1, coach: 1, seat: 1, members: 1, priv: 1, xcpcioRetiring: 1 }).toArray();
        const uids = docs.map((d: { _id: number }) => d._id);
        const [display, ipRows, registrations] = await Promise.all([memberships.find({ domainId, uid: { $in: uids } }).project({ uid: 1, displayName: 1 }).toArray(),
            addresses.find({ uid: { $in: uids } }).project({ uid: 1 }).toArray(),
            raw('document.status').find({ domainId, docType: 30, attend: 1, uid: { $in: uids } }).project({ docId: 1, uid: 1, unrank: 1 }).toArray()]);
        const registered = await raw('document').find({ domainId, docType: 30, docId: { $in: registrations.map((r: any) => r.docId) } })
            .project({ docId: 1, title: 1 }).toArray();
        const titles = new Map(registered.map((c: any) => [String(c.docId), c.title]));
        const rows = docs.map((d: any) => ({ uid: d._id, id: d.mail.slice(0, -'@onsite.local'.length), name: d.uname, locked: locked(d),
            displayName: display.find((m: any) => m.uid === d._id)?.displayName || '', school: d.school || '', seat: String(d.seat ?? ''),
            registrations: registrations.filter((r: any) => r.uid === d._id && titles.has(String(r.docId)))
                .map((r: any) => ({ id: String(r.docId), title: titles.get(String(r.docId)), rank: !r.unrank })),
            coach: d.coach || '', members: Array.isArray(d.members) ? d.members : [], ips: ipRows.filter((v: any) => v.uid === d._id).map((v: any) => v._id) }));
        const choices = await ContestModel.getMulti(domainId, {}).sort({ beginAt: -1 }).limit(200).project({ docId: 1, title: 1 }).toArray();
        return { total, page, pages, rows, contests: choices.map(c => ({ id: String(c.docId), title: c.title })) };
    }
    return { adapter, list };
}
