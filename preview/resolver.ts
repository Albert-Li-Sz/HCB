import { playbackTopic } from '../lib/display-sync';
import { displays, watchDisplay } from './display';
import { ResolverOpenings } from '../lib/resolver-opening';
import { imageBytes } from '../lib/screens-data';
import type { ContestLinks } from '../lib/links';
import { ResolverPhotos, photoUrl } from '../lib/resolver-photos';
import { ceremonyScript } from '../lib/ceremony';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Environment } from 'nunjucks';
import type { BoardData } from '../lib/board';
import { resultBoard, unsetAwards } from '../lib/results';
import { ResultsStore } from '../lib/results-store';
import type { BoardSettings } from '../lib/settings';
import { toScriptJson } from '../lib/settings';
import { defaultResolverConfig, parseResolverConfig, prepareResolver, verifyPreview, ResolverError, resolverBoards, resolverCodeBase } from '../lib/resolver-data';
import { ResolverRecreateRequired, ResolverSessions } from '../lib/resolver-sessions';
import { previewDatabase } from './resolver-memory-db';

export function createResolverPreview(env: Environment, logoNames: Record<string, string>, version: string, db = previewDatabase().db, links?: ContestLinks, resultsEnabled = () => true) {
    const codeBase = resolverCodeBase(version);
    const photos = new ResolverPhotos(db);
    const openings = new ResolverOpenings(db);
    const photoBase = '/d/system/contest/demo/resolver';
    const key = 'system/demo';
    links?.add({ id: 'resolver-photos', label: '滚榜队伍照片', status: () => photos.status(key), revoke: () => photos.rotate(key) });
    const sessions = new ResolverSessions(db);
    const base = '/contest/demo/resolver';
    const scope = { domainId: 'system', contestId: 'demo', ownerId: 1 };
    return async (request: IncomingMessage, response: ServerResponse, url: URL, data: BoardData, settings: BoardSettings) => {
        if (url.pathname.startsWith(photoBase + '/opening/')) {
            const photo = await openings.get(key, url.pathname.slice((photoBase + '/opening/').length));
            if (photo) response.writeHead(200, { 'Content-Type': photo.mime }).end(imageBytes(photo.data));
            else response.writeHead(404).end();
            return true;
        }
        if (url.pathname.startsWith(photoBase + '/photos/')) {
            const id = url.pathname.split('/').pop()?.match(/^([0-9a-f]{32})\.jpg$/)?.[1];
            if (url.searchParams.get('check') === '1') {
                const valid = !!id && !!await photos.exists(key, id);
                response.writeHead(valid ? 200 : 404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ valid }));
                return true;
            }
            const photo = id && await photos.get(key, id);
            if (!photo) response.writeHead(404).end();
            else response.writeHead(200, { 'Content-Type': photo.mime, 'Cache-Control': 'no-store' }).end(imageBytes(photo.data));
            return true;
        }
        if (!url.pathname.startsWith(base)) return false;
        response.setHeader('Cache-Control', 'no-store');
        const json = (value: unknown, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
        try {
            const source = url.searchParams.get('source') || '';
            const fixed = source ? await new ResultsStore(db).read({ domainId: 'preview', contestId: 'demo' }, source) : null;
            if (source && !fixed) throw new ResolverError('成绩版本不存在或已过期', 404);
            if (fixed) ({ data, settings } = fixed);
            const ended = fixed ? fixed.at >= fixed.endAt : url.searchParams.get('running') !== '1';
            const results = fixed || { data, settings, problemIds: Array.from({ length: data.contest.problem_quantity }, (_, i) => i + 1),
                beginAt: data.contest.start_time * 1000, endAt: data.contest.end_time * 1000, lockAt: null, unlocked: ended, at: Date.now(), coaches: {} };
            const boards = resolverBoards(data, settings, true);
            const defaults = defaultResolverConfig(settings, ended);
            defaults.boardId = url.searchParams.get('board') || 'all';
            let body: Record<string, any> = {};
            if (request.method === 'POST') {
                let text = '';
                for await (const chunk of request) {
                    text += chunk;
                    if (text.length > (['/photos', '/opening'].includes(url.pathname.slice(base.length)) ? 1500000 : 16000)) throw new ResolverError('请求内容过大');
                }
                body = JSON.parse(text || '{}');
            }
            if (url.pathname === base + '/opening' && request.method === 'POST') {
                json({ url: await openings.save(key, photoBase, body.image) });
            } else if (url.pathname === base + '/photos' && request.method === 'POST') {
                const uid = String(body.uid);
                if (!data.teams.some(t => t.team_id === uid)) throw new ResolverError('未知队伍');
                if (body.image) json({ url: photoUrl(photoBase, await photos.put(key, uid, body.image, 1)) });
                else { await photos.delete(key, uid); json({ url: null }); }
            } else if (url.pathname === base && request.method === 'GET') {
                response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(env.render('xcpcio_resolver_config.html', {
                    exportSource: encodeURIComponent(source || 'current'), resultsEnabled: resultsEnabled(), canManageFeatures: true,
                    tdoc: { title: data.contest.contest_name }, assetBase: '/hydro-resolver', codeBase, settingsUrl: '/contest/demo/xcpcio-settings', contestUrl: '/contest/demo/scoreboard/xcpcio-plus',
                    runtimeJson: toScriptJson({
                        base, query: url.search, contestUrl: '/contest/demo/scoreboard/xcpcio-plus', title: data.contest.contest_name,
                        initialStats: {
                            teamCount: data.teams.length,
                            officialCount: data.teams.filter((team) => !team.group.includes('unofficial')).length,
                            problemCount: data.contest.problem_quantity,
                        },
                        opening: await openings.url(key, photoBase), photos: await photos.urls(key, photoBase), teams: data.teams.map(t => ({ uid: t.team_id, name: t.name, account: `team${t.team_id}` })),
                        boards, ended, source, sourceAt: results.at, unsetAwards: unsetAwards(results, 'all'), config: defaults, sessionDays: 0, durationSeconds: data.contest.end_time - data.contest.start_time,
                        contestFreezeAtSeconds: Number(data.contest.frozen_time) > 0
                            ? data.contest.end_time - data.contest.start_time - Number(data.contest.frozen_time) : null,
                    }),
                }));
            } else if (url.pathname === `${base}/sessions` && request.method === 'GET') {
                json({ sessions: await sessions.list(scope) });
            } else if ([`${base}/sessions`, `${base}/preview`].includes(url.pathname) && request.method === 'POST') {
                const input = JSON.parse(body.config);
                const board = boards.find((item) => item.id === input?.boardId);
                const config = parseResolverConfig(input, defaultResolverConfig({ ...settings, medals: board?.medals || settings.medals }, ended));
                const payload = prepareResolver(data, boards, config, {
                    contestId: 'demo', opening: await openings.url(key, photoBase), photos: await photos.urls(key, photoBase), ended, capturedAt: new Date(), logoNames, result: resultBoard(results, config.boardId),
                });
                if (url.pathname.endsWith('/preview')) json({ version: payload.version, game: payload.game, config: payload.config, overview: payload.overview });
                else {
                    verifyPreview(payload, body.version);
                    const session = await sessions.create(scope, payload);
                    json({ id: session._id, url: `${base}/sessions/${session._id}`, overview: session.overview });
                }
            } else {
                const match = /^\/sessions\/([a-f\d-]+)(?:\/(data|playback|delete|script))?$/.exec(url.pathname.slice(base.length));
                if (!match) throw new ResolverError('Not found', 404);
                const operation = match[2];
                const session = !operation ? await sessions.header(scope, match[1])
                    : await sessions.get(scope, match[1], operation === 'delete' && request.method === 'POST');
                if (!operation && request.method === 'GET') {
                    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(env.render('xcpcio_resolver_play.html', {
                        tdoc: { title: session.overview.title }, codeBase, configUrl: base, scriptUrl: `${base}/sessions/${session._id}/script`, runtimeJson: toScriptJson({
                            id: session._id, controlToken: session.controlToken, screensUrl: '/contest/demo/screens',
                            base: `${base}/sessions/${session._id}`, rehearsal: session.config?.rehearsal,
                        }),
                    }));
                } else if (operation === 'script' && request.method === 'GET') {
                    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(env.render('xcpcio_resolver_script.html', {
                        tdoc: { title: session.overview.title }, codeBase, playUrl: `${base}/sessions/${session._id}`, script: ceremonyScript(await sessions.read(session)),
                    }));
                } else if (operation === 'delete' && request.method === 'POST') {
                    await sessions.remove(session);
                    displays.publish(playbackTopic('system/demo', session._id));
                    json({ deleted: true });
                } else {
                    sessions.checkToken(session, request.headers['x-resolver-control']);
                    if (operation === 'data' && request.method === 'GET') {
                        json({ ...(await sessions.read(session)).game, playback: sessions.playback(session), overview: session.overview });
                    } else if (operation === 'playback' && request.method === 'GET') {
                        if (request.headers['x-hcb-watch'] === '1') return watchDisplay(response, [playbackTopic('system/demo', session._id)]);
                        json({ playback: sessions.playback(session) });
                    }
                    else if (operation === 'playback' && request.method === 'POST') {
                        const result = await sessions.move(session, body.index, body.revision);
                        if (result.status === 200) displays.publish(playbackTopic('system/demo', session._id));
                        json(result, result.status);
                    } else throw new ResolverError('Method not allowed', 405);
                }
            }
        } catch (error) {
            if (error instanceof ResolverRecreateRequired && url.pathname.endsWith('/data')) json({ notice: error.message });
            else json({ error: error instanceof Error ? error.message : 'Invalid request' }, error instanceof ResolverError ? error.status : 400);
        }
        return true;
    };
}
