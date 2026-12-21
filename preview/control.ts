import type { Tdoc } from 'hydrooj';
import { preflight } from '../lib/preflight';
import { auditFilter, auditScopes } from '../lib/operation-audit';
import { featureState, namedPreset, parseProfile, type NamedPreset, type ProfileDocument } from '../lib/contest-features';
import { entryOf, nextEntry } from '../lib/contest-entry';
import { changesBetween, checkRevision, contestFields, editReason, revisions } from '../lib/contest-ops';
import { timeZone } from '../lib/time-zone';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Environment } from 'nunjucks';
import type { BoardData } from '../lib/board';
import type { BalloonSettings } from '../lib/balloons';
import { contestPhase, controlMedalCounts, patchBoard, presetChanges, presetIds, presetOf, presets, type PresetId } from '../lib/control';
import type { CaptureSettings } from '../lib/live/capture';
import { resolverCodeBase } from '../lib/resolver-data';
import { type BoardSettings, toScriptJson } from '../lib/settings';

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
    let allowPrint = true;
    let unlocked = false;
    const entries: object[] = [];
    const custom: NamedPreset[] = [];
    let profile: ProfileDocument | undefined;
    let participation = entryOf(null);
    let nextId = 1;
    const values = () => ({
        participation,
        board: board.get(), balloons: modules.balloons.get(), capture: modules.capture.get(), print: { allowPrint },
        reactions: { publicEnabled: !!reactions?.summary().publicEnabled }, unlock: { unlocked },
        features: { kind: profile?.kind || 'legacy', ...profile?.features },
        feature_preset: { presets: custom.map(p => p.name + ' ' + p.revision).join('、') },
    });

    function times(phase: string) {
        const now = Date.now();
        const hour = 3600_000;
        const at = { before: now + hour, running: now - 2 * hour, frozen: now - 4.5 * hour, sealed: now - 6 * hour, ended: now - 6 * hour }[phase] ?? now - 2 * hour;
        return { beginAt: new Date(at), endAt: new Date(at + 5 * hour), lockAt: new Date(at + 4 * hour), unlocked: phase === 'ended' || unlocked };
    }

    function state(phase: string) {
        const settings = board.get();
        const balloons = modules.balloons.get(), capture = modules.capture.get();
        const contest = times(phase);
        return {
            services: featureState(profile, custom, true), participation,
            manager: true, canGrant: true, fields: contestFields, canVerdict: true, systemAdmin: true,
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
            capture: { clips:capture.recording.clips.enabled, archive:capture.recording.archive.enabled, enabled: capture.enabled, screenDuringContest: capture.screenDuringContest, webcam: capture.webcam },
            links: {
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

    const handle = async (request: IncomingMessage, response: ServerResponse, url: URL) => {
        const phase = url.searchParams.get('phase') || 'running';
        const query = url.searchParams.get('phase') ? `?phase=${phase}` : '';
        if (url.pathname === `${base}/control` && request.method === 'GET') {
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(env.render('xcpcio_control.html', {
                codeBase, tdoc: { title: demo().contest.contest_name },
                runtimeJson: toScriptJson({ timeZone: timeZone(), base: `${base}/control${query}`, dataUrl: `${base}/control/data${query}`, domainId: 'system', contestUrl: base }),
            }));
            return true;
        }
        if (url.pathname === `${base}/control/data`) return json(response, state(phase));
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
                tickets:{enabled:balloons.enabled && balloons.tickets.enabled,available:1,blocked:0},
                capture:{ enabled:capture.enabled,recording:capture.recording.archive.enabled,relay:true,online:true,
                    standby:true,standbyOnline:false,warning:'备用线路离线' },
            });
            return json(response,{...health,report});
        }
        if (request.method !== 'POST' || url.pathname !== `${base}/control`) return false;
        try {
            const { operation, payload: { _reason, _versions, ...payload } } = await operate(request);
            const before = structuredClone(values());
            const modulesChanged = (operation === 'preset' ? ['board', 'balloons'] : operation === 'features' ? ['balloons', 'print', 'features'] : [operation]) as (keyof typeof before)[];
            for (const key of modulesChanged) if (before[key]) checkRevision(before[key], (_versions as Record<string, unknown>)?.[key]);
            if (operation === 'participation') {
                participation = nextEntry({ hcbEntry: participation }, payload);
            } else if (operation === 'features') {
                if (payload.revision !== (profile?.revision ?? 0)) throw new Error('功能已变化，请刷新');
                const proposed = parseProfile(payload);
                modules.balloons.save({ enabled: proposed.features.balloons });
                allowPrint = proposed.features.print;
                profile = { ...proposed, revision: (profile?.revision || 0) + 1 };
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
                await board.set(patchBoard(board.get(), presets[id].board as Record<string, unknown>));
                try { modules.balloons.save(presets[id].balloons); }
                catch (error) { await board.set(before.board); throw error; }
            } else throw new Error('未知操作');
            const after = values();
            const changes = modulesChanged.flatMap(key => changesBetween(before[key], after[key]));
            if (changes.length) entries.unshift({ at: new Date(), action: '工作台设置', uid: 1, reason: editReason(_reason, '工作台快捷设置'), changes });
            entries.length = Math.min(entries.length, 100);
            return json(response, { ok: true });
        } catch (error) {
            return json(response, { error: error instanceof Error ? error.message : '请求无效' }, (error as { status?: number }).status || 400);
        }
    };
    return Object.assign(handle, { doc: () => ({ xcpcioProfile: profile }) });
}
