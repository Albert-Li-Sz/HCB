import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Handler } from 'hydrooj';
import { describe, expect, it, vi } from 'vitest';
import { normalizeUserEdit } from '../lib/manage/users';
import { onsiteProfilePatch, profileSearch, registrationOptions, saveProfileEdit } from '../lib/manage/registration';
import type { Profile } from '../lib/registration-service';

// Run the shipped CommonJS validators and number keys without booting a Hydro server.
function registrationModule(file: string, imports: Record<string, unknown>) {
    const path = createRequire(import.meta.url).resolve('../lib/registration/' + file);
    const local = createRequire(path);
    const module = { exports: {} as Record<string, any> };
    new Function('module', 'require', readFileSync(path, 'utf8'))(module, (id: string) => imports[id] ?? local(id));
    return module.exports;
}
const hydrooj = {
    BadRequestError: Error, USER_GENDER_MALE: 0, USER_GENDER_FEMALE: 1, USER_GENDER_OTHER: 2,
    Types: { ShortString: [null, Boolean] },
    SettingModel: { DOMAIN_USER_SETTINGS_BY_KEY: { displayName: { validation: Boolean } } },
};
const profile = registrationModule('profile', { hydrooj });
const { studentKey } = registrationModule('profile-store', { hydrooj, './profile': profile });
const before: Profile = {
    uid: 42, uname: 'participant', displayName: '甲', gender: 1, school: '南京大学', major: '其他', enrollmentYear: '2023',
    studentId: 'S123', locked: false, missing: [], percent: 100,
};
const handler = { args: { domainId: 'trial' } } as unknown as Handler;

function fixture(current = before, duplicate = false) {
    const calls: string[] = [];
    const writeChanges = vi.fn(async () => { calls.push('write'); });
    const store: Parameters<typeof saveProfileEdit>[0] = {
        mode: 'school',
        async exclusive(keys, run) {
            expect(keys).toEqual([42]);
            calls.push('enter');
            try { return await run(); } finally { calls.push('leave'); }
        },
        async load(domainId, uids) {
            expect([domainId, uids]).toEqual(['trial', [42]]);
            calls.push('load');
            return new Map([[42, current]]);
        },
        async withNumbers(records, run) {
            calls.push('check:' + JSON.stringify(records.map(r => [r.uid, r.school, r.studentId])));
            if (duplicate && records.length) throw Error('duplicate');
            return run();
        },
        writeChanges,
    };
    return { store, calls, writeChanges };
}

describe('用户管理与统一核验资料', () => {
    it('Onsite 表单跳过原样回传的锁定旧资料，变更学校仍以原学号查重', async () => {
        const legacy = { ...before, locked: true, school: ' <旧校名> ', displayName: null };
        expect(onsiteProfilePatch({ school: '<旧校名>', displayName: '' }, legacy, profile.normalizeFields)).toBeUndefined();
        expect(() => onsiteProfilePatch({ school: '其他学校' }, legacy, profile.normalizeFields)).toThrow('锁定');
        expect(() => onsiteProfilePatch({ displayName: '' }, before, profile.normalizeFields)).toThrow('清空');
        expect(() => onsiteProfilePatch({ school: '<非法>' }, undefined, profile.normalizeFields)).toThrow();
        const patch = onsiteProfilePatch({ school: '东南大学', displayName: before.displayName! }, before, profile.normalizeFields);
        expect(patch).toEqual({ school: '东南大学' });
        const { store, writeChanges } = fixture(before, true);
        await expect(saveProfileEdit(store, handler, 42, before, patch!, studentKey)).rejects.toThrow('duplicate');
        expect(writeChanges).not.toHaveBeenCalled();
    });

    it('只将六个字段传给原校验器，保留 0，原有账号字段仍独立处理', () => {
        const normalize = vi.fn((input: Record<string, unknown>) => profile.normalizeFields(input));
        const edit = normalizeUserEdit({ mail: 'a@b.cn', password: 'secret1', priv: -1, uid: 2, locked: false,
            school: ' 南京大学 ', major: '计科', enrollmentYear: '2024级', studentId: 'Ｓ１２３', gender: 0, displayName: ' 甲 ' }, normalize);
        expect(normalize.mock.calls[0][0]).not.toHaveProperty('password');
        expect(edit).toEqual({ mail: 'a@b.cn', password: 'secret1', registration: {
            displayName: '甲', gender: 0, school: '南京大学', studentId: 'S123', major: '计算机科学与技术', enrollmentYear: '2024',
        } });
        expect(normalizeUserEdit({ mail: 'a@b.cn' }, normalize)).toEqual({ mail: 'a@b.cn' });
        expect(normalizeUserEdit({ school: '', gender: 0, major: 'CS' })).toEqual({ school: '' });
    });

    it.each([{ school: null }, { displayName: '' }, { school: '<script>' }, { gender: 2 }, { studentId: '2 3' },
        { major: 'unknown' }, { enrollmentYear: '1949' }])('拒绝清空和无效输入 %o', input => {
        expect(() => normalizeUserEdit(input, profile.normalizeFields)).toThrow();
    });

    it('持锁重读、校验新学校和原学号组合，只审计实际变化', async () => {
        const { store, calls, writeChanges } = fixture();
        await saveProfileEdit(store, handler, 42, before, { school: '东南大学', gender: 0, major: '其他' }, studentKey);
        expect(calls).toEqual(['enter', 'load', 'check:[[42,"东南大学","S123"]]', 'write', 'leave']);
        expect(writeChanges).toHaveBeenCalledWith(handler, 42, [
            { field: 'gender', before: 1, after: 0 }, { field: 'school', before: '南京大学', after: '东南大学' },
        ], 'Admin edit');
    });

    it('锁定、快照缺失、并发更改或学号冲突时均不写入', async () => {
        for (const current of [{ ...before, locked: true }, { ...before, gender: 0 }, before]) {
            const { store, writeChanges } = fixture(current, true);
            await expect(saveProfileEdit(store, handler, 42, before, { studentId: 'S456' }, studentKey))
                .rejects.toThrow(current.locked ? '锁定' : current.gender === 0 ? '变化' : 'duplicate');
            await expect(saveProfileEdit(store, handler, 42, undefined, { displayName: '乙' }, studentKey)).rejects.toThrow();
            expect(writeChanges).not.toHaveBeenCalled();
        }
    });

    it('非学号修改不重新检查已有重复，未变更不记历史', async () => {
        const { store, writeChanges } = fixture(before, true);
        await saveProfileEdit(store, handler, 42, before, { major: '其他' }, studentKey);
        await saveProfileEdit(store, handler, 42, before, { displayName: '乙' }, studentKey);
        expect(writeChanges).toHaveBeenCalledTimes(1);
    });

    it('专业别名、年级和性别搜索与注册选项一致', () => {
        expect(registrationOptions().majorAliases['计算机科学与技术']).toContain('计科');
        expect(profileSearch('计科', /计科/)).toContainEqual({ major: '计算机科学与技术' });
        expect(profileSearch('2024级', /2024级/)).toContainEqual({ enrollmentYear: { $in: ['2024', 2024] } });
        expect(profileSearch('男', /男/)).toContainEqual({ gender: 0 });
    });
});
