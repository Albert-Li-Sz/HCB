import { createHash } from 'node:crypto';
import type { Tdoc } from 'hydrooj';
import { normalizeBalloonSettings, type BalloonSettings } from './balloons';
import { builtIn, parseProfile, profileOf } from './contest-features';
import { entryOf } from './contest-entry';
import { isPointsRule, supportedRule } from './contest-sites';
import { defaultSettings, normalizeSettings, type BoardSettings } from './settings';
import { layoutOf } from './venue-layout';
import type { Venue } from './workstations';

export const copyDigest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export const siteCopyHelp = '本场已启用分区参赛。请在「考点与分区」保存考点模板，再到目标比赛套用。';
export const sameRuleHelp = '只能复制到相同赛制的比赛，IOI 和严格 IOI 不能互相套用。';
export function requiresSiteTemplate(t: object) {
    return !!(t as { hcbSitesRequired?: boolean }).hcbSitesRequired || profileOf(t)?.kind === 'mixed';
}

export function newSchedule(input: Record<string, unknown>, now: number) {
    const title = typeof input.title === 'string' && input.title.trim();
    const beginAt = new Date(typeof input.beginAt === 'string' ? input.beginAt : NaN);
    const endAt = new Date(typeof input.endAt === 'string' ? input.endAt : NaN);
    if (!title || title.length > 100 || /[\x00-\x1f]/.test(title)) throw Error('请填写 1 至 100 字的比赛标题');
    if (!(+beginAt > now && +endAt > +beginAt)) throw Error('请选择未来的开赛和结束时间');
    return { title, beginAt, endAt };
}

/** Construct a new configuration from an allowlist. Never clone a Hydro document or a device. */
export function copyTemplate(
    source: Tdoc,
    settings: BoardSettings,
    venue: Venue,
    balloons: Partial<BalloonSettings>,
    target: Pick<Tdoc, 'pids' | 'beginAt' | 'endAt'> & { rule?: string; hcbSitesRequired?: boolean; allowTeam?: boolean },
) {
    if (requiresSiteTemplate(source) || requiresSiteTemplate(target) || (venue.siteId && venue.siteId !== 'main'))
        throw Error(siteCopyHelp);
    const rule = source.rule ?? 'acm';
    if (!supportedRule(rule) || (target.rule !== undefined && target.rule !== rule)) throw Error(sameRuleHelp);
    // Score contests retain Hydro's native board. Never import an old ACM setup left after a rule change.
    const points = isPointsRule(rule);
    if (points) {
        settings = defaultSettings;
        balloons = {};
    }
    const board = normalizeSettings({
        ...settings,
        manualOnly: true,
        publicAccess: false,
        showIdentity: false,
        ccsApi: false,
        ccsAutoFinalize: false,
        manualBoards: settings.manualBoards.map((b) => ({ id: b.id, name: b.name, identityOnly: b.identityOnly, teamIds: [] })),
        specialAwards: settings.specialAwards.filter((a) => a.kind !== 'manual').map((a) => ({ ...a, teamIds: [] })),
    });
    const layout = points ? [] : layoutOf(venue);
    const profile = parseProfile(profileOf(source) || builtIn('legacy'), rule);
    const print = !!source.allowPrint && profile.features.print;
    const delivery = !!balloons.enabled && profile.features.balloons;
    // Enabling a module does not authorize capture. Neither capture configs nor printer routes are copied.
    profile.features.print = print;
    profile.features.balloons = delivery;
    const balloon = normalizeBalloonSettings(
        {
            ...balloons,
            enabled: delivery,
            tickets: {
                enabled: false,
                rules: [],
                solvedList: balloons.tickets?.solvedList,
                members: balloons.tickets?.members,
            },
        },
        target.pids,
    );
    const cc = entryOf(source).mode === 'cc';
    const duration = source.duration && source.duration > 0 ? source.duration : null;
    const lock = !duration && source.lockAt ? +source.endAt - +source.lockAt : 0;
    if (
        (duration && duration * 3600000 > +target.endAt - +target.beginAt) ||
        (lock > 0 && lock >= +target.endAt - +target.beginAt)
    )
        throw Error('赛程短于原比赛的个人时长或封榜时长');
    const lockAt = lock > 0 ? new Date(+target.endAt - lock) : null;
    const config = {
        // Match Hydro's native editor: team registration cannot be turned off once enabled.
        allowTeam: !!(source.allowTeam || target.allowTeam),
        allowPrint: print,
        langs: (source.langs || []).filter((v) => typeof v === 'string'),
        duration,
        lockAt,
        unlocked: false,
        keepScoreboardHidden: !!source.keepScoreboardHidden,
        hcbEntry: { mode: cc ? 'cc' : 'web', editor: cc ? 'internal' : 'both' },
        xcpcioProfile: profile,
    };
    return {
        board,
        layout,
        balloon,
        config,
        summary: {
            rule,
            allowTeam: config.allowTeam,
            boards: board.manualBoards.length,
            awards: board.specialAwards.length,
            omitted: settings.specialAwards.length - board.specialAwards.length,
            seats: layout.length,
            rooms: new Set(layout.map((p) => p.room)).size,
            problems: target.pids.length,
            kind: profile.kind,
            mode: config.hcbEntry.mode,
            lockAt,
        },
    };
}
