
function entries(url, { live = true, capture = false, features = {} }) {
    const base = url.replace(/\/resolver$/, '');
    function item(id, path, iconName, label) {
        const service = { 'clarification-desk': 'desk', awards: 'board', 'reactions-manage': 'reactions' }[id] || id;
        if (features[service] === false) return null;
        const li = document.createElement('li');
        li.className = 'menu__item';
        li.id = 'xcpcio-' + id + '-entry';
        const link = document.createElement('a');
        link.className = 'menu__link';
        // Hydro's nested menu padding and hover border must fit inside the sidebar.
        link.style.boxSizing = 'border-box';
        link.href = base + '/' + path;
        link.setAttribute('data-no-instant', '');
        const icon = document.createElement('span');
        icon.setAttribute('aria-hidden', 'true');
        icon.className = 'icon icon-' + iconName;
        link.append(icon, ' ' + label);
        li.append(link);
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
    return [
        item('control', 'control', 'settings', '比赛配置与工作台'),
        item('clarification-desk', 'clarification-desk', 'comment--text', '答疑与公告'),
        group('赛场运行',
            item('overview', 'overview', 'pie-chart', '赛况总览'),
            item('presence', 'presence', 'user--multiple', '机位与在线状态'),
            item('monitor', 'monitor', 'stopwatch', '评测队列与监控'),
            item('jury', 'jury', 'edit', '裁判操作'),
            item('balloons', 'balloons', 'balloon', '气球配送与小票')),
        group('成绩与颁奖',
            item('awards', 'xcpcio-settings', 'award', '榜单规则与奖项'),
            item('results', 'results', 'download', '成绩快照与导出'),
            item('resolver', 'resolver', 'statistics', '滚榜预演与播放')),
        group('直播与大屏',
            item('screens', 'screens', 'preview', '大屏画面与链接'),
            live && item('live', 'live', 'play', '直播导播与 OBS'),
            live && capture && item('capture', 'live/capture', 'security', '采集设备与录像'),
            live && capture && item('reactions', 'reactions/manage', 'play', '反应视频与渲染')),
    ].filter(Boolean);
}

/** Add the entries after CCS, including when CCS finishes loading later. */
export function installResolverEntry(url, options = {}) {
    const items = entries(url, options);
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
        removeEntries();
    };
}
