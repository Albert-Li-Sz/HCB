import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Environment } from 'nunjucks';
import type { BoardData } from '../lib/board';
import { emptyJury, JuryError, readHold, readReason, verdictChoices, type JuryState } from '../lib/jury';
import { resolverCodeBase } from '../lib/resolver-data';
import { toScriptJson } from '../lib/settings';

const verdictNames: Record<number, string> = { 1: 'CORRECT', 2: 'WRONG_ANSWER', 3: 'TIME_LIMIT_EXCEEDED', 4: 'MEMORY_LIMIT_EXCEEDED', 5: 'OUTPUT_LIMIT_EXCEEDED',
    6: 'RUNTIME_ERROR', 7: 'COMPILATION_ERROR', 8: 'JUDGEMENT_FAILED', 10: 'JUDGEMENT_FAILED', 30: 'REJECTED', 31: 'PRESENTATION_ERROR' };

/** 裁判操作 in the preview: the demo contest's problems are 100, 101 and 102; the demo password is `preview`. */
export function createJuryPreview(env: Environment, version: string, data: BoardData) {
    const contestUrl = '/contest/demo';
    const base = contestUrl + '/jury';
    const pids = Array.from({ length: data.contest.problem_quantity }, (_, index) => 100 + index);
    const duration = data.contest.end_time - data.contest.start_time;
    const state: JuryState = emptyJury();
    const sent = new Map<string, number>();
    const log: { action: string; text: string; reason: string; operator: string; at: Date; rid: string | null }[] = [];
    const label = (pid: number) => String.fromCharCode(65 + pids.indexOf(pid));
    const clock = (seconds: number) => `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}`;
    const json = (response: ServerResponse, body: unknown, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));

    async function handle(request: IncomingMessage, response: ServerResponse, url: URL) {
        if (url.pathname !== base && url.pathname !== `${base}/data`) return false;
        try {
            if (request.method === 'POST') {
                let body = '';
                for await (const chunk of request) body += chunk;
                const { operation, payload: raw } = JSON.parse(body) as { operation: string; payload: string };
                const payload = JSON.parse(raw || '{}') as Record<string, unknown>;
                const note = (action: string, text: string, reason: string, rid: string | null = null) => log.unshift({ action, text, reason, operator: 'admin', at: new Date(), rid });
                if (operation === 'hold') {
                    const hold = readHold(payload, pids, duration);
                    state.holds.push({ id: randomUUID(), ...hold, by: 1, at: Date.now() });
                    note('hold', `${label(hold.pid)} 题自 ${clock(hold.since)} 起暂缓公布`, hold.reason);
                } else if (operation === 'release') {
                    const reason = readReason(payload.reason);
                    const list = state.holds;
                    const index = list.findIndex((item) => item.id === payload.id);
                    if (index < 0) throw new JuryError('已经处理过了');
                    list.splice(index, 1);
                    note(operation, '恢复公布', reason);
                } else if (operation === 'review' || operation === 'correction') {
                    const hold = state.holds.find(item => item.id === payload.id);
                    if (!hold) throw new JuryError('请核对暂缓记录');
                    if (operation === 'correction') {
                        if (payload.confirm !== true || !payload.text) throw new JuryError('请填写更正');
                        note('correction', label(hold.pid) + ' 题全场更正', String(payload.text));
                    } else {
                        const all = data.submissions.filter(s => s.problem_id === pids.indexOf(hold.pid) && s.timestamp >= hold.since * 1000);
                        const eligible = all.filter(s => s.status !== 'PENDING' && s.status !== 'FROZEN');
                        const selected = eligible.filter(s => payload.mode === 'all' || (s.status === 'CORRECT') === (payload.mode === 'accepted'));
                        const version = hold.id + '-' + payload.mode;
                        if (payload.preview) {
                            json(response, { mode: payload.mode, count: selected.length, accounts: new Set(selected.map(s => s.team_id)).size,
                                accepted: selected.filter(s => s.status === 'CORRECT').length, waiting: all.length - eligible.length,
                                total: all.length, version, through: null });
                            return true;
                        }
                        if (payload.confirm !== true || version !== payload.version) throw new JuryError('请先预览范围');
                        sent.set(hold.id, selected.length);
                        note('review', label(hold.pid) + ' 题重测 · 已送评 ' + selected.length + ' 份', readReason(payload.reason));
                    }
                } else if (operation === 'verdict') {
                    if (payload.password !== 'preview') throw new JuryError('密码错误', 403);
                    const reason = readReason(payload.reason);
                    const run = data.submissions.find((item) => item.submission_id === payload.rid);
                    const status = Number(payload.status);
                    if (!run || !verdictChoices.some(([code]) => code === status)) throw new JuryError('提交或结果无效');
                    const before = run.status;
                    run.status = verdictNames[status];
                    note('verdict', `${String.fromCharCode(65 + run.problem_id)} 题提交 ${run.submission_id}：${before} → ${run.status}`, reason, run.submission_id);
                } else throw new JuryError('未知的操作');
                json(response, { ok: true });
                return true;
            }
            if (url.pathname === base) {
                response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(env.render('xcpcio_jury.html', {
                    tdoc: { title: data.contest.contest_name }, contestUrl, codeBase: resolverCodeBase(version), canVerdict: true,
                    runtimeJson: toScriptJson({ base, dataUrl: `${base}/data`, recordBase: '/record/', verdicts: verdictChoices, canVerdict: true }),
                }));
                return true;
            }
            const names = new Map(data.teams.map((team) => [team.team_id, team.name]));
            json(response, {
                duration, canReview: true, canPublish: true, frozen: true, problems: pids.map((pid) => ({ pid, label: label(pid) })),
                holds: state.holds.map((hold) => ({ ...hold, label: label(hold.pid), operator: 'admin',
                    current: { version: '5e0a554db470' }, statement: 'ad54942c56c2', waiting: 0,
                    batch: sent.has(hold.id) ? { total: sent.get(hold.id), sent: sent.get(hold.id), done: true, skipped: 0 } : null })),
                submissions: [...data.submissions].sort((a, b) => b.timestamp - a.timestamp).map((run) => ({
                    rid: run.submission_id, team: names.get(run.team_id), teamId: run.team_id, label: String.fromCharCode(65 + run.problem_id), time: Math.floor(run.timestamp / 1000), status: run.status,
                })),
                log,
            });
        } catch (error) {
            if (!(error instanceof JuryError)) throw error;
            json(response, { error: { message: error.message } }, error.status);
        }
        return true;
    }

    return { handle, state: () => state, pids };
}
