import { ScreenWall } from './screen-wall.js';
import { arrange, screenLayout } from './screen-layout.js';

export const counts = ['单屏', '双屏', '三屏', '四屏'];
const empty = (type = 'scoreboard', blank = false) => ({ type, options: {}, scale: 1, blank });
const saved = d => ({ type: d.type, boardId: d.boardId, name: d.name, scale: d.scale });
export const assignment = d => ({ id: d.id, previous: saved(d), revision: d.wall?.revision || 0 });
export const currentPanes = (d, runtime) => d.wall?.layouts[d.wall.count] || [
    { ...empty(d.type), options: d.boardId && runtime.standingsTypes.includes(d.type) ? { boardId: d.boardId } : {} },
];

export function editWall(device, runtime, el, action, refresh) {
    const layouts = structuredClone(device.wall?.layouts || { 1: currentPanes(device, runtime) });
    let count = device.wall?.count || 1, selected = 0, generation = 0, timer, previewing = false, ready = false;
    const panes = () => layouts[count];
    const width = device.client?.width || 1920, height = device.client?.height || 1080;
    const dialog = el('dialog', { class: 'wall-editor', 'aria-label': '分屏设置' });
    const button = (text, fn, primary = false) => {
        const node = el('button', { type: 'button', class: 'button' + (primary ? ' primary' : ''), text });
        node.onclick = fn;
        return node;
    };
    const modes = el('div', { class: 'wall-tabs', role: 'group', 'aria-label': '布局' });
    const slots = el('div', { class: 'wall-tabs', role: 'group', 'aria-label': '选择分区' });
    const controls = el('div', { class: 'wall-fields' });
    const preview = el('div', { class: 'wall-output', inert: '' });
    Object.assign(preview.style, { width: width + 'px', height: height + 'px' });
    const overlay = el('div', { class: 'wall-targets' });
    const stage = el('div', { class: 'wall-stage' }, preview, overlay);
    stage.style.aspectRatio = width + ' / ' + height;
    stage.style.maxWidth = (height > width ? Math.round(54 * width / height) + 'vh' : '100%');
    const wall = new ScreenWall(preview);
    const resize = new ResizeObserver(() => { preview.style.transform = 'scale(' + stage.clientWidth / width + ')'; });
    resize.observe(stage);
    const hint = el('span', { role: 'status', class: 'wall-feedback' });
    const save = button('应用到此设备', async () => {
        if (!ready) return;
        save.disabled = true;
        try {
            await action({ action: 'layout', ...assignment(device), panes: panes() });
            dialog.close();
            await refresh(device.id);
        } catch (e) { hint.textContent = e.message; save.disabled = false; }
    }, true);
    const dimensions = (device.online ? '' : device.client ? '离线 · 上次尺寸 · ' : '模拟尺寸 · ') + width + ' × ' + height;
    const bar = el('div', { class: 'wall-bar' }, el('strong', { text: device.name + ' · 分屏设置' }), modes);
    const caption = el('div', { class: 'wall-caption' }, el('span', { text: dimensions }), button('刷新预览', () => schedule(0)));
    const body = el('div', { class: 'wall-main' },
        el('div', { class: 'wall-left' }, stage, caption), el('div', { class: 'wall-settings' }, slots, controls));
    dialog.append(bar, body, el('div', { class: 'wall-bar' }, hint, button('取消', () => dialog.close()), save));
    document.getElementById('hydro-screens').append(dialog);
    dialog.addEventListener('close', () => {
        generation++;
        clearTimeout(timer);
        resize.disconnect();
        wall.dispose();
        dialog.remove();
    }, { once: true });

    function select(i) {
        selected = i;
        for (const group of [slots, overlay]) [...group.children].forEach((node, index) =>
            node.setAttribute('aria-pressed', String(index === selected)));
        fields();
    }
    function positions(layout) {
        slots.replaceChildren();
        overlay.replaceChildren();
        layout.positions.forEach((label, i) => {
            const name = panes()[i].blank ? '黑屏' : runtime.labels[panes()[i].type];
            const tab = button(label, () => select(i));
            tab.title = name;
            const target = button('', () => select(i));
            target.setAttribute('aria-label', label + ' · ' + name);
            target.setAttribute('aria-pressed', String(i === selected));
            tab.setAttribute('aria-pressed', String(i === selected));
            if (panes()[i].blank) target.textContent = '黑屏';
            slots.append(tab);
            overlay.append(target);
        });
        arrange(overlay, layout);
    }
    function choose(next) {
        if (!layouts[next]) layouts[next] = Array.from({ length: next }, (_, i) =>
            i === 0 ? structuredClone(panes()[0]) : empty('scoreboard', true));
        count = next;
        selected = 0;
        [...modes.children].forEach((node, i) => node.setAttribute('aria-pressed', String(i === count - 1)));
        positions(screenLayout(width, height, panes()));
        fields();
        schedule(0);
    }
    counts.forEach((name, i) => modes.append(button(name, () => choose(i + 1))));
    async function refreshPreview() {
        if (previewing || !dialog.open) return;
        const id = generation;
        previewing = true;
        try {
            const result = await action({ action: 'preview', panes: panes() });
            if (id !== generation) return;
            wall.layout = null;
            await wall.update(result.wall, device.scale);
            if (id !== generation) return;
            positions(wall.layout);
            const warnings = wall.report.warnings;
            hint.textContent = warnings.length ? warnings.map(i => wall.layout.positions[i]).join('、') + '区请核对内容和可读性' : '预览中 · 尚未应用';
            save.disabled = false;
            ready = true;
        } catch (e) {
            if (id === generation) hint.textContent = e.message;
        } finally {
            previewing = false;
            if (id !== generation && dialog.open) schedule(0);
        }
    }
    function schedule(delay = 240) {
        generation++;
        ready = false;
        save.disabled = true;
        clearTimeout(timer);
        const invalid = panes().findIndex(p => !(p.scale >= 0.6 && p.scale <= 2)
            || (p.options.interval != null && !(p.options.interval >= 2 && p.options.interval <= 600))
            || (p.options.target === 'custom' && !Number.isFinite(Date.parse(p.options.targetTime))));
        if (invalid >= 0) {
            hint.textContent = '请检查第 ' + (invalid + 1) + ' 区的缩放、轮播间隔和指定时间';
            return;
        }
        hint.textContent = '更新预览中…';
        timer = setTimeout(refreshPreview, delay);
    }
    function fields() {
        const pane = panes()[selected], { type, options } = pane;
        controls.replaceChildren();
        const add = (text, node) => {
            node.setAttribute('aria-label', text);
            controls.append(el('label', {}, el('span', { text }), node));
        };
        function pick(title, items, value, update) {
            const input = el('select', { class: 'select' });
            for (const [key, name] of items) input.add(new Option(name, key));
            input.value = value ?? '';
            input.onchange = () => { update(input.value); fields(); schedule(0); };
            add(title, input);
        }
        const patch = (key, value) => {
            if (value === undefined) delete options[key];
            else options[key] = value;
        };
        pick('显示页面', (runtime.wallTypes || runtime.types).map(t => [t, runtime.labels[t]]), type, next => {
            panes()[selected] = { ...empty(next), scale: runtime.scalableTypes.includes(next) ? pane.scale : 1 };
        });
        pick('显示状态', [['show', '正常显示'], ['blank', '临时黑屏']], pane.blank ? 'blank' : 'show', next => { pane.blank = next === 'blank'; });
        if (runtime.standingsTypes.includes(type)) {
            const choices = runtime.boards.map(b => [b.id, b.name]);
            if (options.boardId && !choices.some(([key]) => key === options.boardId)) choices.push([options.boardId, '原分榜已删除']);
            pick('所属分榜', [['', '跟随默认分榜'], ...choices], options.boardId, value => patch('boardId', value || undefined));
        }
        if (type === 'resolver' && count > 1) controls.append(el('span', { text: 'ICPC Tools · 原版 2D' }));
        else if (runtime.variants[type]) pick('显示样式', [['default', '跟随默认样式'], ...runtime.variants[type]],
            options.variant ?? 'default', value => patch('variant', value === 'default' ? undefined : value));
        if (type === 'groups') pick('分组方式', [['', '跟随默认'], ...runtime.groupSources], options.source, value => patch('source', value || undefined));
        if (type === 'message') {
            const box = el('textarea', { class: 'textbox', rows: 3, maxlength: 2000, placeholder: '留空跟随比赛公告文字' });
            box.value = options.text || '';
            box.oninput = () => { patch('text', box.value || undefined); schedule(); };
            add('公告文字', box);
        }
        if (type === 'countdown') {
            pick('倒计时目标', [['', '跟随默认'], ['start', '开赛'], ['end', '结束'], ['custom', '指定时间']], options.target, value => {
                patch('target', value || undefined);
                if (value !== 'custom') delete options.targetTime;
            });
            if (options.target === 'custom') {
                const field = el('input', { type: 'datetime-local', class: 'textbox' });
                if (options.targetTime) {
                    const date = new Date(options.targetTime);
                    field.value = new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
                }
                field.oninput = () => { patch('targetTime', field.value ? new Date(field.value).toISOString() : undefined); schedule(); };
                add('本地时间', field);
            }
        }
        if (type === 'scoreboard' || runtime.intervalTypes.includes(type)) {
            const interval = el('input', { type: 'number', class: 'textbox', min: 2, max: 600, step: 1,
                placeholder: type === 'scoreboard' ? '12' : '跟随默认' });
            interval.value = options.interval ?? '';
            interval.oninput = () => { patch('interval', interval.value === '' ? undefined : +interval.value); schedule(); };
            add('轮播间隔（秒）', interval);
        }
        if (runtime.scalableTypes.includes(type)) {
            const scale = el('input', { type: 'number', class: 'textbox', min: 60, max: 200, value: Math.round(pane.scale * 100) });
            scale.oninput = () => { pane.scale = +scale.value / 100; schedule(); };
            add('分区缩放（%）', scale);
        }
    }
    dialog.showModal();
    choose(count);
}
