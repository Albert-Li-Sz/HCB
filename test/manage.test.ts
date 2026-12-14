import { describe, expect, it } from 'vitest';
import {
    defaultJudgeRule, dispatchFor, emptyDaemonConfig, judgeConfig, judgeHealth, judgePassword, normalizeJudgeRule, readDaemonConfig, checkJudgeName,
} from '../lib/manage/judges';
import { JudgeTracker } from '../lib/judge-tracker';
import { normalizeTeamEdit, normalizeUserEdit, PRIV_EDIT_SYSTEM, protectedReason, searchPattern, uidList } from '../lib/manage/users';

describe('用户与队伍配置', () => {
    it('只接受可修改的资料，空密码表示不修改', () => {
        expect(normalizeUserEdit({ displayName: ' 林澈 ', mail: 'lin@example.com', password: '', school: '东南大学', uname: 'hack', _id: 1 }))
            .toEqual({ displayName: '林澈', mail: 'lin@example.com', school: '东南大学' });
        expect(normalizeUserEdit({ password: 'secret1' })).toEqual({ password: 'secret1' });
        expect(() => normalizeUserEdit({ password: '123' })).toThrow('6 至 255');
        expect(() => normalizeUserEdit({ mail: 'not-a-mail' })).toThrow('邮箱格式无效');
        expect(() => normalizeUserEdit({ uname: 'x' })).toThrow('没有需要保存的修改');
    });

    it('保护系统账号、超级管理员和当前账号，系统管理员需先撤权才能删除', () => {
        expect(protectedReason({ _id: 1, uname: 'Hydro', priv: 0 }, 2, 'edit')).toMatch('系统内置');
        expect(protectedReason({ _id: 2, uname: 'root', priv: -1 }, 3, 'edit')).toMatch('超级管理员');
        expect(protectedReason({ _id: 5, uname: 'me', priv: 0 }, 5, 'delete')).toMatch('当前登录');
        expect(protectedReason({ _id: 5, uname: 'me', priv: 0 }, 5, 'edit')).toBeNull();
        expect(protectedReason({ _id: 6, uname: 'ops', priv: PRIV_EDIT_SYSTEM }, 2, 'delete')).toMatch('系统管理员');
        expect(protectedReason({ _id: 7, uname: 'player', priv: 0 }, 2, 'delete')).toBeNull();
        expect(protectedReason({ _id: 8, uname: 'old', priv: 0, xcpcioRetiring: true }, 2, 'edit')).toMatch('正在注销');
        expect(protectedReason({ _id: 8, uname: 'old', priv: 0, xcpcioRetiring: true }, 2, 'delete')).toBeNull();
    });

    it('队伍：队名不能为空，队员去重且受人数上限约束，受邀者不重复列入', () => {
        expect(normalizeTeamEdit({ displayName: '星火', members: [7, 8, 7], invite: [8, 9], memberPassword: '' }, 3))
            .toEqual({ displayName: '星火', members: [7, 8], invite: [9] });
        expect(() => normalizeTeamEdit({ displayName: '  ' })).toThrow('队名不能为空');
        expect(() => normalizeTeamEdit({ members: [] })).toThrow('至少需要一名队员');
        expect(() => normalizeTeamEdit({ members: [1, 2, 3, 4] }, 3)).toThrow('不能超过 3 人');
        expect(normalizeTeamEdit({ memberPassword: 'team-pass' })).toEqual({ memberPassword: 'team-pass' });
    });

    it('批量编号与搜索', () => {
        expect(uidList(['3', 3, 4])).toEqual([3, 4]);
        expect(() => uidList([-1001])).toThrow('编号无效');
        expect(uidList([-1001], '队伍', true)).toEqual([-1001]);
        expect(searchPattern('a.b')!.test('axb')).toBe(false);
        expect(searchPattern('  ')).toBeNull();
    });
});

