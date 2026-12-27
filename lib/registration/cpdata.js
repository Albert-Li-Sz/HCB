// Reads the contest data that CP OAuth returns for the cp:linked and cp:summary scopes,
// keeps only a small, normalised copy, and formats it for pages and CSV export.
//
// Prefer the UserInfo claims and keep accepting the public-profile variants.
// An unavailable or unrecognised claim must not replace a previous snapshot.

const MAX_TEXT = 100;
const MAX_ITEMS = 30;

const LINKED_KEYS = ['linked_accounts', 'linkedAccounts', 'cp_linked', 'cpLinked', 'linked'];
const STATS_KEYS = ['cp_summary', 'cpSummary', 'cp_stats', 'cpStats', 'summary', 'stats'];

const PLATFORMS = {
    luogu: { name: 'Luogu', url: (a) => a.uid && `https://www.luogu.com.cn/user/${encodeURIComponent(a.uid)}` },
    atcoder: { name: 'AtCoder', url: (a) => a.username && `https://atcoder.jp/users/${encodeURIComponent(a.username)}` },
    leetcode: { name: 'LeetCode', url: (a) => a.username && `https://leetcode.cn/u/${encodeURIComponent(a.username)}/` },
    codeforces: { name: 'Codeforces', url: (a) => a.username && `https://codeforces.com/profile/${encodeURIComponent(a.username)}` },
    github: { name: 'GitHub', url: (a) => a.username && `https://github.com/${encodeURIComponent(a.username)}` },
    google: { name: 'Google', url: () => '' },
    clist: { name: 'Clist.by', url: (a) => a.username && `https://clist.by/coder/${encodeURIComponent(a.username)}/` },
};

function isObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (typeof value !== 'string') return '';
    const clean = value.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().toWellFormed();
    // One Unicode code point can occupy two UTF-16 code units.
    if (clean.length <= MAX_TEXT) return clean;
    return Array.from(clean.slice(0, MAX_TEXT * 2)).slice(0, MAX_TEXT).join('');
}

function num(value) {
    if (typeof value === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) {
        value = Number(value);
    }
    return Number.isFinite(value) ? value : null;
}

// Claims may sit at the top level or inside a "cp" / "data" object.
function find(info, keys, accept) {
    for (const scope of [info, info?.cp, info?.data]) {
        if (!isObject(scope)) continue;
        for (const key of keys) if (accept(scope[key])) return scope[key];
    }
    return undefined;
}

function normalizeLinked(list, strict = false) {
    const linked = [];
    for (const item of list) {
        const platform = text(item?.platform ?? item?.provider ?? item?.resource).toLowerCase();
        const uid = text(item?.platformUid ?? item?.platform_uid ?? item?.uid ?? item?.id);
        const username = text(item?.platformUsername ?? item?.platform_username ?? item?.username ?? item?.handle ?? item?.login);
        if (!platform || (!uid && !username)) {
            if (strict) return null;
            continue;
        }
        linked.push({ platform, uid, username });
        if (linked.length === MAX_ITEMS) break;
    }
    return linked;
}

function highestCurrentRating(accounts) {
    let highestRating = null;
    let highestResource = '';
    for (const account of accounts) {
        const rating = num(account?.rating);
        if (rating !== null && (highestRating === null || rating > highestRating)) {
            highestRating = rating;
            highestResource = text(account.resource);
        }
    }
    return { highestRating, highestResource };
}

function accountContests(item) {
    return item.n_contests ?? item.contests ?? item.total_contests ?? item.totalContests;
}

