/** Field/value tables used by Hydro workspaces. Cell content can be text or existing controls. */
let nextField = 0;
export function fieldCells(name, control, content = control) {
    if (!control.id) control.id = 'xc-workspace-field-' + ++nextField;
    const label = document.createElement('label');
    label.htmlFor = control.id;
    label.textContent = name;
    return [label, content];
}

export function detailRow(label, ...content) {
    const row = document.createElement('tr');
    const heading = document.createElement('th');
    heading.scope = 'row';
    heading.append(label);
    const cell = document.createElement('td');
    cell.append(...content);
    row.append(heading, cell);
    return row;
}

export function detailTable(rows, name) {
    const wrapper = document.createElement('div');
    wrapper.className = 'section__table-container';
    const table = document.createElement('table');
    table.className = 'data-table xcpcio-detail-table';
    table.setAttribute('aria-label', name);
    table.createTBody().append(...rows.map(([label, ...content]) => detailRow(label, ...content)));
    wrapper.append(table);
    return wrapper;
}

export function listTable(headings, rows, empty) {
    const wrapper = document.createElement('div');
    wrapper.className = 'section__table-container';
    const table = document.createElement('table');
    table.className = 'data-table';
    const header = table.createTHead().insertRow();
    for (const text of headings) {
        const th = document.createElement('th');
        th.scope = 'col'; th.textContent = text; header.append(th);
    }
    const body = table.createTBody();
    for (const cells of rows) {
        const row = body.insertRow();
        for (const content of cells) row.insertCell().append(content);
    }
    if (!rows.length) {
        const cell = body.insertRow().insertCell();
        cell.colSpan = headings.length; cell.textContent = empty;
    }
    wrapper.append(table);
    return wrapper;
}
