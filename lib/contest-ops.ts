import { featureNames } from './contest-features';
import { createHash, randomUUID } from 'node:crypto';
import type { Context, Tdoc } from 'hydrooj';

export const contestFields = {
    tieBreak: { label: '同分规则', options: [['hydro', 'Hydro（罚时按秒）'], ['icpc', 'ICPC（按分钟，再比最后通过）'], ['ccpc', 'CCPC（按分钟，同分并列）']],
        hint: '影响本场全部榜单、奖项和新建的滚榜。已保存的成绩快照保持原规则。' },
    autoUnfreezeMinutes: { label: '结束后自动解封（分钟）', hint: '留空关闭。填 0 从比赛结束时开始检查，解封后观众可以看到封榜后的成绩。' },
    unfreezePolicy: { label: '自动解封条件', options: [['scheduled', '到时直接解封'], ['judged', '等待全部评测完成'], ['reviewed', '等待评测完成并解除所有暂缓公布']],
        hint: '仅限制自动解封。条件未满足时每 30 秒复查，手动解封仍需确认。' },
    publicAccess: { label: '公开榜单', hint: '允许无需登录的观众访问公开榜单，仍遵守封榜和暂缓公布规则。' },
    showIdentity: { label: '向所有观众显示学校', hint: '同时显示队伍的真实显示名和学校，开启前请确认比赛公开范围。' },
    ccsApi: { label: '开放 CCS API', hint: '允许客户端按权限读取本场比赛的接口。后台下载 CDP 无需开启。' },
    ignoreAfterAccept: { label: '过题后忽略再次提交', hint: '本场榜单、成绩导出和滚榜忽略同队通过该题后的再次提交。' },
    firstSolve: { label: '一血奖', hint: '按该榜的参赛范围计算，独立配置的分榜使用各自的规则。' },
    unofficialFirstSolve: { label: '打星参与一血奖', hint: '允许非正式队伍获得一血奖。' },
};
const labels: Record<string, string> = {
    ...featureNames, kind: '比赛类型',
    mode: '参赛入口', revision: '配置版本', cliSubmit: '终端交题', cliPrint: '终端打印', rear: '后置机位',
    machines: '切换时已绑定机位', agents: '有效 Agent 授权', cameras: '已配对机位', backlog: '待上传机位', pending: '待核对回执',
    ...Object.fromEntries(Object.entries(contestFields).map(([key, field]) => [key, field.label])),
    ccpcBoard: '题号显示规则', medals: '奖牌数量', medalBasis: '奖牌名额', medalBase: '奖牌比例分母', medalRounding: '名额取整',
    medalFixed: '固定名额', medalRanking: '奖牌排名依据', medalSameScore: '奖牌并列同奖', unofficialMedals: '打星参与奖牌',
    goldCitation: '金牌名称', silverCitation: '银牌名称', bronzeCitation: '铜牌名称', honors: '荣誉奖',
    podiumEnabled: '冠亚季军奖杯', podiumBasis: '奖杯排名依据', podiumTie: '奖杯并列规则', podiumNames: '奖杯名称', podiumCounts: '奖杯数量',
    specialAwards: '特别奖', boardAwards: '分榜奖项', manualBoards: '手动分榜', replaceNative: '默认榜单', ccsAutoFinalize: '自动确认最终成绩',
    scope: '公开范围', timing: '公开时机', screen: '屏幕', layoutId: '版式', download: '允许下载', school: '学校信息', locale: '显示语言',
    title: '比赛标题', beginAt: '开始时间', pids: '题单', restricted: '限制参赛范围', lockAt: '封榜时间', endAt: '比赛结束时间', enabled: '启用', tickets: '小票', first: '一血气球', teamColors: '每队各自配色', colors: '气球颜色', afterFreeze: '封榜后的气球',
    encourageCount: '鼓励气球数量', screenDuringContest: '比赛中公开选手屏幕', webcam: '摄像头', prompt: '采集提示', webcamAudio: '麦克风',
    screenHeight: '屏幕高度', screenFps: '屏幕帧率', webcamHeight: '摄像头高度', webcamFps: '摄像头帧率', recording: '录制与存储',
    iceServers: '采集网络', allowPrint: '选手打印', publicEnabled: '公开反应视频', unlocked: '解除封榜',
};

