// Store the intake year, not a class number that changes every September.
function latestYear() {
    return new Date().getFullYear() + 1;
}

function normalizeYear(value) {
    if (Number.isInteger(value)) value = String(value);
    if (typeof value !== 'string' || value.length > 16) return '';
    const year = value.normalize('NFKC').trim().match(/^(\d{4})\s*级?$/)?.[1];
    return year && +year >= 1950 && +year <= latestYear() ? year : '';
}

function yearOptions() {
    const options = [['', 'Select enrollment year']];
    for (let y = latestYear(); y >= 1950; y--) options.push([String(y), String(y)]);
    return options;
}

module.exports = { yearOptions, normalizeYear };
