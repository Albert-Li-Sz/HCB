import { mountBoardFilter } from './board-filter.mjs';
// Accessibility and layout adapter for the pinned XCPCIO 0.107.1 components (desktop layout at every width).
// Ranking and submissions remain owned by the upstream Vue application.
const app = document.getElementById('app');
if (app) {
    mountBoardFilter(document.getElementById('xp-board-filter'));
    // Keep the selected sub-board when switching perspective. The audience adapter below
    // returns a shared submissions tab to the rankings while the contest is running.
    for (const link of document.querySelectorAll('.xp-view-switch')) {
        link.addEventListener('click', () => { link.hash = location.hash; });
    }
    let awardRules;
    let specialText;
    // The contest's own medal names; before they arrive, the defaults of lib/settings.ts.
    const citationOf = (tier) => awardRules?.[`${tier}Citation`] || { gold: '金奖', silver: '银奖', bronze: '铜奖' }[tier];
    window.addEventListener('hydro-xcpcio-awards', (event) => {
        const previous = awardRules;
        awardRules = event.detail.rules;
        if (['goldCitation', 'silverCitation', 'bronzeCitation', 'hiddenFrom'].some(k => previous?.[k] !== awardRules?.[k])) schedule(true);
        const podium = document.getElementById('xp-podium');
        if (podium) {
            podium.hidden = !event.detail.podium.length;
            podium.textContent = event.detail.podium.map((trophy) => `${trophy.name} ${trophy.teams.join('、')}`).join(' · ');
        }
        for (const tier of ['gold', 'silver', 'bronze']) {
            const dot = document.querySelector(`#xp-legend .xp-${tier}`);
            if (dot?.nextSibling) dot.nextSibling.textContent = citationOf(tier);
        }
        const first = document.querySelector('#xp-legend .xp-first');
        if (first) first.parentElement.hidden = !awardRules?.firstSolve;
        const special = document.getElementById('xp-special');
        const awards = event.detail.special || [];
        const text = JSON.stringify(awards);
        if (special && text !== specialText) {
            specialText = text;
            special.hidden = !awards.length;
            special.replaceChildren(...awards.map((award) => {
                const item = document.createElement('span');
                const name = document.createElement('strong');
                name.textContent = award.name;
                item.append(name, ` ${award.teams}`);
                return item;
            }));
        }
    });
    // Below this width identity and score share one column (see enhanced.css).
    const mobile = matchMedia('(max-width: 1023px)');
    let frame = 0;
    let overlays;
    let statisticsId = 0;
    const modalFocus = new Map();
    function translateLabels(modal, selector, labels) {
        for (const cell of modal.querySelectorAll(selector)) {
            const text = cell.textContent.trim();
            if (!cell.childElementCount && Object.hasOwn(labels, text) && labels[text] !== text) cell.textContent = labels[text];
        }
    }
    const hideSubmissions = !!app.closest('.xp-no-submissions');
    const isSubmissions = (element) => ['提交', 'Submissions'].includes(element.textContent.trim());
    // Built-in thumbnails live next to this script. Uploaded school logos use the same-origin image endpoint.
    const logoBase = new URL('./logos/', import.meta.url);
    let logoNames = null;
    const schoolKey = (name) => String(name).normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
    // The logo is a faint watermark behind the school (desktop) or the name (narrow screens);
    // participants without a school get the ICPC mark. Rows are recycled while scrolling, so
    // every pass sets or clears it for whatever school the row shows now.
    function setLogo(row, name) {
        const id = name === '未填写学校' ? 'icpc' : logoNames?.[schoolKey(name)];
        const src = /^[a-f0-9]{64}$/.test(id) ? `/xcpcio-school-logos/${id}.png`
            : id === 'icpc' || /^[a-f0-9]{12}$/.test(id) ? new URL(`${id}.webp`, logoBase).href : '';
        if (row.dataset.xpLogo === src) return;
        row.dataset.xpLogo = src;
        row.classList.toggle('xp-has-logo', !!src);
        if (src) row.style.setProperty('--xp-logo', `url("${src}")`); else row.style.removeProperty('--xp-logo');
    }
    // The name/school column is as wide as its longest name or school, so no blank gap sits
    // between it and the score columns. Widths are measured once from the board data and
    // then only grow (rows are virtualised; a shrinking column would jump while scrolling).
    const measure = document.createElement('canvas').getContext('2d');
    let widestText = 0;
    // Each name and school is measured once: decorate runs on every change while scrolling.
    const measured = new Set();
    // Team contests (Hydro 5.1): team name -> member names, from the board data.
    let teamMembers = null;
    function noteTexts(entries) {
        if (!measure) return false;
        let family = null;
        let widest = widestText;
        for (const { name, school, star } of entries) {
            const key = `${name}\n${school}\n${star}`;
            if (measured.has(key)) continue;
            measured.add(key);
            family ||= getComputedStyle(app).fontFamily || 'sans-serif';
            measure.font = `700 15px ${family}`;
            widest = Math.max(widest, measure.measureText(name || '').width + (star && !school ? 18 : 0));
            if (school) { measure.font = `400 12px ${family}`; widest = Math.max(widest, measure.measureText(school).width + (star ? 16 : 0)); }
        }
        if (widest <= widestText) return false;
        widestText = widest; return true;
    }
    const statusClass = (text) => {
        if (/^(accepted|correct|ac|通过)$/i.test(text)) return 'xp-st-ok';
        if (/pending|frozen|judging|waiting|compiling|running|queue|评测|封榜/i.test(text)) return 'xp-st-wait';
        if (/compil|skipped|cancel|ignored|编译|取消|忽略/i.test(text)) return 'xp-st-neutral';
        return 'xp-st-bad';
    };
    // The upstream app replaces the document title; keep the host site's.
    const hostTitle = document.title;
    const titleElement = document.querySelector('title');
    if (titleElement) {
        new MutationObserver(() => { if (document.title !== hostTitle) document.title = hostTitle; })
            .observe(titleElement, { childList: true, characterData: true, subtree: true });
    }
    // Clock ticks and single-cell results are frequent. Keep a per-table
    // renderer for the current header layout. A new row, modal, tab, header
    // or other structural change always takes the full discovery path.
    const rowRenderers = new WeakMap();
    const changedRows = new Map();
    const elapsedLabels = new Set();
    let refreshAll = false;
    function recordChange(record) {
        const target = record.target.nodeType === Node.TEXT_NODE ? record.target.parentElement : record.target;
        if (!target || record.type === 'childList' && [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType !== Node.TEXT_NODE)) return false;
        if (record.type !== 'attributes') {
            if (target.matches('.xp-contest-clock > .font-bold:not(.xp-timeline) > .float-left')) {
                elapsedLabels.add(target);
                return true;
            }
            if (target.matches('.xp-contest-clock > .font-bold:not(.xp-timeline) > .float-right, .xp-contest-clock .am-progress .tooltip-inner')) return true;
        }
        const row = target.closest('tr');
        if (!row?.classList.contains('xp-team-row')) return false;
        const table = row.closest('table');
        if (!rowRenderers.has(table)) return false;
        if (!changedRows.has(table)) changedRows.set(table, new Set());
        changedRows.get(table).add(row);
        return true;
    }
    function translateElapsed(item) {
        const text = item.firstChild;
        if (text?.nodeType === Node.TEXT_NODE && text.nodeValue.includes('当前时间')) text.nodeValue = text.nodeValue.replace('当前时间', '已用时间');
    }
    function schedule(full) {
        refreshAll ||= full;
        if (!frame) frame = requestAnimationFrame(() => { frame = 0; decorate(refreshAll); });
    }
    const observer = new MutationObserver(records => {
        if (!refreshAll) schedule(!records.every(recordChange));
    });
    const observe = () => observer.observe(app, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    function decorate(full = true) {
        if (frame) { cancelAnimationFrame(frame); frame = 0; }
        observer.disconnect();
        try {
            if (!full) {
                for (const item of elapsedLabels) translateElapsed(item);
                for (const [table, rows] of changedRows) rowRenderers.get(table)(rows);
                return;
            }
            const contestTitle = app.querySelector('div.title');
            const meta = contestTitle?.nextElementSibling;
            meta?.classList.add('xp-board-meta');
            for (const [selector, name] of [['[i-material-symbols-info-outline]', '比赛信息'], ['[i-material-symbols-share]', '分享榜单']]) {
                const control = app.querySelector(`.xp-board-meta ${selector}, .xp-board-tools ${selector}`);
                if (control && !control.closest('.xp-icon-button')) {
                    const button = document.createElement('button');
                    button.type = 'button'; button.className = 'xp-icon-button';
                    button.setAttribute('aria-label', name); button.title = name;
                    button.addEventListener('click', (event) => { if (event.target === button) control.click(); });
                    control.before(button); button.append(control);
                    control.setAttribute('aria-hidden', 'true');
                }
            }
            for (const timeline of app.querySelectorAll('.float-left + .flex-1')) {
                if (timeline.parentElement?.querySelector('sup')) {
                    const row = timeline.parentElement;
                    const clock = row.parentElement;
                    row.classList.add('xp-timeline'); clock.classList.add('xp-contest-clock');
                    if (!row.querySelector('.xp-time-toggle')) {
                        const toggle = document.createElement('button');
                        toggle.type = 'button'; toggle.className = 'xp-time-toggle';
                        toggle.textContent = '比赛时间'; toggle.setAttribute('aria-expanded', 'false');
                        toggle.addEventListener('click', () => {
                            const open = clock.classList.toggle('xp-time-expanded');
                            toggle.setAttribute('aria-expanded', String(open));
                            toggle.textContent = open ? '收起时间' : '比赛时间';
                        });
                        row.append(toggle);
                    }
                }
            }
            // Upstream labels the elapsed contest time as the current time.
            for (const item of app.querySelectorAll('.xp-contest-clock .float-left')) translateElapsed(item);
            const states = { PENDING: '未开始', RUNNING: '进行中', FROZEN: '封榜中', FINISHED: '已结束', PAUSED: '已暂停' };
            for (const dot of app.querySelectorAll('.xp-timeline .label')) {
                const label = dot.nextElementSibling;
                if (label && states[label.textContent.trim()]) label.textContent = states[label.textContent.trim()];
            }
            for (const placeholder of app.querySelectorAll('.ui.selection.dropdown > .text.default')) {
                if (placeholder.textContent.trim() === 'Group') placeholder.textContent = '筛选组别';
            }
            const menuLists = [...app.querySelectorAll('.second-level-menu-item')]
                .map((item) => item.parentElement).filter((value, index, all) => all.indexOf(value) === index);
            for (const list of menuLists) {
                list.classList.add('xp-menu-items');
                list.setAttribute('role', 'group');
                for (const item of list.querySelectorAll('.second-level-menu-item')) {
                    item.setAttribute('role', 'button'); item.tabIndex = 0;
                    item.setAttribute('aria-pressed', String(item.classList.contains('second-level-menu-item-current')));
                }
            }
            if (hideSubmissions) {
                for (const item of menuLists[1]?.querySelectorAll('.second-level-menu-item') || []) {
                    if (!isSubmissions(item)) continue;
                    item.hidden = true;
                    // Opened through a shared link: go back to the ranking.
                    if (item.classList.contains('second-level-menu-item-current')) menuLists[1].querySelector('.second-level-menu-item:not([hidden])')?.click();
                }
            }
            const groupList = menuLists[0];
            if (groupList) {
                const groupMenu = groupList.parentElement;
                groupMenu.classList.add('xp-group-menu');
                groupList.setAttribute('aria-label', '选择分榜');
                const navigation = groupMenu.parentElement?.parentElement;
                navigation?.classList.add('xp-navigation');
                if (menuLists[1]) {
                    menuLists[1].setAttribute('aria-label', '榜单功能');
                    menuLists[1].parentElement.classList.add('xp-view-menu');
                }
                let label = groupMenu.parentElement.querySelector('.xp-mobile-group');
                if (!label) {
                    label = document.createElement('label'); label.className = 'xp-mobile-group';
                    label.textContent = '选择分榜';
                    const select = document.createElement('select');
                    select.setAttribute('aria-label', '选择分榜');
                    select.addEventListener('change', () => {
                        groupList.querySelectorAll('.second-level-menu-item')[Number(select.value)]?.click();
                    });
                    label.append(select); groupMenu.after(label);
                }
                // Info and share sit beside the board switcher, so the header is a single control row.
                const tools = app.querySelector('.xp-board-tools') || meta?.querySelector(':scope > [flex]');
                if (tools && tools.parentElement !== groupMenu.parentElement) {
                    tools.classList.add('xp-board-tools'); groupMenu.parentElement.append(tools);
                }
                meta?.classList.toggle('xp-meta-empty', meta.childElementCount === 0);
                const select = label.querySelector('select');
                const items = [...groupList.querySelectorAll('.second-level-menu-item')];
                if (select.options.length !== items.length || items.some((item, index) => select.options[index]?.text !== item.textContent.trim())) {
                    select.replaceChildren(...items.map((item, index) => new Option(item.textContent.trim(), String(index))));
                }
                const selected = items.findIndex((item) => item.classList.contains('second-level-menu-item-current'));
                if (selected >= 0) select.value = String(selected);
            }
            for (const [modal, previous] of modalFocus) {
                if (!modal.isConnected) { modalFocus.delete(modal); if (previous?.isConnected) previous.focus({ preventScroll: true }); }
            }
            for (const modal of app.querySelectorAll('[z-1997]')) {
                // Team/org dialogs are rendered inside table cells upstream.
                // Move their existing root (with Vue's handlers intact) outside
                // hidden/sticky cells so neither clipping nor stacking hides it.
                if (!overlays) { overlays = document.createElement('div'); overlays.className = 'xp-overlays'; app.append(overlays); }
                if (modal.parentElement !== overlays) {
                    // A team dialog inherits the upstream table's typeface before it is moved.
                    if (modal.parentElement?.closest('[font-mono]')) modal.setAttribute('font-mono', '');
                    overlays.append(modal);
                }
                modal.classList.add('xp-modal'); modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true');
                const title = modal.querySelector('h3');
                if (title?.textContent.trim()) modal.setAttribute('aria-label', title.textContent.trim());
                // XCPCIO uses single-cell legend rows and two-column profile rows.
                // User values (including names like "Gold") are never labels.
                translateLabels(modal, 'table[w-full] td.text-center:only-child', {
                    Gold: citationOf('gold'), Silver: citationOf('silver'), Bronze: citationOf('bronze'), Honorable: '优胜',
                    'First to solve problem': '首次通过', 'Solved problem': '通过', 'Attempted problem': '未通过',
                    'Pending judgement/Frozen': '待评测 / 封榜',
                });
                translateLabels(modal, 'table[w-full][text-left] td:first-child:nth-last-child(2)', {
                    队名: teamMembers ? '队伍' : '选手', 组织: '学校', 组别: '所属榜单',
                });
                for (const button of modal.querySelectorAll('button[ml-auto]')) button.setAttribute('aria-label', '关闭弹窗');
                if (hideSubmissions) {
                    for (const button of modal.querySelectorAll('[role="group"] button')) if (isSubmissions(button)) button.hidden = true;
                }
                for (const input of modal.querySelectorAll('input.sr-only[type="checkbox"]')) {
                    const label = input.parentElement.textContent.trim() || input.parentElement.previousElementSibling?.textContent.trim();
                    if (label) input.setAttribute('aria-label', label);
                }
                if (!modalFocus.has(modal)) {
                    modalFocus.set(modal, document.activeElement); modal.tabIndex = -1; modal.focus({ preventScroll: true });
                }
            }
            for (const table of app.querySelectorAll('table')) {
                // Dialogs own their tables, scroll containers and result colours.
                if (table.closest('.xp-modal')) continue;
                const scroll = table.parentElement;
                scroll.classList.add('xp-table-scroll');
                scroll.tabIndex = 0; scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', '榜单表格，可横向滚动');
                const host = scroll.parentElement;
                host?.classList.add('xp-table-host'); host?.parentElement?.classList.add('xp-table-host');
                if (!table.classList.contains('standings')) {
                    table.classList.add('xp-data-table');
                    // Submission lists: colour the result so accepted, rejected and pending stand apart.
                    const column = [...(table.tHead?.rows[0]?.cells || [])].findIndex((cell) => /^(status|状态|结果)$/i.test(cell.textContent.trim()));
                    if (column >= 0) {
                        for (const row of table.tBodies[0]?.rows || []) {
                            const cell = row.cells[column];
                            if (!cell) continue;
                            const wanted = statusClass(cell.textContent.trim());
                            if (!cell.classList.contains(wanted)) {
                                cell.classList.remove('xp-st-ok', 'xp-st-wait', 'xp-st-neutral', 'xp-st-bad');
                                cell.classList.add('xp-status', wanted);
                            }
                        }
                    }
                    continue;
                }
                const headers = [...(table.tHead?.rows[0]?.cells || [])];
                if (!headers.length) { table.classList.add('xp-legend-table'); continue; }
                table.id ||= `xp-standings-${++statisticsId}`;
                let tools = scroll.nextElementSibling;
                if (!tools?.classList.contains('xp-table-tools')) {
                    tools = document.createElement('div'); tools.className = 'xp-table-tools';
                    const button = document.createElement('button'); button.type = 'button';
                    button.className = 'xp-statistics-toggle'; button.setAttribute('aria-controls', table.id);
                    button.setAttribute('aria-expanded', 'false');
                    const label = document.createElement('span'); label.textContent = '展开题目统计';
                    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
                    icon.setAttribute('viewBox', '0 0 16 16'); icon.setAttribute('aria-hidden', 'true');
                    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                    path.setAttribute('d', 'm4 6 4 4 4-4'); icon.append(path);
                    button.append(label, icon); tools.append(button); scroll.after(tools);
                    button.addEventListener('click', () => {
                        const open = table.classList.toggle('xp-statistics-open');
                        button.setAttribute('aria-expanded', String(open));
                        label.textContent = open ? '收起题目统计' : '展开题目统计';
                    });
                }
                const hasSchool = /^(Organization|School|学校|组织|单位)$/i.test(headers[1]?.textContent.trim());
                const names = ['rank', ...(hasSchool ? ['school'] : []), 'team', 'solved', 'penalty'];
                const who = teamMembers ? '队伍' : '选手';
                const translations = ['名次', ...(hasSchool ? ['学校'] : []), hasSchool ? `${who} / 学校` : who, '过题', '罚时'];
                headers.slice(0, names.length).forEach((header, index) => {
                    header.classList.add(`xp-col-${names[index]}`);
                    if (!header.childElementCount && header.textContent !== translations[index]) header.textContent = translations[index];
                });
                for (const [column, header] of headers.slice(names.length, -2).entries()) {
                    header.classList.add('xp-col-problem');
                    // CCPC 新榜单模式: from `hiddenFrom` on, a column is a position in each row, not a problem.
                    header.classList.toggle('xp-problem-hidden', awardRules?.hiddenFrom !== undefined && column >= awardRules.hiddenFrom);
                    // Headers carry the contest's Hydro balloon colour inline. The server sends
                    // #e2e8f0 for problems that have none; those stay plain like the other headers.
                    const fill = header.style.backgroundColor;
                    header.classList.toggle('xp-problem-plain', !fill || fill.replace(/\s/g, '') === 'rgb(226,232,240)');
                }
                const statistics = { Submitted: '提交', Attempted: '尝试', Accepted: '通过', Dirt: '失误率', SE: '难度', 'First Solved': '最早通过', 'Last Solved': '最后通过' };
                const tips = ['失误率：已通过题目上的错误提交占这些题目全部提交的比例。', '平均难度：一道题被 M 名选手中的 N 名通过时难度为 (M−N)/M，取所过题目的平均值。'];
                headers.slice(-2).forEach((header, index) => {
                    // Upstream tooltips are static English text; replace them once.
                    const tip = header.querySelector('[role="tooltip"]');
                    if (tip && tip.dataset.xpTip !== '1') { tip.textContent = tips[index]; tip.dataset.xpTip = '1'; }
                });
                for (const header of headers.slice(-2)) {
                    const walker = document.createTreeWalker(header, NodeFilter.SHOW_TEXT);
                    while (walker.nextNode()) {
                        const node = walker.currentNode; const translated = statistics[node.textContent.trim()];
                        if (translated) node.textContent = translated;
                    }
                }
                table.style.setProperty('--xp-problems', String(Math.max(0, headers.length - names.length - 2)));
                table.classList.toggle('xp-no-school', !hasSchool);
                const render = rows => renderRows(table, rows, names, hasSchool, statistics);
                rowRenderers.set(table, render);
                render(table.tBodies[0]?.rows || []);
            }
        } finally {
            refreshAll = false;
            changedRows.clear();
            elapsedLabels.clear();
            observe();
        }
    }
    function setAttribute(el, key, value) {
        if (el.getAttribute(key) !== value) el.setAttribute(key, value);
    }
    function renderRows(table, rows, names, hasSchool, statistics) {
        const teamIndex = names.indexOf('team');
        const entries = [];
        for (const row of rows) {
            const cells = row.cells;
            if (row.querySelector('td.stnd.relative')) {
                if (!row.classList.contains('xp-team-row')) row.classList.add('xp-team-row');
                names.forEach((name, index) => {
                    const cls = `xp-col-${name}`;
                    if (cells[index] && !cells[index].classList.contains(cls)) cells[index].classList.add(cls);
                });
                const rank = cells[0];
                const medal = ['gold', 'silver', 'bronze'].find((name) => rank.classList.contains(name));
                const citation = medal && citationOf(medal);
                const place = `第 ${rank.textContent.trim()} 名`;
                let rankLabel = citation ? `${citation}，${place}` : place;
                let rankTitle = citation || '';
                const team = cells[teamIndex];
                const schoolAction = hasSchool ? cells[1]?.querySelector('.cursor-pointer, [cursor-pointer]') : null;
                const schoolName = schoolAction?.textContent.trim() || '';
                const teamName = team?.querySelector('[line-clamp-2]')?.textContent.trim() || '';
                const members = teamMembers?.get(teamName);
                const profile = team?.querySelector('.cursor-pointer, [cursor-pointer]');
                if (profile) {
                    setAttribute(profile, 'title', members ? `${teamName}\n队员：${members.join('、')}` : teamName);
                    if (!profile.matches('button, a[href]')) {
                        setAttribute(profile, 'role', 'button');
                        setAttribute(profile, 'tabindex', '0');
                        setAttribute(profile, 'aria-haspopup', 'dialog');
                    }
                }
                const star = team?.querySelector('[class~="i-line-md:star-alt-filled"]');
                if (star) { setAttribute(star, 'title', '打星选手'); setAttribute(star, 'aria-label', '打星选手'); }
                let school = team?.querySelector('.xp-mobile-school');
                if (hasSchool && team && !school) {
                    school = document.createElement('button'); school.type = 'button'; school.className = 'xp-mobile-school';
                    school.addEventListener('click', () => row.cells[1]?.querySelector('.cursor-pointer, [cursor-pointer]')?.click()); team.append(school);
                }
                // Name on the first line, school on the second; unofficial (打星) participants get
                // a star after the school instead of after the name.
                const unofficial = !!star;
                entries.push({ name: teamName, school: schoolName, star: unofficial });
                if (rank.textContent.trim() === 'DQ') {
                    rankLabel = 'DQ，取消资格';
                    rankTitle = '取消资格，不计入成绩';
                } else if (unofficial) {
                    if (rank.textContent.trim() !== '*') rank.textContent = '*';
                    rankLabel = '打星选手';
                }
                setAttribute(rank, 'aria-label', rankLabel);
                setAttribute(rank, 'title', rankTitle);
                const label = `${schoolName}${unofficial ? ' ★' : ''}`;
                if (school && school.dataset.xpName !== label) {
                    school.dataset.xpName = label;
                    school.replaceChildren(document.createTextNode(schoolName));
                    if (unofficial) {
                        const mark = document.createElement('span'); mark.className = 'xp-star'; mark.textContent = '★';
                        mark.title = '打星选手'; school.append(mark);
                    }
                    school.title = unofficial ? `${schoolName}（打星）` : schoolName;
                    school.setAttribute('aria-label', `查看学校：${schoolName}${unofficial ? '，打星选手' : ''}`);
                }
                setLogo(row, hasSchool ? schoolName : '');
                let result = team?.querySelector('.xp-mobile-result');
                if (team && !result) {
                    result = document.createElement('div'); result.className = 'xp-mobile-result';
                    result.append(document.createElement('strong'), document.createElement('span'));
                    team.append(result);
                }
                if (result) {
                    const solved = `${cells[teamIndex + 1].textContent.trim()} 题`;
                    const penalty = `${cells[teamIndex + 2].textContent.trim()} 罚时`;
                    if (result.firstElementChild.textContent !== solved) result.firstElementChild.textContent = solved;
                    if (result.lastElementChild.textContent !== penalty) result.lastElementChild.textContent = penalty;
                }
                for (const cell of row.querySelectorAll('td[aria-label^="首次通过"]:not(.first-solve)')) cell.removeAttribute('aria-label');
                for (const cell of row.querySelectorAll('td.first-solve')) {
                    setAttribute(cell, 'aria-label', `首次通过，${cell.textContent.trim().replace(/\s+/g, ' ')}`);
                }
            } else {
                // The upstream virtual list reuses a team tr as an empty spacer
                // after a viewport change. Clear only our own row decoration.
                if (row.classList.contains('xp-team-row')) {
                    row.classList.remove('xp-team-row');
                    setLogo(row, '');
                }
                // Keep problem statistics aligned when identity and
                // score columns are combined on small screens.
                const span = row.querySelector('[colspan]');
                if (span) {
                    span.dataset.xpColspan ||= span.getAttribute('colspan');
                    span.colSpan = Number(span.dataset.xpColspan) - (mobile.matches ? (hasSchool ? 3 : 2) : 0);
                }
                const label = cells[1]?.querySelector('b');
                if (label && statistics[label.textContent.trim()]) label.textContent = statistics[label.textContent.trim()];
            }
        }
        noteTexts(entries);
        const content = `${Math.ceil(Math.min(280, Math.max(96, widestText + 6)))}px`;
        if (widestText && table.style.getPropertyValue('--xp-team-content') !== content) table.style.setProperty('--xp-team-content', content);
    }
    app.addEventListener('keydown', (event) => {
        const modal = overlays?.lastElementChild;
        if (event.key === 'Escape' && modal && !event.defaultPrevented && modal.contains(event.target)) {
            modal.querySelector('button[ml-auto]')?.click();
            return;
        }
        if (event.key === 'Tab' && modal) {
            const focusable = [...modal.querySelectorAll('button, a[href], input, select, textarea, [tabindex="0"]')]
                .filter((element) => !element.disabled && element.getClientRects().length);
            const target = event.shiftKey ? focusable.at(-1) : focusable[0];
            if (target && (event.target === modal || (event.shiftKey ? event.target === focusable[0] : event.target === focusable.at(-1)))) {
                event.preventDefault(); target.focus();
            }
        }
        if (!['Enter', ' '].includes(event.key)) return;
        const item = event.target.closest('.second-level-menu-item, .xp-team-row .xp-col-team [role="button"][aria-haspopup="dialog"]');
        if (item && event.target === item) { event.preventDefault(); item.click(); }
    });
    mobile.addEventListener('change', () => decorate());
    decorate();
    // Size the name column from every participant, not only the rows rendered so far.
    if (typeof window.DATA_SOURCE === 'string') {
        fetch(window.DATA_SOURCE.split('#')[0], { headers: { Accept: 'application/json' } }).then((response) => (response.ok ? response.json() : null))
            .then((board) => {
                const withMembers = Array.isArray(board?.teams) ? board.teams.filter((team) => Array.isArray(team.members) && team.members.length) : [];
                if (withMembers.length) {
                    teamMembers = new Map(withMembers.map((team) => [String(team.name ?? ''), team.members.map(String)]));
                }
                const widthChanged = Array.isArray(board?.teams) && noteTexts(board.teams.map((team) => ({
                    name: String(team.name ?? ''), school: board.contest?.options?.enable_organization === false ? '' : String(team.organization ?? ''),
                    star: Array.isArray(team.group) && team.group.includes('unofficial'),
                })));
                if (withMembers.length || widthChanged) schedule(true);
            }).catch(() => {});
    }
    fetch('/xcpcio-school-logos/index.json').then(response => { if (!response.ok) throw new Error(); return response.json(); })
        .catch(() => fetch(new URL('index.json', logoBase)).then(response => response.json()))
        .then((index) => { if (index?.names) { logoNames = index.names; decorate(); } }).catch(() => {});
}
