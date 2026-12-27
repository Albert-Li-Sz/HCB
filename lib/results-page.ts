import { awardList, unsetAwards, boardOptions, compareResults, resultBoard, settled, type ResultsData } from './results';
import type { SnapshotMeta } from './results-store';
import type { JuryPublication } from './jury';
import { formatShortDateTime } from './time-zone';

export interface ResultOption {
    id: string;
    name: string;
}
const reasons = { manual: '手动快照', end: '比赛结束', unlock: '解除封榜', rejudge: '历史快照' };
const optionDate = (at: Date) => formatShortDateTime(at);

export const snapshotOption = (snapshot: SnapshotMeta): ResultOption => ({
    id: snapshot._id, name: [
        snapshot.reason === 'end' && new Date(snapshot.createdAt).getTime() - new Date(snapshot.eventAt).getTime() > 20_000
            ? '比赛结束（补拍）' : reasons[snapshot.reason], snapshot.label,
        optionDate(new Date(snapshot.createdAt)), snapshot.final ? '' : '暂定',
    ].filter(Boolean).join(' · '),
});

export const resultsExportQuery = (board: string, source: string) => new URLSearchParams({ board, source }).toString();

export function resultsPage(params: {
    tdoc: { title: string };
    codeBase: string;
    contestUrl: string;
    submissionsUrl: string;
    selectedBoard: string;
    options: ResultOption[];
    beforeId: string;
    afterId: string;
    exportSource?: string;
    canArchive?: boolean;
    canSeeDecisions?: boolean;
    resolverEnabled?: boolean;
    canManageFeatures?: boolean;
    archiveEnabled?: boolean;
    before?: ResultsData;
    after: ResultsData;
    currentJury?: JuryPublication;
    allRows: boolean;
    saved: boolean;
}) {
    const { before, after, selectedBoard: selected, afterId, allRows, contestUrl } = params;
    const afterBoards = boardOptions(after);
    const boardMap = new Map(afterBoards.map((board) => [board.id, board]));
    if (before) for (const board of boardOptions(before)) if (!boardMap.has(board.id)) boardMap.set(board.id, board);
    const selectedBoard = boardMap.has(selected) ? selected : 'all';
    const result = resultBoard(after, selectedBoard);
    const teams = new Map(result.rows.map(row => [row.id, row]));
    const winners = awardList(after, result).map(award => ({
        ...award, teams: award.teamIds.map(id => teams.get(id)).filter(Boolean),
    }));
    const comparison = before && compareResults(resultBoard(before, selectedBoard), result);
    const changes = comparison && (allRows ? comparison.rows : comparison.rows.filter((row) => row.changed));
    // Downloads reproduce the displayed page. Rolling from current results reads again at start.
    const resolverQuery = resultsExportQuery(selectedBoard, afterId);
    const exportQuery = resultsExportQuery(selectedBoard, params.exportSource || afterId);
    // The links are usable before the browser starts the filter script. A pinned
    // view still uses the user-facing source name, never its temporary export ID.
    const sourceName = params.options.find(option => option.id === afterId)?.name
        || (afterId === 'current' ? '当前成绩' : '历史快照');
    const exportScope = `${boardMap.get(selectedBoard)!.name} · ${sourceName}`;
    return {
        ...params,
        winners, unsetAwards: unsetAwards(after, selectedBoard), selectedBoard, boards: [...boardMap.values()], result, comparison, changes,
        isFinal: settled(after, params.currentJury), exportQuery, resolverQuery, exportScope, exportable: afterBoards.some((board) => board.id === selectedBoard),
        base: `${contestUrl}/results`, nativeCode: `${contestUrl}/code?all=true`,
    };
}
