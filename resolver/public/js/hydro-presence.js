import { detailTable } from './hydro-workspace-table.js';
// 机位监控: every team's computer by room, its state from the reports of its contest pages, and alerts.
import { venueClock } from './venue-time.js';

const runtime = JSON.parse(document.getElementById('presence-runtime').textContent);
const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
        else if (value === true) node.setAttribute(key, '');
        else node.setAttribute(key, value);
    }
    node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
    return node;
}

const captureLabels = { recording: '采集中', connected: '已连接未采集', disconnected: '未连接' };
const labels = { online: '在线', weak: '可能离线', offline: '离线', never: '未登录' };
const loud = new Set(['sharedIp', 'ipMismatch', 'offline']);

const ago = (ms) => {
    const seconds = Math.max(0, Math.round(ms / 1000));
    if (seconds < 60) return `${seconds} 秒`;
    const minutes = Math.floor(seconds / 60);
    return minutes < 60 ? `${minutes} 分` : `${Math.floor(minutes / 60)} 时 ${minutes % 60} 分`;
};
const clock = venueClock(runtime.timeZone);
const dateTime = venueClock(runtime.timeZone, { year: 'numeric', month: 'numeric', day: 'numeric', second: '2-digit' });

$('contest-title').textContent = runtime.title;
$('back-link').href = runtime.contestUrl;

const collection = runtime.collect;
if (collection) {
    const enabled = $('collect-enabled'), networks = $('collect-networks'), link = $('collect-link'), message = $('collect-status');
    let current = collection;
    function render(value) {
        current = value;
        enabled.checked = value.enabled && Date.now() < value.deadline;
        enabled.disabled = Date.now() >= value.deadline;
        networks.value = value.networks.join(', ');
        link.href = value.url;
        link.hidden = !enabled.checked;
        message.textContent = enabled.disabled ? '本场收集已截止' : `本场收集于 ${value.deadlineText} 截止（开赛前十分钟）`;
    }
    render(current);
    const expiry = setInterval(() => {
        if (Date.now() >= current.deadline) { render(current); clearInterval(expiry); }
    }, 1000);
    $('collect-config').addEventListener('submit', async event => {
        event.preventDefault();
        if (enabled.checked && !networks.value.trim()) { message.textContent = '请填写允许网段'; networks.focus(); return; }
        try {
            const response = await fetch(runtime.settingsUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({ enabled: enabled.checked, networks: networks.value }) });
            const result = await response.json();
            if (!response.ok || result.error) throw new Error(result.error?.message || result.error || '保存失败');
            render(result);
            message.textContent = `已保存，${message.textContent}`;
        } catch (error) { message.textContent = error.message; }
    });
}

// ---------------------------------------------------------------- Sound for new alerts

const sound = $('sound');
let soundOn = false;
try { soundOn = localStorage.getItem('xcpcio-presence-sound') === '1'; } catch { /* stays off */ }
let audio = null;
const renderSound = () => { sound.setAttribute('aria-pressed', String(soundOn)); sound.classList.toggle('primary', soundOn); };
sound.addEventListener('click', () => {
    soundOn = !soundOn;
    try { localStorage.setItem('xcpcio-presence-sound', soundOn ? '1' : '0'); } catch { /* this page only */ }
    renderSound();
    if (soundOn) beep();
});
renderSound();
function beep() {
    try {
        audio ||= new AudioContext();
        const tone = audio.createOscillator();
        const gain = audio.createGain();
        tone.frequency.value = 880;
        gain.gain.setValueAtTime(0.18, audio.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.5);
        tone.connect(gain).connect(audio.destination);
        tone.start();
        tone.stop(audio.currentTime + 0.5);
    } catch { /* no audio */ }
}

// ---------------------------------------------------------------- Rendering

let known = null;
let last = null;

function counts(data) {
    const items = [];
    items.push(['Agent 在线', String(data.agents || 0)]);
    for (const state of ['online', 'weak', 'offline', 'never']) {
        if (!data.counts[state] && state !== 'online') continue;
        const name = labels[state];
        items.push([name, data.counts[state]]);
    }
    if (data.phase === 'ended') items.push(['已结束', data.total]);
    $('counts').replaceChildren(...items.map(([name, value]) => el('tr', {}, el('th', { scope: 'row', text: name }), el('td', { text: value }))));
}

const seatTone = { online: 'pass', weak: 'progress', offline: 'fail', never: 'pending' };

