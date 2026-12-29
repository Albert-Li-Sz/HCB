const sections = {
    board: 'awards', overview: 'work', perspective: 'work', monitor: 'jury', jury: 'jury', desk: 'jury',
    balloons: 'venue', print: 'venue', presence: 'venue', submit: 'venue',
    results: 'results', archive: 'results', resolver: 'results', screens: 'screens',
    live: 'media', capture: 'media', recording: 'recording', reactions: 'media',
};

function entries(url, { live = true, capture = false, features = {}, mode, openPanel, rule, sites }, updateFeatures) {
    const base = url.replace(/\/(?:resolver|sites)$/, '');
    const points = rule === 'ioi' || rule === 'strictioi';
    const refresh = [];
    function item(id, path, iconName, label) {
        // The host already supplies its own permission-aware scoreboard link.
        if (points && ['awards', 'archive', 'resolver', 'balloons', 'screens', 'live', 'jury', 'reactions'].includes(id)) return null;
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
        } else {
            link.href = base + '/' + path;
            if (id === 'sites' && openPanel) {
                link.setAttribute('aria-haspopup', 'dialog');
                link.onclick = event => openPanel(event, { onFeatures: updateFeatures });
            }
        }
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
    const siteOnly = url.endsWith('/sites');
    const site = (sites || siteOnly) && item('sites', 'sites', 'user--multiple', '考点与分区');
    if (siteOnly) return { items: [site], render() {} };
    const items = [
        item('center', 'control/center?view=page', 'pie-chart', '办赛中心'),
        item('control', 'control', 'settings', '比赛配置与工作台'),
        site,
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
        group(points ? '比赛成绩' : '成绩与颁奖',
            item('awards', 'xcpcio-settings', 'award', '榜单规则与奖项'),
            item('results', 'results', 'download', points ? '成绩与导出' : '成绩快照与导出'),
            item('archive', null, 'download', '比赛代码归档'),
            item('resolver', 'resolver', 'statistics', '滚榜设置与播放')),
        group(points ? '监考与录像' : '直播与大屏',
            item('screens', 'screens', 'preview', '大屏画面与链接'),
            item('live', 'live', 'play', '直播导播与 OBS'),
            item('capture', 'live/capture', 'security', '采集设备与录像'),
            item('recording', null, 'play', '全程录制'),
            item('reactions', 'reactions/manage', 'play', '反应视频与渲染')),
    ].filter(Boolean);
    // The sites editor only reports the services relevant to a room. Preserve
    // the rest of the management menu when receiving this partial update.
    return { items, render(flags, entryMode) {
        features = { ...features, ...flags };
        refresh.forEach(update => update(features, entryMode));
    } };
}

/** Add the entries after CCS, including when CCS finishes loading later. */
export function installResolverEntry(url, options = {}) {
    const { items, render } = entries(url, options, (flags, mode) => { if (!stopped && flags) render(flags, mode); });
    const control = url.replace(/\/(?:resolver|sites)$/, '/control');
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
        const targetContest = /\/contest\/([a-f\d]{24})\/(?:resolver|sites)$/i.exec(url)?.[1];
        const currentDomain = /^\/d\/([^/]+)\//.exec(location.pathname)?.[1];
        const targetDomain = /^\/d\/([^/]+)\//.exec(url)?.[1];
        if (!currentContest || currentContest !== targetContest || (currentDomain && currentDomain !== targetDomain)) {
            removeEntries();
            return;
        }
        const ccs = document.querySelector('#contest-reset');
        const management = document.querySelector(`a[href$="/contest/${currentContest}/management"]`);
        // Site administrators have no native contest-management link. Attach
        // their scoped shortcut to Hydro's participant sidebar on the detail page.
        const fallback = /\/contest\/[a-f\d]{24}\/?$/i.test(location.pathname)
            && document.querySelector('.section.side ol.menu > li.menu__item');
        const anchor = (ccs || management)?.closest('li') || fallback;
        if (!anchor || items.includes(anchor)) return;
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
