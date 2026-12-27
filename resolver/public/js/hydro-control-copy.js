import { $, el, formatTime, get, input, openDialog, postJson, runtime } from './hydro-manage-common.js';
import { openManagementPanel } from './management-panel.js';

const endpoint = runtime.dataUrl.replace(/\/data(?=\?|$)/, '/copy');
const hint = (text) => el('p', { class: 'supplementary', text });
const label = (text, node) => el('label', { class: 'control-field' }, text, node);
const row = (...items) => el('div', { class: 'control-row' }, ...items);
const local = (date) => new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export function copyPanel() {
    const root = el('div', { class: 'control-copy' }, hint('正在核对可用目标…'));
    async function load() {
        try {
            root.replaceChildren(editor(await get({}, endpoint)));
        } catch (error) {
            root.replaceChildren(
                hint(error.message),
                el('button', { class: 'button', type: 'button', text: '重试', onclick: load }),
            );
        }
    }
    load();
    return root;
}

function editor({ canCreate, source, targets, next, blocked }) {
    if (blocked) {
        const sites = $('control-sites');
        const href = sites?.href || runtime.base.split('?')[0].replace(/\/control$/, '/sites');
        return el('div', {}, hint(blocked), el('a', {
            class: 'button primary', href, text: '打开考点与分区', 'data-no-instant': '', 'aria-haspopup': 'dialog',
            onclick: sites?.onclick || openManagementPanel,
        }));
    }
    const points = source.rule === 'ioi' || source.rule === 'strictioi';
    const rule = source.rule === 'strictioi' ? '严格 IOI' : points ? 'IOI' : 'ACM';
    if (!canCreate && !targets.length && !next) return hint(source.rule === 'strictioi'
        ? '本场只能套用到同赛制的已有空比赛，当前没有可用的目标比赛。'
        : '当前账号不能新建比赛，也没有可套用的同赛制空比赛。');
    const status = el('div', { role: 'status' });
    const mode = el(
        'select',
        { class: 'select' },
        canCreate && new Option('新建比赛', 'create'),
        (targets.length > 0 || !!next) && new Option('套用到同域未开赛的空比赛', 'existing'),
    );
    const option = (t) => new Option(t.title + ' · ' + formatTime(t.beginAt) + ' · ' + t.problems + ' 题', t.id);
    const target = el('select', { class: 'select' }, new Option('请选择比赛', ''), ...targets.map(option));
    const more = el('button', { type: 'button', class: 'button', text: '加载更多比赛' });
    more.hidden = !next;
    more.addEventListener('click', async () => {
        if (!next || more.disabled) return;
        more.disabled = true;
        more.textContent = '正在加载…';
        try {
            const batch = await get({ after: next }, endpoint);
            const seen = new Set(targets.map((t) => t.id));
            for (const item of batch.targets) {
                if (seen.has(item.id)) continue;
                target.add(option(item));
                targets.push(item);
            }
            next = batch.next;
            more.hidden = !next;
            more.textContent = '加载更多比赛';
        } catch {
            more.textContent = '未能加载，点击重试';
        } finally {
            more.disabled = false;
        }
    });
    const selected = () => targets.find((t) => t.id === target.value);
    const start = new Date(Date.now() + 86400000);
    const end = new Date(+start + (+new Date(source.endAt) - +new Date(source.beginAt)));
    const title = input({ maxlength: 100, value: source.title.slice(0, 95) + ' · 副本' });
    const from = input({ type: 'datetime-local', value: local(start) });
    const until = input({ type: 'datetime-local', value: local(end) });
    const visible = el('input', { type: 'checkbox' });
    const problems = el('input', { type: 'checkbox' });
    const create = el(
        'div',
        {},
        label('新比赛标题', title),
        row(label('开始时间', from), label('结束时间', until)),
        hint('按本机时区填写。预览时将按赛场时区核对。'),
        el('label', { class: 'checkbox' }, visible, ' 创建后立即向域内开放报名'),
        hint('默认限制参加范围。在 Hydro 编辑比赛时可以调整。'),
    );
    const existing = el(
        'div',
        {},
        label('目标比赛', target),
        more,
        hint('仅列出同赛制、未启用分区的比赛。保留目标标题、时间、可见范围与题单。已有参赛者、成绩或机房时无法套用。'),
    );
    const reuse = el('label', { class: 'checkbox' }, problems, ' 复用本场 ' + source.problems + ' 道题（引用同域原题）');
    const message = hint('目标题单已有题目，将保留原题单。');
    const preview = el('button', { class: 'button primary', type: 'submit', text: '预览复制' });
    const form = el(
        'form',
        {},
        hint('来源 · ' + source.title + '（' + rule + '）'),
        hint(points
            ? '复制组队设置、参赛入口和功能。沿用 Hydro 得分榜，跳过 ACM 分榜、奖项、气球和机房。'
            : '复制组队设置、参赛入口、功能、手动分榜、奖项规则和空座位。'),
        hint('不会带入队伍、管理员、报名组、IP、密钥、岗位、成绩、录像和公开授权。'),
        row(label('复制方式', mode)),
        create,
        existing,
        reuse,
        message,
        row(preview),
        status,
    );
    let generation = 0;
    function sync() {
        generation++;
        status.replaceChildren();
        create.hidden = mode.value !== 'create';
        existing.hidden = !create.hidden;
        for (const field of [title, from, until]) field.disabled = create.hidden;
        preview.disabled = create.hidden && !selected();
        const keep = create.hidden && selected()?.problems > 0;
        reuse.hidden = !source.problems || !!keep || preview.disabled;
        message.hidden = !keep;
        problems.disabled = reuse.hidden;
        if (reuse.hidden) problems.checked = false;
    }
    form.addEventListener('input', sync);
    mode.addEventListener('change', () => {
        problems.checked = visible.checked = false;
        sync();
    });
    target.addEventListener('change', () => {
        problems.checked = false;
        sync();
    });
    sync();
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (preview.disabled) return;
        const serial = ++generation;
        preview.disabled = true;
        status.textContent = '正在核对最新配置与权限…';
        try {
            if (!create.hidden && (!from.value || !until.value)) throw Error('请选择开始和结束时间');
            const body = {
                mode: mode.value,
                problems: problems.checked,
                ...(create.hidden
                    ? { target: target.value }
                    : {
                          title: title.value.trim(),
                          visible: visible.checked,
                          beginAt: new Date(from.value).toISOString(),
                          endAt: new Date(until.value).toISOString(),
                      }),
            };
            const { preview: p, version } = await postJson(endpoint, { ...body, action: 'preview' });
            if (serial !== generation || !form.isConnected) return;
            status.replaceChildren();
            openDialog({
                title: '核对复制范围',
                confirm: p.existing ? '确认套用' : '确认新建',
                body: [
                    el(
                        'div',
                        { class: 'control-copy-summary' },
                        el('strong', { text: p.title }),
                        hint(formatTime(p.beginAt) + ' 至 ' + formatTime(p.endAt)),
                        hint(
                            p.existing
                                ? '目标的比赛设置将更新，标题、时间和参加范围不变。'
                                : p.visible
                                  ? '立即向域内开放'
                                  : '限制参加范围',
                        ),
                        hint(rule + ' · ' + (p.reused ? '复用原题' : p.existing ? '保留原题单' : '空题单') + ' · ' + p.problems + ' 题'),
                        typeof p.allowTeam === 'boolean' && hint(p.allowTeam ? '允许组队参赛，开启后无法关闭。' : '仅限个人参赛。'),
                        points
                            ? hint('使用 Hydro 得分榜，不复制 ACM 分榜、奖项、气球和机房。')
                            : hint(p.boards + ' 个手动分榜 · ' + p.awards + ' 个特别奖规则 · ' + p.rooms + ' 间机房 · ' + p.seats + ' 个座位'),
                        !points && hint('分榜成员和机位绑定需要重新分配。跳过 ' + p.omitted + ' 个指定队伍的特别奖。'),
                        p.replacesRules && el('p', { class: 'manage-error', text: '会替换目标原有的榜单和奖项规则。' }),
                    ),
                ],
                submit: async () => {
                    const result = await postJson(endpoint, { ...body, action: 'apply', version });
                    if (!/^[0-9a-f]{24}$/.test(result.id)) throw Error('请刷新比赛列表核对结果。');
                    const href = runtime.base
                        .split('?')[0]
                        .replace(/\/contest\/[^/]+\/control$/, '/contest/' + result.id + '/control');
                    form.replaceChildren(
                        hint('已完成 · ' + result.title),
                        el('a', { class: 'button primary', href, text: '打开目标比赛设置' }),
                    );
                },
            });
        } catch (error) {
            if (serial === generation) status.textContent = error.message;
        } finally {
            if (serial === generation) preview.disabled = false;
        }
    });
    return form;
}
