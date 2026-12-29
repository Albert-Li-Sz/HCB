import type { Tdoc } from 'hydrooj';
import { preflight } from '../lib/preflight';
import { auditFilter, auditScopes } from '../lib/operation-audit';
import { changeProfile, enableFeature, featureState, namedPreset, type NamedPreset, type ProfileDocument } from '../lib/contest-features';
import { emergencyEntry, entryOf, nextEntry } from '../lib/contest-entry';
import { isScenarioId, scenarioEntry, scenarioPlan, scenarioState } from '../lib/contest-scenarios';
import { changesBetween, checkRevision, contestFields, editReason, RevisionConflict, revisions } from '../lib/contest-ops';
import { timeZone } from '../lib/time-zone';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Environment } from 'nunjucks';
import type { BoardData } from '../lib/board';
import type { BalloonSettings } from '../lib/balloons';
import { applyPreset, contestPhase, controlMedalCounts, patchBoard, presetChanges, presetIds, presetOf, presets, type PresetId } from '../lib/control';
import type { CaptureSettings } from '../lib/live/capture';
import { resolverCodeBase } from '../lib/resolver-data';
import { type BoardSettings, toScriptJson } from '../lib/settings';
import { centerListPath, createCenterPreview, hydroContestPath } from './center';

/**
 * Local preview of 赛事中控. The control page edits the preview's board settings (saved like the
 * settings page) and its own balloon and capture settings; `?phase=before|running|frozen|sealed|ended` sets the
 * contest's clock.
 */