function contestCount(value) {
    const count = num(value);
    return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function accountPeak(item) {
    const peak = item.highest_rating;
    return item.max_rating ?? item.maxRating ?? (isObject(peak) ? peak.rating : peak);
}

function ratingAccounts(list) {
    return list.filter(isObject).map((item) => ({
        resource: text(item.resource_name ?? item.resourceName ?? item.resource ?? item.platform),
        handle: text(item.handle ?? item.username),
        rating: num(item.rating),
        maxRating: num(accountPeak(item)),
        contests: contestCount(accountContests(item)),
    })).filter((item) => item.resource);
}

function normalizeStats(stats) {
    const sourceAccounts = Array.isArray(stats.accounts) ? stats.accounts : stats.resources;
    const allAccounts = ratingAccounts(Array.isArray(sourceAccounts) ? sourceAccounts : []);

    const current = highestCurrentRating(allAccounts);
    if (current.highestRating === null) {
        // CP OAuth's UserInfo highest_rating is already an aggregate of current ratings.
        const reported = stats.highest_rating ?? stats.highestRating;
        current.highestRating = num(isObject(reported) ? reported.rating : reported);
        if (current.highestRating !== null && isObject(reported)) {
            current.highestResource = text(reported.resource_name ?? reported.resourceName ?? reported.resource);
        }
    }
    const accounts = allAccounts.slice(0, MAX_ITEMS);
    let totalContests = contestCount(stats.total_contests ?? stats.totalContests ?? stats.n_contests);
    if (totalContests === null && allAccounts.length && allAccounts.every((account) => account.contests !== null)) {
        totalContests = contestCount(allAccounts.reduce((sum, account) => sum + account.contests, 0));
    }
    return { ...current, highestRatingIsCurrent: true, totalContests, accounts };
}

// Distinguish an explicitly unrated account (null) from a response whose
// numbers we can't read. Never compute a misleading maximum from a subset.
function invalidNumbers(summary) {
    const accounts = summary.accounts ?? summary.resources ?? [];
    const invalid = (value) => value != null && num(value) === null;
    const badCount = (v) => v != null && contestCount(v) === null;
    const highest = summary.highest_rating ?? summary.highestRating;
    if (invalid(isObject(highest) ? highest.rating : highest)
        || badCount(summary.total_contests ?? summary.totalContests ?? summary.n_contests)
        || !Array.isArray(accounts)) return true;
    return accounts.some((item) => isObject(item) && (
        invalid(item.rating) || invalid(accountPeak(item)) || badCount(accountContests(item))
    ));
}

function presentStats(stats) {
    if (!isObject(stats)) return null;
    const accounts = ratingAccounts(Array.isArray(stats.accounts) ? stats.accounts : []);
    const totalContests = contestCount(stats.totalContests);
    if (stats.highestRatingIsCurrent === true) {
        const highestRating = num(stats.highestRating);
        return {
            highestRating, highestResource: highestRating === null ? '' : text(stats.highestResource),
            highestRatingIsCurrent: true, totalContests, accounts: accounts.slice(0, MAX_ITEMS),
        };
    }
    // An old aggregate may have come from a historical peak. Only the per-account
    // current scores unambiguously establish the current maximum in these snapshots.
    const current = highestCurrentRating(accounts);
    if (!accounts.length && totalContests === null) return null;
    return { ...current, highestRatingIsCurrent: true, totalContests, accounts: accounts.slice(0, MAX_ITEMS) };
}

/** The normalised data, or null when the userinfo response contains neither claim. */
function normalizeCpData(info) {
    const sourceLinks = find(info, LINKED_KEYS, Array.isArray);
    const linked = sourceLinks ? normalizeLinked(sourceLinks, true) : null;
    const summary = find(info, STATS_KEYS, isObject);
    const ratingUnavailable = summary?.available === false
        ? { message: typeof summary.message === 'string' ? text(summary.message) : '' }
        : summary && invalidNumbers(summary) ? { message: 'Invalid Rating data received.' } : null;
    const normalized = summary && !ratingUnavailable ? normalizeStats(summary) : null;
    const sourceAccounts = Array.isArray(summary?.accounts) ? summary.accounts : summary?.resources;
    // A count alone cannot replace a score. Explicitly unrated accounts
    // (rating: null) and a successful empty list are both valid responses.
    const complete = Array.isArray(sourceAccounts)
        ? sourceAccounts.every((a) => isObject(a)
            && text(a.resource_name ?? a.resourceName ?? a.resource ?? a.platform)
            && Object.hasOwn(a, 'rating'))
        : normalized?.highestRating != null;
    const stats = complete ? normalized : null;
    return linked || stats || ratingUnavailable
        ? { linked, stats, ...(ratingUnavailable && { ratingUnavailable }) } : null;
}

/** Top-level field names only (never values), for diagnosing an unexpected response. */
function describeFields(info) {
    if (!isObject(info)) return typeof info;
    return Object.keys(info).slice(0, 40).map((key) => (isObject(info[key])
        ? `${text(key)}{${Object.keys(info[key]).slice(0, 20).map(text).join(',')}}` : text(key))).join(', ');
}

/** Adds display names and profile links for templates. */
function presentLinked(linked) {
    return normalizeLinked(Array.isArray(linked) ? linked : []).map((account) => {
        const platform = Object.hasOwn(PLATFORMS, account.platform) ? PLATFORMS[account.platform] : null;
        return {
            ...account,
            name: platform?.name || account.platform,
            url: platform?.url(account) || '',
            label: account.username || account.uid,
        };
    });
}

function linkedSummary(linked) {
    return presentLinked(linked).map((account) => `${account.name}: ${account.label}`).join('; ');
}

// Quote every cell, and stop spreadsheet apps from treating text as a formula.
function csvCell(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
    let cell = String(value);
    if (/^[\t\r\n]|^[\p{White_Space}\p{Cc}\p{Cf}]*[=+\-@]/u.test(cell.normalize('NFKC'))) cell = `'${cell}`;
    return `"${cell.replace(/"/g, '""')}"`;
}

function csvRow(row) {
    return row.map(csvCell).join(',') + '\r\n';
}

function toCsv(header, rows) {
    // The BOM lets Excel open UTF-8 Chinese text correctly.
    return '\uFEFF' + csvRow(header) + rows.map(csvRow).join('');
}

module.exports = {
    csvRow, describeFields, linkedSummary, normalizeCpData, PLATFORMS, presentLinked, presentStats, toCsv,
};
