import type { Context, Tdoc } from 'hydrooj';
import { registrationFor } from './registration-service';

export const incompleteAccount = '参赛账号资料不完整，请先在当前域补齐个人资料再报名';
const incompleteSelf = '请先在当前域补齐真实姓名、性别、学校、专业、年级和学号，再报名';
const incompleteTeam = '有队员尚未补齐个人资料，请所有队员在当前域补齐后再报名';

export function attendanceMessage(missing: Set<number>, uid: number, members?: number[]) {
    if (missing.has(uid)) return incompleteSelf;
    if (members?.some(member => missing.has(member))) return incompleteTeam;
    return '';
}

export const claimKey = (t: Tdoc, username: string) => `${t.domainId}/${t.docId}/${username.trim().toLowerCase()}`;

/** Return only the IDs requiring completion to the caller. Profile fields
 * and missing-field lists never become part of team or roster responses. */
export async function incompleteParticipants(ctx: Context, t: Tdoc, participants: number[]) {
    const profiles = registrationFor(ctx);
    const missing = new Set<number>();
    if (!profiles || !participants.length) return missing;
    const ids = [...new Set(participants)];
    const records = await profiles.load(t.domainId, ids);
    for (const id of ids) if (records.get(id)?.missing.length !== 0) missing.add(id);
    if (!missing.size) return missing;

    // Onsite's administrator-set marker is domain-specific. Lab creation
    // claims belong to one contest. Check the account as well as its UID
    // because Hydro may allocate an old UID again after account deletion.
    const users = await ctx.db.collection('user').find({ _id: { $in: [...missing] } })
        .project<{ _id: number; unameLower: string; mail: string; contestMode?: string }>(
            { unameLower: 1, mail: 1, contestMode: 1 }).toArray();
    const lab = new Map<string, typeof users[number]>();
    for (const user of users) {
        if (user.contestMode === t.domainId) missing.delete(user._id);
        else if (user.unameLower && user.mail) lab.set(claimKey(t, user.unameLower), user);
    }
    if (lab.size) {
        const claims = await ctx.db.collection('hcb.lab.account-claims').find({
            _id: { $in: [...lab.keys()] }, domain: t.domainId, tid: String(t.docId), joined: true,
        }).toArray();
        for (const claim of claims) {
            const user = lab.get(claim._id);
            if (user && claim.uid === user._id && claim.mail === user.mail) missing.delete(user._id);
        }
    }
    return missing;
}
