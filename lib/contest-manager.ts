import { type Handler, PERM, PRIV, type Tdoc } from 'hydrooj';

export type ContestManagerActor = Pick<Handler['user'], '_id' | 'own' | 'role' | 'hasPriv' | 'hasPerm'>;

/** Contest-wide authority only. Site and Desktop job grants are checked separately. */
export function managesContest(user: ContestManagerActor, contest: Tdoc): boolean {
    return user?._id > 0 && (user.role === 'root' || user.own(contest)
        || user.hasPerm(PERM.PERM_EDIT_CONTEST) || !!user.hasPriv?.(PRIV.PRIV_EDIT_SYSTEM));
}
