const byId = (id) => document.getElementById(`desk-${id}`);
const runtime = JSON.parse(document.getElementById('clarification-desk-runtime').textContent);
const root = document.getElementById('clarification-desk');
const states = { pending: '没有待回复的提问。', answered: '没有已回复的提问。', announcements: '暂无公告。' };
const state = { tab: 'pending', selected: null, data: null, draftId: null, settingsDirty: false, busy: false, replying: null, expired: false, reads: 0 };
const tabs = [...root.querySelectorAll('[data-desk-tab]')];
const clock = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const links = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const date = (at) => at ? clock.format(at) : '—';
const duration = (ms) => {
    if (ms === null) return '—';
    const seconds = Math.floor(Math.max(0, ms) / 1000);
    return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
};
const element = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
};
const fragments = (rows, make) => {
    const fragment = document.createDocumentFragment();
    for (const row of rows) fragment.append(make(row));
    return fragment;
};
function fillSelect(select, leading, rows) {
    const values = [...leading, ...rows].map(([id, label]) => [String(id), label]);
    const existing = [...select.options].map((option) => [option.value, option.textContent]);
    if (JSON.stringify(values) === JSON.stringify(existing)) return;
    const previous = select.value;
    select.replaceChildren(...values.map(([id, text]) => new Option(text, id)));
    if (values.some(([id]) => id === previous)) select.value = previous;
}

let audio;
function beep() {
    if (!audio || audio.state !== 'running') return;
    const signal = audio.createOscillator();
    const level = audio.createGain();
    signal.frequency.setValueAtTime(660, audio.currentTime);
    signal.frequency.setValueAtTime(880, audio.currentTime + 0.09);
    level.gain.setValueAtTime(0.09, audio.currentTime);
    level.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.23);
    signal.connect(level).connect(audio.destination);
    signal.start();
    signal.stop(audio.currentTime + 0.24);
}
function status(text, error = false) {
    byId('status').textContent = text;
    byId('status').classList.toggle('text-red', error);
}
byId('sound').addEventListener('click', async () => {
    if (audio?.state === 'running') {
        await audio.suspend();
        byId('sound').textContent = '开启提示音';
        byId('sound').setAttribute('aria-pressed', 'false');
    } else {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return status('当前浏览器不支持提示音。', true);
        audio ??= new AudioContext();
        try { await audio.resume(); } catch { return status('提示音无法播放。', true); }
        byId('sound').textContent = '关闭提示音';
        byId('sound').setAttribute('aria-pressed', 'true');
        beep();
    }
});
byId('title').textContent = runtime.title;
byId('back').href = runtime.contestUrl;
if (runtime.manager) byId('native').href = runtime.nativeUrl;
byId('public-live-label').hidden = !runtime.live;
if (runtime.manager) byId('announcement-live-label').hidden = !runtime.live;

let lastQueue = 'pending';
function setTab(tab) {
    const questions = tab === 'pending' || tab === 'answered';
    if (questions && lastQueue !== tab) {
        lastQueue = tab;
        state.selected = null;
    }
    state.tab = tab;
    byId('questions').hidden = !questions;
    byId('subject-label').hidden = !questions;
    byId('announcements').hidden = tab !== 'announcements';
    if (runtime.manager) byId('settings').hidden = tab !== 'settings';
    for (const button of tabs) {
        const current = button.dataset.deskTab === tab;
        button.classList.toggle('active', current);
        button.setAttribute('aria-pressed', String(current));
        if (current) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
    }
    if (questions) byId('queue-title').textContent = tab === 'pending' ? '待回复' : '已回复';
    if (state.data) render();
}

function rowsForTab() {
    const subject = byId('subject').value;
    return state.data[state.tab].filter((item) => !subject || String(item.subject) === subject);
}

function setPublicFields() {
    const shared = byId('public').checked;
    byId('public-fields').hidden = !shared;
    byId('public-text').required = shared;
    byId('send').textContent = shared ? '发送回复并公告' : '发送回复';
}

