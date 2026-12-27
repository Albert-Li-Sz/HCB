import { managesContest } from './contest-manager';
import { deskGrant, isDesk } from './workstations';
import { bundleItems, chooseAccess, contestBundle, sensitiveNames, type BundleAccess } from './contest-bundle';
import { auditBundleScope } from './audit-routes';
import { contestReconciliation, ReportError } from './reconciliation-routes';
import { bundleMedia } from './bundle-media';
import { enabled } from './contest-features';
import { isPointsRule, supportedRule } from './contest-sites';
import { readPoints } from './points-routes';
import { pointsCsv } from './points-report';
import { randomUUID } from 'node:crypto';
import {
    ContestModel, type Context, DocumentModel, Handler, NotFoundError, ObjectId, param, PERM, PRIV,
    StorageService, RecordModel, StorageModel, SettingModel, UserModel, ForbiddenError, type Tdoc, Types, ValidationError,
} from 'hydrooj';
import { scoreData, type Qualification, type Qualifications } from './qualification';
import { enhanceBoard } from './board';
import { archiveModes, codeArchive, type SourceLoader, type ArchiveMode } from './code-archive';
import { dropAfterAccept } from './ccpc-board';
import { juryPublication, sameJuryPublication, type JuryLoader, type JuryPublication } from './jury';
import { contestPackage } from './cdp';
import type { BoardData } from './board';
import { resolverCodeBase } from './resolver-data';
import { resultsPage, snapshotOption, type ResultOption } from './results-page';
import { ResultsStore, resultKey, type SnapshotReason } from './results-store';
import { awardsCsv, boardOptions, resultBoard, settled, standingsCsv, type ResultsData } from './results';
import { loadCoaches } from './teams';
import type { BoardSettings } from './settings';
import pkg from '../package.json';

interface BundlePreview {
    _id: string;
    domain: string;
    tid: string;
    uid: number;
    station: string;
    version: number;
    jury?: JuryPublication;
    access: BundleAccess;
    snapshot: string;
    at: number;
    expires: Date;
}
declare module 'hydrooj' {
    interface Collections {
        'hcb.bundle.previews': BundlePreview;
    }
}

function contestSources(tdoc: Tdoc): SourceLoader {
    return async ids => {
        const valid = ids.filter(id => /^[a-f0-9]{24}$/i.test(id)).map(id => new ObjectId(id));
        const records = await RecordModel.getMulti(tdoc.domainId, { contest: tdoc.docId, _id: { $in: valid } },
            { projection: { _id: 1, pid: 1, lang: 1, code: 1, 'files.code': 1 } }).toArray();
        return new Map(records.map(record => [String(record._id), async (pid: number) => {
            if (record.pid !== pid) return null;
            const lang = (SettingModel.langs as Record<string, { code_file?: string }>)[record.lang];
            const ext = lang?.code_file?.split('.').pop() || record.lang.split('.')[0] || 'txt';
            if (record.files?.code) {
                const [key, filename = ''] = record.files.code.split('#');
                if (!key || key.split('/').includes('..')) return null;
                try {
                    const data = await StorageModel.get('submission/' + key);
                    return { data, extension: filename.includes('.') ? filename.split('.').pop()! : ext };
                } catch { return null; }
            }
            if (typeof record.code !== 'string' || !record.code.length) return null;
            return { data: Buffer.from(record.code, 'utf8'), extension: ext };
        }]));
    };
}

const RECOVERY_MS = 24 * 60 * 60 * 1000;
const INTERVAL_MS = 10_000;
type ContestRef = Pick<Tdoc, 'domainId' | 'docId'>;
type ContestEnd = ContestRef & Pick<Tdoc, 'endAt'>;
const scopeFor = (tdoc: ContestRef) => ({ domainId: tdoc.domainId, contestId: String(tdoc.docId) });
const baseFor = (tdoc: Tdoc) => `/d/${encodeURIComponent(tdoc.domainId)}/contest/${tdoc.docId}`;
const endKey = (tdoc: ContestEnd) => resultKey(scopeFor(tdoc), `end-${tdoc.endAt.getTime()}`);
const unlockKey = (tdoc: Tdoc) => resultKey(scopeFor(tdoc), `unlock-${tdoc.lockAt?.getTime() ?? 0}`);
const warning = (error: unknown) => console.warn('[xcpcio] 成绩快照保存失败', error);

