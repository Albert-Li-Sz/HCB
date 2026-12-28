import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Environment } from 'nunjucks';
import type { SiteAction, SiteData, SitePlan } from '../lib/contest-site-types';
import { SiteError } from '../lib/contest-sites';
import { editSitePlan } from '../lib/site-planning';

// Use the real editor and planner. This local fixture never issues a grant or contacts a live contest.
export function createSitePreview(env: Environment, base: string, codeBase: string) {
    const title = '大学生程序设计竞赛 · 校园选拔赛';
    const scope = { contest: true, siteIds: [] };
    const names = new Map([[-101, '星河队'], [-102, '长风队'], [-103, '北斗队'], [-104, '远山队']]);
    const roster = new Map([...names.keys()].map(uid => [uid, [] as number[]]));
    let plan: SitePlan = {
        _id: 'system/demo', domain: 'system', tid: 'demo', revision: 1, admins: [], onlineGroups: ['网络赛选手'],
        registrationDeadline: Math.floor(Date.now() / 60000) * 60000 + 86400000, invitedTeams: [],
        sites: [
            { id: 'main', name: '体育馆', admins: [], groups: [], recording: 'accepted', printEnabled: true,
                sections: ['A', 'B'].map(code => ({ code, name: code + ' 区', kind: 'onsite', policy: 'agent', capacity: 20 })) },
            { id: 'remote', name: '网络考点', admins: [], groups: [], recording: 'off',
                sections: [{ code: 'R', name: '网络预选', kind: 'online', policy: 'cc', capacity: 100 }] },
        ],
        assignments: [...names.keys()].map((uid, i) => ({ uid, kind: i === 3 ? 'online' : 'onsite',
            siteId: i === 3 ? 'remote' : 'main', section: ['A', '', '', 'R'][i], version: 1 })),
    };
    const templates: SiteData['templates'] = [];
    return async function handle(request: IncomingMessage, response: ServerResponse, url: URL) {
        const path = base + '/sites';
        if (request.method === 'GET' && url.pathname === path + '/room') {
            // Only the local preview replaces the loopback transport. No seat, IP or ticket is persisted.
            const html = await readFile(join(__dirname, '../submit-client/room.html'), 'utf8');
            const demo = await readFile(join(__dirname, 'room-demo.html'), 'utf8');
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
                .end(html.replace('</main>', () => demo + '</main>').replace('return fetch(path, options);', 'return previewRequest(path, body);'));
            return true;
        }
        if (url.pathname !== path && url.pathname !== path + '/data') return false;
        if (request.method === 'GET' && url.pathname === path) {
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
                env.render('hcb_sites.html', { base, codeBase, tdoc: { title }, siteDemo: true }));
            return true;
        }
        const send = (status: number, value: unknown) => {
            response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value));
            return true;
        };
        if (request.method === 'POST') {
            try {
                let body = '';
                for await (const chunk of request) {
                    body += chunk;
                    if (body.length > 512000) return send(413, { error: '设置过大' });
                }
                const input: SiteAction = JSON.parse(body);
                if (input.revision !== plan.revision) throw new SiteError('请刷新后再试', 409);
                if (input.action === 'save-template') {
                    templates.push({ id: crypto.randomUUID(), name: input.name, canRemove: true,
                        sites: plan.sites.map(({ name, sections }) => ({ name, sections: structuredClone(sections) })) });
                } else if (input.action === 'remove-template') {
                    const index = templates.findIndex(t => t.id === input.id);
                    if (index >= 0) templates.splice(index, 1);
                } else plan = editSitePlan(plan, scope, input, roster);
            } catch (error) {
                return send(error instanceof SiteError ? error.status : 400, { error: (error as Error).message });
            }
        }
        const { assignments, ...settings } = plan;
        return send(200, { ...settings, scope, title, allowTeam: true, enabled: true, locked: false, rule: 'acm', templates,
            groups: ['校内选手', '网络赛选手'], services: { presence: true, submit: true, capture: true, print: true },
            roster: assignments.map(row => ({ ...row, name: names.get(row.uid)! })) } satisfies SiteData);
    };
}
