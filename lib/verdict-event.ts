/**
 * A manual jury verdict (人工改判). Distinct from Hydro’s
 * `record/judge`: that event means a judge finished, and its listeners (judge monitor, other
 * addons) would take a hand-set verdict for a judging result. The plugin's own views that follow verdicts listen here.
 */
export const VERDICT_CHANGED = 'xcpcio/verdict-changed';

export interface VerdictChange {
    _id: unknown;
    domainId: string;
    contest: unknown;
    pid: number;
    uid: number;
    status: number;
    score: number;
}

export function verdictChange(rdoc: { _id: unknown; domainId: string; contest?: unknown; pid: number; uid: number }, status: number, score: number): VerdictChange {
    return { _id: rdoc._id, domainId: rdoc.domainId, contest: rdoc.contest, pid: rdoc.pid, uid: rdoc.uid, status, score };
}