// Hydro renders the same Markdown on the participant's contest problems page.
// Cache each request so polling the queue never repeatedly renders an unchanged answer.
const renderedMarkdown = new Map();
const markdownSource = new WeakMap();
function showMarkdown(node, text, onFailure) {
    if (markdownSource.get(node) === text) return;
    markdownSource.set(node, text);
    node.textContent = text || '';
    if (!text) return;
    let request = renderedMarkdown.get(text);
    if (!request) {
        request = fetch(runtime.markdownUrl, {
            method: 'POST', redirect: 'error', credentials: 'same-origin', referrerPolicy: 'no-referrer',
            headers: { 'X-Requested-With': 'XMLHttpRequest' }, body: new URLSearchParams({ text }),
        }).then((response) => {
            if (!response.ok || !response.headers.get('Content-Type')?.includes('text/html')) throw new Error();
            return response.text();
        });
        if (renderedMarkdown.size >= 256) renderedMarkdown.delete(renderedMarkdown.keys().next().value);
        renderedMarkdown.set(text, request);
    }
    request.then((html) => {
        if (markdownSource.get(node) === text) node.innerHTML = html;
    }).catch(() => {
        if (renderedMarkdown.get(text) === request) renderedMarkdown.delete(text);
        if (markdownSource.get(node) === text) {
            markdownSource.delete(node);
            onFailure?.();
        }
    });
}

// Invalidate the old request immediately, including the time spent waiting for the debounce.
function previewEditor(name) {
    const input = byId(name + '-text');
    if (!input) return () => {};
    const pane = element('div', undefined, 'desk-markdown-preview');
    const label = element('small', '', 'supplementary');
    const content = element('div', '', 'typo richmedia');
    content.id = 'desk-' + name + '-preview';
    pane.hidden = true;
    pane.append(label, content);
    input.after(pane);
    let timer;
    const update = () => {
        clearTimeout(timer);
        const text = input.value.trim();
        markdownSource.delete(content);
        content.replaceChildren();
        pane.hidden = !text;
        if (!text) return;
        label.textContent = '正在预览…';
        timer = setTimeout(() => {
            label.textContent = name === 'reply' ? '私下回复预览' : '全场公告预览';
            showMarkdown(content, text, () => { label.textContent = '暂时无法预览，以下为原文'; });
        }, 220);
    };
    input.addEventListener('input', update);
    return update;
}
const previewReply = previewEditor('reply');
const previewPublic = previewEditor('public');
const previewAnnouncement = previewEditor('announcement');
const previewCorrection = previewEditor('correction');

// Private drafts live only in this page, keyed by question, never by the current row index.
const drafts = new Map();
function rememberReply() {
    if (!state.draftId || byId('reply').hidden) return;
    const draft = {
        text: byId('reply-text').value, preset: byId('preset').value,
        share: byId('public').checked, announcement: byId('public-text').value, live: byId('public-live').checked,
    };
    if (draft.text || draft.announcement || draft.share || draft.live) drafts.set(state.draftId, draft);
    else drafts.delete(state.draftId);
    byId('draft').hidden = !drafts.has(state.draftId);
}
byId('reply').addEventListener('input', rememberReply);
window.addEventListener('beforeunload', (event) => {
    if (drafts.size || state.settingsDirty || byId('announcement-text')?.value.trim() ||
        (byId('correction')?.open && byId('correction-text').value !== byId('correction-original').textContent)) event.preventDefault();
});
byId('discard').onclick = () => {
    if (byId('unsent').hidden || !confirm('丢弃这条提问的本地草稿？已有的裁判回复会保留。')) return;
    drafts.delete(state.selected);
    renderQueue();
    byId('question-title').focus();
};

