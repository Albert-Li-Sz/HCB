/**
 * Order submissions as the upstream XCPCIO engine does (`Submission.compare`): by time, then
 * an accepted run before an unaccepted one for the same team, then by submission id. Hydro's
 * ObjectId timestamps only have second precision, so a team's WA and AC in the same second would
 * otherwise be counted in the wrong order (and disagree with the board's own ranking).
 */
export interface OrderedSubmission {
    submission_id: string;
    team_id: string;
    timestamp: number;
    status: string;
}

const accepted = new Set(['ACCEPTED', 'CORRECT']);

export function compareSubmissions(a: OrderedSubmission, b: OrderedSubmission) {
    return a.timestamp - b.timestamp
        || (a.team_id === b.team_id ? Number(accepted.has(b.status)) - Number(accepted.has(a.status)) : 0)
        || a.submission_id.localeCompare(b.submission_id);
}
