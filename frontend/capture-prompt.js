// 画面采集 on the contest pages: asks the contestant to open the capture window, shows whether it is
// recording, and warns at once when it was closed. The capture window (live-capture/me) reports
// itself over a BroadcastChannel; a contest page cannot hold the recording itself, since every page
// change would end it.
const STYLE_ID = 'xcpcio-capture-style';
const LATER_MS = 10 * 60_000;
const SILENT_MS = 6000;

const css = `
.xcpcio-capture-chip { position: fixed; left: auto; right: 1rem; bottom: 1rem; z-index: 2000; max-width: calc(100vw - 2rem); margin: 0; }
.xcpcio-capture-chip.xcpcio-capture-toast { bottom: 4rem; }
.xcpcio-capture-mask.dialog { display: flex; opacity: 1; padding: 1rem; z-index: 2001; }
.xcpcio-capture-mask.dialog .dialog__content { min-width: 0; width: min(32rem, 100%); max-height: 100%; overflow: auto; }
`;

function element(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
        if (key === 'text') node.textContent = value;
        else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
}

export function installCapturePrompt(info) {
    if (!document.getElementById(STYLE_ID)) document.head.append(element('style', { id: STYLE_ID }, css));
    if (!window.isSecureContext) {
        const notice = element('div', { class: 'notification xcpcio-capture-chip', role: 'status',
            text: '画面采集需要 HTTPS 地址，请向工作人员确认。' });
        try {
            const secureUrl = new URL(document.querySelector('link[rel="canonical"]')?.href);
            if (secureUrl.protocol === 'https:' && !secureUrl.username && !secureUrl.password) {
                secureUrl.pathname = location.pathname;
                secureUrl.search = '';
                secureUrl.hash = '';
                notice.replaceChildren('画面采集需要 HTTPS。', element('a', { href: secureUrl.href, text: '用 HTTPS 重新进入' }));
            }
        } catch { /* A site without a configured HTTPS URL keeps the instructions above. */ }
        document.body.append(notice);
        return () => notice.remove();
    }
    if(info.agent) {
        const status = document.createElement('button');
        status.className='button';
        status.type='button';
        status.textContent='HCB Agent 在线 · 检查采集状态';
        const check = async () => {
            try {
                const response=await fetch(info.url+'/status',{cache:'no-store',headers:{Accept:'application/json'}});
                if(!response.ok)throw Error();
                const value=await response.json();
                const names=(value.streams || []).map(k=>k==='screen'?'屏幕':'摄像头');
                status.textContent=names.length ? '● 正在采集 · '+names.join('、') : '未共享 · 开启浏览器采集';
                status.disabled=!!names.length;
            }catch { status.disabled=false; status.textContent='检查采集窗口或使用浏览器'; }
        };
        status.onclick=()=>window.open(info.url,info.channel,'popup=yes,width=620,height=780');
        document.body.appendChild(status);
        status.style.cssText='position:fixed;bottom:22px;right:24px;z-index:500;border-radius:18px';
        void check();
        const timer=setInterval(check,10000);
        return ()=>{clearInterval(timer);status.remove()};
    }
    const channel = 'BroadcastChannel' in window ? new BroadcastChannel(info.channel) : null;
    const laterKey = `${info.channel}:later`;
    const seenKey = `${info.channel}:seen`;
    const state = { lastAlive: 0, streams: [], connected: false, interrupted: false, dialog: null };
    const storage = (method, key, value) => { try { return sessionStorage[method](key, value); } catch { return null; } };

    const chip = element('button', { type: 'button', class: 'button xcpcio-capture-chip', 'aria-live': 'polite' });
    chip.addEventListener('click', () => (state.lastAlive && state.streams.length ? focusWindow() : showDialog()));
    document.body.append(chip);

    // The capture window this page opened, which it may bring to the front itself.
    let captureWindow = null;
    let toast = null;

    function notice(text) {
        toast?.remove();
        toast = element('div', { class: 'notification xcpcio-capture-chip xcpcio-capture-toast', role: 'status', text });
        document.body.append(toast);
        const shown = toast;
        setTimeout(() => { if (toast === shown) { toast.remove(); toast = null; } }, 6000);
    }

    function focusWindow() {
        if (captureWindow && !captureWindow.closed) { captureWindow.focus(); return; }
        // Look it up by name while the click lasts: only a click may raise another window.
        let found = null;
        try { found = window.open('', info.channel); } catch { found = null; }
        let blank = false;
        try { blank = !!found && found.location.href === 'about:blank'; } catch { blank = false; }
        if (found && !blank) { captureWindow = found; found.focus(); return; }
        // It runs in a window this tab cannot reach. Loading the capture page in the blank window would start
        // a second capture and stop the first (4009), so close it and say where the running one is.
        found?.close();
        channel?.postMessage({ type: 'focus' });
        notice('采集窗口在其他窗口中运行，请切换到“画面采集”窗口');
    }

    function openWindow(hint) {
        const opened = window.open(info.url, info.channel, 'popup=yes,width=620,height=780');
        if (!opened) {
            hint.replaceChildren('浏览器拦截了弹窗，',
                element('a', { href: info.url, target: info.channel, rel: 'opener', text: '点此打开采集窗口' }));
            return;
        }
        captureWindow = opened;
        opened.focus();
        storage('setItem', seenKey, '1');
        closeDialog();
    }

    function closeDialog() {
        state.dialog?.remove();
        state.dialog = null;
    }

    function showDialog() {
        closeDialog();
        const interrupted = state.interrupted;
        const hint = element('p', { class: 'text-red' });
        const open = element('button', { type: 'button', class: 'button primary', text: interrupted ? '重新开启' : '开启画面采集', onclick: () => openWindow(hint) });
        const later = element('button', { type: 'button', class: 'button', text: '稍后', onclick: () => { storage('setItem', laterKey, String(Date.now())); closeDialog(); } });
        const dialog = element('div', { class: 'dialog__content xcpcio-capture-dialog', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'xcpcio-capture-title', 'data-tone': interrupted ? 'bad' : '' },
            element('div', { class: 'dialog__body typo' },
                element('h1', { id: 'xcpcio-capture-title', text: interrupted ? '画面采集已中断' : `本场比赛${info.recording ? '录制' : '采集'}${info.webcam === false ? '屏幕' : '屏幕和摄像头'}` }),
                element('ol', {},
                    element('li', { text: `在弹出的窗口中点击“开始采集”，选择“整个屏幕”并分享${info.webcam === false ? '' : '，允许使用摄像头'}。` }),
                    element('li', { text: '保持该窗口打开，可以最小化。' })),
                ...(info.recording ? [element('p', { text: '本场按赛事设置录制比赛画面，供工作人员回看。反应视频公开范围及录像保存期限见本场参赛须知。' })] : []),
                hint),
            element('div', { class: 'dialog__action' }, ...interrupted ? [] : [later], open));
        state.dialog = element('div', { class: 'dialog withBg xcpcio-capture-mask' }, dialog);
        document.body.append(state.dialog);
        open.focus();
    }

    function render() {
        const alive = state.lastAlive && Date.now() - state.lastAlive < SILENT_MS;
        const recording = alive && state.streams.length > 0;
        chip.classList.toggle('primary', !recording && !alive);
        chip.dataset.state = recording ? 'recording' : alive ? 'waiting' : 'off';
        chip.textContent = recording
            ? `● 画面采集中（${state.streams.map((stream) => (stream === 'screen' ? '屏幕' : '摄像头')).join('、')}）`
            : alive ? '请在采集窗口中点击开始' : state.interrupted ? '⚠ 画面采集已中断' : '开启画面采集';
        if (recording && state.dialog) closeDialog();
    }

    function interrupted() {
        if (state.interrupted) return;
        state.interrupted = true;
        render();
        showDialog();
    }

    channel?.addEventListener('message', (event) => {
        const message = event.data || {};
        if (message.type === 'alive') {
            const wasRecording = state.lastAlive && state.streams.length > 0;
            state.lastAlive = Date.now();
            state.streams = Array.isArray(message.streams) ? message.streams : [];
            state.connected = !!message.connected;
            if (state.streams.length) { state.interrupted = false; storage('setItem', seenKey, '1'); }
            // Sharing stopped inside a window that is still open.
            else if (wasRecording) interrupted();
            render();
        } else if (message.type === 'closed') {
            state.lastAlive = 0;
            if (state.streams.length) interrupted();
            state.streams = [];
            render();
        }
    });

    const watchdog = setInterval(() => {
        if (state.lastAlive && Date.now() - state.lastAlive >= SILENT_MS) {
            const was = state.streams.length > 0;
            state.lastAlive = 0;
            state.streams = [];
            if (was) interrupted();
        }
        render();
    }, 2000);

    channel?.postMessage({ type: 'ping' });
    render();
    // No window answered: ask, unless the contestant chose 稍后 a few minutes ago. A window that
    // recorded before in this browser session and is gone now counts as an interruption.
    const first = setTimeout(() => {
        if (state.lastAlive) return;
        if (storage('getItem', seenKey)) { interrupted(); return; }
        const later = Number(storage('getItem', laterKey) || 0);
        if (Date.now() - later > LATER_MS) showDialog();
    }, 1500);

    return () => {
        clearInterval(watchdog);
        clearTimeout(first);
        channel?.close();
        chip.remove();
        toast?.remove();
        closeDialog();
    };
}
