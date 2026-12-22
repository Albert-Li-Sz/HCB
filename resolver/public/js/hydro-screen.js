import { paneCanvasSize } from './screen-layout.js';
import { ScreenWall } from './screen-wall.js';
import { watchDisplay } from './display-sync.js';
// Hydro big-screen page. Draws one program item with the ICPC Tools presentation ports from
// Resolver-Web v1.4.0 (PresentationView) or, for the resolver item, follows a resolver session
// read-only like Resolver-Web's watch.js. Data comes from the plugin's tokenised data endpoint.
import { bindCopyCode } from './short-code.js';
import { PresentationView } from './render/presentation-view.js';
import { ResolverStage, rendererControls } from './render/renderer.js';
import { HydroScreenExtras } from './hydro-screen-extras.js';

const runtime = JSON.parse(document.getElementById('screen-runtime').textContent);
let canvas = document.getElementById('screen');
const content = document.getElementById('screen-content');
const extras = new HydroScreenExtras(content);
let wall = null;
function clearWall() {
    wall?.dispose();
    wall?.root.remove();
    wall = null;
}
const statusEl = document.getElementById('screen-status');
let type = runtime.type;
let scale = 1;
let pairing = !!runtime.device;
let identifyTimer;
let identifyUntil = 0;
let reloadAt = 0;
const pairPanel = document.getElementById('screen-pair');
const identify = document.getElementById('screen-identify');
if (runtime.projected) pairPanel.hidden = true;
const showCode = pairPanel && bindCopyCode(document.getElementById('screen-code'), document.getElementById('screen-copy'), document.getElementById('screen-copied'));

let state = null;          // last presentation payload
let offset = 0;            // server clock minus local clock
let itemKey = '';
let itemStartedAt = performance.now();
let presentation = null;
let resolver = null;       // { view, session, steps, playback }
let failures = 0;
let lastFrame = performance.now();
let loaded = null;
let nextContentFrame = 0;
let paintedState = null;
// Remote keys from the device row: page offset and pause apply to the current item only.
let pageOffset = 0;
let paused = false;
let pausedElapsed = 0;
let acks = [];
const executed = new Set();
let watching = false;
let thumbAt = 0;
let thumbType = null;
let thumbBusy = false;

function status(text) {
    statusEl.textContent = text || '';
    statusEl.hidden = !text;
}

function size() {
    // Render at the physical resolution of the screen, capped at 4K.
    const ratio = Math.min(window.devicePixelRatio || 1, 3);
    const originalWidth = Math.min(3840, Math.round(innerWidth * ratio));
    const { width, height } = runtime.pane
        ? paneCanvasSize(innerWidth, innerHeight, ratio, state?.item?.type, state?.data?.contest?.problems?.length || 0, scale)
        : { width: originalWidth, height: Math.round(originalWidth * innerHeight / Math.max(1, innerWidth)) };
    // ResolverView sizes its own canvas from the display settings.
    if (!(resolver && !state) && (canvas.width !== width || canvas.height !== height)) {
        canvas.width = width;
        canvas.height = height;
    }
}

function noticeItem(text) {
    return { type: 'message', text };
}

const styleHolder = document.getElementById('screen-style-controls');
const styleControls = rendererControls(styleHolder, () => {
    if (resolver) selectRenderer(resolver, true).catch(error => status(error.message));
}, '跟随大屏管理');

function selectRenderer(current, retry = false) {
    return current.stage.select(styleControls.style.value || current.configured || current.game.options?.renderer, retry);
}

function releaseResolver() {
    if (resolver) canvas = resolver.stage.dispose();
    resolver = null;
    styleHolder.hidden = true;
}