function updateActions() {
    const blocked = state.busy || state.expired;
    for (const button of root.querySelectorAll('form button, #desk-link-list button, #desk-announcement-history button')) {
        button.disabled = blocked;
    }
    const row = state.data?.pending.find(item => item.id === state.selected);
    byId('send').disabled = blocked || !row || !!row.claim && !row.claim.mine;
    for (const field of byId('reply').querySelectorAll('textarea, select, input')) {
        field.disabled = state.expired || !!state.replying && state.replying === state.selected;
    }
}

function showQuestion(row) {
    byId('question-detail').hidden = !row;
    byId('no-selection').hidden = !!row;
    if (!row) {
        byId('question-title').textContent = '提问详情';
        byId('no-selection').textContent = state.selected ? '这条提问已不在当前队列，请从列表重新选择。'
            : state.data[state.tab].length ? '请更换分类或查看全部提问。' : states[state.tab];
        return;
    }
    const { team, claim, reply } = row;
    byId('question-title').textContent = row.label;
    byId('question-meta').textContent = [team.name, team.seat ? `座位 ${team.seat}` : '', date(row.at),
        reply ? '' : `等待 ${duration(state.data.now - row.at)}`, claim ? `处理中 · ${claim.name}` : ''].filter(Boolean).join(' · ');
    showMarkdown(byId('question-text'), row.text);
    byId('existing-reply').hidden = !reply;
    showMarkdown(byId('existing-text'), reply?.text);
    byId('reply').hidden = !!reply;
    const unsent = byId('unsent');
    const draft = drafts.get(row.id);
    unsent.hidden = !reply || !draft;
    if (unsent.dataset.draftId !== row.id) unsent.open = false;
    unsent.dataset.draftId = row.id;
    const unsentText = unsent.hidden ? '' : [
        draft.text && '私下回复\n' + draft.text, draft.announcement && '公告草稿\n' + draft.announcement,
    ].filter(Boolean).join('\n\n');
    if (byId('unsent-text').textContent !== unsentText) byId('unsent-text').textContent = unsentText;
    if (reply) {
        if (state.draftId === row.id) state.draftId = null;
        return;
    }
    byId('claim').hidden = !!claim;
    byId('release').hidden = !claim || (!claim.mine && !runtime.manager);
    byId('release').textContent = claim && !claim.mine ? '解除认领' : '释放认领';
    if (state.draftId !== row.id) {
        state.draftId = row.id;
        byId('reply').querySelector('.desk-post-error')?.remove();
        byId('reply').reset();
        byId('draft').hidden = !draft;
        if (draft) {
            byId('reply-text').value = draft.text;
            byId('preset').value = draft.preset;
            byId('public').checked = draft.share;
            byId('public-text').value = draft.announcement;
            byId('public-live').checked = draft.live;
        }
        setPublicFields();
        previewReply();
        previewPublic();
    }
}

function noRows(columns, message) {
    const row = element('tr');
    const cell = element('td', message, 'supplementary');
    cell.colSpan = columns;
    row.append(cell);
    return row;
}

function renderQueue() {
    const list = byId('queue');
    const filtered = rowsForTab();
    // A poll must never redirect a live reply editor to the next team.
    state.selected ??= filtered[0]?.id ?? null;
    const focused = document.activeElement?.dataset?.question;
    list.replaceChildren(fragments(filtered, (row) => {
        const tr = element('tr');
        const button = element('button', '查看', 'button');
        button.type = 'button';
        button.dataset.question = row.id;
        if (row.id === state.selected) { button.classList.add('primary'); button.setAttribute('aria-current', 'true'); }
        const { team, claim, reply } = row;
        const time = state.data.now - row.at;
        const label = [row.label, team.name, team.seat].filter(Boolean).join(' · ');
        const meta = reply ? date(reply.at) : `等待 ${duration(time)}${claim ? ` · 处理中 · ${claim.name}` : ''}`;
        button.setAttribute('aria-label', '查看提问 ' + label);
        const action = element('td'); action.append(button);
        tr.append(element('td', label), element('td', row.text, 'desk-preview'), element('td', meta, !reply && time > 5 * 60_000 ? 'text-red desk-delayed' : ''), action);
        return tr;
    }));
    if (!filtered.length) {
        const count = state.data[state.tab].length;
        const row = noRows(4, count ? '当前分类' + states[state.tab] : states[state.tab]);
        if (count) {
            const all = element('button', '查看全部 ' + count + ' 条', 'button');
            all.type = 'button';
            all.onclick = () => {
                byId('subject').value = '';
                selectFirst();
                byId('subject').focus();
            };
            row.firstElementChild.append(' ', all);
        }
        list.append(row);
    }
    if (focused) [...list.querySelectorAll('[data-question]')].find((node) => node.dataset.question === focused)?.focus({ preventScroll: true });
    const row = filtered.find(item => item.id === state.selected) ||
        (state.tab === 'pending' && state.data.answered.find(item => item.id === state.selected));
    showQuestion(row);
    updateActions();
}

