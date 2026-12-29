export function normalize(value) {
    return String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

const participation = team => team.group?.includes('official') ? '正式参赛' : '非正式参赛';

export function fieldValues(team, field) {
    if (field === 'school') return [team.organization || '未填写学校'];
    if (field === 'participation') return [participation(team)];
    if (field === 'name') return [team.name || ''];
    if (field === 'username') return [team.username || ''];
    if (field === 'id') return [team.team_id];
    return team.fields?.[field] || [];
}

// "正式参赛" is a substring of "非正式参赛"; match these labels from their start.
function textMatches(field, value, part) {
    return field === 'participation' ? value.startsWith(part) : value.includes(part);
}

function compileRule({ field, operator, values }) {
    if (operator === 'empty' || operator === 'not-empty') {
        return actual => {
            const empty = !actual.length || (field === 'school' && actual.every(value => value === '未填写学校'));
            return operator === 'empty' ? empty : !empty;
        };
    }
    const wanted = (values || []).map(normalize).filter(Boolean);
    if (!wanted.length) return null;
    if (operator === 'contains') return actual => actual.some(value => wanted.some(part => textMatches(field, value, part)));
    const set = new Set(wanted);
    if (operator === 'not') return actual => actual.every(value => !set.has(value));
    return actual => actual.some(value => set.has(value));
}

export function matchesRule(team, rule) {
    const check = compileRule(rule);
    return !check || check(fieldValues(team, rule.field).map(normalize).filter(Boolean));
}

// One immutable roster snapshot per settings page, shared across its boards.
// Materialize only the fields the operator actually searches. Recreating this
// function after a roster update discards all derived participant information.
export function createMemberSearch(teams) {
    let texts;
    const columns = new Map();
    function column(field) {
        if (!columns.has(field)) columns.set(field, teams.map(team => fieldValues(team, field).map(normalize).filter(Boolean)));
        return columns.get(field);
    }
    return ({ query = '', rules = [], mode = 'all' } = {}) => {
        const keyword = normalize(query);
        if (keyword) texts ||= teams.map(team => [team.name, team.username, team.team_id, team.organization,
            ...Object.values(team.fields || {}).flat()].map(normalize).join('\n'));
        const active = [];
        for (const rule of rules) {
            const check = compileRule(rule);
            if (!check) continue;
            const values = column(rule.field);
            active.push(index => check(values[index]));
        }
        if (!active.length && !keyword) return teams.slice();
        const any = mode === 'any';
        return teams.filter((team, i) => {
            if (keyword && !texts[i].includes(keyword) && !participation(team).startsWith(keyword)) return false;
            return !active.length || (any ? active.some(matches => matches(i)) : active.every(matches => matches(i)));
        });
    };
}

export function filterMembers(teams, filter) {
    return createMemberSearch(teams)(filter);
}

/** Applying a filter does not change selections until one of these explicit bulk operations is chosen. */
export function bulkSelection(selected, matches, operation) {
    const result = operation === 'replace' ? new Set() : new Set(selected);
    for (const team of matches) {
        if (operation === 'remove') result.delete(team.team_id);
        else result.add(team.team_id);
    }
    return result;
}