function tile(team, now, phase) {
    const state = labels[team.state];
    const quiet = (team.state === 'weak' || team.state === 'offline') && team.lastSeen;
    const detail = [state, quiet ? ago(now - team.lastSeen) + '前' : null, team.capture ? captureLabels[team.capture] : null,
        team.alerts.length ? team.alerts.length + ' 条告警' : null].filter(Boolean).join(' · ');
    return el('button', { type: 'button', class: 'button presence-seat', 'data-uid': team.uid,
        onclick: () => details(team.uid) },
        el('b', { text: team.seat || '无座位' }), el('span', { text: team.name }),
        el('small', { class: 'record-status--text ' + seatTone[team.state], text: detail }));
}

function map(data) {
    $('map').replaceChildren(...data.zones.map((zone) => el('section', { class: 'section visible' },
        el('div', { class: 'section__header' }, el('h2', { class: 'section__title', text: zone.zone === null ? '无座位' : zone.zone || '—' })),
        el('div', { class: 'section__body presence-grid' }, ...zone.teams.map((team) => tile(team, data.now, data.phase))))));
    if (!data.zones.length) $('map').replaceChildren(el('div', { class: 'section visible' }, el('p', { class: 'section__body supplementary', text: '暂无参赛队伍' })));
}

function alerts(data) {
    const items = data.alerts.map((alert) => el('tr', { class: 'presence-alert' },
        el('th', { scope: 'row', text: [alert.seat, alert.name].filter(Boolean).join(' · ') }),
        el('td', { text: alert.since ? alert.text + ' ' + ago(data.now - alert.since) : alert.text }),
        el('td', {}, el('button', { type: 'button', class: 'button', text: '查看机位', onclick: () => details(alert.uid) }))));
    $('alerts').replaceChildren(...(items.length ? items : [el('tr', {}, el('td', { colspan: 3, text: '暂无告警' }))]));
}

function details(uid) {
    const seats = last?.zones.flatMap((zone) => zone.teams) || [];
    const team = seats.find((item) => item.uid === uid);
    if (!team) return;
    const rows = [
        ['状态', `${labels[team.state]}${team.lastSeen && team.state !== 'online' ? ` · ${clock(team.lastSeen)}` : ''}`],
        team.members.length ? ['队员', team.members.join('、')] : null,
        ['IP', team.ip || '—'],
        team.mapped.length ? ['IP 登录', team.mapped.join('、')] : null,
        team.recent.length > 1 ? ['10 分钟内', team.recent.join('、')] : null,
        team.browser?.name ? ['浏览器', `${team.browser.name} ${team.browser.version}`] : null,
        team.firstSeen ? ['首次上线', dateTime(team.firstSeen)] : null,
        team.capture === null ? null : ['画面采集', captureLabels[team.capture]],
    ].filter(Boolean);
    const issues = (last.alerts || []).filter((alert) => alert.uid === uid);
    if (issues.some((alert) => alert.kind === 'sharedIp')) {
        const peers = seats.filter((other) => other.uid !== uid && other.ip === team.ip && ['online', 'weak'].includes(other.state));
        if (peers.length > 4) rows.push(['同一 IP 的其他机位', peers.map((other) => other.seat || other.name).join('、')]);
    }
    const dialog = el('dialog', { class: 'presence-dialog' }, el('form', { method: 'dialog' },
        el('h2', { text: `${team.seat || '无座位'} · ${team.name}` }),
        issues.length ? el('ul', { class: 'typo' }, ...issues.map((alert) => el('li', { class: 'record-status--text progress', text: alert.text }))) : null,
        detailTable(rows, '机位详情'),
        el('div', { class: 'resolver-actions' }, runtime.seatsUrl ? el('a', { class: 'button', href: runtime.seatsUrl, text: '座位与 IP' }) : null, el('button', { class: 'button primary', text: '关闭' }))));
    document.getElementById('hydro-resolver-config').append(dialog);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.showModal();
}

async function refresh() {
    try {
        const response = await fetch(runtime.dataUrl, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        last = data;
        counts(data);
        map(data);
        alerts(data);
        // A beep for alerts that are new since the last refresh (none on the first load).
        const keys = new Set(data.alerts.filter((alert) => loud.has(alert.kind)).map((alert) => `${alert.kind}:${alert.uid}`));
        if (known && soundOn && [...keys].some((key) => !known.has(key))) beep();
        known = keys;
        $('updated').textContent = `${clock(data.now)} 更新`;
        $('updated').classList.remove('text-red');
    } catch (error) {
        $('updated').textContent = `更新失败：${error.message}`;
        $('updated').classList.add('text-red');
    }
}

refresh();
// With the sound on, a monitor left in a background tab keeps watching.
setInterval(() => { if (soundOn || document.visibilityState === 'visible') refresh(); }, runtime.refreshMs || 5000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