// Keep the editor outside the table so polling never replaces the current draft
// or silently switches the revision an administrator is about to change.
function reviewAnnouncement(row, remove) {
    const dialog = byId('correction'), form = byId('correction-form');
    const input = byId('correction-text'), cancel = byId('correction-cancel');
    const original = byId('correction-original');
    form.querySelector('.desk-post-error')?.remove();
    byId('correction-title').textContent = remove ? '撤回公告' : '更正公告';
    byId('correction-info').textContent = row.label + ' · ' + date(row.at) + '。' +
        (remove ? '撤回后会通知全部参赛队忽略这条公告。' : '更正后会通知全部参赛队，并重新统计送达情况。');
    original.textContent = row.text;
    original.hidden = !remove;
    byId('correction-editor').hidden = remove;
    byId('correction-submit').textContent = remove ? '确认撤回' : '发布更正';
    input.disabled = remove;
    input.value = row.text;
    if (!remove) previewCorrection();
    cancel.onclick = () => dialog.close();
    dialog.oncancel = event => { if (state.busy) event.preventDefault(); };
    form.onsubmit = async event => {
        event.preventDefault();
        if (state.busy || state.expired) return;
        input.readOnly = true;
        try {
            await send({
                action: remove ? 'announcement-remove' : 'announcement-edit',
                id: row.id, version: row.version, previous: row.text, text: remove ? undefined : input.value,
            }, remove ? '已撤回公告。' : '已发布更正。', () => dialog.close(), form);
        } finally {
            input.readOnly = false;
            if (state.expired) dialog.close();
        }
    };
    dialog.showModal();
    (remove ? cancel : input).focus();
}

function renderAnnouncementList() {
    const history = byId('announcement-history');
    const expanded = new Set([...history.querySelectorAll('details[open]')].map(el => el.dataset.id));
    history.replaceChildren(fragments(state.data.announcements, (row) => {
        const tr = element('tr');
        const content = element('div', undefined, 'typo richmedia');
        showMarkdown(content, row.text);
        const message = element('td'); message.append(content);
        if (row.delivery) {
            const { confirmed, total, missing, version, delivered, channels } = row.delivery;
            const list = element('details');
            list.dataset.id = row.id;
            list.open = expanded.has(row.id);
            const summary = channels ? [
                channels.web && `网页确认 ${channels.webConfirmed} / ${channels.web} 队`,
                channels.cc && `CC 送达 ${channels.ccDelivered} / ${channels.cc} 队`,
                channels.waiting && `待排区 ${channels.waiting} 队`,
            ].filter(Boolean).join(' · ') : delivered === undefined ? `已确认 ${confirmed} / ${total} 队 · 待确认 ${missing.length} 队`
                : 'CC 已送达 ' + delivered + ' / ' + total + ' 队 · 未送达 ' + missing.length + ' 队';
            list.append(element('summary', summary));
            if (missing.length) {
                const labels = { web: '网页待确认', cc: 'CC 未送达', waiting: '待排区' };
                const names = element('p', missing.map(team =>
                    [channels && labels[team.channel], team.seat, team.name].filter(Boolean).join(' ')).join('、'));
                names.style.cssText = 'max-height:12rem;overflow:auto;overflow-wrap:anywhere';
                list.append(names);
                if (channels ? channels.webConfirmed < channels.web : delivered === undefined) {
                    const remind = element('button', channels ? '提醒未确认的网页队伍' : '提醒未确认队伍', 'button');
                    remind.type = 'button';
                    remind.onclick = () => void send({ action: 'announcement-remind', id: row.id, version }, '已处理提醒，请核对确认名单。');
                    list.append(remind);
                }
            }
            message.append(list);
        }
        if (runtime.manageNotices && row.version) {
            const actions = element('div', undefined, 'desk-correction-actions');
            for (const remove of [false, true]) {
                const button = element('button', remove ? '撤回' : '更正', 'rounded button');
                button.type = 'button';
                button.onclick = () => reviewAnnouncement(row, remove);
                actions.append(button);
            }
            message.append(actions);
        }
        tr.append(element('td', row.label), element('td', (row.corrected ? '更正 · ' : '') + date(row.at)), message);
        return tr;
    }));
    if (!state.data.announcements.length) history.append(noRows(3, states.announcements));
}

