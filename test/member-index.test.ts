import { describe, expect, it } from 'vitest';
import { createMemberSearch, matchesRule, normalize } from '../client/member-filter.mjs';
import { demoRoster } from './fixture';

describe('分榜名册索引', () => {
    it('同一名册反复筛选不丢失原始顺序，也不污染其他分榜', () => {
        const teams = demoRoster();
        teams[0].fields.userGroup.push('  Ａ  组 ');
        const search = createMemberSearch(teams);
        const all = { field: 'userGroup', operator: 'is', values: ['a 组', '校队组'] };
        const grade = { field: 'profile:grade', operator: 'is', values: ['2026级'] };
        expect(search({ rules: [all, grade] })).toEqual([teams[0]]);
        expect(search({ query: 'a  组' })).toEqual([teams[0]]);
        expect(search({ mode: 'any', rules: [all, grade] })).toEqual(teams);
        expect(search({ query: '正式' })).toEqual(teams.filter(team => team.group.includes('official')));
        expect(search({ query: '非正式' })).toEqual(teams.filter(team => team.group.includes('unofficial')));
        expect(search({ query: '软件二班', rules: [grade] })).toEqual([teams[4], teams[6]]);
        const unrestricted = search();
        unrestricted.pop();
        expect(search()).toHaveLength(8);
        expect(createMemberSearch(demoRoster())({ query: 'a 组' })).toEqual([]);
    });

    it('单项与组合规则一致，空关键词不会使“任一”变成全选', () => {
        const teams = demoRoster();
        const search = createMemberSearch(teams);
        const ignored = { field: 'school', operator: 'contains', values: [' ', '\t'] };
        for (const field of ['school', 'username', 'id', 'userGroup', 'profile:class', 'participation', 'profile:missing']) {
            for (const operator of ['is', 'not', 'contains', 'empty', 'not-empty']) {
                const rule = { field, operator, values: ['南京', '１', '正式', '新生组', ' USER3 ', '软件二班'] };
                const expected = teams.filter(team => matchesRule(team, rule));
                expect(search({ mode: 'any', rules: [ignored, rule] })).toEqual(expected);
                expect(search({ mode: 'all', rules: [rule, ignored] })).toEqual(expected);
                expect(search({ query: ' ＵＳＥＲ１ ', rules: [rule] })).toEqual(
                    expected.filter(team => normalize(team.username) === 'user1'),
                );
            }
        }
    });
});
