import type { Receipt } from './cc-receipts';

interface Run { uid: number; pid: number; status: number; score?: number }
interface Submission extends Run { _id: { toString(): string; getTimestamp(): Date } }
interface Team {
    uid: number;
    members?: number[];
    journal?: (Omit<Run, 'uid'> & { rid: { toString(): string } })[];
}
type Acknowledgement = Pick<Receipt, 'team' | 'state' | 'created' | 'rid' | 'link'>;
type Issue = { area: 'CC' | '计分'; team: number; pid?: number; at?: number; problem: string };
type Contest = { beginAt: Date; endAt: Date; pids: number[] };
const judging = new Set<number>([0, 20, 21, 22]);

/** Join by the exact record bound before Hydro's insert. Never guess from close
 * timestamps, matching code, a team's last submission or a public verdict. */
export function reconcileSubmissions(contest: Contest, teams: Team[], records: Submission[], receipts: Acknowledgement[]) {
    const roster = new Map(teams.map(t => [t.uid, new Set([t.uid, ...t.members || []])]));
    const byId = new Map(records.map(r => [String(r._id), r]));
    const journal = new Map<string, Run>();
    const issues: Issue[] = [];
    const problemIds = new Set(contest.pids);
    const counted = (pid: number, at: number) => problemIds.has(pid) && at >= +contest.beginAt && at < +contest.endAt;
    for (const t of teams) {
        // Hydro replaces a run on rejudge. As on the board, the latest
        // journal item wins within a team. Cross-team duplicates are errors.
        for (const j of t.journal || []) {
            const key = String(j.rid);
            const prior = journal.get(key);
            if (prior && prior.uid !== t.uid) issues.push({ area: '计分', team: t.uid, pid: j.pid, problem: '同一提交计入多队' });
            journal.set(key, { uid: t.uid, pid: j.pid, status: j.status, score: j.score });
        }
    }
    const matched = new Set<string>();
    const linked = new Set<string>();
    const cc = { total: receipts.length, matched: 0, pending: 0, recoverable: 0, rejected: 0, other: 0 };
    for (const r of receipts) {
        const key = String(r.link?.rid || r.rid || '');
        const run = byId.get(key);
        const warn = (problem: string) => issues.push({ area: 'CC', team: r.team, at: +r.created, pid: r.link?.pid, problem });
        const duplicate = !!key && linked.has(key);
        if (key) linked.add(key);
        if (r.state === 'rejected') {
            cc.rejected++;
            if (run) warn('拒收后仍有记录');
            continue;
        }
        if (r.state === 'pending') cc.pending++;
        if (!key) warn(r.state === 'pending' ? '待查收，未绑定记录' : '旧回执缺少核对编号');
        else if (!run) warn('找不到对应的 Hydro 记录');
        else if (duplicate) warn('多个回执指向同一提交');
        else if (r.rid && r.rid !== key) warn('回执编号与绑定记录不一致');
        else if (!roster.get(r.team)?.has(run.uid) || (r.link && (r.link.uid !== run.uid || r.link.pid !== run.pid)))
            warn('提交人、队伍或题目不符');
        else {
            matched.add(key);
            if (r.state === 'pending') {
                cc.recoverable++;
                warn('已入库，等待 CC 查收');
            } else cc.matched++;
        }
    }
    // Browser and Agent submissions legitimately have no CC acknowledgement.
    cc.other = records.length - matched.size;
    const grades = { total: records.length, matched: 0, waiting: 0, outside: 0, missing: 0, different: 0, orphan: 0 };
    for (const r of records) {
        const at = +r._id.getTimestamp();
        const j = journal.get(String(r._id));
        if (!counted(r.pid, at)) {
            grades.outside++;
            continue;
        }
        const warn = (problem: string) => issues.push({ area: '计分', team: j?.uid ?? r.uid, at, pid: r.pid, problem });
        if (judging.has(r.status)) {
            grades.waiting++;
            warn('仍在评测');
        } else if (!j) {
            grades.missing++;
            warn('成绩流水缺少提交');
        } else if (!roster.get(j.uid)?.has(r.uid) || j.pid !== r.pid || j.status !== r.status ||
            (typeof j.score === 'number' && j.score !== r.score)) {
            grades.different++;
            warn('成绩流水与评测记录不一致');
        } else grades.matched++;
    }
    for (const [id, j] of journal) {
        if (byId.has(id) || !problemIds.has(j.pid)) continue;
        grades.orphan++;
        issues.push({ area: '计分', team: j.uid, pid: j.pid, problem: '成绩流水对应记录已缺失' });
    }
    return { cc, grades, issues };
}

type PrintRow = { owner: number; status: string; docId: { toString(): string } };
type PrintLink = { uid: number; taskId?: string; created: Date };
export function reconcilePrint(rows: PrintRow[], links: PrintLink[] = []) {
    const tasks = new Map(rows.map(r => [String(r.docId), r.owner]));
    const used = new Set<string>();
    const pending: { uid: number; task?: string; state: string; at?: number }[] = rows.filter(r => r.status !== 'printed').map(r => ({
        uid: r.owner, task: String(r.docId),
        state: ({ pending: '排队中', printing: '打印中', failed: '失败' } as Record<string, string>)[r.status] || '待查',
    }));
    const printed = rows.length - pending.length;
    for (const link of links) {
        const { uid, taskId: task, created } = link;
        const state = !task ? '尚未分配任务号' : !tasks.has(task) ? '未查到对应任务' :
            tasks.get(task) !== uid ? '任务账号不符' : used.has(task) ? '多份回执指向同一任务' : '';
        if (state) pending.push({ uid, task, at: +created, state });
        else used.add(task!);
    }
    // Web and older clients create legitimate jobs without a CC receipt.
    return { total: rows.length, printed, receipts: links.length, matched: used.size, other: rows.length - used.size, pending };
}