function renderLinks() {
    const target = byId('link-list');
    const items = state.data.links;
    const signature = JSON.stringify(items);
    if (target.dataset.signature === signature) return;
    target.dataset.signature = signature;
    target.replaceChildren(fragments(items, (assignment) => {
        const tr = element('tr');
        const subject = state.data.subjects.find((item) => item.pid === assignment.pid)?.label || `题目 #${assignment.pid} 已移出比赛`;
        const actions = element('td');
        if (assignment.url) {
            const link = element('a', '打开答疑员链接', 'rounded button');
            link.href = assignment.url;
            link.target = '_blank';
            link.rel = 'noreferrer';
            const copy = element('button', '复制链接', 'rounded button');
            copy.type = 'button';
            copy.onclick = async () => {
                try {
                    const url = new URL(assignment.url, location.origin).href;
                    if (navigator.clipboard) await navigator.clipboard.writeText(url);
                    else {
                        const input = element('input');
                        input.value = url;
                        input.style.position = 'fixed';
                        input.style.opacity = '0';
                        actions.append(input);
                        input.select();
                        const copied = document.execCommand('copy');
                        input.remove();
                        if (!copied) throw new Error();
                    }
                    status('已复制答疑员链接。');
                } catch { status('复制失败，请右键复制答疑员链接。', true); }
            };
            const rotate = element('button', '更换链接', 'rounded button');
            rotate.type = 'button';
            rotate.onclick = () => send({ action: 'link-rotate', id: assignment.id }, '已更换链接。');
            actions.append(link, copy, rotate);
        }
        const remove = element('button', '撤销链接', 'rounded button');
        remove.type = 'button';
        remove.onclick = () => send({ action: 'link-remove', id: assignment.id }, '已撤销链接。');
        actions.append(remove);
        tr.append(element('td', assignment.label), element('td', subject), actions);
        return tr;
    }));
    if (!items.length) target.append(noRows(3, '暂无答疑员链接'));
}
function render() {
    const { data } = state;
    byId('viewer').textContent = data.viewer ? ` · ${data.viewer}` : '';
    byId('pending-count').textContent = data.stats.pending;
    byId('answered-count').textContent = data.stats.answered;
    byId('response').textContent = duration(data.stats.averageResponseMs);
    byId('count-by-subject').replaceChildren(fragments(data.stats.subjects, (item) => {
        const row = element('tr'); row.append(element('td', item.label), element('td', item.count));
        return row;
    }));
    const subjects = data.subjects.map(({ pid, label }) => [pid, label]);
    fillSelect(byId('subject'), [['', '全部分类']], subjects);
    fillSelect(byId('preset'), [['', '选择回复模板']], (data.settings?.replies ?? data.replies).map((text) => [text, text]));
    if (state.tab === 'pending' || state.tab === 'answered') renderQueue();
    if (state.tab === 'announcements') renderAnnouncementList();
    if (!runtime.manager) return;
    fillSelect(byId('announcement-subject'), [], subjects);
    fillSelect(byId('announcement-preset'), [['', '选择公告模板']], runtime.announcementTemplates.map(({ name, text }) => [text, name]));
    fillSelect(byId('link-subject'), [['', '请选择']], subjects.filter(([pid]) => pid > 0));
    if (state.tab === 'settings') {
        if (!state.settingsDirty) {
            byId('reply-templates').value = data.settings.replies.join('\n');
            byId('freeze-minutes').value = data.settings.freezeMinutes;
        }
        byId('freeze-state').textContent = data.freeze.at
            ? `当前封榜时间 ${date(data.freeze.at)}${data.freeze.sent ? ' · 已发送自动提醒' : ''}`
            : '本场比赛未设置封榜时间。';
        renderLinks();
    }
}