function checkPointsQuery(board: string, source: string, before = '') {
    if (board !== 'all' || source !== 'current' || before)
        throw new ValidationError('source', null, 'IOI 使用 Hydro 当前全场成绩，请刷新后重试');
}

// Both Desktop endpoints render the same table. Keep the display-only rows
// outside resultBoard so they cannot enter awards, statistics or exports.
function desktopStandings(original: ResultsData, state: Qualification, board: string, jury: JuryPublication) {
    const data = { ...original, data: scoreData(original.data, state) };
    const enhanced = enhanceBoard(data.data, data.settings);
    const result = resultBoard(data, board, enhanced);
    const dq = state.excluded.size ? enhanceBoard(original.data, original.settings).teams
        .filter(team => state.excluded.has(team.team_id) && (board === 'all' || team.group.includes(board)))
        .map(team => ({ id: team.team_id, name: team.name, school: team.organization || '', dq: true })) : [];
    return {
        boards: boardOptions(data, enhanced),
        rows: [...result.rows.map(({ cells: _cells, ...row }) => row), ...dq],
        awards: result.awards, board: result.id, isFinal: settled(data, jury),
    };
}

export function applyResults(ctx: Context, dependencies: {
    qualification: Qualifications;
    loadJury: JuryLoader;
    loadData: (tdoc: Tdoc, realtime: boolean, identity: boolean, staffResults: boolean, saved?: BoardSettings) => Promise<BoardData>;
    loadProblems?: (tdoc: Tdoc) => Promise<ResultsData['problems']>;
    loadSettings: (tdoc: Tdoc) => Promise<BoardSettings>;
}) {
    const reconcile = contestReconciliation(ctx);
    const store = new ResultsStore(ctx.db);
    const previews = ctx.db.collection('hcb.bundle.previews');
    const contests = ctx.db.collection('document');
    const publication = async (tdoc: Tdoc) => juryPublication(await dependencies.loadJury(tdoc), tdoc.pids);

    async function load(tdoc: Tdoc): Promise<ResultsData> {
        const [settings, jury] = await Promise.all([dependencies.loadSettings(tdoc), publication(tdoc)]);
        const [data, problems] = await Promise.all([
            dependencies.loadData(tdoc, true, true, true, settings.ignoreAfterAccept ? { ...settings, ignoreAfterAccept: false } : settings),
            dependencies.loadProblems?.(tdoc).catch(error => {
                // Problem metadata is optional for replay. Keep results available on a deleted reference.
                console.warn('[xcpcio] 题目信息不可用，滚榜将使用题号', error);
                return undefined;
            }),
        ]);
        if (data.contest.problem_quantity !== tdoc.pids.length) throw new Error('比赛题目数据不完整，无法读取成绩');
        const at = Date.now();
        const [coaches, current] = await Promise.all([
            loadCoaches(ctx.db, data.teams.map((team) => Number(team.team_id))),
            publication(tdoc),
        ]);
        if (!sameJuryPublication(jury, current)) throw new ValidationError('source', '裁判暂缓状态已变化，请重新读取成绩');
        return {
            data: settings.ignoreAfterAccept ? dropAfterAccept(data) : data,
            ...(settings.ignoreAfterAccept ? { archiveJournal: data.submissions } : {}),
            settings, at, problems, problemIds: [...tdoc.pids], beginAt: tdoc.beginAt.getTime(), endAt: tdoc.endAt.getTime(),
            lockAt: tdoc.lockAt?.getTime() ?? null, unlocked: !!tdoc.unlocked, jury, coaches,
        };
    }

    async function capture(tdoc: Tdoc, id: string, reason: SnapshotReason,
        details: { label?: string; operator?: number; eventAt?: Date } = {}) {
        await store.save(scopeFor(tdoc), { _id: id, reason, eventAt: new Date(), ...details }, () => load(tdoc));
    }
    // Automatic end snapshots are keyed by the scheduled end (extensions receive a new snapshot).
    const captureEnd = (tdoc: Tdoc) => capture(tdoc, endKey(tdoc), 'end', { eventAt: tdoc.endAt });

    let scanning = false;
    async function scanEnded() {
        if (scanning) return;
        scanning = true;
        try {
            const now = Date.now();
            const ended = await contests.find({
                docType: DocumentModel.TYPE_CONTEST, rule: 'acm', 'xcpcioProfile.features.results': { $ne: false },
                endAt: { $gt: new Date(now - RECOVERY_MS), $lte: new Date(now) },
            }).project<ContestEnd>({ docId: 1, domainId: 1, endAt: 1 }).toArray();
            const ids = ended.map(endKey);
            const saved = await store.existing(ids);
            for (const [index, candidate] of ended.entries()) {
                if (saved.has(ids[index])) continue;
                try {
                    const tdoc = await ContestModel.get(candidate.domainId, candidate.docId);
                    // Reload all contest fields, including those added by later Hydro versions.
                    // An edit may also have extended the contest while the scan was underway.
                    if (tdoc?.rule === 'acm' && enabled(tdoc, 'results') && tdoc.endAt.getTime() === candidate.endAt.getTime()) await captureEnd(tdoc);
                } catch (error) {
                    warning(error);
                }
            }
        } finally {
            scanning = false;
        }
    }

    ctx.on('app/started', async () => {
        await Promise.all([
            store.ensureIndexes(),
            previews.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
            contests.createIndex({ docType: 1, rule: 1, endAt: 1 }, { partialFilterExpression: { docType: DocumentModel.TYPE_CONTEST } }),
        ]).catch(warning);
        ctx.interval(() => { void scanEnded().catch(warning); }, INTERVAL_MS);
        await Promise.all([scanEnded(), store.pruneOrphans(new Date(Date.now() - RECOVERY_MS))]).catch(warning);
    });

    // Hydro's own and the CCS unlock both call ContestModel.unlockScoreboard → contest edit.
    // Observe a transition in this process. Save the previous end snapshot before the flag changes.
    const unlocking = new Map<string, number>();
    ctx.on('contest/before-edit', async (tdoc, patch) => {
        if (tdoc.rule !== 'acm' || !enabled(tdoc, 'results') || !tdoc.lockAt || tdoc.unlocked || !patch.unlocked) return;
        const now = Date.now();
        for (const [key, at] of unlocking) if (now - at > 60_000) unlocking.delete(key);
        unlocking.set(unlockKey(tdoc), now);
        if (tdoc.endAt.getTime() <= now && tdoc.endAt.getTime() > now - RECOVERY_MS) await captureEnd(tdoc).catch(warning);
    });
    ctx.on('contest/edit', async (tdoc) => {
        const id = unlockKey(tdoc);
        if (tdoc.unlocked && unlocking.delete(id)) await capture(tdoc, id, 'unlock').catch(warning);
    });
    ctx.on('contest/del', (domainId, tid) => store.remove({ domainId, contestId: String(tid) }).catch(warning));
    ctx.on('domain/delete', (domainId) => store.remove({ domainId }).catch(warning));

    async function readSource(tdoc: Tdoc, source: string, current = () => load(tdoc)) {
        if (source === 'current') return current();
        const result = await store.read(scopeFor(tdoc), source);
        if (!result) throw new NotFoundError(source.includes('/view-') ? '成绩页面已过期，请刷新后再下载' : '本场比赛没有这个成绩快照');
        return result;
    }
    async function sources(tdoc: Tdoc): Promise<ResultOption[]> {
        const [snapshots, jury] = await Promise.all([store.list(scopeFor(tdoc)), publication(tdoc)]);
        return [{ id: 'current', name: '当前成绩' }, ...snapshots.map(snapshot => snapshotOption({
            ...snapshot, final: snapshot.final && !jury.holdCount && (snapshot.juryRevision ?? 0) === jury.revision,
        }))];
    }

    class ResultsHandler extends Handler {
        tdoc!: Tdoc;
        protected acceptsPoints = true;
        private current?: Promise<ResultsData>;
        private ruling?: Promise<Qualification>;

        @param('tid', Types.ObjectId)
        async prepare(_domainId: string, tid: ObjectId) {
            this.response.addHeader('Cache-Control', 'no-store');
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            const tdoc = await ContestModel.get(this.domain._id, tid);
            if (!tdoc || !supportedRule(tdoc.rule) || (isPointsRule(tdoc.rule)
                && (!this.acceptsPoints || this.request.method.toUpperCase() !== 'GET' || !enabled(tdoc, 'results'))))
                throw new NotFoundError('本场比赛不提供这项成绩服务');
            if (!isDesk(this, tdoc) && !managesContest(this.user, tdoc)) this.checkPerm(PERM.PERM_EDIT_CONTEST);
            this.tdoc = tdoc;
        }

        protected canArchive(t = this.tdoc, user = this.user) {
            return managesContest(user, t) && enabled(t, 'archive') && user.hasPerm(PERM.PERM_VIEW_CONTEST)
                && (user.own(t) || (ContestModel.isDone(t)
                    && (user.hasPriv(PRIV.PRIV_READ_RECORD_CODE) || user.hasPerm(PERM.PERM_READ_RECORD_CODE))))
                && ContestModel.canShowRecord.call({ user }, t, true);
        }

        protected rights(t = this.tdoc, user = this.user): BundleAccess {
            const manager = managesContest(user, t);
            return {
                code: this.canArchive(t, user),
                dq: manager,
                recordings: isDesk(this, t, 'replay') && enabled(t, 'capture')
                    && (enabled(t, 'recording') || enabled(t, 'reactions')),
            };
        }
        // ZIP generation outlives the request hook. A workstation may keep its
        // export job but lose replay access while the file is being generated.
        protected archiveGuard(access: BundleAccess) {
            const grant = deskGrant(this);
            return async () => {
                const [contest, user, allowed] = await Promise.all([
                    ContestModel.get(this.tdoc.domainId, this.tdoc.docId),
                    UserModel.getById(this.tdoc.domainId, this.user._id, this.user.scope),
                    grant ? grant.valid(access.recordings ? 'replay' : undefined) : true,
                ]);
                if (!contest || contest.rule !== 'acm' || !user?.hasPriv(PRIV.PRIV_USER_PROFILE) || !allowed)
                    throw new ForbiddenError('归档授权已结束，请重新预览');
                const current = this.rights(contest, user);
                if ((!grant && !current.dq) || bundleItems.some(key => access[key] && !current[key]))
                    throw new ForbiddenError('归档权限已变化，请重新预览');
            };
        }
        protected reconciliationAccess() {
            const t = this.tdoc;
            const desktop = isDesk(this, t);
            if (!enabled(t, 'results') || (desktop && !isDesk(this, t, 'exports'))) throw new ForbiddenError();
            const manager = this.rights().dq;
            return {
                reports: manager && (!desktop || isDesk(this, t, 'control')),
                print: enabled(t, 'print') && (desktop ? isDesk(this, t, 'documents') : manager),
                recording: enabled(t, 'capture') && enabled(t, 'recording') && (desktop ? isDesk(this, t, 'replay') : manager),
                presence: desktop ? isDesk(this, t, 'presence') : manager,
            };
        }
        protected recipient() {
            return { domain: this.tdoc.domainId, tid: String(this.tdoc.docId), uid: this.user._id, station: deskGrant(this)?.grant || '' };
        }
        protected qualify(includeReasons = false) {
            return ctx.db.collection('hcb.qualification').findOne(
                { _id: this.tdoc.domainId + '/' + this.tdoc.docId },
                { projection: { active: 1, revision: 1, ...(includeReasons && this.rights().dq ? { decisions: 1 } : {}) } },
            );
        }

        private readCurrent = () => (this.current ||= load(this.tdoc));
        private qualification = () => (this.ruling ||= dependencies.qualification(this.tdoc));

        protected async readSource(source: string, raw = false) {
            const payload = await readSource(this.tdoc, source, this.readCurrent);
            if (raw) return payload;
            return { ...payload, data: scoreData(payload.data, await this.qualification()) };
        }

        @param('board', Types.String, true)
        @param('before', Types.String, true)
        @param('after', Types.String, true)
        @param('filter', Types.String, true)
        @param('saved', Types.String, true)
        async get(_domainId: string, board = 'all', before = '', after = 'current', filter = '', saved = '') {
            const tdoc = this.tdoc;
            if (isPointsRule(tdoc.rule)) {
                checkPointsQuery(board, after, before);
                this.response.body = await readPoints(this, tdoc, 'results');
                if (this.args?.desktop !== '1' && !this.request.json) this.response.template = 'hcb_points_results.html';
                return;
            }
            if (this.args?.desktop === '1') {
                const [options, original, state] = await Promise.all([
                    sources(tdoc), this.readSource(after, true), this.qualification(),
                ]);
                this.response.body = { options, canArchive: this.canArchive(), ...desktopStandings(original, state, board, await publication(tdoc)) };
                return;
            }
            const [options, earlier, later] = await Promise.all([
                sources(tdoc), before ? this.readSource(before) : undefined, this.readSource(after),
            ]);
            this.response.template = 'xcpcio_results.html';
            this.response.body = resultsPage({
                canSeeDecisions: this.rights().dq,
                canManageFeatures: managesContest(this.user, tdoc),
                archiveEnabled: enabled(tdoc, 'archive'),
                tdoc, canArchive: this.canArchive(), resolverEnabled: enabled(tdoc, 'resolver'), codeBase: resolverCodeBase(pkg.version), contestUrl: baseFor(tdoc), submissionsUrl: `/d/${encodeURIComponent(tdoc.domainId)}/record/`,
                exportSource: after === 'current' ? await store.pin(scopeFor(tdoc), await this.readCurrent()) : after,
                selectedBoard: board, beforeId: before, afterId: after, options, before: earlier, after: later,
                currentJury: await publication(tdoc), allRows: filter === 'all', saved: saved === '1',
            });
        }

        @param('snapshotName', Types.String, true)
        async post(_domainId: string, snapshotName = '') {
            const label = snapshotName.trim();
            if (label.length > 80) throw new ValidationError('snapshotName', '快照名称最多 80 字');
            await this.limitRate('xcpcio_results_snapshot', 60, 10);
            const id = resultKey(scopeFor(this.tdoc), `manual-${randomUUID()}`);
            await capture(this.tdoc, id, 'manual', { label, operator: this.user._id });
            this.response.redirect = `${baseFor(this.tdoc)}/results?${new URLSearchParams({ saved: '1', before: id })}`;
        }
    }

    class ReconciliationHandler extends ResultsHandler {
        protected override acceptsPoints = false;
        override async get() {
            this.response.body = await reconcile.read(this.tdoc, this.reconciliationAccess());
        }
        override async post() {
            if (!this.reconciliationAccess().reports || this.request.body.action !== 'report') throw new ForbiddenError();
            try {
                this.response.body = await reconcile.report(this.tdoc, this.user._id, this.request.body);
            } catch (error) {
                if (!(error instanceof ReportError)) throw error;
                this.response.status = error.status;
                this.response.body = { error: error.message };
            }
        }
    }

    // The board and the export module can be switched on independently.
    class BundleHandler extends ResultsHandler {
        protected override acceptsPoints = false;
        async get() {
            this.response.body = { rights: this.rights(), labels: sensitiveNames, options: await sources(this.tdoc) };
        }
        async post() {
            const { source, choice } = this.request.body;
            if (this.request.body.action !== 'preview') throw new ValidationError('action', '请先核对归档范围');
            if (typeof source !== 'string' || !source || source.length > 512) throw new ValidationError('source');
            let access;
            try {
                access = chooseAccess(this.rights(), choice);
            } catch (e) {
                throw new ForbiddenError((e as Error).message);
            }
            await this.limitRate('hcb_bundle_preview', 60, 10);
            const [data, state] = await Promise.all([this.readSource(source, true), this.qualify()]);
            const version = state?.revision || 0;
            const snapshot = source === 'current' ? await store.pin(scopeFor(this.tdoc), data) : source;
            const filtered = scoreData(data.data, { excluded: new Set(state?.active || []), revision: version });
            const at = Date.now();
            const expires = new Date(at + 10 * 60_000);
            const _id = randomUUID();
            const jury = await publication(this.tdoc);
            await previews.insertOne({ _id, ...this.recipient(), at, expires, snapshot, access, version, jury });
            this.response.body = {
                id: _id,
                snapshot,
                expires,
                at: data.at,
                final: settled({ ...data, data: filtered }, jury),
                teams: filtered.teams.length,
                boards: data.settings.manualBoards.length + 1,
                included: bundleItems.filter((k) => access[k]).map((k) => sensitiveNames[k]),
                omitted: bundleItems.filter((k) => !access[k]).map((k) => sensitiveNames[k]),
            };
        }
    }

    class DesktopBoardHandler extends Handler {
        @param('tid', Types.ObjectId)
        @param('board', Types.String, true)
        async get(_domainId: string, tid: ObjectId, board = 'all') {
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            const tdoc = await ContestModel.get(this.domain._id, tid);
            if (!tdoc || !supportedRule(tdoc.rule) || !enabled(tdoc, 'board')) throw new NotFoundError('榜单未启用');
            if (!isDesk(this, tdoc) && !managesContest(this.user, tdoc)) this.checkPerm(PERM.PERM_EDIT_CONTEST);
            this.response.addHeader('Cache-Control', 'no-store');
            if (isPointsRule(tdoc.rule)) {
                checkPointsQuery(board, 'current');
                this.response.body = await readPoints(this, tdoc, 'board');
                return;
            }
            const [original, state] = await Promise.all([load(tdoc), dependencies.qualification(tdoc)]);
            this.response.body = { options: [{ id: 'current', name: '当前成绩' }], ...desktopStandings(original, state, board, await publication(tdoc)) };
        }
    }

    class ResultsExportHandler extends ResultsHandler {
        private async bundle(id: string) {
            const entry = await previews.findOne({ _id: id, ...this.recipient(), expires: { $gt: new Date() } });
            if (!entry) throw new ForbiddenError('请重新预览本场归档范围');
            try {
                chooseAccess(this.rights(), entry.access);
            } catch {
                throw new ForbiddenError('归档权限已变化，请重新预览');
            }
            await this.limitRate('hcb_bundle', 60, 4);
            if (entry.access.code) await this.limitRate('contest_code', 60, 10);
            const [source, state, jury] = await Promise.all([this.readSource(entry.snapshot, true), this.qualify(entry.access.dq), publication(this.tdoc)]);
            if (entry.version !== (state?.revision || 0)) {
                this.response.status = 409;
                this.response.body = { error: '参赛资格已变化，请重新生成归档预览' };
                return;
            }
            if (!sameJuryPublication(entry.jury, jury)) {
                this.response.status = 409;
                this.response.body = { error: '裁判暂缓状态已变化，请重新生成归档预览' };
                return;
            }
            const key = entry.domain + '/' + entry.tid;
            const checkRights = this.archiveGuard(entry.access);
            const checkAccess = async () => {
                await checkRights();
                if (!sameJuryPublication(jury, await publication(this.tdoc))) throw new ForbiddenError('裁判暂缓状态已变化，请重新生成归档预览');
            };
            auditBundleScope(this, entry.access);
            this.binary(
                contestBundle({
                    id: entry.tid,
                    snapshot: entry.snapshot,
                    source,
                    currentJury: jury,
                    access: entry.access,
                    checkAccess,
                    excluded: new Set(state?.active || []),
                    qualificationRevision: entry.version,
                    decisions: entry.access.dq ? state?.decisions || {} : undefined,
                    load: entry.access.code ? contestSources(this.tdoc) : undefined,
                    media: entry.access.recordings ? () => bundleMedia(ctx, key, source, entry.at) : undefined,
                }),
            );
            this.response.type = 'application/zip';
            this.response.disposition = 'attachment; filename="HCB-' + entry.tid + '-archive.zip"';
        }
        @param('format', Types.String)
        @param('board', Types.String, true)
        @param('source', Types.String, true)
        @param('mode', Types.String, true)
        async get(_domainId: string, format = '', board = 'all', source = 'current', mode = 'all') {
            if (isPointsRule(this.tdoc.rule)) {
                if (format !== 'standings' || mode !== 'all') throw new NotFoundError('IOI 支持导出当前得分榜');
                checkPointsQuery(board, source);
                await this.limitRate('xcpcio_results_export', 60, 20);
                const report = await readPoints(this, this.tdoc, 'results');
                const label = [...report.title.replace(/[\\/:*?"<>|\x00-\x1f]/gu, '-')].slice(0, 140).join('');
                const name = label + (report.rule === 'strictioi' ? '-严格IOI' : '-IOI') + (report.locked ? '-封榜' : '') + '-成绩.csv';
                this.binary(Buffer.from(pointsCsv(report.points)));
                this.response.type = 'text/csv; charset=utf-8';
                this.response.disposition = `attachment; filename="standings.csv"; filename*=UTF-8''${StorageService.encodeRFC5987ValueChars(name)}`;
                return;
            }
            if (format === 'bundle') return this.bundle(source);
            if (format === 'reconcile') {
                this.response.body = await reconcile.read(this.tdoc, this.reconciliationAccess());
                this.response.type = 'application/json';
                this.response.disposition = 'attachment; filename="HCB-' + this.tdoc.docId + '-reconcile.json"';
                return;
            }
            if (format !== 'standings' && format !== 'awards' && format !== 'cdp' && format !== 'code') throw new NotFoundError('未知的成绩导出格式');
            if (format === 'code') {
                if (!this.canArchive()) throw new ForbiddenError('没有本场比赛代码下载权限');
                if (!archiveModes.includes(mode as ArchiveMode)) throw new ValidationError('mode', '未知代码归档范围');
                await this.limitRate('contest_code', 60, 10);
            }
            await this.limitRate('xcpcio_results_export', 60, 20);
            const payload = await this.readSource(source, format === 'code');
            const group = boardOptions(payload).find((option) => option.id === board);
            if (!group) throw new NotFoundError('这个成绩版本没有所选分榜');
            const result = resultBoard(payload, board);
            const jury = await publication(this.tdoc);
            const state = settled(payload, jury) ? '最终' : '暂定';
            const label = [...`${this.tdoc.title}-${group.name}`.replace(/[\\/:*?"<>|\x00-\x1f]/gu, '-')].slice(0, 140).join('');
            if (format === 'code') {
                const check = this.archiveGuard({ code: true, recordings: false, dq: false });
                this.binary(codeArchive(payload, result, mode as ArchiveMode, contestSources(this.tdoc), check));
                this.response.type = 'application/zip';
                this.response.disposition = `attachment; filename="code.zip"; filename*=UTF-8''${StorageService.encodeRFC5987ValueChars(label + '-代码归档.zip')}`;
                return;
            }
            if (format === 'cdp') {
                const zipName = `${label}-${state}-CDP.zip`;
                this.binary(contestPackage(String(this.tdoc.docId), payload, result, jury));
                this.response.type = 'application/zip';
                this.response.disposition = `attachment; filename="cdp.zip"; filename*=UTF-8''${StorageService.encodeRFC5987ValueChars(zipName)}`;
                return;
            }
            const csv = format === 'standings' ? standingsCsv(result) : awardsCsv(result, payload);
            const name = `${label}-${state}${format === 'awards' ? '获奖名单' : '成绩'}.csv`;
            this.binary(Buffer.from(csv));
            this.response.type = 'text/csv; charset=utf-8';
            this.response.disposition = `attachment; filename="${format}.csv"; filename*=UTF-8''${StorageService.encodeRFC5987ValueChars(name)}`;
        }
    }

    ctx.Route('contest_hcb_desktop_board', '/contest/:tid/desktop-board', DesktopBoardHandler);
    ctx.Route('contest_xcpcio_results', '/contest/:tid/results', ResultsHandler);
    ctx.Route('hcb_reconcile', '/contest/:tid/results/reconcile', ReconciliationHandler);
    ctx.Route('hcb_bundle', '/contest/:tid/results/bundle', BundleHandler);
    ctx.Route('contest_xcpcio_results_export', '/contest/:tid/results/export/:format', ResultsExportHandler);
    ctx.i18n.load('zh', { contest_xcpcio_results: '成绩快照与导出', hcb_points_results: 'IOI 成绩与导出' });
    /** Capture the current results before a jury decision. */
    async function snapshotNow(tdoc: Tdoc, label: string, operator: number) {
        const id = resultKey(scopeFor(tdoc), `manual-${randomUUID()}`);
        await capture(tdoc, id, 'manual', { label, operator });
        return id;
    }
    return { snapshot: snapshotNow, list: (tdoc: Tdoc) => store.list(scopeFor(tdoc)) };
}
