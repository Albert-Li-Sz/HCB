import { detailTable, fieldCells } from './hydro-workspace-table.js';
import { $, el, get, input, notify, openDialog, post, section } from './hydro-manage-common.js';
import { venueImage } from './venue-image.js';

const search = input({ type: 'search', placeholder: '搜索学校或别名', 'aria-label': '搜索学校或别名' });
const status = el('p', { role: 'status', hidden: true });
const table = el('div', { class: 'manage-scroll' });
const pager = el('div', { class: 'resolver-actions' });
const button = (name, click) => el('button', { type: 'button', class: 'button', text: name, onclick: click });
let state, page = 1, sequence = 0;

function edit(row) {
    const revision = state.revision;
    const school = input({ required: true, maxlength: 160, value: row?.names[0] || '' });
    const aliases = el('textarea', { class: 'textbox', rows: 3 }, (row?.names.slice(1) || []).join('\n'));
    const file = input({ type: 'file', accept: 'image/png,image/jpeg,image/webp', required: !row });
    openDialog({ title: row ? '修改校徽' : '添加校徽', confirm: '保存',
        body: [detailTable([fieldCells('学校名称', school), fieldCells('其他名称（每行一个）', aliases), fieldCells('校徽图片', file)], '校徽资料')],
        submit: async () => {
            const image = file.files[0] ? await venueImage(file.files[0], 768, 'image/png', 2 * 1024 ** 2) : undefined;
            await post('save_logo', { id: row?.id, revision, names: [school.value.trim(), ...aliases.value.split('\n').map(s => s.trim()).filter(Boolean)], image });
            search.value = school.value.trim(); page = 1; await refresh();
        } });
}
function remove(row) {
    const revision = state.revision;
    openDialog({ title: '删除校徽', body: [el('p', { text: '删除“' + row.names[0] + '”的校徽及其别名？' })], confirm: '删除',
        submit: async () => { await post('delete_logo', { id: row.id, revision }); await refresh(); } });
}
async function refresh() {
    const request = ++sequence;
    try {
        const data = await get({ q: search.value.trim(), page });
        if (sequence !== request) return;
        state = data; page = data.page; notify(status, '');
        const body = el('tbody');
        for (const row of data.rows) body.append(el('tr', {}, el('td', {}, el('img', { src: row.url, alt: '', width: 48, height: 48, style: 'object-fit:contain' })),
            el('td', { text: row.names[0] }), el('td', { text: row.names.slice(1).join('、') || '—' }),
            el('td', {}, button('修改', () => edit(row)), button('删除', () => remove(row)))));
        table.replaceChildren(data.rows.length ? el('table', { class: 'data-table' }, el('thead', {}, el('tr', {}, ...['校徽', '学校', '其他名称', '操作'].map(s => el('th', { text: s })))), body) : el('p', { text: '没有匹配的学校' }));
        const prev = button('上一页', () => { page--; refresh(); }); prev.disabled = page <= 1;
        const next = button('下一页', () => { page++; refresh(); }); next.disabled = page >= data.pages;
        pager.replaceChildren(prev, el('span', { text: page + ' / ' + data.pages + ' 页，共 ' + data.total + ' 所学校' }), next);
    } catch (error) { if (sequence === request) notify(status, error.message, true); }
}
let timer;
search.oninput = () => { page = 1; clearTimeout(timer); timer = setTimeout(refresh, 180); };
$('manage-overview').replaceChildren(detailTable([fieldCells('搜索学校或别名', search)], '搜索'), status);
$('manage-root').replaceChildren(section('学校与校徽', table, pager,
    el('div', { class: 'resolver-actions' }, button('添加校徽', () => { if (state) edit(); }))));
refresh();
