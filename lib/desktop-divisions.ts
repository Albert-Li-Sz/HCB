import { randomUUID } from 'node:crypto';
import { normalizeSettings, noBoardAwards, type BoardSettings } from './settings';

/** One mutation per revision. Desktop cannot replace the main board or change publication here. */
export function changeDivision(current: BoardSettings, change: Record<string, unknown>, roster: Set<string>) {
    const { action, id } = change;
    const boards = current.manualBoards.slice();
    const awards = { ...current.boardAwards };
    const special = current.specialAwards.slice();
    const index = boards.findIndex((b) => b.id === id);
    const members = (list: unknown) => {
        if (!Array.isArray(list) || list.some((v) => !roster.has(v))) throw Error('存在未参赛的队伍，请刷新名单');
        return [...new Set<string>(list)];
    };
    const key = () => randomUUID().replaceAll('-', '');
    if (action === 'special' || action === 'removeSpecial') {
        const at = special.findIndex((a) => a.id === id);
        if ((id != null || action === 'removeSpecial') && at < 0) throw Error('特别奖已变更');
        if (action === 'removeSpecial') special.splice(at, 1);
        else {
            const v = change.award as BoardSettings['specialAwards'][number];
            const division = boards.find((b) => 'manual-' + b.id === v?.board);
            if (!v || (v.board !== 'all' && !division)) throw Error('请选择有效的榜单');
            const teamIds = v.kind === 'manual' ? members(v.teamIds) : [];
            if (division && teamIds.some((uid) => !division.teamIds.includes(uid))) throw Error('指定的获奖队伍不在该分榜');
            special[at < 0 ? special.length : at] = { ...v, id: at < 0 ? key() : special[at].id, teamIds };
        }
    } else if (action === 'create') {
        if (typeof change.name !== 'string') throw Error('请填写分榜名称');
        const board = {
            id: key(),
            name: change.name,
            teamIds: members(change.teamIds),
            identityOnly: change.identityOnly === true,
        };
        boards.push(board);
        awards['manual-' + board.id] = noBoardAwards();
    } else {
        if (index < 0) throw Error('请刷新后选择分榜');
        const board = boards[index],
            full = 'manual-' + board.id;
        if (action === 'remove') boards.splice(index, 1);
        else if (action === 'edit') {
            if (typeof change.name !== 'string') throw Error('请填写分榜名称');
            const teamIds = members(change.teamIds);
            const ids = new Set(teamIds);
            if (special.some((a) => a.board === full && a.kind === 'manual' && a.teamIds.some((uid) => !ids.has(uid))))
                throw Error('请先调整该分榜的指定队伍特别奖');
            boards[index] = { ...board, name: change.name, identityOnly: change.identityOnly === true, teamIds };
        } else if (action === 'awards') {
            if (!change.rules || typeof change.rules !== 'object' || Array.isArray(change.rules))
                throw Error('请填写本榜奖项规则');
            awards[full] = { ...awards[full], ...change.rules };
        } else if (action === 'reset') {
            awards[full] = noBoardAwards();
            boards[index] = { ...board, medals: undefined };
        } else throw Error('未知分榜操作');
    }
    return normalizeSettings({ ...current, manualOnly: true, manualBoards: boards, boardAwards: awards, specialAwards: special });
}
