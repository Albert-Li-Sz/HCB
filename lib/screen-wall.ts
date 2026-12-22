import { intervalTypes, normalizeScreenConfig, ScreenError, screenTypes, screenVariants, standingsTypes,
    type ScreenConfig, type ScreenItem, type ScreenType } from './screens-data';

export interface ScreenPane {
    type: ScreenType;
    scale: number;
    blank: boolean;
    options: Partial<ScreenItem>;
}
export interface ScreenWall {
    count: number;
    revision: number;
    layouts: Record<string, ScreenPane[]>;
}

export function singlePane(type: ScreenType, boardId: string | null): ScreenPane {
    return { type, scale: 1, blank: false, options: boardId && standingsTypes.has(type) ? { boardId } : {} };
}

/** Keep only per-pane presentation options. Uploaded media, resolver sessions and reaction layouts
 * remain under the contest's existing publishing controls. Missing settings inherit live defaults. */
export function screenPanes(raw: unknown, boards: string[], enabled: (type: ScreenType) => boolean = () => true): ScreenPane[] {
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > 4) throw new ScreenError('请选择 1 至 4 个分区');
    return raw.map((pane, index) => {
        const type: ScreenType = pane?.type;
        if (!screenTypes.includes(type) || !enabled(type)) throw new ScreenError('第 ' + (index + 1) + ' 区画面不可用');
        const scale = pane.scale ?? 1;
        if (!Number.isFinite(scale) || scale < 0.6 || scale > 2 || (pane.blank !== undefined && typeof pane.blank !== 'boolean'))
            throw new ScreenError('分区设置无效');
        const input = pane.options ?? {};
        const keys = [
            ...(standingsTypes.has(type) ? ['boardId'] : []),
            ...(screenVariants[type] ? ['variant'] : []),
            ...(intervalTypes.has(type) || type === 'scoreboard' ? ['interval'] : []),
            ...(type === 'message' ? ['text'] : []),
            ...(type === 'countdown' ? ['target', 'targetTime'] : []),
            ...(type === 'groups' ? ['source'] : []),
        ];
        if (typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !keys.includes(k)))
            throw new ScreenError('分区参数与画面不匹配');
        if (input.boardId !== undefined && !boards.includes(input.boardId)) throw new ScreenError('第 ' + (index + 1) + ' 区分榜不存在');
        const normalized = normalizeScreenConfig({ items: { [type]: input } }).items[type];
        const options = Object.fromEntries((Object.keys(input) as (keyof ScreenItem)[]).map(k => [k, normalized[k]]));
        // A multi-pane resolver always uses the ICPC Tools 2D view, independent of host style.
        if (type === 'resolver' && raw.length > 1) options.variant = '2d';
        return { type, scale: Math.round(scale * 100) / 100, blank: pane.blank === true, options };
    });
}

export function activePanes(wall: ScreenWall) { return wall.layouts[wall.count]; }

export function paneItem(config: ScreenConfig, pane: ScreenPane) {
    return { ...config.items[pane.type], ...pane.options };
}

/** Resolve the program from the stored layout, never from a viewer-provided type or division. */
export function mediaPane(wall: ScreenWall, slot: unknown, revision: unknown) {
    const pane = typeof slot === 'string' && /^[0-3]$/.test(slot) && revision === String(wall.revision)
        ? activePanes(wall)[Number(slot)] : undefined;
    if (!pane || pane.blank) throw new ScreenError('该分区已切换', 404);
    return pane;
}

export async function readWall(panes: ScreenPane[], revision: number, config: ScreenConfig,
    read: (type: ScreenType, item: ScreenItem, index: number) => Promise<Record<string, unknown>>) {
    const serverTime = Date.now();
    const programs = await Promise.all(panes.map(async (pane, index) => {
        const { type, scale, blank } = pane;
        const item = paneItem(config, pane);
        const base = { type, scale, blank, ...(type === 'scoreboard' && pane.options.interval ? { interval: pane.options.interval } : {}), boardId: item.boardId, locale: config.locale, serverTime };
        if (blank) return base;
        try {
            return { ...await read(type, item, index), ...base };
        } catch (error) {
            return { ...base, notice: error instanceof ScreenError ? error.message : '画面暂时不可用' };
        }
    }));
    return { type: panes[0].type, serverTime, wall: { revision, programs } };
}
