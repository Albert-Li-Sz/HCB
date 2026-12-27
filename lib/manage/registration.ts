import type { Handler } from 'hydrooj';
import type { Profile, RegistrationService } from '../registration-service';
import { ManageError, normalizeUserEdit, profileFields, type RegistrationEdit } from './users';

type Store = Pick<RegistrationService, 'exclusive' | 'load' | 'mode' | 'withNumbers' | 'writeChanges'>;

/** The Onsite form resubmits every field, including blank or pre-catalogue values. */
export function onsiteProfilePatch(row: Pick<RegistrationEdit, 'school' | 'displayName'>, current: Profile | undefined,
    normalize: (raw: Record<string, unknown>) => RegistrationEdit) {
    const changes: RegistrationEdit = {};
    for (const field of ['school', 'displayName'] as const) {
        if (row[field] !== undefined && row[field] !== (current?.[field]?.trim() || '')) changes[field] = row[field];
    }
    if (!Object.keys(changes).length) return undefined;
    if (current?.locked) throw new ManageError('资料已核验锁定，请先解锁', 409);
    return normalizeUserEdit(changes, normalize).registration;
}

export function registrationOptions() {
    const { majorOptions, aliases } = require('../registration/majors');
    const { yearOptions } = require('../registration/enrollment');
    return { majorOptions, majorAliases: aliases, yearOptions: yearOptions() };
}

export function profileSearch(q: string, pattern: RegExp): object[] {
    const { normalizeMajor } = require('../registration/majors');
    const { normalizeYear } = require('../registration/enrollment');
    const major = normalizeMajor(q);
    const year = normalizeYear(q);
    const terms: object[] = [{ major: pattern }, { enrollmentYear: pattern }];
    if (major) terms.push({ major });
    if (year) terms.push({ enrollmentYear: { $in: [year, Number(year)] } });
    if (q === '男' || q === '女') terms.push({ gender: q === '男' ? 0 : 1 });
    return terms;
}

/** Match the snapshot under the same UID lease as self-service, batch edits and reviews. */
export async function saveProfileEdit(store: Store, handler: Handler, uid: number, before: Profile | undefined,
    patch: RegistrationEdit, studentKey: (mode: string, values: Pick<Profile, 'school' | 'studentId'>) => string | null) {
    await store.exclusive([uid], async () => {
        const current = (await store.load(handler.args.domainId, [uid])).get(uid);
        if (current?.locked) throw new ManageError('资料已核验锁定，请先解锁', 409);
        if (!current || !before || before.uid !== uid || before.uname !== current.uname || before.locked !== current.locked
            || profileFields.some((key) => current[key] !== before[key])) throw new ManageError('资料已变化，请刷新后重试', 409);
        const diff = profileFields.flatMap((field) => {
            const after = patch[field];
            return after === undefined || current[field] === after ? [] : [{ field, before: current[field], after }];
        });
        if (!diff.length) return;
        const updated = { ...current, ...patch };
        const changed = studentKey(store.mode, current) !== studentKey(store.mode, updated);
        await store.withNumbers(changed ? [updated] : [], () => store.writeChanges(handler, uid, diff, 'Admin edit'));
    });
}