async function refresh({ sound = true } = {}) {
    if (state.expired || !root.isConnected) return;
    const read = ++state.reads;
    try {
        const response = await fetch(runtime.dataUrl, { headers: { Accept: 'application/json' }, cache: 'no-store' });
        if (read !== state.reads || !root.isConnected) return;
        if (response.status === 404 || response.status === 403 || response.status === 401) {
            state.expired = true;
            for (const control of root.querySelectorAll('form button, button[data-desk-tab]')) control.disabled = true;
            if (byId('correction')?.open) byId('correction').close();
            updateActions();
            return status(runtime.manager ? '管理权限已失效，请刷新页面。' : '答疑员链接已失效。', true);
        }
        if (!response.ok) throw new Error();
        const next = await response.json();
        if (read !== state.reads || !root.isConnected) return;
        const previous = state.data && new Set(state.data.pending.map(({ id }) => id));
        if (sound && previous && next.pending.some(({ id }) => !previous.has(id))) beep();
        const visible = new Set([...next.pending, ...next.answered].map(row => row.id));
        for (const id of drafts.keys()) if (!visible.has(id)) drafts.delete(id);
        state.data = next;
        if (!state.busy) status(`列表已更新 ${links.format(next.now)}`);
        render();
    } catch {
        if (read === state.reads && !state.busy && root.isConnected) status('暂时无法获取答疑数据，稍后自动重试。', true);
    }
}
async function send(payload, message, onSuccess, form) {
    if (state.busy || state.expired) return;
    // Discard any earlier poll and only reset the fields that were actually sent.
    ++state.reads;
    state.busy = true;
    if (payload.action === 'reply') state.replying = payload.id;
    const editor = form || (payload.action === 'reply' ? byId('reply') : null);
    editor?.querySelector('.desk-post-error')?.remove();
    updateActions();
    let edited = false;
    const markEdited = () => { edited = true; };
    form?.addEventListener('input', markEdited);
    status('正在保存…');
    try {
        const response = await fetch(runtime.dataUrl, {
            method: 'POST', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
            body: new URLSearchParams({ payload: JSON.stringify(payload) }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.ok) throw new Error(typeof result.error === 'string' ? result.error : '');
        if (!edited) onSuccess?.();
        await refresh({ sound: false });
        if (!state.expired) status((result.warning || message) + (edited ? '后续修改已保留，尚未提交。' : ''), !!result.warning);
    } catch (error) {
        await refresh({ sound: false });
        if (state.expired) return;
        const reason = error instanceof TypeError || !error.message
            ? '未能确认提交结果，请先核对最新记录，避免重复提交。' : error.message;
        // Polls replace the sync timestamp. Keep submission failures beside the original editor.
        if (editor && (form || (state.selected === payload.id && !editor.hidden))) {
            const detail = element('p', reason, 'text-red desk-post-error');
            detail.setAttribute('role', 'alert');
            editor.append(detail);
            if (document.activeElement === document.body || document.activeElement?.type === 'submit') {
                detail.scrollIntoView({ block: 'nearest' });
            }
            status('提交遇到问题，请查看表单提示。', true);
        } else status(reason, true);
    } finally {
        form?.removeEventListener('input', markEdited);
        state.busy = false;
        state.replying = null;
        if (state.data && ['pending', 'answered'].includes(state.tab)) renderQueue();
        else updateActions();
    }
}

const tabFromHash = () => {
    const id = location.hash.slice(1);
    setTab(tabs.some(button => button.dataset.deskTab === id) ? id : 'pending');
};
for (const button of tabs) button.addEventListener('click', () => { location.hash = button.dataset.deskTab; });
addEventListener('hashchange', tabFromHash);
tabFromHash();
function selectFirst() {
    state.selected = null;
    renderQueue();
}
byId('subject').addEventListener('change', selectFirst);
byId('back-queue').onclick = () => {
    const target = byId('queue').querySelector('[aria-current]') || byId('queue-title');
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center' });
};
byId('queue').addEventListener('click', (event) => {
    const button = event.target.closest('[data-question]');
    if (!button) return;
    state.selected = button.dataset.question;
    renderQueue();
    const title = byId('question-title');
    title.focus({ preventScroll: true });
    title.closest('.section').scrollIntoView({ block: 'start' });
});
byId('preset').addEventListener('change', (event) => {
    if (event.target.value) byId('reply-text').value = event.target.value;
    previewReply();
    rememberReply();
});
byId('public').addEventListener('change', setPublicFields);
byId('claim').addEventListener('click', () => send({ action: 'claim', id: state.selected }, '已标记处理中。'));
byId('release').addEventListener('click', () => send({ action: 'release', id: state.selected }, '已释放认领。'));
byId('reply').addEventListener('submit', (event) => {
    event.preventDefault();
    const share = byId('public').checked;
    const id = state.selected;
    if (!id || state.draftId !== id) return;
    void send({
        action: 'reply', id, text: byId('reply-text').value, public: share,
        publicText: byId('public-text').value, live: share && runtime.live && byId('public-live').checked,
    }, share ? '已发送回复并发布公告。' : '已发送回复。', () => {
        drafts.delete(id);
        if (state.draftId === id) state.draftId = null;
        if (state.selected === id) state.selected = null;
    });
});
if (runtime.manager) {
    byId('announcement-preset').addEventListener('change', ({ target }) => {
        if (target.value) byId('announcement-text').value = target.value
            .replace('{封榜时间}', state.data.freeze.at ? date(state.data.freeze.at) : '〔请填写封榜时间〕')
            .replace('{结束时间}', date(state.data.endAt));
        previewAnnouncement();
    });
    byId('announcement-form').addEventListener('submit', (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        void send({
            action: 'announce', subject: Number(byId('announcement-subject').value),
            text: byId('announcement-text').value, important: byId('announcement-important').checked, live: runtime.live && byId('announcement-live').checked,
        }, '已向全体发布。', () => {
            form.reset();
            previewAnnouncement();
        }, form);
    });
    byId('settings-form').addEventListener('input', () => { state.settingsDirty = true; });
    byId('settings-form').addEventListener('submit', (event) => {
        event.preventDefault();
        void send({ action: 'settings', settings: {
            replies: byId('reply-templates').value.split('\n').map((line) => line.trim()).filter(Boolean),
            freezeMinutes: Number(byId('freeze-minutes').value),
        } }, '已保存设置。', () => { state.settingsDirty = false; }, event.currentTarget);
    });
    byId('links-form').addEventListener('submit', (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        void send({ action: 'link-create', pid: Number(byId('link-subject').value), label: byId('link-name').value }, '已生成答疑员链接。', () => form.reset(), form);
    });
}
void refresh();
// With the sound on, a desk left in a background tab keeps watching for new questions.
const refreshTimer = setInterval(() => {
    if (!root.isConnected || state.expired) clearInterval(refreshTimer);
    else if (!state.busy && (!document.hidden || audio?.state === 'running')) void refresh();
}, 4000);
