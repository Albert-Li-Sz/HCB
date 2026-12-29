import http from 'node:http';
import { enabled, routeAllowed } from '../lib/contest-features';
import fs from 'node:fs/promises';
import path from 'node:path';
import nunjucks from 'nunjucks';
import { migrateBoards, enhanceBoard, reservedBoardNames } from '../lib/board';
import { checkBoardNames, defaultSettings, normalizeSettings, pruneMembers, toScriptJson } from '../lib/settings';
import { resolverCodeBase } from '../lib/resolver-data';
import { displaySpecialAwards } from '../lib/special-awards';
import { scoreData } from '../lib/qualification';
import { demoData, demoRoster } from '../test/fixture';
import { defaultProfileFields, rosterFields } from '../lib/roster';
import { teamData, venueData, wideData } from '../preview/fixtures';
import { ContestLinks } from '../lib/links';
import { createResolverPreview } from '../preview/resolver';
import { createScreensPreview } from '../preview/screens';
import { createLivePreview } from '../preview/live';
import { createMonitorPreview } from '../preview/monitor';
import { createPresencePreview } from '../preview/presence';
import { createOverviewPreview } from '../preview/overview';
import { createResultsPreview } from '../preview/results';
import { createJuryPreview } from '../preview/jury';
import { applyJury } from '../lib/jury';
import { createCcsPreview, previewCcsId } from '../preview/ccs';
import { createSitePreview } from '../preview/sites';
import { createSubmitPreview } from '../preview/submit';
import { schoolLogos } from '../lib/school-logos';
import { createManagePreview } from '../preview/manage';
import { createPrintersPreview } from '../preview/printers';
import { createBalloonsPreview } from '../preview/balloons';
import { createClarificationPreview } from '../preview/clarification-desk';
import { previewDatabase } from '../preview/resolver-memory-db';
import { createReactionsPreview } from '../preview/reactions';
import { contestFields, revisions } from '../lib/contest-ops';
import { createControlPreview } from '../preview/control';
import { centerListPath } from '../preview/center';
import { beforeContestBoard, dropAfterAccept, hideProblemLabels } from '../lib/ccpc-board';

