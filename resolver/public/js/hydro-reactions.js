import { detailTable, fieldCells, listTable } from './hydro-workspace-table.js';
import {
    api,
    action,
    button,
    copyText,
    el,
    field,
    formatTime,
    notify,
    pageControls,
    play,
    root,
    runtime,
    select,
} from './hydro-reaction-ui.js';
import { helpTip, ratioMeter } from './hydro-ui.js';
import { mediaSection } from './hydro-media-section.js';
import { editLayout } from './hydro-reaction-layout.js';
const tabs = [
    ['videos', '视频'],
    ['queue', '渲染队列'],
    ['layouts', '版式'],
    ['public', '公开设置'],
];
document.getElementById('rx-contest').href = runtime.base.replace(/\/reactions$/, '');
document.getElementById('rx-config').href = runtime.base.replace(/\/reactions$/, '/control#media');
const states = { waiting: '等待', rendering: '渲染中', ready: '已完成', failed: '失败', stale: '已过期', removed: '已清理' };
const filters = {};
let data,
    tab = selectedTab(),
    page = 1;
function selectedTab() {
    const hash = location.hash.slice(1);
    return tabs.some(([id]) => id === hash) ? hash : runtime.tab || 'videos';
}
function selectTab() {
    const next = selectedTab();
    if (tab === next) return;
    tab = next;
    page = 1;
    notify();
    refresh();
}
window.addEventListener('hashchange', selectTab);
let latestRequest = 0;
async function load() {
    const sequence = ++latestRequest,
        query = new URLSearchParams({ ...filters, page: String(page), tab });
    const result = await api(runtime.base + '/manage/data?' + query);
    if (sequence !== latestRequest) return;
    data = result;
    if (data.paging) page = data.paging.page;
    render();
}
function refresh() {
    return load().catch((e) => notify(e.message, true));
}
async function save(name, payload) {
    const r = await action(name, payload);
    await load();
    notify('已保存');
    return r;
}
function render() {
    const nav = document.getElementById('rx-tabs');
    if (!nav.childElementCount) nav.append(...tabs.map(([id, label]) => el('li', { class: 'menu__item' },
        el('a', { class: 'menu__link', href: '#' + id, text: label }))));
    for (const link of nav.querySelectorAll('a')) {
        link.classList.toggle('active', link.hash === '#' + tab);
        if (link.hash === '#' + tab) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    }
    root.setAttribute('aria-busy', 'false');
    root.replaceChildren();
    if (tab === 'layouts') {
        const editor = el('div');
        root.append(mediaSection('成片版式', [editor]));
        editLayout(editor, data, load);
        return;
    }
    if (tab === 'public') {
        publication();
        return;
    }
    const videos = data.videos || [],
        hour = Date.now() - 3600000;
    if (tab === 'queue') {
        const done = data.stats?.done ?? videos.filter((v) => v.readyAt >= hour && v.state === 'ready').length,
            fail = data.stats?.fail ?? videos.filter((v) => v.state === 'failed' && v.updatedAt >= hour).length;
        root.append(mediaSection('队列状态', [
            detailTable([
                ['待处理', data.stats?.waiting ?? videos.filter((v) => ['waiting', 'stale'].includes(v.state)).length],
                ['渲染中', data.stats?.rendering ?? videos.filter((v) => v.state === 'rendering').length],
                ['一小时内完成', done],
                ['一小时失败率', ratioMeter('渲染失败率', done + fail ? fail / (done + fail) * 100 : null, { tone: fail ? 'bad' : 'ok' })],
            ], '队列状态'),
            ...data.workers
                .filter((w) => w.current && Date.now() - w.lastSeen < 60000)
                .map((w) => el('p', { text: `${w.name} · ${w.current.runId} / ${w.current.layoutId}` })),
        ]));
    }
    const options = (key) => (data.paging?.options[key] ?? [...new Set(videos.map((v) => v[key]).filter(Boolean))]).map((v) => [v, v]);
    const controls = [];
    for (const [k, label, opts] of [
        ['team', '队伍', options('team')],
        ['problem', '题目', options('problem')],
        ['verdict', '结果', options('verdict')],
        ['layoutId', '版式', data.layouts.map((l) => [l.id, l.name])],
        ['state', '状态', [...Object.entries(states), ['hidden', '已撤下']]],
    ]) {
        controls.push(
            fieldCells(
                label,
                select(label, [['', '全部'], ...opts], filters[k] || '', (v) => {
                    filters[k] = v;
                    page = 1;
                    refresh();
                }),
            ),
        );
    }
    root.append(mediaSection('筛选', [detailTable(controls, '反应视频筛选')], [button('刷新', load)]));
    const results = el('div');
    root.append(mediaSection(tab === 'queue' ? '渲染队列' : '视频列表', [results]));
    let rows = videos.filter((v) =>
        Object.entries(filters).every(([k, val]) => !val || (k === 'state' && val === 'hidden' ? v.hidden : v[k] === val)),
    );
    rows =
        tab === 'queue'
            ? rows
                  .filter((v) => ['waiting', 'stale', 'rendering', 'failed'].includes(v.state))
                  .sort((a, b) => a.priority - b.priority || a.submittedAt - b.submittedAt)
            : rows.sort((a, b) => b.submittedAt - a.submittedAt);
    if (!rows.length) {
        results.append(el('p', { class: 'rx-empty', text: tab === 'queue' ? '渲染队列为空' : '暂无符合条件的视频' }));
        return;
    }
    const maxPage = data.paging?.pages ?? Math.max(1, Math.ceil(rows.length / 40));
    page = Math.min(maxPage, page);
    const list = el('tbody');
    for (const v of data.paging ? videos : rows.slice((page - 1) * 40, page * 40)) {
        const more = el('details', { class: 'rx-more' }, el('summary', { 'aria-label': v.team + '的更多操作' }, '更多'),
            el('div', { class: 'rx-actions' }, v.url ? el('a', { class: 'button', href: v.url + '?download=1', text: '下载 MP4' }) : null,
                button('重渲染', () => save('retry', { id: v.id })),
                button(v.hidden ? '恢复' : '撤下', () => save(v.hidden ? 'restore' : 'hide', { id: v.id }))));
        list.append(el('tr', {},
            el('td', {}, el('strong', { text: v.team }), el('small', { text: v.problem + ' · ' + v.verdict + ' · ' + formatTime(v.submittedAt) })),
            el('td', { text: v.layoutName }),
            el('td', {}, v.hidden ? '已撤下' : states[v.state] || v.state, v.error ? el('small', { class: 'text-red', text: v.error }) : null),
            el('td', {}, v.url ? button('预览', () => play(v, true, false)) : null, more)));
    }
    results.append(el('div', { class: 'rx-table' }, el('table', { class: 'data-table' },
        el('thead', {}, el('tr', {}, ...['提交', '版式', '状态', '操作'].map(text => el('th', { scope: 'col', text })))), list)));
    if (maxPage > 1)
        results.append(
            pageControls(page, maxPage, (number) => {
                page = number;
                return data.paging ? refresh() : render();
            }),
        );
}
let publicDraft = null;
window.addEventListener('beforeunload', event => { if (publicDraft) event.preventDefault(); });
function publication() {
    const c = { ...data.config, ...publicDraft };
    const fields = [];
    const note = el('span', { role: 'status', class: 'supplementary' });
    function changed() {
        const diff = Object.entries(c).filter(([key, value]) => data.config[key] !== value);
        publicDraft = diff.length ? Object.fromEntries(diff) : null;
        note.textContent = publicDraft ? '有未保存的公开设置' : '';
    }
    changed();
    function flag(k, title) {
        const input = el('input', {
            type: 'checkbox',
            checked: c[k],
            onchange: (e) => {
                c[k] = e.target.checked;
                changed();
            },
        });
        fields.push(fieldCells(title, input));
    }
    function choice(k, title, options) {
        fields.push(
            fieldCells(
                title,
                select(title, options, c[k], (v) => {
                    c[k] = v;
                    changed();
                }),
            ),
        );
    }
    flag('enabled', '开启公开页');
    choice('scope', '公开范围', [
        ['first', '仅一血'],
        ['accepted', '通过'],
        ['all', '所有已完成视频'],
    ]);
    choice('timing', '公开时机', [
        ['unlock', '解除封榜后'],
        ['end', '比赛结束后'],
        ...(!data.ccpc ? [['live', '比赛中仅封榜前提交']] : []),
    ]);
    choice('screen', '比赛中屏幕', [
        ['none', '仅无屏幕版式'],
        ['capture', '沿用直播屏幕设置'],
    ]);
    choice(
        'layoutId',
        '公开版式',
        data.layouts.map((l) => [l.id, l.name]),
    );
    choice('school', '学校', [
        ['board', '跟随公开榜单'],
        ['show', '显示'],
        ['hide', '隐藏'],
    ]);
    flag('download', '允许下载');
    const section = mediaSection('观众访问', [detailTable(fields, '公开与下载权限'),
        helpTip('学校隐私', '隐藏学校时，含学校名称或 Logo 的成品也会从公开页隐藏。'),
    ], [
        button('保存公开设置', async () => {
            if (section.inert) return;
            section.inert = true;
            note.textContent = '正在保存…';
            const submitted = publicDraft;
            try {
                await action('public', { settings: c });
                if (publicDraft === submitted) publicDraft = null;
                note.textContent = '已保存';
                await load();
                notify('已保存');
            } catch (error) {
                note.textContent = '保存失败，输入已保留。' + error.message;
                section.querySelector('[data-reload-public]').hidden = false;
                throw error;
            } finally { section.inert = false; }
        }), note,
        el('button', { type: 'button', class: 'button', hidden: true, 'data-reload-public': '', text: '重新加载', onclick: () => {
            if (!confirm('放弃未保存的公开设置并重新加载？')) return;
            publicDraft = null;
            refresh();
        } }),
        data.config.enabled ? el('a', { class: 'button', href: runtime.base, text: '打开公开页', target: '_blank', rel: 'noopener' }) : null,
    ]);
    root.append(section);
}
load().catch((e) => notify(e.message, true));
setInterval(() => {
    if (tab === 'queue') load().catch((e) => notify(e.message, true));
}, 15000);