export function createControlPreview(env: Environment, version: string, demo: () => BoardData,
    board: { get: () => BoardSettings; set: (settings: BoardSettings) => Promise<void> },
    modules: { balloons: { get(): BalloonSettings; save(patch: object): void }; capture: { get(): CaptureSettings; save(patch: object): void } },
    reactions?: ReturnType<typeof import('./reactions').createReactionsPreview>) {
    const codeBase = resolverCodeBase(version);
    const base = '/contest/demo';
    const center = createCenterPreview(env, base, codeBase, () => demo().contest.contest_name);
    let allowPrint = true;
    let unlocked = false;
    const entries: object[] = [];
    const custom: NamedPreset[] = [];
    let profile: ProfileDocument | undefined;
    let participation = entryOf(null);
    let outage = { ...nextEntry({}, { mode: 'cc', revision: 0 }), locked: true, canSwitch: true };
    let nextId = 1;
    const values = () => ({
        participation,
        board: board.get(), balloons: modules.balloons.get(), capture: modules.capture.get(), print: { allowPrint },
        reactions: { publicEnabled: !!reactions?.summary().publicEnabled }, unlock: { unlocked },
        features: { kind: profile?.kind || 'legacy', ...profile?.features },
        feature_preset: { presets: custom.map(p => p.name + ' ' + p.revision).join('、') },
    });

    const previewStart = Date.now();
    function times(phase: string) {
        const now = previewStart;
        const hour = 3600_000;
        const at = { before: now + hour, running: now - 2 * hour, frozen: now - 4.5 * hour, sealed: now - 6 * hour, ended: now - 6 * hour }[phase] ?? now - 2 * hour;
        return { beginAt: new Date(at), endAt: new Date(at + 5 * hour), lockAt: new Date(at + 4 * hour), unlocked: phase === 'ended' || unlocked };
    }

    function scenarioInput(contest: ReturnType<typeof times>, entry = participation) {
        return {
            contest: { ...contest, allowPrint, xcpcioProfile: profile, hcbEntry: entry },
            options: { canApply: true, relayAvailable: false, participantsEntered: !!entry.locked,
                capture: modules.capture.get(), balloonsEnabled: modules.balloons.get().enabled },
        };
    }

    function state(phase: string, entry = participation) {
        const settings = board.get();
        const balloons = modules.balloons.get(), capture = modules.capture.get();
        const contest = times(phase);
        const scenario = scenarioInput(contest, entry);
        return {
            services: { ...featureState(profile, custom, true), scenarios: scenarioState(scenario.contest, scenario.options) }, participation: entry,
            manager: true, canGrant: true, canInspectIncidents: true, fields: contestFields, canVerdict: true, systemAdmin: true,
            versions: Object.fromEntries(Object.entries(values()).map(([key, value]) => [key, revisions(value)])),
            contest: { title: demo().contest.contest_name, ...contest, phase: contestPhase(contest, Date.now()), allowPrint },
            preset: presetOf(settings, balloons), presets: presetIds.map((id) => ({ id, name: presets[id].name, changes: presetChanges(id, settings, balloons) })),
            board: {
                tieBreak: settings.tieBreak, ccpcBoard: settings.ccpcBoard, ignoreAfterAccept: settings.ignoreAfterAccept, autoUnfreezeMinutes: settings.autoUnfreezeMinutes, unfreezePolicy: settings.unfreezePolicy,
                medalCounts: controlMedalCounts(settings, demo()), podiumCounts: settings.podiumCounts,
                medals: settings.medals, medalBasis: settings.medalBasis, medalBase: settings.medalBase, medalRounding: settings.medalRounding, medalFixed: settings.medalFixed, honors: settings.honors,
                medalRanking: settings.medalRanking, medalSameScore: settings.medalSameScore, unofficialMedals: settings.unofficialMedals,
                podiumEnabled: settings.podiumEnabled, podiumBasis: settings.podiumBasis, podiumTie: settings.podiumTie, podiumNames: settings.podiumNames,
                firstSolve: settings.firstSolve, unofficialFirstSolve: settings.unofficialFirstSolve,
                schoolBoards: settings.schoolBoards, participationBoards: settings.participationBoards, manualBoards: settings.manualBoards.length,
                specialAwards: settings.specialAwards.length, publicAccess: settings.publicAccess, showIdentity: settings.showIdentity, ccsApi: settings.ccsApi,
            },
            balloons: { enabled: balloons.enabled, afterFreeze: balloons.afterFreeze, encourageCount: balloons.encourageCount, first: balloons.first, teamColors: balloons.teamColors, tickets: balloons.tickets.enabled },
            reactions: reactions?.summary(),
            capture: {
                clips: capture.recording.clips.enabled, archive: capture.recording.archive.enabled,
                enabled: capture.enabled, screenDuringContest: capture.screenDuringContest, webcam: capture.webcam,
                monitorOnly: capture.monitorOnly, allowBroadcast: capture.allowBroadcast,
            },
            links: {
                submit: entry.mode === 'web' ? base + '/submit-client' : null,
                settings: `${base}/xcpcio-settings`, board: `${base}/scoreboard/xcpcio-plus`, audience: `${base}/xcpcio-audience`, publicBoard: settings.publicAccess ? `${base}/xcpcio-public` : null,
                results: `${base}/results`, perspective: `${base}/perspective`, jury: `${base}/jury`, resolver: `${base}/resolver`, screens: `${base}/screens`, balloons: `${base}/balloons`,
                reactions: `${base}/reactions/manage`, live: `${base}/live`, capture: `${base}/live/capture`, presence: `${base}/presence`, monitor: `${base}/monitor`, overview: `${base}/overview`,
                desk: `${base}/clarification-desk`, seats: '/manage/xcpcio-users#seats', judges: '/manage/xcpcio-judges', printers: '/manage/xcpcio-printers', edit: `${base}/edit`,
            },
        };
    }

    const json = (response: ServerResponse, body: unknown, status = 200) => {
        response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
        return true;
    };

    async function operate(request: IncomingMessage) {
        let body = '';
        for await (const chunk of request) { body += chunk; if (body.length > 100000) throw new Error('请求过大'); }
        const input = JSON.parse(body || '{}');
        const { operation, payload: raw } = input;
        return { input, operation: String(operation), payload: JSON.parse(raw || '{}') as Record<string, unknown> };
    }

    // A dedicated preview clock keeps time changes out of the other demo pages.
    const clocks = ['before', 'frozen', 'running'].map(phase => {
        const { lockAt, ...bounds } = times(phase);
        return { phase, revision: 1, ...bounds, lockAt: lockAt as Date | null };
    });
    const handle = async (request: IncomingMessage, response: ServerResponse, url: URL) => {
        if (url.pathname === hydroContestPath || url.pathname === hydroContestPath + '/create'
            || url.pathname === base + '/control/center' || url.pathname === centerListPath
            || url.pathname === centerListPath + '/data' || url.pathname === centerListPath + '/host')
            return center(request, response, url);
        const phase = url.searchParams.get('phase') || 'running';
        const drill = url.searchParams.get('drill') === 'entry';
        const clock = url.searchParams.get('drill') === 'clock' ? clocks.find(c => c.phase === phase) : undefined;
        const query = drill ? '?drill=entry' : clock ? `?drill=clock&phase=${phase}` : url.searchParams.get('phase') ? `?phase=${phase}` : '';
        if (url.pathname === `${base}/control` && request.method === 'GET') {
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(env.render('xcpcio_control.html', {
                codeBase, tdoc: { title: demo().contest.contest_name },
                center: base + '/control/center?view=page' + (url.searchParams.get('role') === 'manager' ? '&role=manager' : ''),
                runtimeJson: toScriptJson({ timeZone: timeZone(), base: `${base}/control${query}`, dataUrl: `${base}/control/data${query}`, domainId: 'system', contestUrl: base }),
            }));
            return true;
        }
        if (url.pathname === `${base}/control/data`) {
            const source = state(phase, drill ? outage : participation);
            if (!clock) return json(response, source);
            const phaseNow = contestPhase(clock, Date.now());
            return json(response, {
                ...source, contest: { ...source.contest, ...clock, phase: phaseNow },
                schedule: { ...clock, version: String(clock.revision), entrants: 60, canAnnounce: true, freeze: true,
                    frozen: phaseNow === 'frozen', delay: phaseNow === 'before', extension: phaseNow === 'before' ? undefined : { entrants: 60 } },
            });
        }
        if (url.pathname === base + '/control/history') return json(response, { entries });
        if (url.pathname === base + '/control/audit') {
            const filter = auditFilter(Object.fromEntries(url.searchParams));
            const logs = entries.map((v, i) => ({
                ...(v as { at: Date; uid: number; action: string }), id: String(i), device:'Web · 本地预览',
                outcome:'ok', scope:'setup', status:200,
            })).filter(row => Object.entries(filter).every(([key, value]) => row[key as keyof typeof row] === value));
            return json(response, { entries:logs.slice(0,50), scopes:auditScopes, next:'' });
        }
        if (url.pathname === base + '/control/copy') {
            const source = { ...times(phase), title:demo().contest.contest_name, problems:demo().contest.problem_quantity };
            const targets = [{id:'1'.repeat(24),title:'已设置题单',beginAt:times('before').beginAt,problems:2},
                {id:'2'.repeat(24),title:'尚未设置题单',beginAt:times('before').beginAt,problems:0},
                {id:'3'.repeat(24),title:'同日另一场',beginAt:times('before').beginAt,problems:0}];
            if (request.method === 'GET') {
                const more = url.searchParams.get('after') === 'more';
                return json(response, { source,canCreate:true,targets:more ? targets.slice(2) : targets.slice(0,2),next:more?'':'more' });
            }
            const body = await operate(request);
            const data = body.input;
            if (data.action !== 'preview') return json(response, {error:'本地预览不创建或覆盖真实比赛'}, 409);
            const t = data.mode === 'existing' && targets.find(v => v.id === data.target);
            return json(response, {version:'preview-only',preview:{
                ...(t ? {...times('before'), ...t} : data), existing:!!t, reused:data.problems === true,
                problems:data.problems ? source.problems : t ? t.problems : 0,
                rooms:1,seats:demo().teams.length,boards:board.get().manualBoards.length,awards:0,omitted:0,
            }});
        }
        if (url.pathname === base + '/control/checks') {
            if (url.searchParams.get('view') === 'incident') {
                const timing = clock || times(phase);
                const mode = (drill ? outage : participation).mode;
                const active = mode === 'cc';
                return json(response, {
                    at: Date.now(), begin: +timing.beginAt, end: +timing.endAt, mode,
                    lock: timing.unlocked || !timing.lockAt ? null : +timing.lockAt,
                    pending: active ? 2 : 0, received: active ? 216 : 0, stations: active ? 113 : 0,
                    synced: active ? 110 : 0, waiting: active ? 1 : 0, offline: active ? 2 : 0,
                    attention: active ? [
                        {team: 13, seen: Date.now() - 150000, offline: true}, {team: 35, seen: Date.now() - 75000, offline: true},
                        {team: 36, seen: Date.now() - 9000, offline: false},
                    ] : [],
                });
            }
            const health = {
            checkedAt: Date.now(), roster: { count: demo().teams.length, missing: 1 },
            judges: { total: 2, online: 1 }, printers: 1, capture: { total: 3, online: 2 }, screens: { total: 2, online: 2 },
            capacity: { planned: 7000000000, free: 48000000000, low: false },
            recording: { missing: 0, gaps: 0 }, storage: 'untested', trial:'untested', review: { pending: phase === 'sealed' ? 1 : 0, holds: 0 },
            snapshots: { total: 1, afterEnd: ['ended', 'sealed'].includes(phase) ? 1 : 0 },
            };
            if (url.searchParams.get('view') !== 'full') return json(response, health);
            const count = demo().contest.problem_quantity;
            const capture = modules.capture.get(), balloons = modules.balloons.get();
            const report = preflight({ ...times(phase), allowPrint, pids:Array.from({length:count}, (_,i)=>i+1),
                xcpcioProfile:profile, hcbEntry:participation } as unknown as Tdoc, health as Parameters<typeof preflight>[1], {
                problems:count,settings:board.get(),staff:1,
                tickets:{enabled:balloons.enabled && balloons.tickets.enabled,delivery:balloons.enabled,available:1,blocked:0},
                capture:{ enabled:capture.enabled,recording:capture.recording.archive.enabled,relay:true,online:true,
                    standby:true,standbyOnline:false,warning:'备用线路离线' },
            });
            return json(response,{...health,report});
        }
        if (request.method !== 'POST' || url.pathname !== `${base}/control`) return false;
        try {
            const { operation, payload: { _reason, _versions, ...payload } } = await operate(request);
            if (operation === 'schedule' && clock) {
                if (!_reason || payload.version !== String(clock.revision)) throw Error('请刷新赛程并填写调整原因');
                if (payload.freezeMinutes !== undefined) {
                    const lockAt = payload.freezeMinutes ? new Date(+clock.endAt - Number(payload.freezeMinutes) * 60000) : null;
                    if (lockAt && !(+lockAt > +clock.beginAt && +lockAt < +clock.endAt)) throw Error('封榜时间超出赛程');
                    if (contestPhase(clock, Date.now()) === 'frozen' && (!lockAt || +lockAt > +clock.lockAt!) && !payload.confirmExposure)
                        throw Error('请先核对提前公开的成绩范围');
                    clock.lockAt = lockAt;
                } else {
                    const offset = Number(payload.delayMinutes || payload.extendMinutes) * 60000;
                    if (!(offset > 0 && Number.isFinite(+new Date(+clock.endAt + offset)))) throw Error('请填写有效分钟数');
                    if (payload.delayMinutes) {
                        clock.beginAt = new Date(+clock.beginAt + offset);
                        if (clock.lockAt) clock.lockAt = new Date(+clock.lockAt + offset);
                    }
                    clock.endAt = new Date(+clock.endAt + offset);
                }
                clock.revision++;
                return json(response, { ok: true, warning: '预览赛程已更新，未发送真实公告。' });
            }
            if (operation === 'emergency' && drill) {
                const next = emergencyEntry(outage, payload.mode, payload);
                if (payload.revision !== outage.revision) throw Error('入口已变化，请刷新');
                const choices = { rear: !!next.rear };
                const version = 'drill-' + outage.revision + JSON.stringify(choices);
                if (payload.preview === true) return json(response, {
                    version, ...choices, revision: outage.revision, mode: next.mode, attend: 120, machines: 113, agents: 0,
                    pending: 2, backlog: 3, cameras: outage.mode === 'cc' ? 110 : 0, expires: Date.now() + 180000,
                });
                if (!_reason || !payload.confirm || payload.version !== version) throw Error('请重新预览并填写切换原因');
                outage = { ...next, locked: true, canSwitch: true };
                return json(response, { ok: true, mode: outage.mode, revision: outage.revision });
            }
            const before = structuredClone(values());
            if (operation === 'contest_scenario') {
                const { id, version } = payload;
                if (!isScenarioId(id)) throw Error('请选择比赛场景');
                const scenario = scenarioInput(times(phase), drill ? outage : participation);
                const plan = scenarioPlan(scenario.contest, id, scenario.options);
                if (plan.blockers.length) throw new RevisionConflict(plan.blockers.join('。'));
                if (scenarioState(scenario.contest, scenario.options).version !== version)
                    throw new RevisionConflict('比赛配置有变化，请重新预览');
                const entry = scenarioEntry(scenario.contest, plan.entry);
                const change = changeProfile(profile, plan.profile as unknown as Record<string, unknown>);
                if (change.balloons !== undefined && change.balloons !== before.balloons.enabled)
                    modules.balloons.save({ enabled: change.balloons });
                if (change.print !== undefined) allowPrint = change.print;
                profile = { ...change.profile, revision: (profile?.revision ?? 0) + 1 };
                if (entry) participation = entry;
                const after = values();
                const changes = (['features', 'participation', 'print', 'balloons'] as const).flatMap(key => changesBetween(before[key], after[key]));
                if (changes.length) entries.unshift({ at: new Date(), action: '应用比赛场景', uid: 1, reason: editReason(_reason, '应用比赛场景'), changes });
                entries.length = Math.min(entries.length, 100);
                return json(response, { ok: true });
            }
            const editingProfile = operation === 'features' || operation === 'enable_feature';
            if (editingProfile && payload.revision !== (profile?.revision ?? 0))
                throw new RevisionConflict('比赛功能已被修改，请重新加载');
            const change = operation === 'features' ? changeProfile(profile, payload)
                : operation === 'enable_feature' ? enableFeature(profile, payload) : undefined;
            const intake = (['print', 'balloons'] as const).filter(key => change?.[key] !== undefined);
            const modulesChanged = change ? ['features' as const, ...intake]
                : (operation === 'preset' ? ['board', 'balloons'] : [operation]) as (keyof typeof before)[];
            for (const key of modulesChanged) {
                const version = (_versions as Record<string, unknown>)?.[key];
                if (change && key === 'features') continue;
                if (change && !version) throw new RevisionConflict(key === 'print' ? '缺少打印配置版本' : '缺少气球配置版本');
                if (before[key]) checkRevision(before[key], version);
            }
            if (operation === 'participation') {
                participation = nextEntry({ hcbEntry: participation }, payload);
            } else if (change) {
                if (change.balloons !== undefined && change.balloons !== before.balloons.enabled)
                    modules.balloons.save({ enabled: change.balloons });
                if (change.print !== undefined) allowPrint = change.print;
                profile = { ...change.profile, revision: (profile?.revision ?? 0) + 1 };
            } else if (operation === 'feature_preset') {
                const key = custom.findIndex(p => p.id === payload.id && p.revision === payload.revision);
                if (payload.action !== 'create' && key < 0) throw new Error('预设已变化');
                if (payload.action === 'delete') custom.splice(key, 1);
                else {
                    const preset = namedPreset(payload);
                    if (custom.some((p,i) => i !== key && p.name === preset.name)) throw new Error('当前域已有同名预设');
                    if (key < 0) custom.push({ id: 'custom-' + nextId++, ...preset, revision: 1 });
                    else custom[key] = { ...custom[key], ...preset, revision: custom[key].revision + 1 };
                }
            } else if (operation === 'board') await board.set(patchBoard(board.get(), payload));
            else if (operation === 'balloons') modules.balloons.save(payload);
            else if (operation === 'reactions') reactions?.setPublic(payload.enabled===true);
            else if (operation === 'capture') modules.capture.save(payload);
            else if (operation === 'print') allowPrint = payload.allowPrint === true;
            else if (operation === 'unlock') unlocked = true;
            else if (operation === 'preset') {
                const id = payload.id as PresetId;
                if (!presetIds.includes(id)) throw new Error('未知的赛制');
                await board.set(applyPreset(board.get(), id));
                try { modules.balloons.save(presets[id].balloons); }
                catch (error) { await board.set(before.board); throw error; }
            } else throw new Error('未知操作');
            const after = values();
            const changes = modulesChanged.flatMap(key => changesBetween(before[key], after[key]));
            if (changes.length) entries.unshift({ at: new Date(), action: '工作台设置', uid: 1, reason: editReason(_reason, '工作台快捷设置'), changes });
            entries.length = Math.min(entries.length, 100);
            return json(response, { ok: true, revision: profile?.revision });
        } catch (error) {
            return json(response, { error: error instanceof Error ? error.message : '请求无效' }, (error as { status?: number }).status || 400);
        }
    };
    return Object.assign(handle, { doc: () => ({ xcpcioProfile: profile }) });
}
