/** Only vocabulary from this module goes into the log. Free-form text, credentials, URLs,
 * IPs, source code and the reason for a disqualification stay in their original permission boundary. */
export const auditScopes = {
    setup: '比赛配置',
    seats: '机房与机位',
    roles: '岗位授权',
    results: '成绩与归档',
    qualification: '参赛资格',
    video: '采集与中转',
    service: '打印与气球',
    display: '大屏与滚榜',
    jury: '裁判操作',
    broadcast: '导播与公开',
};
export type AuditScope = keyof typeof auditScopes;
export type AuditResult = 'ok' | 'denied' | 'failed';
export interface AuditDetail {
    scope: AuditScope;
    action: string;
    target?: string;
}
const actions: Record<string, string> = {
    schedule: '调整赛程与题单',
    verdict: '更正评测结果',
    reset_token: '轮换密钥',
    upload_poster: '上传海报',
    remove_poster: '移除海报',
    playback: '调整进度',
    show_with_settings: '显示',
    create_and_show_with_ttl: '添加并定时显示',
    widget: '调整组件',
    highlight: '高亮',
    features: '切换功能',
    feature_preset: '维护域内预设',
    preset: '套用配置',
    board: '赛制与奖项',
    participation: '变更参赛方式',
    divisions: '维护分榜',
    awards: '设置独立奖项',
    reset: '重置独立奖项',
    special: '保存特别奖',
    removeSpecial: '删除特别奖',
    print: '设置打印',
    balloons: '设置气球',
    unlock: '解除封榜',
    save: '保存',
    hold: '暂缓',
    release: '释放',
    grant: '分配岗位',
    venue: '批量导入',
    assign: '分配机位',
    unassign: '解除机位绑定',
    policy: '登录策略',
    code: '生成机位码',
    layout: '布置机房',
    generate: '生成座位',
    arrange: '排列座位',
    move: '调整座位',
    clear: '清理空座',
    restore: '恢复',
    disqualify: '取消资格',
    review: '核对机位',
    relay: '切换中转',
    redundancy: '设置主备',
    takeover: '接管中转',
    settings: '修改设置',
    start: '开始试录',
    storage: '检查存储',
    delete: '删除',
    remove: '移除',
    create: '新建',
    edit: '编辑',
    printer: '配置打印机',
    connect: '接入主机',
    configure: '配置主机',
    area: '修改服务范围',
    take: '接管任务',
    resolve: '处理任务',
    test: '试打',
    cancelTest: '取消试打',
    settleTest: '核对试打',
    forget: '移除打印机',
    deliver: '配送',
    reprint: '补打',
    public: '切换公开范围',
    hide: '隐藏',
    show: '显示',
    claim: '接管',
    key: '轮换密钥',
    bind_resolver: '绑定滚榜',
    rename: '重命名',
    reply: '回复',
    announce: '公告',
    'announcement-edit': '编辑公告',
    'announcement-remove': '删除公告',
    'announcement-remind': '提醒未确认队伍',
    cdp: '导出 CDP',
    awardsFile: '导出获奖名单',
    codeFile: '归档代码',
    standings: '导出成绩',
    bundle: '一键归档',
    reconcile: '下载核对报告',
    report: '更新赛后问题',
};
const areas: [RegExp, AuditScope, string][] = [
    [/^sites$/, 'seats', '考点与分区'],
    [/^control(?:\/copy)?$|^xcpcio-settings$/, 'setup', '比赛设置'],
    [/^workstations(?:\/(?:seats|staff|map|data|lab))?$/, 'seats', '机位配置'],
    [/^presence\/data$/, 'seats', '机位监控'],
    [/^qualification$/, 'qualification', '参赛资格'],
    [/^results(?:\/reconcile|\/export\/(?:code|awards|standings|cdp|bundle|reconcile))?$/, 'results', '成绩快照'],
    [/^live\/capture(?:\/(?:recordings|tests))?$/, 'video', '采集与录像'],
    [/^station$/, 'service', '打印'],
    [/^balloons(?:\/dispatch)?$/, 'service', '气球'],
    [/^screens(?:\/devices)?$/, 'display', '大屏'],
    [/^resolver\/(opening|photos)$/, 'display', '滚榜素材'],
    [/^resolver\/sessions(?:\/[\w-]+(?:\/(?:delete|rename|playback))?)?$/, 'display', '滚榜'],
    [/^jury$|^clarification-desk\/data$/, 'jury', '裁判工作台'],
    [/^reactions\/manage(?:\/assets)?$|^live\/(?:overlays$|api\/admin\/)/, 'broadcast', '导播与素材'],
];
function verb(value: unknown) {
    return typeof value === 'string' && Object.hasOwn(actions, value) ? actions[value] : '';
}
export function auditDetail(
    path: string,
    method: string,
    input: Record<string, unknown>,
    response?: Record<string, unknown>,
): AuditDetail | null {
    const download = path.startsWith('results/export/');
    if (method !== 'POST' && !(method === 'GET' && download)) return null;
    const area = areas.find(([regex]) => regex.test(path));
    if (!area) return null;
    const [, scope, section] = area;
    if (path === 'sites') {
        // Never copy names, eligibility groups, assigned users or templates to the audit log.
        switch (input.action) {
            case 'save': return { scope: 'setup', action: '保存考点与权限',
                target: Array.isArray(input.sites) ? input.sites.length + ' 个考点' : undefined };
            case 'assign': return { scope, action: input.section === '' ? '撤销分区安排' : '指定分区',
                target: Array.isArray(input.uids) ? input.uids.length + ' 队' : undefined };
            case 'auto': {
                const count = Array.isArray(response?.roster)
                    ? response.roster.filter(row => row?.section && (!input.siteId || input.siteId === row.siteId)).length
                    : undefined;
                return { scope, action: '自动排区', target: count === undefined ? undefined : '已排区 ' + count + ' 队' };
            }
            case 'save-template': return { scope: 'setup', action: '保存考点模板' };
            case 'remove-template': return { scope: 'setup', action: '移除考点模板' };
            default: return { scope, action: section };
        }
    }
    let payload: Record<string, unknown> = {};
    if (typeof input.payload === 'string' && input.payload.length < 100_000) {
        try {
            payload = JSON.parse(input.payload) || {};
        } catch {
            /* record only the route */
        }
    }
    const op = path === 'workstations/lab' && input.action === 'devices' ? input.deviceAction : input.operation || input.action || payload.action;
    if (
        (path === 'control/copy' && input.action === 'preview') ||
        (path === 'screens' && op === 'resolver_sessions') ||
        (path === 'screens/devices' && (op === 'identify' || op === 'preview')) ||
        (path === 'live/capture/recordings' && (op === 'estimate' || op === 'preview_delete'))
    )
        return null;
    if (path === 'workstations/seats' && op === 'preview_seats') return null;
    if (path === 'workstations/lab') {
        if (op === 'logo' || op === 'logo-search' || op === 'roster-preview') return null;
        const labActions: Record<string, string> = {
            areas: '维护区域', team: '编辑队伍资料', 'remove-team': '移出机房名单', sync: '同步报名', 'logo-set': '调整本场候赛校徽',
            'roster-apply': '确认导入名单', manual: input.action === 'devices' ? '允许本机手动登录' : '手动排座',
            join: '分配区域', 'random-area': '区内随机排座', 'random-all': '全场随机排座', fixed: '调整固定座位',
            undo: '撤销草稿修改', publish: '发布座位表', unpublish: '撤下座位表', settings: '调整候赛设置',
            pairing: input.minutes === 0 ? '关闭配机' : '开启配机', replace: '更换备用机', assets: '维护远程资产',
            'deploy-issue': '签发装机配机凭据', 'deploy-revoke': '撤销装机配机凭据',
            approve: '批准设备', revoke: '撤销设备', unbind: '设备解绑', hold: '暂缓放行', release: '立即放行', follow: '恢复放行计划',
        };
        const label = typeof op === 'string' && Object.hasOwn(labActions, op) ? labActions[op] : '更改机房设置';
        if (op === 'deploy-issue' || op === 'deploy-revoke') {
            const id = op === 'deploy-issue' ? response?.batchId : input.batchId;
            const count = op === 'deploy-issue' && Array.isArray(input.machineIds) ? input.machineIds.length + ' 台' : '';
            const target = [typeof id === 'string' && /^[a-f0-9]{24}$/.test(id) ? id : '', count].filter(Boolean).join(' · ');
            return { scope: 'seats', action: label, target: target || undefined };
        }
        const target = Array.isArray(input.ids) ? input.ids.length + ' 台设备' : undefined;
        return { scope: 'seats', action: label, target };
    }
    let action = verb(op);
    const uid = input.uid ?? payload.uid;
    const numeric = typeof uid === 'string' && /^[1-9]\d{0,14}$/.test(uid) ? Number(uid) : uid;
    let target = typeof numeric === 'number' && Number.isSafeInteger(numeric) && numeric > 0 ? 'UID ' + numeric : undefined;
    if (path === 'control/copy') {
        const id = response?.id || input.target;
        return {
            scope,
            action: input.mode === 'create' ? '复制到新比赛' : '套用比赛配置',
            target: typeof id === 'string' && /^[a-f0-9]{24}$/.test(id) ? id : undefined,
        };
    }
    if (op === 'grant' && scope === 'seats')
        return { scope: 'roles', action: Array.isArray(input.jobs) && !input.jobs.length ? '撤销岗位' : '分配岗位', target };
    if (path === 'control' && op === 'schedule' && payload.open === true) action += ' · 开放副本';
    if (op === 'layout') action = verb(input.mode) || action;
    if (path === 'screens/devices' && (op === 'layout' || op === 'project')) {
        action = op === 'project' ? '本机投屏' : '应用分屏设置';
        if (Array.isArray(payload.panes)) action += ' · ' + payload.panes.length + ' 区';
    }
    if (path.startsWith('resolver/sessions')) {
        action = path === 'resolver/sessions' ? '新建' : verb(path.split('/')[3]);
    }
    if (path.startsWith('live/api/admin/')) {
        const parts = path.split('/');
        action = verb(parts[parts.length - 1]) || action;
        if (parts[3] === 'workstation' && parts[4] === 'layout') action = '切换画面';
    }
    if (path === 'live/capture' && op === 'relay') {
        const node = (value: unknown) => (typeof value === 'string' && /^(?:[0-9a-f]{24}|default)$/.test(value) ? value : '');
        const from = node(payload.previous),
            to = node(payload.id);
        const plan = payload.plan as Record<string, unknown> | undefined;
        if (from && to) {
            const standby = node(plan?.standby);
            if (from === to && plan) {
                action = !standby ? '设置单节点' : plan.automatic === true ? '主备自动接管' : '主备手动接管';
                target = standby ? [node(plan.primary), standby].filter(Boolean).join(' / ') : to;
            } else target = from + ' → ' + to;
        }
    }
    if (op === 'divisions' || op === 'feature_preset') action = [action, verb(payload.action)].filter(Boolean).join(' · ');
    if (download) {
        const name = path.split('/')[2];
        action = verb(['awards', 'code'].includes(name) ? name + 'File' : name);
    }
    const id = input.id ?? payload.id;
    if (!target && typeof id === 'string' && /^[0-9a-f]{24}$/.test(id)) target = id;
    return { scope, action: [section, action].filter(Boolean).join(' · '), target };
}

export function auditFilter(query: Record<string, unknown>) {
    const { scope, outcome, uid } = query;
    if (scope && (typeof scope !== 'string' || !Object.hasOwn(auditScopes, scope))) throw Error('范围无效');
    if (outcome && !['ok', 'failed', 'denied'].includes(String(outcome))) throw Error('结果无效');
    if (uid && (typeof uid !== 'string' || !/^\d{1,15}$/.test(uid))) throw Error('请输入账号 UID');
    return {
        ...(scope ? { scope: scope as AuditScope } : {}),
        ...(outcome ? { outcome: String(outcome) as AuditResult } : {}),
        ...(uid ? { uid: Number(uid) } : {}),
    };
}
