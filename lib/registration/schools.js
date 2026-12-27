const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const RESULT_LIMIT = 20;
const collator = new Intl.Collator('zh-CN');

function normalize(text) {
    return text.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}

function readSchools() {
    const records = JSON.parse(readFileSync(join(__dirname, 'data', 'schools.json'), 'utf8'));
    if (!Array.isArray(records)) throw new Error('Expected an array of schools');

    return records.map((entry, index) => {
        const name = entry?.name?.trim();
        const province = entry?.province?.trim();
        const city = entry?.city?.trim() || '';
        const { code, aliases = [] } = entry || {};
        if (!name || !province || (code !== undefined && (typeof code !== 'string' || !/^\d{10}$/.test(code)))
            || !Array.isArray(aliases) || aliases.some((alias) => typeof alias !== 'string')) {
            throw new Error(`Invalid school at row ${index + 1}`);
        }
        const key = [province, city, name].map(normalize).join('\0');
        const id = code ? `cn-${code}` : `school-${createHash('sha256').update(key).digest('hex').slice(0, 20)}`;
        const school = { id, name, province, city };
        const normalizedName = normalize(name);
        const shortNames = [...new Set(aliases.map(normalize))].filter(Boolean);
        const places = [province, city].map(normalize).filter(Boolean);
        return {
            school, code, name: normalizedName, aliases: shortNames, places,
            text: normalize(`${province}${city}${name}`),
        };
    });
}

function loadSchools() {
    let entries = [];
    const byId = new Map();
    try {
        entries = readSchools();
        for (const { school } of entries) {
            if (byId.has(school.id)) throw new Error(`Duplicate school ID ${school.id}`);
            byId.set(school.id, school);
        }
    } catch (error) {
        console.error('[hydro-registration-profile] Could not load data/schools.json:', error.message);
        entries = [];
        byId.clear();
    }
    entries.sort((a, b) => collator.compare(a.school.name, b.school.name)
        || collator.compare(a.school.province, b.school.province)
        || collator.compare(a.school.city, b.school.city));

    return {
        get(id) {
            return byId.get(id);
        },
        search(query) {
            const terms = typeof query === 'string' && query.length <= 100
                ? query.normalize('NFKC').trim().toLowerCase().split(/\s+/u).filter(Boolean) : [];
            if (!terms.length) return { schools: [], more: false };

            const phrase = terms.join('');
            const fullName = [], alias = [], prefix = [], partial = [];
            for (const { school, code, name, aliases, places, text } of entries) {
                if (phrase === name || phrase === code) {
                    if (fullName.length <= RESULT_LIMIT) fullName.push(school);
                    continue;
                }
                if (!terms.every((term) => term === code || text.includes(term)
                    || aliases.some((shortName) => shortName.includes(term)))) continue;
                // Treat a province or city as a qualifier, so "南京 南大"
                // ranks the alias of 南京大学 ahead of a substring in 东南大学.
                const keyword = terms.length > 1
                    ? terms.filter((term) => !places.some((place) => place.includes(term))).join('') || phrase
                    : phrase;
                let results = partial;
                if (keyword === name || keyword === code) results = fullName;
                else if (aliases.includes(phrase) || aliases.includes(keyword)) results = alias;
                else if ([phrase, keyword].some((term) => name.startsWith(term)
                    || aliases.some((shortName) => shortName.startsWith(term)))) results = prefix;
                if (results.length <= RESULT_LIMIT) results.push(school);
            }
            const schools = [...fullName, ...alias, ...prefix, ...partial];
            return { schools: schools.slice(0, RESULT_LIMIT), more: schools.length > RESULT_LIMIT };
        },
    };
}

module.exports = { loadSchools };
