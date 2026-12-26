export interface OrderedSubmission {
    submission_id: string;
    team_id: string;
    timestamp: number;
    status: string;
}

const accepted = new Set(['ACCEPTED', 'CORRECT']);

export function compareSubmissionTies(aId: string, bId: string, aAccepted: boolean, bAccepted: boolean) {
    return Number(bAccepted) - Number(aAccepted) || (aId < bId ? -1 : aId > bId ? 1 : 0);
}

/**
 * Hydro timestamps have second precision. At equal times, accepted runs precede other runs
 * so same-second wrong attempts on a solved problem add no penalty. A same-team exception
 * can cycle with cross-team ID order, so verdict priority applies across teams.
 * Runs within each acceptance group keep their ID order, including first-solve contenders.
 * The XCPCIO engine uses the same order via patchBoardEngine.
 */
export function compareSubmissions(a: OrderedSubmission, b: OrderedSubmission) {
    return a.timestamp - b.timestamp
        || compareSubmissionTies(a.submission_id, b.submission_id, accepted.has(a.status), accepted.has(b.status));
}
