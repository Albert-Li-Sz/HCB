const { BadRequestError } = require('hydrooj');

const { normalizeMajor } = require('./majors');
const { normalizeYear } = require('./enrollment');

// A cross-origin page must not see private search URLs. On a same-origin
// form POST, no-referrer would also make the browser send Origin: null,
// which Hydro 5.1.5 rejects before the handler runs.
function privateFormHeaders(response) {
    response.addHeader('Cache-Control', 'no-store');
    response.addHeader('Referrer-Policy', 'same-origin');
}

const PAGE_SIZE = 50;
function option(value, allowed, fallback = '') {
    return allowed.includes(value) ? value : fallback;
}

function term(raw) {
    return typeof raw === 'string' ? raw.trim().normalize('NFKC').slice(0, 100) : '';
}

function matches(row, search) {
    return !search || (row.major && row.major === normalizeMajor(search))
        || (row.enrollmentYear && search.endsWith('级') && row.enrollmentYear === normalizeYear(search))
        || [row.uid, row.uname, row.displayName, row.school, row.studentId, row.major, row.enrollmentYear]
            .some((s) => s != null && String(s).normalize('NFKC').toLowerCase().includes(search.toLowerCase()));
}

function pageNumber(value) {
    return Math.max(1, Number.parseInt(value, 10) || 1);
}

function pagination(handler, route, filters, total) {
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(pages, pageNumber(handler.request.query.page));
    const url = (n) => handler.url(route, { query: { ...filters, page: n } });
    return { page, pages, total, previousUrl: page > 1 ? url(page - 1) : null, nextUrl: page < pages ? url(page + 1) : null };
}

function readUid(value) {
    if (typeof value !== 'string' && typeof value !== 'number') throw new BadRequestError();
    const uid = Number(value);
    if (!/^\d+$/.test(String(value)) || uid <= 1 || !Number.isSafeInteger(uid)) throw new BadRequestError();
    return uid;
}

async function* batches(cursor, size = PAGE_SIZE) {
    let chunk = [];
    for await (const item of cursor) {
        chunk.push(item);
        if (chunk.length === size) {
            yield chunk;
            chunk = [];
        }
    }
    if (chunk.length) yield chunk;
}

module.exports = { privateFormHeaders, option, term, matches, pagination, pageNumber, readUid, batches, PAGE_SIZE };
