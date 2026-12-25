import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { Environment } from 'nunjucks';
import { archiveModes, codeArchive, type ArchiveMode } from '../lib/code-archive';
import { contestPackage } from '../lib/cdp';
import type { BoardData } from '../lib/board';
import { resolverCodeBase } from '../lib/resolver-data';
import { resultsPage, snapshotOption } from '../lib/results-page';
import { ResultsStore, type SnapshotReason } from '../lib/results-store';
import { awardsCsv, boardOptions, resultBoard, settled, standingsCsv, type ResultsData } from '../lib/results';
import { bundleItems, chooseAccess, contestBundle, sensitiveNames, type BundleAccess } from '../lib/contest-bundle';
import type { BoardSettings } from '../lib/settings';
import { previewDatabase } from './resolver-memory-db';

export function createResultsPreview(env: Environment, version: string, db = previewDatabase().db,
    feature: (key: 'archive' | 'resolver') => boolean = () => true) {
    const scope = { domainId: 'preview', contestId: 'demo' };
    const contestUrl = '/contest/demo';
    const base = `${contestUrl}/results`;
    const store = new ResultsStore(db);
    const previews = new Map<string, { snapshot:string; access:BundleAccess; expires:number }>();
    let id = 0;
    const feedback = new Map<string, Record<string, unknown>>();

    function current(data: BoardData, settings: BoardSettings): ResultsData {
        const beginAt = data.contest.start_time * 1000;
        const endAt = data.contest.end_time * 1000;
        return {
            data, settings, at: Math.max(Date.now(), endAt + 30_000), beginAt, endAt, lockAt: null, unlocked: true,
            problemIds: Array.from({ length: data.contest.problem_quantity }, (_, index) => 100 + index),
            coaches: { '1': ['示例教练'] },
        };
    }

    async function capture(data: ResultsData, reason: SnapshotReason, key: string, label?: string) {
        await store.save(scope, { _id: key, reason, label, eventAt: new Date(data.at) }, async () => data);
    }

    async function handle(request: IncomingMessage, response: ServerResponse, url: URL, data: BoardData, settings: BoardSettings) {
        if (url.pathname === base + '/reconcile') {
            const send = (data: object, status = 200) => {
                response.writeHead(status, { 'Content-Type':'application/json','Cache-Control':'no-store' }).end(JSON.stringify(data));
                return true;
            };
            if (request.method === 'POST') {
                let body = '';
                for await (const chunk of request) {
                    body += chunk;
                    if (body.length > 10000) return send({}, 400);
                }
                const fields = JSON.parse(body);
                const id = fields.id || randomUUID(), old = feedback.get(id);
                if (fields.action !== 'report' || !fields.title?.trim() || (fields.closed && !fields.retest?.trim())
                    || (fields.id && (!old || old.version !== fields.version))) return send({}, 400);
                if (feedback.size >= 100 && !old) feedback.delete([...feedback.keys()][0]);
                feedback.set(id, { ...fields, id, version: Number(old?.version || 0) + 1, at: Date.now() });
                return send({ saved: true, id });
            }
            const now = current(data, settings);
            const total = data.submissions.length;
            return send({ at: Date.now(), contest: 'demo', teams: data.teams.length, ended: true, frozen: false, holds: 0,
                cc: { total, matched: total - 1, pending: 1, recoverable: 1, rejected: 0, other: 0 },
                grades: { total, matched: total, waiting: 0, outside: 0 },
                issues: [{ area: 'CC', team: 2, pid: 100, at: now.endAt - 89000, problem: '已入库，等待 CC 查收' }],
                print: { total: 8, printed: 8, receipts: 6, matched: 6, other: 2, pending: [] }, reports: [...feedback.values()].reverse(),
                recording: { checkedUntil: now.endAt, missing: 1, tracks: data.teams.map((t, i) => ({
                    teamUid: Number(t.team_id), stream: 'screen', firstStart: now.beginAt, lastEnd: now.endAt, restoredMs: i ? 0 : 5000,
                    missingMs: i ? 0 : 8500, gaps: i ? [] : [{ from: now.beginAt + 55000, to: now.beginAt + 63500 }],
                })) },
                activity: [{ team: 1, counts: { enter: 1, gap: 1, recovered: 1, exit: 1 }, recent: [
                    { at: now.beginAt - 10000, kind: 'enter' }, { at: now.beginAt + 55000, kind: 'gap', detail: '屏幕中断' },
                    { at: now.beginAt + 68500, kind: 'recovered', detail: '屏幕中断', duration: 13500 },
                    { at: now.endAt + 5000, kind: 'exit' },
                ] }],
            });
        }
        if (url.pathname !== base && !url.pathname.startsWith(`${base}/export/`) && url.pathname !== base+'/bundle') return false;
        const now = current(data, settings);
        const legacy = 'demo-manual-snapshot';
        await capture({
            ...now, at: now.endAt + 5000,
            data: { ...data, submissions: data.submissions.map((run, index) => index === 2 ? { ...run, status: 'WRONG_ANSWER' } : run) },
        }, 'manual', legacy, '示例快照');

        if (request.method === 'POST' && url.pathname === base) {
            let body = '';
            for await (const chunk of request) {
                body += chunk;
                if (body.length > 1000) throw new Error('快照名称过长');
            }
            const label = new URLSearchParams(body).get('snapshotName')?.trim().slice(0, 80);
            const key = `manual-${++id}`;
            await capture(now, 'manual', key, label);
            response.writeHead(303, { Location: `${base}?saved=1&before=${key}` }).end();
            return true;
        }

        async function read(source: string) {
            if (source === 'current') return now;
            const loaded = await store.read(scope, source);
            if (!loaded) throw new Error('快照不存在');
            return loaded;
        }

        const selectedBoard = url.searchParams.get('board') || 'all';
        if (url.pathname === base+'/bundle' && request.method === 'POST') {
            let body = '';
            for await (const chunk of request) {
                body += chunk;
                if (body.length > 2000) throw Error('归档选择过长');
            }
            const { action, source, choice } = JSON.parse(body);
            if (action !== 'preview') throw Error('请先预览');
            const access = chooseAccess({code:true,dq:true,recordings:false},choice);
            const snapshot = source === 'current' ? await store.pin(scope,now) : source;
            const payload = await read(snapshot);
            const id = randomUUID();
            const expires = Date.now()+600_000;
            for (const [key,item] of previews) if (Date.now() >= item.expires || previews.size >= 100) previews.delete(key);
            previews.set(id,{snapshot,access,expires});
            response.writeHead(200, {'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({
                id,snapshot,expires,at:payload.at,final:settled(payload),teams:payload.data.teams.length,boards:boardOptions(payload).length,
                included:bundleItems.filter(k=>access[k]).map(k=>sensitiveNames[k]),
                omitted:bundleItems.filter(k=>!access[k]).map(k=>sensitiveNames[k]),
            }));
            return true;
        }
        if (url.pathname === base+'/export/bundle') {
            const entry = previews.get(url.searchParams.get('source') || '');
            if (!entry || Date.now() >= entry.expires) {
                response.writeHead(403).end('请重新预览归档');
                return true;
            }
            const source = await read(entry.snapshot);
            const file = contestBundle({
                ...entry, source, id:scope.contestId, excluded:new Set(), qualificationRevision:0, decisions:{},
                load:async ids => new Map(ids.map(id => [id,async () => ({data:Buffer.from('// 示例提交 '+id),extension:'cpp'})])),
            });
            response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="bundle.zip"', 'Cache-Control': 'no-store' });
            file.on('error', () => response.destroy()).pipe(response);
            response.on('close', () => file.destroy());
            return true;
        }
        if (url.pathname.startsWith(`${base}/export/`)) {
            const format = url.pathname.slice(`${base}/export/`.length);
            const source = await read(url.searchParams.get('source') || 'current');
            if (!boardOptions(source).some((option) => option.id === selectedBoard)) throw new Error('快照没有所选分榜');
            const projected = resultBoard(source, selectedBoard);
            if (format === 'code') {
                const mode = url.searchParams.get('mode') || 'all';
                if (!archiveModes.includes(mode as ArchiveMode)) throw new Error('归档范围无效');
                response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="code.zip"', 'Cache-Control': 'no-store' });
                codeArchive(source, projected, mode as ArchiveMode, async ids => new Map(ids.map(id =>
                    [id, async () => ({ data: Buffer.from('// 示例提交 ' + id), extension: 'cpp' })]))).pipe(response);
                return true;
            }
            if (format === 'cdp') {
                response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="cdp.zip"', 'Cache-Control': 'no-store' })
                    .end(contestPackage(scope.contestId, source, projected));
                return true;
            }
            const csv = format === 'awards' ? awardsCsv(projected, source) : standingsCsv(projected);
            response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${format}.csv"`, 'Cache-Control': 'no-store' }).end(csv);
            return true;
        }

        const beforeId = url.searchParams.get('before') || '';
        const afterId = url.searchParams.get('after') || 'current';
        const model = resultsPage({
            tdoc: { title: data.contest.contest_name }, canArchive: feature('archive'), archiveEnabled: feature('archive'),
            canManageFeatures: true, resolverEnabled: feature('resolver'), canSeeDecisions: true, codeBase: resolverCodeBase(version), contestUrl, submissionsUrl: '/record/',
            selectedBoard, options: [{ id: 'current', name: '当前成绩' }, ...(await store.list(scope)).map(snapshotOption)],
            exportSource: afterId === 'current' ? await store.pin(scope, now) : afterId,
            beforeId, afterId, before: beforeId ? await read(beforeId) : undefined, after: await read(afterId),
            allRows: url.searchParams.get('filter') === 'all', saved: url.searchParams.get('saved') === '1',
        });
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(env.render('xcpcio_results.html', model));
        return true;
    }

    return {
        handle,
        unlock: (data: BoardData, settings: BoardSettings) => capture(current(data, settings), 'unlock', 'demo-unlock'),
    };
}
