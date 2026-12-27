// Hydro 5.1 ships adm-zip. Resolve it relative to Hydro even for a standalone
// addon outside node_modules. No second installation is needed on the server.
const { createRequire } = require('node:module');
const { Readable } = require('node:stream');
const { csvRow, toCsv } = require('./cpdata');

const labels = {
    displayName: 'Full name', gender: 'Gender', school: 'School',
    major: 'Major', studentId: 'Student Number', enrollmentYear: 'Enrollment year',
};

function rowValues(row, t) {
    const gender = row.gender === 0 ? t('Male') : row.gender === 1 ? t('Female') : '';
    return [
        row.uid, row.uname, row.displayName || '', gender,
        row.school || '', row.studentId || '', row.major || '', row.enrollmentYear || '',
        row.percent + '%', row.missing.map((key) => t(labels[key])).join(', '),
        t(row.locked ? 'Locked' : 'Not verified'), row.duplicate ? t('Duplicate number') : '',
    ];
}

function xml(text) {
    return String(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
        .replace(/_x([\da-fA-F]{4})_/g, '_x005F_x$1_')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
}

// Inline strings keep leading zeros, long identifiers and formula-looking
// input as literal text. No formulas, links or external relationships.
async function workbook(header, rows, t) {
    const Zip = createRequire(require.resolve('hydrooj'))('adm-zip');
    const zip = new Zip();
    const base = 'http://schemas.openxmlformats.org';
    const schema = base + '/spreadsheetml/2006/main';
    const rel = base + '/officeDocument/2006/relationships';
    const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
    const add = (file, data) => zip.addFile(file, Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + data));
    const links = (refs) => `<Relationships xmlns="${base}/package/2006/relationships">`
        + refs.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${rel}/${type}" Target="${target}"/>`).join('')
        + '</Relationships>';
    add('[Content_Types].xml', `<Types xmlns="${base}/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="${mime}.styles+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}.worksheet+xml"/></Types>`);
    add('_rels/.rels', links([['officeDocument', 'xl/workbook.xml']]));
    add('xl/workbook.xml', `<workbook xmlns="${schema}" xmlns:r="${rel}"><sheets>
      <sheet name="Profiles" sheetId="1" r:id="rId1"/></sheets></workbook>`);
    add('xl/_rels/workbook.xml.rels', links([['worksheet', 'worksheets/sheet1.xml'], ['styles', 'styles.xml']]));
    add('xl/styles.xml', `<styleSheet xmlns="${schema}">
      <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts>
      <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
      <fill><patternFill patternType="solid"><fgColor rgb="FF245D98"/><bgColor indexed="64"/></patternFill></fill></fills>
      <borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
      <cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
      <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFill="1" applyFont="1"/></cellXfs>
      <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
    const widths = [12, 22, 18, 12, 38, 25, 36, 20, 18, 46, 21, 24];
    const columns = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
    const render = (values, n) => {
        const height = n === 1 ? ' ht="24" customHeight="1"' : '';
        const style = n === 1 ? ' s="1"' : '';
        const cells = values.map((value, i) =>
            `<c r="${String.fromCharCode(65 + i)}${n}" t="inlineStr"${style}><is><t xml:space="preserve">${xml(value)}</t></is></c>`);
        return `<row r="${n}"${height}>${cells.join('')}</row>`;
    };
    const sheet = [render(header, 1)];
    for await (const row of rows) sheet.push(render(rowValues(row, t), sheet.length + 1));
    const range = 'A1:L' + sheet.length;
    add('xl/worksheets/sheet1.xml', `<worksheet xmlns="${schema}"><dimension ref="${range}"/>
      <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
      <sheetFormatPr defaultRowHeight="18"/><cols>${columns}</cols><sheetData>${sheet.join('')}</sheetData>
      <autoFilter ref="${range}"/></worksheet>`);
    sheet.length = 0;
    return zip.toBufferPromise();
}

async function* csvChunks(header, rows, t) {
    yield toCsv(header, []);
    for await (const row of rows) yield csvRow(rowValues(row, t));
}

async function exportProfiles(handler, rows, format) {
    const t = (key) => handler.translate(key);
    const header = ['UID', 'Username', 'Full name', 'Gender', 'School', 'Student Number', 'Major',
        'Enrollment year', 'Completeness', 'Missing', 'Review', 'Duplicate number'].map(t);
    const excel = format === 'xlsx';
    handler.response.template = null;
    handler.response.type = excel ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8';
    handler.response.disposition = `attachment; filename="registration-profiles.${format}"`;
    handler.response.body = excel ? await workbook(header, rows, t)
        : Readable.from(csvChunks(header, rows, t), { objectMode: false });
}

module.exports = { exportProfiles };
