import type { Context } from 'hydrooj';
import { LabSeatingError, type LabDraft } from './lab-seating';
import { withDraft, type LabAccess, type LabState } from './lab-state';
import { ManageError } from './manage/users';
import { schoolKey, schoolLogoUrl } from './school-logo-url';
import { schoolLogos } from './school-logos';

export async function labLogo(ctx: Context, school: string, emblem?: string) {
    if (!school) return '';
    if (emblem) return schoolLogoUrl(emblem);
    const catalog = await schoolLogos(ctx.db).registry();
    return schoolLogoUrl(catalog.names[schoolKey(school)]);
}

export async function labEmblems(ctx: Context, lab: LabState, manage: boolean, visible: boolean) {
    const catalog = visible && (lab.draft.teams.length || lab.published?.teams.length) ? await schoolLogos(ctx.db).registry() : null;
    function status(plan: LabDraft | null) {
        const logos: Record<string, { status: 'matched' | 'missing'; url?: string; custom?: boolean }> = Object.create(null);
        if (catalog) for (const team of plan?.teams || []) {
            if (!team.school || logos[team.school]) continue;
            const url = schoolLogoUrl(team.emblem || catalog.names[schoolKey(team.school)]);
            logos[team.school] = url ? { status: 'matched', url, custom: !!team.emblem } : { status: 'missing' };
        }
        return logos;
    }
    const publishedLogos = status(lab.published);
    return { publishedLogos, logos: manage ? status(lab.draft) : publishedLogos };
}

export async function previewEmblem(ctx: Context, lab: LabState, access: LabAccess, input: Record<string, unknown>) {
    const catalog = schoolLogos(ctx.db);
    if (input.action === 'logo-search') {
        if (!access.manage) throw new LabSeatingError('当前岗位只能预览已发布的校徽', 403);
        if (typeof input.query !== 'string' || input.query.length > 160 || !input.query.trim()) throw new LabSeatingError('请输入学校名或别名');
        const page = await catalog.list(input.query.trim(), Number.isSafeInteger(input.page) ? Number(input.page) : 1);
        return { ...page, rows: page.rows.map(row => ({ ...row, names: row.names.slice(0, 3) })) };
    }
    const { school, catalogId, draft } = input;
    if ((draft || catalogId !== undefined) && !access.manage) throw new LabSeatingError('当前岗位只能预览已发布的校徽', 403);
    const plan = draft ? lab.draft : lab.published;
    const team = plan?.teams.find(row => row.school === school);
    if (!school || typeof school !== 'string' || !team) throw new LabSeatingError('请核对当前队伍的学校');
    const registry = await catalog.registry();
    const id = typeof catalogId === 'string' ? registry.schools.get(catalogId)?.asset
        : team.emblem || registry.names[schoolKey(school)];
    if (!id) return { url: '' };
    try {
        return { url: 'data:image/png;base64,' + (await catalog.png(id)).toString('base64'), assetUrl: schoolLogoUrl(id) };
    } catch (error) {
        if (error instanceof ManageError) throw new LabSeatingError(error.message, error.status);
        throw error;
    }
}

/** An override belongs to the draft. Publish explicitly to affect waiting screens. */
export async function updateEmblem(ctx: Context, lab: LabState, access: LabAccess, input: Record<string, unknown>) {
    const { school, catalogId, image, reset } = input;
    if (!access.manage) throw new LabSeatingError('调整候赛校徽需要本场管理权限', 403);
    if (typeof school !== 'string' || !school || !lab.draft.teams.some(row => row.school === school))
        throw new LabSeatingError('请先在当前名单中填写学校');
    const catalog = schoolLogos(ctx.db);
    let emblem: string | undefined;
    if (typeof catalogId === 'string' && image === undefined && !reset) {
        const registry = await catalog.registry();
        emblem = registry.schools.get(catalogId)?.asset;
        if (!emblem || input.assetUrl !== schoolLogoUrl(emblem)) throw new LabSeatingError('校徽选择已变化，请重新核对图片', 409);
    } else if (typeof image === 'string' && catalogId === undefined && !reset) {
        if (!access.create) throw new LabSeatingError('新增公开校徽图片需要系统管理员权限', 403);
        if (image.length > 1048576) throw new LabSeatingError('请使用不超过 768 KiB 的校徽 PNG');
        try {
            emblem = (await catalog.storeImage(image)).asset;
        } catch (error) {
            if (error instanceof ManageError) throw new LabSeatingError(error.message, error.status);
            throw error;
        }
    } else if (reset !== true || image !== undefined || catalogId !== undefined) throw new LabSeatingError('请选择校徽或恢复自动匹配');
    const teams = lab.draft.teams.map(row => row.school === school ? { ...row, emblem } : row);
    return withDraft(lab, { ...lab.draft, teams });
}