describe('评测机控制', () => {
    it('分流规则收窄评测机自身的取题条件与并发', () => {
        const daemon = readDaemonConfig(emptyDaemonConfig(), { key: 'config', concurrency: 8, lang: ['cc', 'java', 'py3'], prio: -50 });
        expect(dispatchFor(defaultJudgeRule(), daemon)).toEqual({
            query: { type: { $in: ['judge', 'generate'] }, priority: { $gt: -50 }, lang: { $in: ['cc', 'java', 'py3'] } }, concurrency: 8,
        });
        const rule = normalizeJudgeRule({ concurrency: '3', langs: 'java, py3, rs', scope: 'new' });
        expect(dispatchFor(rule, daemon)).toEqual({
            query: { type: { $in: ['judge', 'generate'] }, priority: { $gt: -50 }, lang: { $in: ['java', 'py3'] }, 'meta.rejudge': { $ne: true } }, concurrency: 3,
        });
        // The cap never raises the daemon's own concurrency; a paused judge takes nothing.
        expect(dispatchFor(normalizeJudgeRule({ concurrency: 32 }), daemon).concurrency).toBe(8);
        expect(dispatchFor(normalizeJudgeRule({ enabled: false }), daemon).concurrency).toBe(0);
        expect(dispatchFor(normalizeJudgeRule({ scope: 'rejudge', langs: ['go'] }, true), emptyDaemonConfig()).query)
            .toEqual({ type: { $in: ['judge', 'generate'] }, lang: { $in: ['go'] }, 'meta.rejudge': true });
    });

    it('设置校验', () => {
        expect(() => normalizeJudgeRule({ concurrency: 0 })).toThrow('并发上限');
        expect(() => normalizeJudgeRule({ langs: ['c++; drop'] })).toThrow('语言代码无效');
        expect(normalizeJudgeRule({ scope: 'rejudge' }).scope).toBe('all');
        expect(normalizeJudgeRule({ scope: 'bogus' }).scope).toBe('all');
        expect(checkJudgeName(' judge-1 ')).toBe('judge-1');
        expect(() => checkJudgeName('1judge')).toThrow('字母开头');
    });

    it('健康状态包括随 Hydro 运行的内置评测机', () => {
        const now = Date.UTC(2026, 10, 18, 2, 0, 0);
        const tracker = new JudgeTracker('hydro', () => now);
        tracker.builtinChange({ rid: 'r1', domainId: 'system', uid: 1, pid: 1, lang: 'cc', contest: null }, 20, 2, null);
        tracker.builtinFinish({ rid: 'r2', domainId: 'system', uid: 1, pid: 1, lang: 'cc', contest: null }, { status: 1 });
        const [builtin] = tracker.snapshot();
        const health = judgeHealth(now, [{ key: builtin.id, name: '内置评测（hydro）', kind: 'builtin', tracked: builtin,
            metrics: { cpu: 97, memoryRate: 40, memoryTotal: null, temperature: null, cores: 8, model: null, os: null, compilers: null, reportedAt: null } }], 0);
        expect(health.machines[0]).toMatchObject({ kind: 'builtin', online: true, state: 'busy', activeCount: 1, judged5: 1, metrics: { live: true, cpu: 97 } });
        expect(health.alerts).toEqual([{ level: 'warning', text: '评测机 内置评测（hydro） CPU 使用率 97%' }]);
        expect(judgeHealth(now, [], 3).alerts).toEqual([{ level: 'error', text: '没有在线的评测机' }]);
    });

    it('每次生成新密码，配置为 hydrojudge 的 judge.yaml', () => {
        const a = judgePassword();
        expect(a).toMatch(/^[A-Za-z2-9]{24}$/);
        expect(judgePassword()).not.toBe(a);
        expect(judgeConfig({ serverUrl: 'https://oj.example.com', uname: 'judge-1', password: 'p"w' })).toBe([
            'hosts:', '  hydro:', '    type: hydro', '    server_url: "https://oj.example.com/"', '    uname: "judge-1"', '    password: "p\\"w"', '    detail: true', '',
        ].join('\n'));
    });
});