async function applyResolver(data) {
    if (!data.session) {
        releaseResolver();
        state = { item: noticeItem(data.notice || '等待滚榜开始'), data: null, locale: data.locale };
        return;
    }
    state = null;
    if (!resolver || resolver.session !== data.session) {
        if (!data.game) throw new Error('观众进度不同步');
        releaseResolver();
        const baseRows = data.game.options?.rowsPerScreen || 12;
        const game = { ...data.game, options: { ...data.game.options, rowsPerScreen: Math.round(baseRows / scale) } };
        const current = { game, session: data.session, baseRows, steps: game.steps, playback: data.playback, configured: data.renderer };
        current.stage = new ResolverStage(canvas, game, () => ({ steps: current.steps, index: current.playback.index }),
            (surface, view, message) => { canvas = surface; current.view = view; styleControls.mounted(surface, view, message); });
        resolver = current;
        styleHolder.hidden = false;
        await selectRenderer(current);
        return;
    }
    const current = resolver;
    current.configured = data.renderer;
    const previous = current.playback;
    if (data.delta) {
        const { from, steps } = data.delta;
        if (from !== previous.index || data.playback.revision !== previous.revision + 1 || steps.length !== data.playback.index - from) {
            throw new Error('观众进度不同步');
        }
        for (const step of steps) current.steps.push(step);
        if (data.playback.currentAction === previous.currentAction + 1) {
            for (const step of steps) current.view.applyStep(step);
        } else current.view.seek(current.steps, data.playback.index);
    } else if (data.game) {
        const steps = data.game.steps;
        if (data.playback.revision === previous.revision + 1 && steps.length > current.steps.length && data.playback.currentAction === previous.currentAction + 1) {
            for (const step of steps.slice(current.steps.length)) current.view.applyStep(step);
        } else current.view.seek(steps, steps.length - 1);
        current.steps = steps;
    }
    current.playback = data.playback;
    await selectRenderer(current);
}

