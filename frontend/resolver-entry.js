const sections = {
    board: 'awards', overview: 'work', perspective: 'work', monitor: 'jury', jury: 'jury', desk: 'jury',
    balloons: 'venue', print: 'venue', presence: 'venue', submit: 'venue',
    results: 'results', archive: 'results', resolver: 'results', screens: 'screens',
    live: 'media', capture: 'media', recording: 'recording', reactions: 'media',
};

function entries(url, { live = true, capture = false, features = {}, mode, openPanel }, updateFeatures) {
    const base = url.replace(/\/resolver$/, '');
    const refresh = [];
    function item(id, path, iconName, label) {
        const service = { 'clarification-desk': 'desk', awards: 'board' }[id] || id;
        const li = document.createElement('li');
        li.className = 'menu__item';
        li.id = 'xcpcio-' + (id === 'submit' ? 'submit-settings' : id) + '-entry';
        const link = document.createElement('a');
        link.className = 'menu__link';
        // Hydro's nested menu padding and hover border must fit inside the sidebar.
        link.style.cssText = 'box-sizing:border-box;white-space:normal;overflow-wrap:anywhere;';
        link.setAttribute('data-no-instant', '');
        const icon = document.createElement('span');
        icon.setAttribute('aria-hidden', 'true');
        icon.className = 'icon icon-' + iconName;
        link.append(icon, ' ' + label);
        li.append(link);
        if (sections[service]) {
            const badge = document.createElement('small');
            badge.style.cssText = 'margin-inline-start:.45em;white-space:nowrap;';
            link.append(badge);
            const unavailable = service === 'live' ? !live : ['capture', 'recording', 'reactions'].includes(service) && !capture;
            const render = (flags, entryMode) => {
                if (service === 'submit') {
                    li.hidden = entryMode === 'cc';
                    link.hidden = li.hidden;
                }
                const off = flags[service] === false;
                const setup = off || unavailable || !path;
                const status = unavailable ? '站点未提供' : off ? '未开启' : '';
                if (badge.textContent !== status) badge.textContent = status;
                link.href = setup ? base + '/control?setup=' + service + '#' + sections[service] : base + '/' + path;
                if (setup && openPanel) {
                    link.setAttribute('aria-haspopup', 'dialog');
                    link.setAttribute('data-panel-title', label);
                    link.onclick = event => openPanel(event, { onFeatures: updateFeatures });
                } else {
                    link.removeAttribute('aria-haspopup');
                    link.removeAttribute('data-panel-title');
                    link.onclick = null;
                }
            };
            render(features, mode);
            refresh.push(render);
        } else link.href = base + '/' + path;
        return li;
    }
    function group(title, ...items) {
        if (!items.some(Boolean)) return null;
        const li = document.createElement('li');
        li.className = 'menu__item';
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.className = 'menu__link';
        summary.style.boxSizing = 'border-box';
        summary.style.display = 'list-item';
        summary.style.listStylePosition = 'inside';
        summary.textContent = title;
        const list = document.createElement('ul');
        list.className = 'menu';
        list.append(...items.filter(Boolean));
        details.append(summary, list);
        li.append(details);
        return li;
    }
    const items = [
        item('control', 'control', 'settings', '比赛配置与工作台'),
        item('clarification-desk', 'clarification-desk', 'comment--text', '答疑与公告'),
        group('赛场运行',
            item('overview', 'overview', 'pie-chart', '赛况总览'),
            item('presence', 'presence', 'user--multiple', '机位与在线状态'),
            item('monitor', 'monitor', 'stopwatch', '评测队列与监控'),
            item('jury', 'jury', 'edit', '裁判操作'),
            item('perspective', 'perspective', 'user', '选手视角')),
        group('现场服务',
            item('print', null, 'print', '文档打印'),
            item('balloons', 'balloons', 'balloon', '气球配送与小票'),
            item('submit', null, 'code', 'Agent 命令行提交')),
        group('成绩与颁奖',
            item('awards', 'xcpcio-settings', 'award', '榜单规则与奖项'),
            item('results', 'results', 'download', '成绩快照与导出'),
            item('archive', null, 'download', '比赛代码归档'),
            item('resolver', 'resolver', 'statistics', '滚榜预演与播放')),
        group('直播与大屏',
            item('screens', 'screens', 'preview', '大屏画面与链接'),
            item('live', 'live', 'play', '直播导播与 OBS'),
            item('capture', 'live/capture', 'security', '采集设备与录像'),
            item('recording', null, 'play', '全程录制'),
            item('reactions', 'reactions/manage', 'play', '反应视频与渲染')),
    ].filter(Boolean);
    return { items, render: (flags, entryMode) => refresh.forEach(update => update(flags, entryMode)) };
}

/** Add the entries after CCS, including when CCS finishes loading later. */
export function installResolverEntry(url, options = {}) {
    const { items, render } = entries(url, options, (flags, mode) => { if (!stopped && flags) render(flags, mode); });
    const control = url.replace(/\/resolver$/, '/control');
    const sync = ({ detail }) => {
        if (detail?.features && new URL(detail.base, location.href).pathname === control) render(detail.features, detail.mode);
    };
    window.addEventListener('hcb:features', sync);
    const removeEntries = () => items.forEach(item => item.remove());
    let stopped = false;
    let scheduled = false;
    const update = () => {
        scheduled = false;
        if (stopped) return;
        const currentContest = /\/contest\/([a-f\d]{24})(?:\/|$)/i.exec(location.pathname)?.[1];
        const targetContest = /\/contest\/([a-f\d]{24})\/resolver$/i.exec(url)?.[1];
        const currentDomain = /^\/d\/([^/]+)\//.exec(location.pathname)?.[1];
        const targetDomain = /^\/d\/([^/]+)\//.exec(url)?.[1];
        if (!currentContest || currentContest !== targetContest || (currentDomain && currentDomain !== targetDomain)) {
            removeEntries();
            return;
        }
        const ccs = document.querySelector('#contest-reset');
        const management = document.querySelector(`a[href$="/contest/${currentContest}/management"]`);
        const anchor = (ccs || management)?.closest('li');
        if (!anchor) return;
        let previous = anchor;
        for (const entry of items) {
            if (previous.nextElementSibling !== entry) previous.after(entry);
            previous = entry;
        }
    };
    const observer = new MutationObserver(() => {
        if (!scheduled) {
            scheduled = true;
            queueMicrotask(update);
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    update();
    return () => {
        stopped = true;
        observer.disconnect();
        window.removeEventListener('hcb:features', sync);
        removeEntries();
    };
}