async function main() {
const root = path.resolve(__dirname, '..');
// XCPCIO_PREVIEW_STATE lets the UI smoke test keep its saves out of the developer's own preview state.
const statePath = process.env.XCPCIO_PREVIEW_STATE || path.join(root, 'preview-state.json');
let settings = normalizeSettings({ ...defaultSettings, publicAccess: true, showIdentity: true, manualOnly: true, manualBoards: [] });
try { settings = migrateBoards(normalizeSettings(JSON.parse(await fs.readFile(statePath, 'utf8'))), demoData().teams); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}
const env = new nunjucks.Environment(new nunjucks.FileSystemLoader([path.join(root, 'templates'), path.join(root, 'preview/templates')]), { autoescape: true });
env.addGlobal('global', { Hydro: { version: { 'ui-default': 'preview' } } });
const logoNames: Record<string, string> = Object.create(null);
const pluginVersion = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version;
// Resolver and screen previews share one in-memory store so the audience screen can follow a session.
const previewMemory = previewDatabase();
const previewDb = previewMemory.db;
const logos = schoolLogos(previewDb);
Object.assign(logoNames, (await logos.registry()).names);
const demoLinks = new ContestLinks();
const resolverPreview = createResolverPreview(env, logoNames, pluginVersion, previewDb, demoLinks, (): boolean => enabled(controlPreview.doc(), 'results'));
const reactionsPreview = createReactionsPreview(env, pluginVersion);
const screensPreview = createScreensPreview(env, logoNames, pluginVersion, previewDb, () => clarificationPreview.announcements().map((item) => ({
    subject: item.subject, text: item.content, at: item.docId.getTimestamp().getTime(),
})), reactionsPreview.visible, reactionsPreview.layouts, demoLinks, reactionsPreview.playSample,
(type): boolean => routeAllowed(controlPreview.doc(), 'screen/view/' + type));
const monitorPreview = createMonitorPreview(env, pluginVersion, demoData);
const overviewPreview = createOverviewPreview(env, pluginVersion);
const resultsPreview = createResultsPreview(env, pluginVersion, previewDb, (key): boolean => enabled(controlPreview.doc(), key));
const managePreview = createManagePreview(env, pluginVersion, demoLinks, logos, logoNames);
const presencePreview = createPresencePreview(env, pluginVersion, demoData, managePreview.collect, demoLinks);
// 气球配送 tickets print on the receipt printers of the print servers preview, which takes them from it.
const balloonsPreview = createBalloonsPreview(env, pluginVersion, demoData, () => printersPreview.receiptPrinters());
const printersPreview = createPrintersPreview(env, pluginVersion, demoData, () => balloonsPreview.receipts);
const livePreview = createLivePreview(env, logoNames, pluginVersion, demoData, () => settings, reactionsPreview,
    (key): boolean => enabled(controlPreview.doc(), key));
const clarificationPreview = createClarificationPreview(env, pluginVersion, (text) => {
    livePreview.hub.tickerMessage.createTemporaryFromInput({ type: 'text', part: 'long', periodMs: 30_000, text }, 5 * 60_000);
});
let settingsRevision = 0;
const saveState = async (next: typeof settings) => {
    await fs.writeFile(`${statePath}.tmp`, JSON.stringify(next, null, 2));
    await fs.rename(`${statePath}.tmp`, statePath);
    settings = next;
    settingsRevision++;
};
const controlPreview = createControlPreview(env, pluginVersion, demoData, { get: () => settings, set: saveState },
    { balloons: balloonsPreview.settings, capture: livePreview.captureSettings }, reactionsPreview);
const base = '/contest/demo';
let unlocked = false;
const boardUrl = `${base}/scoreboard/xcpcio-plus`;
const settingsUrl = `${base}/xcpcio-settings`;
const audienceUrl = base + '/xcpcio-audience';
const previewStart = Math.floor(Date.now() / 1000) + 3600;
const publicUrl = `${base}/xcpcio-public`;
const data = demoData();
let venue: ReturnType<typeof venueData> | undefined;
const sitePreview = createSitePreview(env, base, resolverCodeBase(pluginVersion));
const submitPreview = await createSubmitPreview(env, data.contest.contest_name, process.env.XCPCIO_PREVIEW_SUBMIT_IP);
const teams = demoRoster();
const juryPreview = createJuryPreview(env, pluginVersion, data);
const ccsPreview = createCcsPreview(data, () => settings, juryPreview.state, previewMemory);
const manifest = JSON.parse(await fs.readFile(path.join(root, 'public/hydro-xcpcio/manifest.json'), 'utf8'));
const defaults = { process: { env: {} }, UiContext: { cdn_prefix: '/' }, assetBase: manifest.base, tdoc: { title: data.contest.contest_name } };
const contentTypes: Record<string, string> = { '.webp': 'image/webp', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.gif': 'image/gif', '.html': 'text/html', '.json': 'application/json', '.txt': 'text/plain' };
const server = http.createServer(async (request, response) => {
    try {
        const url = new URL(request.url || '/', 'http://localhost');
        if (process.env.HCB_UI_SMOKE === '1' && request.method === 'GET' && url.pathname === '/hcb-desktop') {
            // Presentation only. No session, credentials or grant is created by the preview server.
            const page = '/hcb-desktop';
            const dark = url.searchParams.has('dark');
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(
                env.render('xcpcio_desktop.html', {
                    ...defaults, page, codeBase: resolverCodeBase(pluginVersion), domain: 'system', user: '比赛工作人员',
                    handler: { user: { theme: dark ? 'dark' : 'default' } }, done: url.searchParams.get('done'),
                    active: [{ id: 'demo', ip: '192.0.2.10', createdLabel: '10:00', expiresLabel: '18:00' }],
                }));
            return;
        }
        if(process.env.HCB_UI_SMOKE === '1' && url.pathname === '/hcb-desktop/picture') {
            if(request.method === 'POST') response.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({contest:'demo'}));
            else response.writeHead(200,{'Content-Type':'text/html;charset=utf-8'}).end(
                env.render('xcpcio_desktop_picture.html',{modulePath:toScriptJson(resolverCodeBase(pluginVersion)+'/js/hydro-capture-viewer.js')})
                  .replace("'/d/'+encodeURIComponent(grant.domain)+'/contest/'+grant.contest",JSON.stringify(base)));
            return;
        }
        if (url.pathname.startsWith(base + '/') && !routeAllowed(controlPreview.doc(), url.pathname.slice(base.length + 1))) {
            response.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: '本场比赛未启用此功能' }));
            return;
        }
        const fixture = url.searchParams.get('fixture');
        const displayData = fixture === 'dq' ? scoreData(data, { revision: 1, excluded: new Set(['1', '4']) }, true) : fixture === 'wide' ? wideData() : fixture === 'team' ? teamData() : fixture === 'venue' ? (venue ??= venueData()) : data;
        const audience = url.pathname === audienceUrl || (url.pathname === boardUrl && url.searchParams.get('view') === 'audience');
        const before = url.searchParams.get('before') === '1' && (audience || url.pathname === publicUrl);
        const manager = url.searchParams.get('view') === 'manager';
        const displayDefaults = { ...defaults, hideSubmissions: before || url.searchParams.get('running') === '1',  tdoc: { title: displayData.contest.contest_name } };
        const boardResponse = () => {
            if (before) {
                const roster = beforeContestBoard(displayData, settings);
                roster.contest.start_time = previewStart;
                roster.contest.end_time = previewStart + 18000;
                return displaySpecialAwards(enhanceBoard(roster, settings, { identity: settings.showIdentity }), settings, false, false);
            }
            // As index.ts applyBoardRules: ?running=1 is before the freeze, where the CCPC board hides labels.
            // 裁判操作 apply to the demo contest's board as in Hydro (realtime is the staff view).
            const judged = displayData === data ? applyJury(displayData, juryPreview.state(), juryPreview.pids, audience || url.searchParams.get('realtime') !== 'true') : displayData;
            let shown = settings.ignoreAfterAccept ? dropAfterAccept(judged) : judged;
            if (settings.ccpcBoard.enabled && url.searchParams.get('running') === '1' && url.searchParams.get('frozen') !== '1') shown = hideProblemLabels(shown, settings.ccpcBoard);
            const board = enhanceBoard(shown, settings, { identity: settings.showIdentity });
            return displaySpecialAwards(board, settings, url.searchParams.get('running') !== '1', url.searchParams.get('frozen') === '1');
        };
        const fixtureQuery = ['dq', 'wide', 'team', 'venue'].includes(fixture || '') ? `&fixture=${fixture}` : '';
        const boardQuery = fixtureQuery + ['before', 'running', 'frozen'].filter((key) => url.searchParams.get(key) === '1').map((key) => `&${key}=1`).join('');
        if (await sitePreview(request, response, url)) return;
        if (await submitPreview.handle(request, response, url)) return;
        if (await reactionsPreview.handle(request, response, url)) return;
        if (await ccsPreview.handle(request, response, url)) return;
        if (await resolverPreview(request, response, url, displayData, settings)) return;
        if (await screensPreview(request, response, url, displayData, settings)) return;
        if (await livePreview.handle(request, response, url)) return;
        if (await monitorPreview(request, response, url)) return;
        if (await presencePreview(request, response, url)) return;
        if (await overviewPreview(request, response, url)) return;
        if (url.pathname === '/contest/demo/perspective') {
            // 选手视角 picker; in Hydro the choice opens Hydro's own contest pages as that team (lib/perspective.ts).
            if (request.method === 'POST') { response.writeHead(303, { Location: '/contest/demo/scoreboard/xcpcio-plus' }).end(); return; }
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(env.render('xcpcio_perspective.html', {
                tdoc: { title: displayData.contest.contest_name }, codeBase: resolverCodeBase(pluginVersion), contestUrl: '/contest/demo',
                runtimeJson: toScriptJson({ teams: displayData.teams.map((team) => ({ uid: Number(team.team_id), name: team.name, school: team.organization || '' })) }),
            })); return;
        }
        if (await resultsPreview.handle(request, response, url, displayData, settings)) return;
        if (await juryPreview.handle(request, response, url)) return;
        if (await printersPreview(request, response, url)) return;
        if (await balloonsPreview.handle(request, response, url)) return;
        if (await clarificationPreview.handle(request, response, url)) return;
        if (await managePreview(request, response, url)) return;
        if (await controlPreview(request, response, url)) return;
        if (request.method === 'POST' && url.pathname === settingsUrl) {
            let body = '';
            for await (const chunk of request) { body += chunk; if (body.length > 1000000) throw new Error('设置内容过大'); }
            const input = JSON.parse(new URLSearchParams(body).get('config') || 'null');
            if (input.baseVersion !== undefined && input.baseVersion !== String(settingsRevision)) {
                response.writeHead(409, { 'Content-Type': 'text/plain; charset=utf-8' }).end('设置已更新，请重新加载后核对再保存。');
                return;
            }
            const next = pruneMembers(normalizeSettings({ ...input, manualOnly: true }), new Set(data.teams.map((team) => team.team_id)));
            checkBoardNames(next, reservedBoardNames(data.teams, next));
            await saveState(next);
            await ccsPreview.sync();
            ccsPreview.app.writer.touch(`system/${previewCcsId}`);
            response.writeHead(303, { Location: `${settingsUrl}?saved=1` }).end(); return;
        }
        // Hydro's 解除封榜 (operation=unlock on the native scoreboard route), back to the board like this.back().
        if (request.method === 'POST' && url.pathname === `${base}/scoreboard`) {
            unlocked = true;
            await resultsPreview.unlock(displayData, settings);
            response.writeHead(303, { Location: request.headers.referer || boardUrl }).end(); return;
        }
        if (request.method !== 'GET') { response.writeHead(405).end(); return; }
        if (url.pathname === '/api/board') {
            response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(boardResponse())); return;
        }
        if (url.pathname === settingsUrl) {
            const boardEnabled = routeAllowed(controlPreview.doc(), 'scoreboard/xcpcio-plus');
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(env.render('xcpcio_plus_settings.html', {
                codeBase: resolverCodeBase(pluginVersion),
                ...defaults, contestUrl: base, boardEnabled, boardUrl, publicUrl, audienceUrl, controlUrl: `${base}/control`, ccsUrl: `/d/system/ccsapi/contests/${previewCcsId}`, replacementEnabled: true,
                resolverUrl: routeAllowed(controlPreview.doc(), 'resolver') ? `${base}/resolver` : null,
                screensUrl: routeAllowed(controlPreview.doc(), 'screens') ? `${base}/screens` : null,
                settingsJson: toScriptJson({ settings, boardEnabled, fields: contestFields, versions: revisions(settings), baseVersion: String(settingsRevision), teams, filterFields: rosterFields(teams, defaultProfileFields) }),
            })); return;
        }
        if (url.pathname === `${base}/scoreboard` && settings.replaceNative) {
            response.writeHead(302, { Location: `${settings.publicAccess ? publicUrl : boardUrl}${url.search}` }).end(); return;
        }
        if (url.pathname === boardUrl && !audience && !manager && settings.publicAccess && url.searchParams.get('realtime') !== 'true') {
            response.writeHead(302, { Location: `${publicUrl}${url.search}` }).end(); return;
        }
        if (url.pathname === publicUrl) {
            if (!settings.publicAccess) { response.writeHead(404).end('Public scoreboard is disabled'); return; }
            if (['true', '1', 'on'].includes(url.searchParams.get('realtime') || '')) { response.writeHead(403).end('Realtime results require authorization'); return; }
            if (url.searchParams.get('json') === 'true' || request.headers.accept?.includes('application/json')) {
                response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(boardResponse())); return;
            }
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(env.render('xcpcio_plus_board.html', {
                ...displayDefaults, ...manifest, settingsUrl: null, audienceUrl: audienceUrl + boardQuery.replace(/^&/, '?'),
                runtimeJson: toScriptJson({ dataSource: `${publicUrl}?json=true${boardQuery}#allInOne=true`, refreshInterval: 5000 }),
            })); return;
        }
        if (url.pathname === boardUrl || url.pathname === audienceUrl) {
            if (url.searchParams.get('json') === 'true' || request.headers.accept?.includes('application/json')) {
                response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(boardResponse())); return;
            }
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(env.render('xcpcio_plus_board.html', {
                ...displayDefaults, ...manifest, settingsUrl: audience ? null : settingsUrl,
                audienceUrl: audience ? null : audienceUrl + boardQuery.replace(/^&/, '?'), perspectiveUrl: audience ? null : "/contest/demo/perspective", managerUrl: audience ? `${boardUrl}?view=manager${boardQuery}` : null,
                hideSubmissions: before || (audience && url.searchParams.get('running') === '1'),
                unlock: audience || unlocked ? null : { url: `${base}/scoreboard`, ready: true },
                runtimeJson: toScriptJson({ dataSource: `${audience ? audienceUrl : boardUrl}?json=true${audience ? '' : '&view=manager'}${boardQuery}#allInOne=true`, refreshInterval: 5000 }),
            })); return;
        }
        if (url.pathname.startsWith('/hydro-xcpcio/') || url.pathname.startsWith('/hydro-resolver/') || url.pathname.startsWith('/hydro-live/')) {
            const publicRoot = path.join(root, 'public');
            const file = path.resolve(publicRoot, `.${decodeURIComponent(url.pathname)}`);
            if (!file.startsWith(`${publicRoot}${path.sep}`)) { response.writeHead(403).end(); return; }
            const body = await fs.readFile(file);
            response.writeHead(200, { 'Content-Type': contentTypes[path.extname(file)] || 'application/octet-stream' }).end(body); return;
        }
        if (url.pathname === '/theme-preview.css') {
            response.writeHead(302, { Location: '/preview-hydro/theme.css' }).end();
            return;
        }
        if (url.pathname.startsWith('/preview-hydro/')) {
            const previewRoot = path.join(root, 'preview/hydro');
            const file = path.resolve(previewRoot, `.${decodeURIComponent(url.pathname.slice('/preview-hydro'.length))}`);
            if (!file.startsWith(`${previewRoot}${path.sep}`)) { response.writeHead(403).end(); return; }
            response.writeHead(200, { 'Content-Type': contentTypes[path.extname(file)] || 'application/octet-stream' }).end(await fs.readFile(file)); return;
        }
        if (url.pathname === '/') { response.writeHead(302, { Location: boardUrl }).end(); return; }
        response.writeHead(404).end('Not found');
    } catch (error) {
        response.writeHead((error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 400, { 'Content-Type': 'text/plain; charset=utf-8' }).end(error instanceof Error ? error.message : 'Invalid request');
    }
});
livePreview.attach(server, [printersPreview.upgrade]);
server.on('close', () => { void ccsPreview.close(); });
const port = Number(process.env.XCPCIO_PREVIEW_PORT || 18900);
server.listen(port, '127.0.0.1', () => console.log(`Preview: http://127.0.0.1:${port}${boardUrl}\n办赛中心（模拟数据） http://127.0.0.1:${port}${centerListPath}\nSettings: http://127.0.0.1:${port}${settingsUrl}\nSites: http://127.0.0.1:${port}${base}/sites\nLive: http://127.0.0.1:${port}${base}/live`));
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