function releaseProgram() {
    releaseResolver();
    presentation = paintedState = state = loaded = null;
    content.querySelectorAll('video').forEach(video => { video.pause(); video.removeAttribute('src'); video.load(); });
    content.replaceChildren(); delete content.dataset.type;
    extras.key = itemKey = '';
    extras.state = extras.page = null;
    content.hidden = canvas.hidden = true;
    for (const key of ['session', 'index', 'revision']) delete canvas.dataset[key];
}
function applyScale(value) {
    scale = value;
    document.documentElement.style.setProperty('--screen-scale', String(scale));
    canvas.dataset.logicalWidth = String(Math.round(1920 / scale));
    if (resolver) {
        resolver.game.options.rowsPerScreen = Math.round((resolver.baseRows || 12) / scale);
        if (resolver.view) { resolver.view.options.rowsPerScreen = resolver.game.options.rowsPerScreen; resolver.view.resize(); }
    }
    extras.key = ''; paintedState = null;
}
function switchDevice(data) {
    const device = data.device;
    if (type !== data.type) { releaseProgram(); type = data.type; }
    pairing = false; pairPanel.hidden = true;
    document.body.dataset.program = type;
    if (scale !== device.scale) applyScale(device.scale);
    document.title = device.name;
    if (device.identifyUntil > data.serverTime && identifyUntil !== device.identifyUntil) {
        identifyUntil = device.identifyUntil; identify.textContent = device.name; identify.hidden = false;
        clearTimeout(identifyTimer); identifyTimer = setTimeout(() => { identify.hidden = true; }, 5000);
    }
    const key = 'xcpcio-screen-reload/' + device.id;
    if (device.reloadAt && reloadAt !== device.reloadAt && sessionStorage.getItem(key) !== String(device.reloadAt)) {
        reloadAt = device.reloadAt; sessionStorage.setItem(key, String(reloadAt)); location.reload();
    }
}
async function requestPair() {
    const response = await fetch(runtime.pairUrl, { method: 'POST', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '配对失败');
    if (data.paired) { pairing = false; return true; }
    clearWall(); releaseProgram(); type = null;
    identify.hidden = true; pairPanel.hidden = false;
    document.body.dataset.program = 'pair'; document.title = '大屏配对';
    if (document.getElementById('screen-code').textContent !== data.code) showCode(data.code);
    document.getElementById('screen-site').textContent = location.host;
    status(''); failures = 0;
    return false;
}
function currentElapsed() { return paused ? pausedElapsed : Math.max(0, performance.now() - itemStartedAt); }
// The ICPC Tools scoreboard owns row count, animation, scrolling and repeat timing.
// Remote paging only moves this window's playback clock. Never slice or redraw its standings.
function scoreboard() {
    return runtime.pane && state?.item?.type === 'scoreboard' ? presentation?.ports.instance : null;
}
function scoreboardTime(elapsed) {
    const board = scoreboard();
    return board && state.interval ? elapsed * board.pageScroll.timePerPage / (state.interval * 1000) : elapsed;
}
function currentPage() {
    const board = scoreboard();
    if (!board) return extras.page;
    const total = board.getNumPages();
    const current = Math.min(total - 1, Math.round(board.pageScroll.getScroll(scoreboardTime(currentElapsed()) % board.getRepeat())));
    return { current, total };
}
function remoteState() {
    const active = currentPage();
    const page = type !== 'resolver' && active?.total > 1 ? { page: active.current + 1, pages: active.total } : {};
    return { ...page, paused, fullscreen: !!document.fullscreenElement };
}
async function runCommand(key) {
    if (key === 'prev' || key === 'next') {
        const board = scoreboard();
        if (!board && type !== 'resolver' && state) extras.show(state, currentElapsed(), pageOffset);
        const active = currentPage();
        if (type === 'resolver' || !active || active.total <= 1) return { ok: false, message: '该画面不能翻页' };
        const step = key === 'next' ? 1 : -1;
        const target = (active.current + step + active.total) % active.total;
        if (board) {
            const { initialDelay, timePerPage, scrollTime } = board.pageScroll;
            const elapsed = (initialDelay + target * timePerPage + scrollTime / 2) / scoreboardTime(1);
            if (paused) pausedElapsed = elapsed;
            else itemStartedAt = performance.now() - elapsed;
        } else pageOffset += step;
        paintedState = null;
        return { ok: true, message: '', state: { ...remoteState(), page: target + 1 } };
    }
    if (key === 'pause') {
        if (type === 'resolver') return { ok: false, message: '滚榜画面跟随主持人' };
        if (paused) { itemStartedAt = performance.now() - pausedElapsed; paused = false; }
        else { pausedElapsed = currentElapsed(); paused = true; }
        paintedState = null;
        return { ok: true, message: paused ? '已暂停' : '已继续' };
    }
    if (key === 'fullscreen') {
        if (document.fullscreenElement) return { ok: true, message: '' };
        try { await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); return { ok: true, message: '' }; }
        catch { return { ok: false, message: '需在大屏上点击一次' }; }
    }
    if (key === 'exit-fullscreen') {
        if (!document.fullscreenElement) return { ok: false, message: '未处于全屏' };
        try { await document.exitFullscreen(); return { ok: true, message: '' }; }
        catch { return { ok: false, message: '浏览器未退出全屏' }; }
    }
    return { ok: false, message: '未知按键' };
}
async function runCommands(commands) {
    let ran = false;
    for (const command of commands) {
        if (executed.has(command.id)) continue;
        executed.add(command.id);
        if (executed.size > 64) executed.delete(executed.values().next().value);
        const result = (wall && (command.revision !== wall.revision || Date.now() + offset - command.at > 15000))
            ? { ok: false, message: '遥控指令已过期' }
            : wall && !['fullscreen', 'exit-fullscreen'].includes(command.key)
                ? await wall.remote(command) : await runCommand(command.key);
        acks.push({ id: command.id, ok: result.ok, message: result.message, state: result.state || remoteState() });
        ran = true;
    }
    return ran;
}
// What the manager's device row shows: a frame of the canvas, or the markup of a DOM screen.
function frameData(source, width, height) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(width)); c.height = Math.max(1, Math.round(height));
    c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
    const webp = c.toDataURL('image/webp', 0.6);
    return webp.startsWith('data:image/webp') ? webp : c.toDataURL('image/jpeg', 0.7);
}
function snapshot(asNode = false) {
    const clone = content.cloneNode(true);
    clone.removeAttribute('hidden');
    clone.style.setProperty('--screen-scale', String(scale));
    // Media the manager's browser cannot load (device routes, videos) become small still images.
    const live = [...content.querySelectorAll('video, img, canvas')], copies = [...clone.querySelectorAll('video, img, canvas')];
    live.forEach((element, i) => {
        const copy = copies[i];
        const local = element.tagName !== 'IMG' || /\/(?:xcpcio-screen|screen\/[a-f0-9]{64}\/wall)\//.test(
            new URL(element.currentSrc || element.src, document.baseURI).pathname);
        if (!local) return;
        const width = element.videoWidth ?? element.naturalWidth ?? element.width;
        const height = element.videoHeight ?? element.naturalHeight ?? element.height;
        let src = '';
        try { if (width && height) src = frameData(element, 320, 320 * height / width); } catch { src = ''; }
        const image = document.createElement('img');
        for (const name of ['class', 'style', 'alt']) if (copy.hasAttribute(name)) image.setAttribute(name, copy.getAttribute(name));
        if (src) image.src = src;
        copy.replaceWith(image);
    });
    for (const element of clone.querySelectorAll('script, iframe, frame, object, embed, form, link, meta, base, portal')) element.remove();
    for (const element of [clone, ...clone.querySelectorAll('*')]) {
        for (const { name, value } of [...element.attributes]) {
            if (/^on/i.test(name) || /^\s*javascript:/i.test(value)) element.removeAttribute(name);
        }
    }
    let html = clone.outerHTML;
    if (html.length > 96 * 1024) {
        const heading = clone.querySelector('.screen-heading');
        clone.replaceChildren(...heading ? [heading] : []);
        html = clone.outerHTML;
    }
    return asNode ? clone : html;
}
async function sendThumb() {
    if (thumbBusy || pairing || !watching) return;
    thumbBusy = true;
    try {
        let payload = null;
        if (wall) payload = { kind: 'html', data: wall.snapshot(), revision: wall.revision };
        else if (!canvas.hidden && canvas.width) {
            payload = { kind: 'image', data: frameData(canvas, 384, 384 * canvas.height / canvas.width) };
        } else if (!content.hidden) payload = { kind: 'html', data: snapshot() };
        if (!payload) return;
        const response = await fetch(runtime.thumbUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ ...payload, width: innerWidth, height: innerHeight, type }), signal: AbortSignal.timeout(10000) });
        if (response.ok) { thumbAt = Date.now(); thumbType = type; }
    } catch { /* the next poll tries again */ } finally { thumbBusy = false; }
}
let polling = false, queued = false, pollTimer, reported = 0;
const displayWatch = runtime.pane ? null : watchDisplay(runtime.dataUrl, {}, wake);
function wake() {
    if (polling) { queued = true; return; }
    clearTimeout(pollTimer);
    void poll();
}
async function acceptProgram(data, clockOffset = data.serverTime - Date.now()) {
    offset = clockOffset;
    if (type === 'resolver') {
        try { await applyResolver(data); }
        catch {
            releaseResolver();
            status('正在重新同步滚榜画面');
            return;
        }
    }
    else state = data.notice ? { item: noticeItem(data.notice), data: null, locale: data.locale } : data;
    const key = JSON.stringify([state?.item, state?.interval, state?.type === 'announce' ? state.data?.[0]?.id : undefined]);
    // Paging and pause from the device row apply to the item on screen; the next item starts afresh.
    if (key !== itemKey) { itemKey = key; itemStartedAt = performance.now(); pageOffset = 0; paused = false; pausedElapsed = 0; }
    failures = 0;
    status('');
}
async function poll() {
    polling = true;
    let delay = type === 'resolver' ? 1000 : 3000;
    try {
        if (pairing && !runtime.projected && !await requestPair()) return;
        const url = new URL(runtime.dataUrl, location.href);
        if (runtime.device) url.searchParams.set('client', JSON.stringify({
            wallSupport: true, layout: wall?.report, cursors: wall?.cursors(),
            width: innerWidth, height: innerHeight, screenWidth: screen.width, screenHeight: screen.height,
            dpr: devicePixelRatio, fullscreen: !!document.fullscreenElement, version: runtime.version,
        }));
        const sent = acks;
        if (sent.length) url.searchParams.set('acks', JSON.stringify(sent));
        if (type === 'resolver' && resolver) {
            url.searchParams.set('revision', resolver.playback.revision);
            url.searchParams.set('session', resolver.session);
            url.searchParams.set('index', resolver.playback.index);
        }
        const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
        if ([401, 403, 404].includes(response.status)) {
            clearWall();
            releaseProgram();
            if (runtime.projected) { pairing = false; pairPanel.hidden = true; }
            displayWatch.stop();
            releaseResolver();
            state = { item: noticeItem('大屏链接已作废，请向管理员获取新链接'), data: null, locale: state?.locale };
            status('大屏链接已作废，请向管理员获取新链接');
            delay = 30000;
            return;
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (runtime.device) {
            acks = acks.filter(ack => !sent.includes(ack));
            if (!data.paired) {
                clearWall();
                releaseProgram();
                displayWatch.stop();
                if (!runtime.projected) { pairing = true; await requestPair(); }
                return;
            }
            switchDevice(data);
            delay = type === 'resolver' ? 1000 : 3000;
        }
        if (data.wall) {
            if (!wall) {
                releaseProgram();
                const root = document.createElement('div');
                root.className = 'screen-wall';
                document.body.prepend(root);
                root.addEventListener('click', enterFullscreen);
                wall = new ScreenWall(root);
            }
            offset = data.serverTime - Date.now();
            await wall.update(data.wall, data.device.scale);
            const sessions = data.wall.programs.filter(p => p.type === 'resolver' && !p.blank);
            displayWatch.start('wall/' + data.wall.revision + '/' + sessions.map(p => p.session).join('/'));
            if (sessions.length) delay = 1000;
            failures = 0;
            status('');
            const ran = await runCommands(data.device.commands || []);
            watching = !!data.device.watch;
            if (watching && (ran || wall.revision !== reported || thumbType !== type || Date.now() - thumbAt >= 10000)) setTimeout(sendThumb, 400);
            if (ran || wall.revision !== reported) { reported = wall.revision; queued = true; }
            return;
        }
        clearWall();
        displayWatch.start(type + '/' + (data.session || ''));
        await acceptProgram(data);
        if (runtime.device) {
            const ran = await runCommands(data.device.commands || []);
            watching = !!data.device.watch;
            if (watching && (ran || thumbType !== type || Date.now() - thumbAt >= 10000)) setTimeout(sendThumb, ran ? 400 : 0);
        }
    } catch (error) {
        if (pairing) status(error.message);
        // Keep the last picture; only mention the problem when it persists.
        if (++failures >= 3 && !pairing) status('连接中断，保留当前画面并持续重试');
        delay = Math.min(5000, 1000 * 2 ** Math.min(failures, 4));
    } finally {
        polling = false;
        pollTimer = setTimeout(poll, queued ? 0 : delay);
        queued = false;
        requestFrame();
    }
}

let raf, idleFrame;
const still = new Set(['message', 'standby', 'calibration']);
function requestFrame() {
    clearTimeout(idleFrame);
    raf ||= requestAnimationFrame(frame);
}
function frame(now) {
    raf = 0;
    const dt = Math.min(64, Math.max(0, now - lastFrame));
    lastFrame = now;
    if (pairing || wall) return;
    // Repaint still slides occasionally for late images. Polling, reconfiguration
    // and display changes all request an immediate paint, including while paused.
    if (loaded && state && still.has(state.item?.type)) idleFrame = setTimeout(requestFrame, 1000);
    else requestFrame();
    size();
    if (resolver && !state) {
        if (!resolver.view) return;
        canvas.hidden = false;
        content.hidden = true;
        try {
            resolver.view.update(dt);
            resolver.view.render(now);
            if (canvas.dataset.session !== resolver.session || canvas.dataset.revision !== String(resolver.playback.revision)) {
                canvas.dataset.session = resolver.session;
                canvas.dataset.revision = String(resolver.playback.revision);
                canvas.dataset.index = String(resolver.playback.index);
            }
        } catch {
            releaseResolver();
            status('画面绘制失败，正在重新同步');
        }
    } else if (state) {
        // A frame's timestamp can precede a poll that has just restarted the item's clock.
        const elapsed = paused ? pausedElapsed : Math.max(0, now - itemStartedAt);
        if (paintedState !== state || now >= nextContentFrame) {
            paintedState = state;
            nextContentFrame = now + 250;
            const custom = extras.show(state, elapsed, pageOffset);
            content.hidden = !custom;
            canvas.hidden = custom;
            if (custom && !failures) status('');
        }
        if (canvas.hidden) return;
        presentation ||= new PresentationView();
        const ctx = canvas.getContext('2d');
        // render() returns false until the fonts (including the large Chinese font) have loaded.
        const drawn = presentation.render(ctx, state.data, state.item, {
            width: canvas.width, height: canvas.height, now: Date.now() + offset,
            elapsed: scoreboardTime(elapsed), locale: state.locale, scale,
        });
        if (drawn !== loaded) { loaded = drawn; if (!failures) status(drawn ? '' : '正在加载字体…'); }
    }
}

// Browsers only allow fullscreen from a user action, so a screen cannot enter it on its own:
// a click on the picture, the button, F or a double-click does. Esc leaves it.
const fullButton = document.getElementById('screen-full');
const hint = document.getElementById('screen-hint');
const supported = !!document.documentElement.requestFullscreen && document.fullscreenEnabled !== false;
function enterFullscreen() {
    if (document.fullscreenElement || !supported) return;
    document.documentElement.requestFullscreen({ navigationUI: 'hide' })
        .catch(() => status('浏览器阻止了全屏，请使用浏览器菜单或 F11'));
}
function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else enterFullscreen();
}
let idleTimer = 0;
function activity() {
    document.body.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => document.body.classList.add('idle'), 3000);
}
function fullscreenChanged() {
    const full = !!document.fullscreenElement;
    document.body.classList.toggle('fullscreen', full);
    fullButton.textContent = full ? '退出全屏' : '全屏';
    fullButton.title = full ? '退出全屏 (Esc)' : '全屏 (F)';
    hint.hidden = full || !supported || window.self !== window.top;
    activity();
}
window.addEventListener('resize', requestFrame);
document.addEventListener('fullscreenchange', requestFrame);
document.fonts?.addEventListener('loadingdone', requestFrame);
if (runtime.pane) {
    // Same-origin viewport. The output window owns the only watch and poll.
    window.screenPane = {
        async show(data, clockOffset) {
            type = data.type;
            document.body.dataset.program = type;
            if (scale !== data.scale) applyScale(data.scale);
            await acceptProgram(data, clockOffset);
            requestFrame();
        },
        cursor: () => resolver && ({ session: resolver.session, index: resolver.playback.index, revision: resolver.playback.revision }),
        async remote(key) {
            const result = await runCommand(key);
            requestFrame();
            return result;
        },
        state: remoteState,
        thumb() {
            if (canvas.hidden) return { kind: 'html', node: snapshot(true) };
            const factor = Math.min(1, 280 / Math.max(canvas.width, canvas.height));
            return { kind: 'image', data: frameData(canvas, factor * canvas.width, factor * canvas.height) };
        },
    };
} else {
    if (!supported) {
        fullButton.hidden = true;
        status('此浏览器不支持网页全屏，请使用浏览器的全屏或 F11');
    }
    fullButton.addEventListener('click', (event) => { event.stopPropagation(); toggleFullscreen(); });
    document.addEventListener('click', event => { if (event.target === canvas) enterFullscreen(); });
    content.addEventListener('click', enterFullscreen);
    document.addEventListener('dblclick', (event) => { if (event.target === canvas && document.fullscreenElement) { event.preventDefault(); document.exitFullscreen?.(); } });
    window.addEventListener('keydown', (event) => {
        if (event.key.toLowerCase() === 'f' && !event.ctrlKey && !event.metaKey && !event.altKey) toggleFullscreen();
        activity();
    });
    window.addEventListener('pointermove', activity, { passive: true });
    document.addEventListener('fullscreenchange', fullscreenChanged);
    fullscreenChanged();
    window.addEventListener('online', () => { displayWatch.stop(); wake(); });
    poll();
    requestFrame();
}
