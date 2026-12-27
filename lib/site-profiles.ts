import { SiteError, type SiteAssignment, type SiteProfile, type SiteScope } from './contest-sites';

interface Snapshot {
    scope: SiteScope;
    assignment?: SiteAssignment;
    registration: { uid: number; attend?: number; members?: number[] } | null;
}

const denied = () => new SiteError('没有查看该报名资料的权限，请刷新名单', 403);

function authorizedMembers(uid: number, { scope, assignment, registration }: Snapshot) {
    if (!registration || registration.uid !== uid || registration.attend !== 1 || assignment?.lease) throw denied();
    // Hydro uses a negative virtual UID for a team. An individual status cannot
    // grant access to additional accounts, even if it contains stray members.
    const members = uid < 0 ? registration.members : [uid];
    if (!Array.isArray(members) || !members.length || members.some(id => !Number.isSafeInteger(id) || id <= 1))
        throw denied();
    const ids = [...new Set(members)];
    if (!scope.contest) {
        if (!assignment || assignment.uid !== uid || !scope.siteIds.includes(assignment.siteId)) throw denied();
        const placed = uid < 0 ? assignment.members : [uid];
        if (!Array.isArray(placed) || placed.length !== ids.length || !ids.every(id => placed.includes(id))) throw denied();
    }
    return ids;
}

export async function siteProfiles(raw: unknown, snapshot: (uid: number) => Promise<Snapshot>,
    load: (uids: number[]) => Promise<ReadonlyMap<number, SiteProfile>>) {
    if (typeof raw !== 'string' || !/^-?[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw)))
        throw new SiteError('请选择一支已报名的队伍');
    const uid = Number(raw);
    const members = authorizedMembers(uid, await snapshot(uid));
    const records = await load(members);
    // A transfer, revocation or withdrawal can finish while the profile store reads.
    const current = authorizedMembers(uid, await snapshot(uid));
    if (members.length !== current.length || !members.every(id => current.includes(id))) throw denied();
    return { profiles: current.map(id => {
        const record = records.get(id);
        if (!record || record.uid !== id) throw denied();
        const { uid, uname, displayName, gender, school, major, enrollmentYear, studentId } = record;
        return { uid, uname, displayName, gender, school, major, enrollmentYear, studentId };
    }) };
}
