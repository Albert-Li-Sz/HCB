import { SubmitError } from './submit';

export type Participation = { mode: 'web' | 'cc'; editor: 'both' | 'internal'; revision: number; epoch?: number; locked?: boolean; cliSubmit?: boolean; cliPrint?: boolean; rear?: boolean; warmup?: number; retention?: string; contact?: string };
const fallback: Participation = { mode: 'web', editor: 'both', revision: 0 };
export function entryOf(doc: unknown): Participation {
    const entry = (doc as { hcbEntry?: Participation } | null)?.hcbEntry || fallback;
    // Old contests can still have the original 'file' or 'internal' setting.
    return entry.mode === 'cc' ? { ...entry, editor: 'internal' } : entry;
}

export function nextEntry(doc: unknown, input: Record<string, unknown>): Participation {
    const current = entryOf(doc);
    if (current.locked) throw new SubmitError('已有队伍正式入场，参赛方式已锁定', 409);
    if (input.revision !== current.revision) throw new SubmitError('参赛方式已更新，请重新加载后核对', 409);
    const { mode, editor } = input;
    if ((mode !== 'web' && mode !== 'cc') || (editor !== undefined && editor !== 'paste' && editor !== 'both' && editor !== 'internal' && editor !== 'file'))
        throw new SubmitError('请核对参赛方式和代码来源');
    const result: Participation = { mode, editor: mode === 'cc' ? 'internal' : 'both', revision: current.revision + 1 };
    if (mode === 'cc') {
        for (const key of ['cliSubmit', 'cliPrint', 'rear'] as const) {
            const value = input[key] === undefined ? current[key] : input[key];
            if (value !== undefined && typeof value !== 'boolean') throw new SubmitError(key === 'rear' ? '后置机位设置无效' : '命令行授权无效');
            if (value) result[key] = true;
        }
        if (input.warmup != null && input.warmup !== '') {
            if (!Number.isSafeInteger(input.warmup) || Number(input.warmup) < 1) throw new SubmitError('请填写公开自测题的数字编号');
            result.warmup = Number(input.warmup);
        }
        for (const name of ['retention', 'contact'] as const) {
            const value = input[name];
            if (value == null || value === '') continue;
            if (typeof value !== 'string' || value.length > 160 || /[\u0000-\u001f]/.test(value)) throw new SubmitError('保留期限和求助方式各限 160 字');
            if (value.trim()) result[name] = value.trim();
        }
    }
    return result;
}

export function entryMatch(doc: unknown) {
    const { revision } = entryOf(doc);
    return { 'hcbEntry.revision': revision || { $exists: false }, 'hcbEntry.locked': { $ne: true } };
}

// Only a whole-contest handover invalidates web seat bindings. Preserve bindings
// for ordinary pre-contest edits and for contests created before this field existed.
export function entryEpoch(doc: unknown) {
    const { epoch } = entryOf(doc);
    return epoch ? { epoch } : {};
}

export function currentEpoch(doc: unknown) {
    return { epoch: entryOf(doc).epoch || { $exists: false } };
}

export function sameEntry(doc: unknown, credential: { epoch?: number }) {
    return (entryOf(doc).epoch || 0) === (credential.epoch || 0);
}

export function emergencyEntry(current: Participation, mode: unknown, choices: Record<string, unknown> = {}): Participation {
    if (!current.locked || (mode !== 'cc' && mode !== 'web') || mode === current.mode)
        throw new SubmitError('参赛入口已变化，请重新核对切换目标', 409);
    const revision = current.revision + 1;
    // Never silently renew CLI, rear-camera or trial authorizations. Only carry
    // forward organizer contact and retention notices, not an old consent.
    const next: Participation = { mode, editor: mode === 'cc' ? 'internal' : 'both', revision, epoch: revision, locked: true,
        ...(current.contact ? { contact: current.contact } : {}),
        ...(current.retention ? { retention: current.retention } : {}) };
    for (const key of ['cliSubmit', 'cliPrint', 'rear'] as const) {
        if (choices[key] === undefined || choices[key] === false) continue;
        if (mode !== 'cc' || choices[key] !== true) throw new SubmitError('请核对本次 CC 入场的命令行和后置机位设置');
        next[key] = true;
    }
    return next;
}

export function contestantPath(path: string, tid: unknown) {
    const clean = path.split('?')[0].replace(/^\/d\/[^/]+/, '');
    const hit = /^\/contest\/([\da-f]{24})\/(problems?|file|print|api\/printing\/team|machine|agent|submit-client|presence\/beat|live-capture\/me|code)(?:\/|$)/i.exec(clean);
    if (hit) return hit[1].toLowerCase();
    if (/^\/(?:p\/|record(?:-conn)?\/?$)/i.test(clean) && /^[\da-f]{24}$/i.test(String(tid))) return String(tid).toLowerCase();
    return null;
}

export const objectIdPattern = /^[a-f0-9]{24}$/;
export function submissionKey(domain: string, tid: string, team: number, nonce: unknown, uid = team) {
    if (typeof nonce !== 'string' || !/^[a-f0-9]{32}$/.test(nonce)) throw new SubmitError('提交编号无效');
    return JSON.stringify([domain, tid, team, uid, nonce]);
}

// An old heartbeat must stop counting as soon as the public clock changes.
// Personal limits are checked separately against the team's effective window.
export const contestClock = (t: { beginAt: Date; endAt: Date }) => +t.beginAt + '/' + +t.endAt;

export function entryStage(start: Date, end: Date, status: { startAt?: Date; endAt?: Date }, duration?: number, now = Date.now()) {
    const until = Math.min(+end, status.endAt ? +status.endAt : Infinity,
        duration && status.startAt ? +status.startAt + duration * 3600000 : Infinity);
    // Hydro records startAt on the first problem view even in a fixed-time ACM contest.
    // Opening a problem must not shift the shared clock or discard the first recording.
    // Still honor a future admission time and the start of an individual time limit.
    const from = status.startAt && (duration || +status.startAt > now) ? Math.max(+start, +status.startAt) : +start;
    return { now, begin: from, end: until, stage: now >= until ? 'ended' : now < from ? 'waiting' : 'running' };
}

// Only a recording already in progress may finish uploading after this team's deadline.
// No new capture, live connection, or test footage is authorized by this grace period.
export const ccUploadGraceMs = 90_000;
export type CCRecordingWindow = { kind: string; start: number; end: number };
export function ccUploadAllowed(clock: ReturnType<typeof entryStage>, part: CCRecordingWindow, lastSeen: number) {
    if (clock.stage !== 'ended') return clock.now - lastSeen < 30_000;
    return clock.now < clock.end + ccUploadGraceMs && lastSeen >= clock.end - 30_000 && lastSeen <= clock.end
        && (part.kind === 'archive' || part.kind === 'clip') && Number.isSafeInteger(part.start) && Number.isSafeInteger(part.end)
        && part.start >= clock.begin && part.start < part.end && part.end <= clock.end;
}

// Only a group created by the copy operation can be removed from Desktop.
// User and staff groups configured in Hydro remain under Hydro's control.
export function stagedContest(t: {assign?:string[]}) {
    const marker = (t as { hcbDraft?: string }).hcbDraft;
    return !!marker && t.assign?.length === 1 && t.assign[0] === marker;
}
