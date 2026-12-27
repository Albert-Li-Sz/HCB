// Ministry of Education, 2026 undergraduate catalogue. Keep codes as strings
// (leading zeroes, seven-digit language codes, and optional T/K suffixes).
const catalogue = require('./data/majors.json');

const aliases = {
    '计算机科学与技术': ['计科', '计算机科学', 'CS'],
    '软件工程': ['软工', 'SE'],
    '数据科学与大数据技术': ['大数据', '大数据技术'],
    '人工智能': ['AI'],
    '网络工程': ['网工'],
    '信息安全': ['信安'],
    '网络空间安全': ['网安'],
    '物联网工程': ['物联网', 'IoT'],
    '电子信息工程': ['电信工程', '电子信息'],
    '电气工程及其自动化': ['电气自动化', '电气'],
    '信息与计算科学': ['信计'],
    '数学与应用数学': ['数应', '应用数学'],
    '通信工程': ['通信'],
    '数字媒体技术': ['数媒技术'],
    '机械设计制造及其自动化': ['机械设计', '机制'],
    '信息管理与信息系统': ['信管'],
    '汉语言文学': ['汉文'],
    '工商管理': ['工商'],
    '国际经济与贸易': ['国贸'],
    '金融学': ['金融'],
    '统计学': ['统计', 'Stats'],
    '会计学': ['会计'],
    '财务管理': ['财管'],
};
const majorOptions = [
    ['', 'Select your major.'],
    ['未分专业', 'Undeclared'],
    ['其他', 'Other'],
];
const names = new Map([['未分专业', '未分专业'], ['其他', '其他']]);
for (const [code, name] of catalogue) {
    names.set(name, name);
    for (const alias of aliases[name] || []) names.set(alias.toUpperCase(), name);
    names.set(code, name);
    names.set(code.replace(/[TK]+$/, ''), name);
    majorOptions.push([name, `${name} · ${code}`]);
}

// Use the same canonical name for forms, import, review and CSV export.
function normalizeMajor(value) {
    if (typeof value !== 'string' || value.length > 64) return '';
    return names.get(value.normalize('NFKC').trim().toUpperCase()) || '';
}

const majorAliases = JSON.stringify(aliases);
module.exports = { majorOptions, normalizeMajor, aliases, majorAliases };