export type Revisions = Record<string, string>;
export function revisions(settings: object): Revisions {
    return Object.fromEntries(Object.entries(settings).map(([key, value]) =>
        [key, createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex')]));
}

export class RevisionConflict extends Error {
    status = 409;
}

export function checkRevision(current: object, base?: unknown) {
    if (base === undefined) return; // Older integrations issue partial updates without a page.
    const latest = revisions(current);
    const changed = Object.keys(latest).filter(key => latest[key] !== (base as Revisions | null)?.[key]);
    if (changed.length) throw new RevisionConflict('其他管理员已修改' + changed.map(key => labels[key] || key).join('、')
        + '。已保留本页输入，请重新加载并核对。');
}

const privateField = /password|secret|credential|token|url|path|iceServers/i;
const display = (value: unknown, key: string) => {
    if (privateField.test(key)) return '已隐藏连接信息';
    if (typeof value === 'boolean') return value ? '开启' : '关闭';
    if (value == null) return '未设置';
    const options = (contestFields as Record<string, { options?: string[][] }>)[key]?.options;
    return options?.find(([id]) => id === value)?.[1] || (typeof value === 'string' ? value : JSON.stringify(value, (field, val) =>
        privateField.test(field) ? '已隐藏' : val));
};

export function changesBetween(before: object, after: object) {
    const previous = revisions(before);
    const latest = revisions(after);
    return [...new Set([...Object.keys(previous), ...Object.keys(latest)])].filter(key => previous[key] !== latest[key]).map(key => ({
        label: labels[key] || key, before: display(Reflect.get(before, key), key), after: display(Reflect.get(after, key), key),
    }));
}

export interface ChangeEntry {
    _id: string; domainId: string; contestId: string; at: Date; uid: number; action: string; reason: string;
    changes: ReturnType<typeof changesBetween>; failed?: boolean;
}
declare module 'hydrooj' {
    interface Collections { 'xcpcio.control.history': ChangeEntry }
}
type ContestRef = Pick<Tdoc, 'domainId' | 'docId'>;
const scope = (contest: ContestRef) => ({ domainId: contest.domainId, contestId: String(contest.docId) });
export const editReason = (input: unknown, fallback: string) => (typeof input === 'string' ? input.trim().slice(0, 160) : '') || fallback;

const histories = new WeakMap<Context, ReturnType<typeof makeHistory>>();
export function contestHistory(ctx: Context) {
    if (!histories.has(ctx)) histories.set(ctx, makeHistory(ctx));
    return histories.get(ctx)!;
}

function makeHistory(ctx: Context) {
    const log = ctx.db.collection('xcpcio.control.history');
    ctx.on('app/started', async () => { await log.createIndex({ domainId: 1, contestId: 1, at: -1 }); });
    ctx.on('contest/del', async (domainId, tid) => { await log.deleteMany({ domainId, contestId: String(tid) }); });
    ctx.on('domain/delete', async domainId => { await log.deleteMany({ domainId }); });
    return {
        list: (tdoc: ContestRef) => log.find(scope(tdoc)).sort({ at: -1 }).limit(100).toArray(),
        async write(tdoc: ContestRef, uid: number, action: string, reason: string, before: object, after: object, failed = false) {
            const changes = changesBetween(before, after);
            if (!changes.length && !failed) return;
            try {
                await log.insertOne({ _id: randomUUID(), ...scope(tdoc), at: new Date(), uid, action, reason, changes, failed });
            } catch (error) {
                // Never resubmit a committed configuration because the log could not be persisted.
                console.warn('[xcpcio] 配置记录写入失败', scope(tdoc), action, error);
            }
        },
    };
}
export type ContestHistory = ReturnType<typeof contestHistory>;
