// 画面采集 on a contestant computer: captures the screen and the webcam once, and sends them to
// whoever Hydro lets watch (the OBS overlay, the director, the management page). The video goes
// through Relay when paired, otherwise directly to the viewer.
const runtime = JSON.parse(document.getElementById('capture-runtime').textContent);
const $ = (id) => document.getElementById(id);
let socketUrl = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${runtime.ws}`;
const mediaDevices = navigator.mediaDevices;
const screenSupported = typeof mediaDevices?.getDisplayMedia === 'function';
const webcamSupported = typeof mediaDevices?.getUserMedia === 'function';
const blocked = !window.isSecureContext
    ? '画面采集需要受浏览器信任的 HTTPS 地址。请向比赛工作人员获取 HTTPS 比赛链接，重新进入比赛后开启画面采集。'
    : !screenSupported && !webcamSupported ? '当前浏览器不支持屏幕共享或摄像头。请使用桌面版 Chrome 或 Edge 打开比赛。' : '';

const state = { socket: null, profile: null, screen: null, webcam: null, sessions: new Map(), stopped: false, retry: 0, connected: false };
// The contestant's own capture window (opened from the contest's prompt) tells the contest pages it is capturing.
const channel = !blocked && runtime.channel && 'BroadcastChannel' in window ? new BroadcastChannel(runtime.channel) : null;
const pageTitle = document.title;
let recorder;
const recorderOptions = {
    contestWindow: !!runtime.cc,
    uploadUrl: runtime.ws.replace(/\/ws(?=[?#]|$)/, '/segments'), send, sources: () => state,
    show: ({ active, enabled, ack, backlogBytes, backlogSeconds, error, testing, supported }) => {
        if (runtime.cc) {
            const wasRecording = runtime.recording;
            runtime.recording = !!active;
            runtime.ack = enabled ? ack : undefined;
            runtime.backlog = enabled ? Math.ceil(backlogSeconds || 0) : 0;
            const issue = !!enabled && (!supported || !!error);
            const changed = runtime.recordIssue !== issue || wasRecording !== runtime.recording;
            runtime.recordIssue = issue;
            if (changed && runtime.active && !state.stopped) {
                // Coalesce encoder startup events for both sources into one health update.
                clearTimeout(runtime.healthTimer);
                runtime.healthTimer = setTimeout(beatCC, 200);
            }
        }
        $('record-notice').hidden = !enabled;
        const sharing = !!(state.screen || state.webcam);
        const action = active ? '正在录制' : '正在采集';
        document.title = sharing ? `● ${action} · 请勿关闭 · ${pageTitle}` : pageTitle;
        $('recording-what').textContent = '● ' + action + (state.screen && state.webcam ? '屏幕和摄像头' : state.screen ? '屏幕' : '摄像头');
        const text = [active ? '录像中' : enabled ? '等待录像' : '', testing ? '设备测试中' : '',
            backlogBytes ? `待上传 ${(backlogBytes / 1048576).toFixed(1)} MB（${backlogSeconds} 秒）` : '', error || ''].filter(Boolean);
        const message = text.join(' · ');
        if ($('record-status').textContent !== message) $('record-status').textContent = message;
        const canTest = state.profile?.viaRelay && !state.profile.monitorOnly && (!runtime.cc || runtime.consent?.recording);
        $('record-test').hidden = !canTest;
        $('record-test').disabled = !canTest || !state.connected || !supported || testing || !sharing;
    },
};
/** The contest's STUN/TURN servers, and Hydro's own STUN server on the host this page came from. */
const iceServers = () => [...state.profile?.iceServers || [], ...state.profile?.stunPort ? [{ urls: `stun:${location.hostname}:${state.profile.stunPort}` }] : []];

$('device-name').textContent = runtime.name;
$('device-seat').textContent = runtime.seat ? `座位 ${runtime.seat}` : '';
$('device-contest').textContent = runtime.contest;

function setStatus(text, tone = '', heartbeatWarning = false) {
    runtime.heartbeatWarning = heartbeatWarning;
    $('status').textContent = text;
    $('status').dataset.tone = tone;
    $('status').hidden = !text;
}

function announce() {
    channel?.postMessage({ type: 'alive', streams: [...state.screen ? ['screen'] : [], ...state.webcam ? ['webcam'] : []], connected: state.connected });
}
channel?.addEventListener('message', (event) => {
    if (event.data?.type === 'ping') announce();
    // Asked from a contest page that cannot reach this window; browsers may ignore it without a click here.
    else if (event.data?.type === 'focus') window.focus();
});
function startAnnounce(){if(channel)setInterval(announce,2000);}

function liveTrack(track) {
    return !!track && track.readyState === 'live' && track.enabled && !track.muted;
}
function videoOn(kind) {
    return liveTrack(state[kind]?.getVideoTracks()[0]);
}
function audioOn() {
    return !!runtime.consent?.audio && liveTrack(state.webcam?.getAudioTracks()[0]);
}
function ccReady() {
    return (runtime.consent.rearOnly || videoOn('screen')) && (!runtime.consent.webcam || videoOn('webcam')) && (!runtime.consent.audio || audioOn());
}
function ccStatus() {
    if (!runtime.cc || state.stopped || !state.profile) return;
    const sources = [videoOn('screen') && '屏幕', videoOn('webcam') && '摄像头', audioOn() && '麦克风'].filter(Boolean).join('、');
    if (runtime.consent.rearOnly && !state.webcam) setStatus('把手机放在侧后方，核对比赛和队伍后点击「开启摄像头」。请保持本页在前台。');
    else if (!state.screen && !state.webcam) setStatus('点击「共享屏幕」并选择整个屏幕。' +
        (!runtime.started && state.profile.webcam ? '随后自动请求摄像头' + (runtime.consent.audio ? '和麦克风' : '') + '权限。' : ''));
    else if (!ccReady()) {
        const missing = [!runtime.consent.rearOnly && !videoOn('screen') && '屏幕', runtime.consent.webcam && !videoOn('webcam') && '摄像头',
            runtime.consent.audio && !audioOn() && '麦克风'].filter(Boolean);
        setStatus(missing.join('、') + '未就绪，请检查设备或重新授权。', 'warn');
    } else if (!runtime.active) setStatus('本机预览已就绪，确认入场后自动开始共享。');
    else if (state.connected) setStatus('正在共享' + sources + '，可返回答题。');
    else setStatus('正在连接 Hydro…');
}

function render() {
    const recording = !!state.screen || !!state.webcam;
    if (runtime.cc) {
        $('device-seat-row').hidden = !$('device-seat').textContent;
        $('capture-actions').hidden = $('capture-preview').hidden = !state.profile || state.stopped;
        if (!runtime.active) $('recording-what').textContent = '● 本机预览中，确认入场后才会共享画面。';
    }
    // The tab and the window title say it too, so it is not closed by mistake.
    $('recording').hidden = !recording;
    document.body.dataset.recording = String(recording);
    announce();
    if (!state.stopped) recorder?.sync();
    for (const kind of ['screen', 'webcam']) {
        const video = $(kind + '-video');
        if (video.srcObject !== state[kind]) video.srcObject = state[kind];
    }
    $('screen-state').textContent = state.screen ? '正在采集' : '未采集';
    $('webcam-state').textContent = state.webcam ? '正在采集' : '未采集';
    $('screen-tile').dataset.on = String(!!state.screen);
    $('webcam-tile').dataset.on = String(!!state.webcam);
    // Screens only: the contest does not capture webcams.
    const wantWebcam = state.profile ? !!state.profile.webcam : true;
    $('webcam-tile').hidden = !wantWebcam;
    const canStart = (screenSupported && !state.screen) || (wantWebcam && webcamSupported && !state.webcam);
    $('start').hidden = state.stopped || (!blocked && !canStart);
    // Nothing to start with until Hydro has sent this device's settings.
    $('start').disabled = !!blocked || !state.profile;
    $('start').textContent = state.screen || state.webcam ? '补全采集' : '开始采集';
    if (runtime.cc) {
        $('start').hidden = true;
        $('cc-screen').hidden = !state.profile || !!runtime.consent?.rearOnly;
        $('cc-webcam').hidden = !state.profile || !wantWebcam;
        for (const kind of ['screen', 'webcam']) {
            const control = $('cc-' + kind);
            const supported = kind === 'screen' ? screenSupported : webcamSupported;
            const available = kind === 'webcam' ? videoOn(kind) && (!runtime.consent?.audio || audioOn()) : !!state[kind];
            control.disabled = !!blocked || !supported || available || !!runtime.busy;
            control.textContent = !supported ? (kind === 'screen' ? '当前系统不支持屏幕共享' : '当前系统不支持摄像头')
                : available ? (kind === 'screen' ? '屏幕已开启' : '摄像头已开启')
                    : kind === 'screen' ? '共享屏幕' : state.profile?.webcam?.audio ? '开启摄像头和麦克风' : '开启摄像头';
        }
        $('cc-device').disabled = !!runtime.busy;
    }
    const watching = [...state.sessions.values()];
    const count = (stream) => watching.filter((session) => session.stream === stream).length;
    const mode = document.getElementById('capture-transport');
    if (mode) {
        const consent = runtime.cc ? [
            runtime.consent?.broadcast ? '允许公开导播' : '仅供工作人员查看',
            runtime.consent?.audio ? (audioOn() ? '麦克风已开启' : '本场需要麦克风') : '不录音',
            runtime.consent?.recording ? '按比赛规则录像' : '不录像',
        ] : [state.profile?.monitorOnly ? '仅供监考，不录像、不公开' : ''];
        mode.textContent = state.profile ? [...consent, state.profile.viaRelay ? '视频经赛事中转服务传输' : '视频通过 WebRTC 直连'].filter(Boolean).join(' · ') : '';
    }
    $('watching').textContent = watching.length
        ? ['屏幕', '摄像头'].map((label, index) => [label, count(index ? 'webcam' : 'screen')]).filter(([, n]) => n).map(([label, n]) => state.profile?.viaRelay ? `${label}经中转传输` : `${label} ${n} 人观看`).join(' · ')
        : '';
}

function send(message) {
    if (state.socket?.readyState !== WebSocket.OPEN) return false;
    state.socket.send(JSON.stringify(message));
    return true;
}

let lastReportedAt = 0;
function reportStatus() {
    lastReportedAt = Date.now();
    const settings = state.screen?.getVideoTracks()[0]?.getSettings();
    send({
        type: 'status',
        streams: [...state.screen ? ['screen'] : [], ...state.webcam ? ['webcam'] : []],
        screen: settings?.width ? `${settings.width}×${settings.height}` : '',
    });
}

function useStream(kind, stream) {
    const track = stream.getVideoTracks()[0];
    if (track && 'contentHint' in track) {
        try { track.contentHint = kind === 'screen' ? 'detail' : 'motion'; } catch { /* Older WebKit. */ }
    }
    state[kind] = stream;
    const changed = () => {
        if (state[kind] !== stream || state.stopped) return;
        render();
        ccStatus();
        reportStatus();
        void beatCC();
    };
    const tracks = runtime.cc ? stream.getTracks() : stream.getVideoTracks();
    for (const track of tracks) {
        if (runtime.cc) {
            track.addEventListener('mute', changed);
            track.addEventListener('unmute', changed);
        }
        track.addEventListener('ended', () => {
            if (state[kind] !== stream) return;
            for (const other of stream.getTracks()) other.stop();
            state[kind] = null;
            if (kind === 'screen') releaseWakeLock();
            const reason = kind === 'screen' ? '屏幕共享已停止' : track.kind === 'audio' ? '麦克风已断开' : '摄像头采集已停止';
            for (const session of [...state.sessions.values()]) if (session.stream === kind) session.end(reason);
            render();
            reportStatus();
            setStatus(reason + (runtime.cc ? '，请手动重新开启' : ''), 'warn');
            if (runtime.cc) void beatCC();
        }, { once: true });
    }
    render();
    reportStatus();
}

async function captureScreen(fromClick) {
    if (!screenSupported) return '当前浏览器不支持屏幕共享';
    if (state.screen) return;
    const { screen } = state.profile;
    setStatus('请选择“整个屏幕”并点击“分享”');
    try {
        const stream = await mediaDevices.getDisplayMedia({
            video: { width: { ideal: screen.width }, height: { ideal: screen.height }, frameRate: { ideal: screen.frameRate, max: screen.frameRate }, displaySurface: 'monitor' },
            audio: false, monitorTypeSurfaces: 'include', selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude', systemAudio: 'exclude',
        });
        const video = stream.getVideoTracks()[0];
        if (!video || video.readyState === 'ended') {
            for (const track of stream.getTracks()) track.stop();
            return '没有可用的共享画面，请重新选择整个屏幕';
        }
        const surface = video.getSettings().displaySurface;
        if (!state.profile || state.stopped || (surface && surface !== 'monitor')) {
            for (const track of stream.getTracks()) track.stop();
            if (surface && surface !== 'monitor') return '请选择“整个屏幕”，不要只共享窗口或标签页';
            return;
        }
        useStream('screen', stream);
    } catch (error) {
        if (!fromClick) return '请点击下方按钮，在弹出的窗口中选择“整个屏幕”并点击“分享”';
        return error.name === 'NotAllowedError' ? '没有共享屏幕。请再次点击按钮，在弹出的窗口中选择“整个屏幕”并点击“分享”' : '屏幕：' + (error.message || error.name);
    }
}

async function captureWebcam() {
    // A manager can disable the webcam or microphone while its browser permission prompt is open.
    while (state.profile?.webcam && !state.stopped && !state.webcam) {
        if (!webcamSupported) return '当前浏览器不支持摄像头';
        const { webcam } = state.profile;
        try {
            const selected = runtime.cc ? $('cc-device').value : '';
            const stream = await mediaDevices.getUserMedia({
                video: { ...(selected ? { deviceId: { exact: selected } } : runtime.consent?.rearOnly ? { facingMode: { ideal: 'environment' } } : {}), width: { ideal: webcam.width }, height: { ideal: webcam.height }, frameRate: { ideal: webcam.frameRate, max: webcam.frameRate } },
                audio: webcam.audio,
            });
            if (!state.profile?.webcam || state.stopped || state.profile.webcam.audio !== webcam.audio) {
                for (const track of stream.getTracks()) track.stop();
                continue;
            }
            if (runtime.cc && (!stream.getVideoTracks().length || (webcam.audio && !stream.getAudioTracks().length))) {
                for (const track of stream.getTracks()) track.stop();
                return '未获得本场要求的摄像头或麦克风，请检查设备和系统权限';
            }
            useStream('webcam', stream);
            if (runtime.cc) void ccDevices();
        } catch (error) {
            return error.name === 'NotFoundError' ? '没有找到摄像头' : '摄像头：' + (error.message || error.name);
        }
    }
}

const pendingCapture = new Map();
function acquire(kind, request) {
    if (!pendingCapture.has(kind)) pendingCapture.set(kind, request().finally(() => pendingCapture.delete(kind)));
    return pendingCapture.get(kind);
}

let wakeLock = null;
function keepAwake() {
    if (state.stopped || !state.screen || wakeLock || document.visibilityState !== 'visible') return;
    navigator.wakeLock?.request('screen').then((lock) => {
        if (state.stopped || !state.screen || wakeLock) { void lock.release().catch(() => {}); return; }
        wakeLock = lock;
        lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
    }).catch(() => {});
}
function releaseWakeLock() {
    const lock = wakeLock;
    wakeLock = null;
    lock?.release?.().catch(() => {});
}
document.addEventListener?.('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });

// Let each permitted source start recording as soon as its picker returns.
async function capture(fromClick = false) {
    if (!state.profile) return;
    const results = await Promise.all([acquire('screen', () => captureScreen(fromClick)), acquire('webcam', captureWebcam)]);
    if (!state.profile || state.stopped) return;
    const problems = results.filter(Boolean);
    render();
    reportStatus();
    setStatus(problems.join('；'), problems.length ? 'warn' : '');
    keepAwake();
}

/** New quality settings for what is already being captured; the webcam is opened again when its sound is turned on or off. */
async function applyProfile(previous) {
    const { screen, webcam } = state.profile;
    const video = (settings) => ({ width: { ideal: settings.width }, height: { ideal: settings.height }, frameRate: { ideal: settings.frameRate, max: settings.frameRate } });
    const differs = (from, to) => to && ['width', 'height', 'frameRate'].some(key => from?.[key] !== to[key]);
    if (differs(previous.screen, screen)) await state.screen?.getVideoTracks()[0]?.applyConstraints(video(screen)).catch(() => {});
    // Screens only now, or the webcam's sound turned on or off: close the webcam (opened again by capture() if still wanted).
    if (state.webcam && (!webcam || previous.webcam?.audio !== webcam.audio)) {
        for (const session of [...state.sessions.values()]) if (session.stream === 'webcam') session.end(webcam ? '摄像头设置已更新' : '本场比赛不再采集摄像头');
        for (const track of state.webcam.getTracks()) track.stop();
        state.webcam = null;
    } else if (differs(previous.webcam, webcam)) await state.webcam?.getVideoTracks()[0]?.applyConstraints(video(webcam)).catch(() => {});
}

async function answer(message) {
    const source = message.stream === 'screen' ? state.screen : state.webcam;
    if (!source) {
        send({ type: 'ended', session: message.session, reason: message.stream === 'screen' ? '该设备没有在采集屏幕' : '该设备没有在采集摄像头' });
        return;
    }
    const pc = new RTCPeerConnection({ iceServers: iceServers() });
    let stallTimer = null;
    const session = {
        stream: message.stream, pc, incomingIce: [],
        end: (reason) => {
            clearTimeout(stallTimer);
            if (state.sessions.get(message.session) !== session) return;
            state.sessions.delete(message.session);
            pc.close();
            send({ type: 'ended', session: message.session, reason });
            render();
        },
        close: () => {
            clearTimeout(stallTimer);
            pc.close();
        },
    };
    state.sessions.set(message.session, session);
    render();
    const armStall = (reason, ms) => {
        clearTimeout(stallTimer);
        stallTimer = setTimeout(() => {
            if (pc.connectionState !== 'connected') session.end(reason);
        }, ms);
    };
    armStall('视频连接超时', 20_000);
    pc.onicecandidate = (event) => send({ type: 'ice', session: message.session, candidate: event.candidate ? event.candidate.toJSON() : null });
    pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') clearTimeout(stallTimer);
        else if (pc.connectionState === 'disconnected') armStall('视频连接中断', 15_000);
        else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') session.end('视频连接失败');
    };
    try {
        await pc.setRemoteDescription({ type: 'offer', sdp: message.sdp });
        for (const candidate of session.incomingIce.splice(0)) await pc.addIceCandidate(candidate).catch(() => {});
        for (const transceiver of pc.getTransceivers()) {
            const kind = transceiver.receiver.track?.kind;
            const track = kind === 'audio' ? source.getAudioTracks()[0] : source.getVideoTracks()[0];
            if (track) {
                await transceiver.sender.replaceTrack(track);
                transceiver.direction = 'sendonly';
            } else transceiver.direction = 'inactive';
        }
        const local = await pc.createAnswer();
        await pc.setLocalDescription(local);
        send({ type: 'answer', session: message.session, sdp: local.sdp });
        // Screens are text: a steady bitrate keeps code readable; the webcam needs less.
        for (const sender of pc.getSenders()) {
            if (sender.track?.kind !== 'video') continue;
            const parameters = sender.getParameters();
            if (!parameters.encodings?.length) continue;
            const profile = state.profile?.[message.stream];
            if (!profile) continue;
            if (profile.frameRate > 0) parameters.encodings[0].maxFramerate = profile.frameRate;
            parameters.encodings[0].maxBitrate = message.stream === 'screen' ? (state.profile.screen.height >= 1080 ? 3_000_000 : 1_800_000) : 900_000;
            if (message.stream === 'screen') parameters.degradationPreference = 'maintain-resolution';
            sender.setParameters(parameters).catch(() => {});
        }
    } catch (error) {
        session.end(`无法开始传输：${error.message || error}`);
    }
}

function connect() {
    if (state.stopped || (runtime.cc && !runtime.active)) return;
    const socket = new WebSocket(socketUrl);
    // Revisions are ordered by the connected Hydro process. A new socket accepts
    // its own initial schedule, even when its process has a lower revision.
    let scheduleRevision = -1;
    const acceptSchedule = ({ beginAt, endAt, scheduleRevision: revision = 0 }) => {
        if (!Number.isSafeInteger(beginAt) || !Number.isSafeInteger(endAt) || beginAt >= endAt
            || !Number.isSafeInteger(revision) || revision <= scheduleRevision) return false;
        scheduleRevision = revision;
        runtime.contestWindow = { beginAt, endAt };
        return true;
    };
    state.socket = socket;
    setStatus('正在连接 Hydro…');
    socket.onopen = () => {
        if (state.stopped || state.socket !== socket) { socket.close(); return; }
        if (!runtime.cc) state.connected = true;
        announce();
    };
    socket.onmessage = async (event) => {
        if (state.stopped || socket !== state.socket) return;
        if (event.data === 'ping') { socket.send('pong'); return; }
        if (event.data === 'pong') return;
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (runtime.cc && ((message.type === 'test-start' && !runtime.consent.recording)
            || (message.type === 'clip-request' && !runtime.consent.clips))) return;
        if (message.type === 'schedule') {
            if (!runtime.cc && state.profile && acceptSchedule(message)) {
                Object.assign(state.profile, runtime.contestWindow);
                recorder.setSchedule(runtime.contestWindow);
            }
            return;
        }
        if (['clock', 'test-start', 'clip-request', 'record-error'].includes(message.type)) {
            recorder.message(message).catch((error) => recorder.warn(error));
            return;
        }
        if (runtime.cc && (message.type === 'config' || message.type === 'record-config')) {
            const { archive, clips, audio, webcam, relay } = runtime.consent;
            if ((message.recording?.archive?.enabled && !archive) || (message.recording?.clips?.enabled && !clips)
                || ('viaRelay' in message && !!message.viaRelay !== !!relay)
                || ('webcam' in message && (!!message.webcam !== !!webcam || !!message.webcam?.audio !== !!audio))) {
                stopCC('共享要求已更新，请回到 CC 重新核对');
                return;
            }
        }
        if (message.type === 'record-config') { await recorder.config({ ...state.profile, ...message, ...runtime.contestWindow }); return; }
        if (message.type === 'requestStatus') { reportStatus(); return; }
        if (message.type === 'config') {
            // On connecting (with the device's name), and again whenever a manager changes the settings.
            state.retry = 0;
            state.connected = true;
            const previous = state.profile;
            if (!runtime.cc) acceptSchedule(message);
            state.profile = { ...previous, ...message, ...runtime.contestWindow };
            if (typeof message.name === 'string') $('device-name').textContent = message.name;
            if (typeof message.seat === 'string') $('device-seat').textContent = message.seat ? `座位 ${message.seat}` : '';
            await recorder.config(state.profile);
            if (state.stopped || !state.profile || socket !== state.socket) return;
            if (previous) await applyProfile(previous);
            if (state.stopped || !state.profile || socket !== state.socket) return;
            if (runtime.cc) {
                // Never reopen stopped devices on a heartbeat or a socket reconnect.
                render();
                reportStatus();
                ccStatus();
            } else await capture();
        } else if (message.type === 'offer') {
            await answer(message);
        } else if (message.type === 'ice' && message.candidate) {
            const peer = state.sessions.get(message.session);
            if (peer?.pc.remoteDescription) await peer.pc.addIceCandidate(message.candidate).catch(() => {});
            else if (peer && peer.incomingIce.length < 64) peer.incomingIce.push(message.candidate);
        } else if (message.type === 'stop') {
            const session = state.sessions.get(message.session);
            if (session) { state.sessions.delete(message.session); session.close(); render(); }
        }
    };
    socket.onclose = (event) => {
        if (state.socket !== socket) return;
        state.socket = null;
        state.connected = false;
        for (const session of state.sessions.values()) session.close();
        state.sessions.clear();
        render();
        if (state.stopped) return;
        // A relay change is a transport restart. Keep the authorized local tracks and recorder.
        if (event.code === 4012) {
            setStatus('中转节点已更新，正在重新连接…', 'warn');
            state.reconnect = setTimeout(connect, 200 + Math.random() * 900);
            return;
        }
        const reason = String(event.reason || '').replace(/^\w*Error:\s*/, '');
        if (runtime.cc && [4000, 4004, 4005, 4009].includes(event.code)) {
            stopCC(reason || '共享授权已失效，请回到 CC 重新配对', atEnd());
            return;
        }
        // 4004: the link was regenerated, the device deleted or capture turned off; 4009: opened elsewhere.
        if ([4000, 4004, 4005, 4009].includes(event.code)) {
            recorder.reset();
            releaseWakeLock();
            state.profile = null;
            for (const kind of ['screen', 'webcam']) {
                for (const track of state[kind]?.getTracks() || []) track.stop();
                state[kind] = null;
            }
            render();
        }
        if (event.code === 4004 || event.code === 4009) {
            state.stopped = true;
            recorder?.destroy();
            setStatus(reason || '采集链接已失效，请向管理员获取新的链接', 'bad');
            return;
        }
        // 4000: refused when connecting (invalid link, capture off, or a server error); 4005: capture
        // turned off for the contest. Both retry slowly, so the page reconnects once it is back on.
        const waiting = event.code === 4000 || event.code === 4005;
        state.retry = waiting ? 6 : Math.min(state.retry + 1, 6);
        setStatus(`${reason || '与 Hydro 的连接已断开'}，${state.retry * 5} 秒后重试…`, waiting ? 'bad' : 'warn');
        state.reconnect = setTimeout(connect, state.retry * 5000 + Math.random() * 1000);
    };
}

if(runtime.agent)document.title='HCB Agent · '+runtime.contest;
if (runtime.window) document.body.classList.add('capture-window');
render();
if (blocked) {
    $('start').disabled = true;
    setStatus(blocked, 'bad');
} else {
    $('record-test').addEventListener('click', () => {
        if (send({ type: 'test-request' })) $('record-status').textContent = '已请求设备自检，等待 Hydro 下发测试。';
    });
    $('start').addEventListener('click', async () => {
        if (!runtime.cc) await capture(true);
    });
    setInterval(() => {
        if (state.socket?.readyState !== WebSocket.OPEN) return;
        state.socket.send('ping');
        if (Date.now() - lastReportedAt >= 20_000) reportStatus();
    }, 15000);
    // The browser asks before closing the window while it is recording.
    window.addEventListener('beforeunload', (event) => {
        if (!runtime.cc && (state.screen || state.webcam)) { event.preventDefault(); event.returnValue = '画面采集中，关闭后将中断'; }
    });
    window.addEventListener('pagehide', () => {
        if (runtime.cc) stopCC('共享已结束');
        send({ type: 'record-status', closed: true });
        recorder?.destroy();
        if (recorder) channel?.postMessage({ type: 'closed' });
    });
    const launch=()=>import('./hydro-capture-recorder.js').then(({ CaptureRecorder }) => {
        startAnnounce();
        if (runtime.cc) { void pairCC(CaptureRecorder); return; }
        recorder = new CaptureRecorder(recorderOptions);
        connect();
    }).catch((error) => setStatus('无法加载录制器：' + error.message, 'bad'));
    if(runtime.channel && navigator.locks) {
        navigator.locks.request(runtime.channel,{ifAvailable:true},async lock=>{
            if(!lock){
                $('start').disabled=true;
                setStatus('本机已有本场采集窗口。请使用原窗口，关闭后刷新可重新开启。','warn');
                channel?.close();
                return;
            }
            const closing = new Promise(resolve=>window.addEventListener('pagehide',resolve,{once:true}));
            await launch();
            await closing;
        });
    }else void launch();
}

// CC shares only a short-lived camera capability with this window. Never pass a contestant login.
async function ccDevices() {
    if (!state.profile?.webcam || !mediaDevices?.enumerateDevices) return;
    const devices = await mediaDevices.enumerateDevices().catch(() => []);
    if (state.stopped || !state.profile?.webcam) return;
    const selector = $('cc-device');
    const selected = state.webcam?.getVideoTracks()[0]?.getSettings()?.deviceId || selector.value;
    selector.replaceChildren(new Option('默认摄像头', ''));
    for (const device of devices.filter(d => d.kind === 'videoinput' && d.deviceId))
        selector.add(new Option(device.label || '摄像头 ' + selector.length, device.deviceId));
    if (selected && devices.some(d => d.deviceId === selected)) selector.value = selected;
    $('cc-device-label').hidden = selector.length < 2;
}
const ccLimited = new Error('共享请求过于频繁，请稍后重试。若多台机位同时遇到，请联系工作人员检查限流设置。');
async function ccPost(body) {
    const response = await fetch(runtime.ws, {
        method: 'POST', credentials: 'omit', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body), keepalive: !!body.stop, signal: AbortSignal.timeout(8500),
    });
    if (response.status === 403) {
        if (!state.stopped) stopCC('授权已结束，请在 CC 重新配对', atEnd());
        return null;
    }
    if (response.status === 429) throw ccLimited;
    if (!response.ok) throw Error();
    return response.json();
}
function atEnd() {
    return !!runtime.contestWindow && recorder && recorder.now() >= runtime.contestWindow.endAt - 1000;
}
function scheduleCC(result) {
    if (!Number.isSafeInteger(result.begin) || !Number.isSafeInteger(result.end) || !Number.isSafeInteger(result.now)) return;
    const previous = runtime.contestWindow;
    const next = { beginAt: result.begin, endAt: result.end };
    runtime.contestWindow = next;
    clearTimeout(runtime.deadline);
    const remaining = result.end - result.now;
    if (remaining <= 2147483647) runtime.deadline = setTimeout(() => stopCC('比赛已结束', true), Math.max(0, remaining));
    if (recorder && previous && (next.endAt !== previous.endAt || next.beginAt !== previous.beginAt)) {
        Object.assign(state.profile, next);
        recorder.setSchedule(next);
    }
}
function stopCC(reason, naturalEnd = false) {
    if (state.stopped) return;
    state.stopped = true;
    const drain = naturalEnd && runtime.consent?.recording && runtime.active && recorder;
    const release = () => {
        if (runtime.key) void ccPost({ token: runtime.key, stop: true }).catch(() => {});
        recorder?.destroy();
    };
    const pending = drain ? recorder.finish() : null;
    if (!drain) release();
    clearTimeout(runtime.deadline);
    clearInterval(runtime.timer);
    clearTimeout(runtime.healthTimer);
    clearTimeout(state.reconnect);
    window.removeEventListener('message', activateCC);
    mediaDevices?.removeEventListener?.('devicechange', ccDevices);
    for (const peer of state.sessions.values()) peer.close();
    state.sessions.clear();
    state.socket?.close();
    for (const kind of ['screen', 'webcam']) {
        for (const track of state[kind]?.getTracks() || []) track.stop();
        state[kind] = null;
    }
    state.profile = null;
    releaseWakeLock();
    render();
    $('cc-stop').hidden = $('cc-device-label').hidden = $('start').hidden = true;
    setStatus(reason, 'warn');
    if (!pending) {
        window.nsh?.postMessage('capture-stopped');
        return;
    }
    window.nsh?.postMessage('cc-finishing');
    const done = (success) => {
        clearTimeout(runtime.drainTimer);
        if (runtime.finished) return;
        runtime.finished = true;
        release();
        window.nsh?.postMessage(success ? 'cc-uploaded' : 'cc-incomplete');
    };
    runtime.drainTimer = setTimeout(() => done(false), 85_000);
    void pending.then(done, () => done(false));
}
// Only send coarse source health. Never include ICE addresses, device names or media.
// Probe one sender per source asynchronously so getStats cannot delay a consent heartbeat.
function checkSenders() {
    const result = {};
    for (const session of state.sessions.values()) {
        const { stream, pc } = session;
        if (result[stream] !== undefined || pc.connectionState !== 'connected' || !pc.getStats) continue;
        result[stream] = session.flow || 'checking';
        if (session.probing) continue;
        session.probing = true;
        void pc.getStats().then(stats => {
            let bytes = 0;
            stats.forEach(row => {
                if (row.type === 'outbound-rtp' && (row.kind || row.mediaType) === 'video') bytes += row.bytesSent || 0;
            });
            const now = Date.now();
            if (session.bytes === undefined || session.bytes !== bytes) session.progressAt = now;
            session.flow = now - session.progressAt > 12000 ? 'stalled' : bytes ? 'sending' : 'checking';
            session.bytes = bytes;
        }).catch(() => { session.flow = 'checking'; }).finally(() => { session.probing = false; });
    }
    return result;
}

// The bridge may only wake the heartbeat. Only Hydro can authorize transmission.
function activateCC(event) {
    if (event.data === 'cc-activate' && !runtime.active) void beatCC();
    if (event.data === 'cc-finish') stopCC('比赛已结束', true);
}
async function beatCC() {
    if (state.stopped || !runtime.key) return;
    if (runtime.polling) { runtime.dirty = true; return; }
    runtime.polling = true;
    try {
        const streams = ['screen', 'webcam'].filter(videoOn);
        const ready = ccReady();
        const result = await ccPost({ token: runtime.key, streams, audioOn: audioOn(), ...(runtime.active ? {
            flow: checkSenders(), ack: runtime.ack, backlog: runtime.backlog, recordIssue: runtime.recordIssue, recording: runtime.recording,
        } : {}) });
        if (!result || state.stopped) return;
        runtime.alive = Date.now();
        scheduleCC(result);
        if (!result.active && runtime.active) { stopCC('本机已离场，请回到 CC 重新配对'); return; }
        if (runtime.active) {
            const health = [streams.join('/'), audioOn(), runtime.recording, runtime.recordIssue, state.connected].join('|');
            if (health !== runtime.lastHealth) {
                runtime.lastHealth = health;
                window.nsh?.postMessage('cc-media-change');
            }
        }
        if (!result.active && ready && ccReady() && !runtime.busy && runtime.previewRequested) {
            runtime.previewRequested = false;
            window.nsh?.postMessage('cc-preview-ready');
        }
        if (result.active && !runtime.active && (state.screen || state.webcam)) {
            runtime.active = true;
            socketUrl = socketUrl + '/' + runtime.key + '/ws';
            recorderOptions.uploadUrl = runtime.ws + '/' + runtime.key + '/segments';
            recorder = new runtime.Recorder(recorderOptions);
            connect();
        } else if (!runtime.busy && (!runtime.active || (runtime.heartbeatWarning && state.connected))) {
            // A successful heartbeat may clear its own warning only. Preserve
            // newer socket, device and consent messages, and never reacquire.
            if (!runtime.issue) ccStatus();
            else if (runtime.heartbeatWarning) setStatus(runtime.issue, 'warn');
        }
    } catch (error) {
        if (state.stopped) return;
        if (Date.now() - runtime.alive > 60000) stopCC('连接超时，已停止共享');
        else setStatus(error === ccLimited ? '共享请求过于频繁，稍后自动重试' : '连接中断，正在重试', 'warn', true);
    } finally {
        runtime.polling = false;
        if (runtime.dirty) { runtime.dirty = false; void beatCC(); }
    }
}
async function pairCC(Recorder) {
    const token = location.hash.slice(1);
    window.history.replaceState(null, '', location.pathname);
    if (!/^[a-f0-9]{64}$/.test(token)) { stopCC('请回到 HCB CC 开启电脑共享'); return; }
    try {
        const config = await ccPost({ token, redeem: true });
        if (!config || state.stopped) return;
        if (!!config.rules.webcam !== !!config.webcam || !!config.rules.audio !== !!config.webcam?.audio ||
            (config.rules.recording && !config.rules.relay)) {
            stopCC('采集设置已变化，请核对本场授权');
            return;
        }
        runtime.Recorder = Recorder;
        window.addEventListener('message', activateCC);
        runtime.key = config.channel;
        runtime.consent = config.rules;
        runtime.alive = Date.now();
        state.profile = { screen: config.screen, webcam: config.webcam, viaRelay: config.rules.relay, monitorOnly: (!config.rules.recording && !config.rules.broadcast) };
        document.body.classList.add('cc-sharing');
        $('device-name').textContent = config.rules.rearOnly ? '后置机位 · ' + runtime.contest + ' · ' + config.team : '答题电脑 · 共享预览';
        if (config.rules.rearOnly) $('screen-tile').hidden = true;
        $('cc-stop').hidden = false;
        $('cc-stop').addEventListener('click', () => stopCC('已停止共享'));
        // Screen selection must begin inside the click. Continue with the disclosed
        // camera and microphone only after the contestant accepts the screen chooser.
        const startCC = async (kind, change = false) => {
            if (state.stopped || runtime.busy || !state.profile || (state[kind] && !change)) return;
            if (kind === 'screen' && runtime.consent.rearOnly) return;
            if (kind === 'webcam' && !state.profile.webcam) return;
            const combined = kind === 'screen' && !state.webcam && !!state.profile.webcam && !runtime.started;
            if (change) {
                if (!state.webcam) return;
                for (const session of [...state.sessions.values()]) if (session.stream === 'webcam') session.end('切换摄像头');
                for (const track of state.webcam.getTracks()) track.stop();
                state.webcam = null;
                reportStatus();
                void beatCC();
            }
            runtime.busy = true;
            runtime.issue = '';
            render();
            try {
                if (kind === 'screen') runtime.issue = await acquire('screen', () => captureScreen(true));
                if (!runtime.issue && !state.stopped && (kind === 'webcam' || (combined && state.screen))) {
                    setStatus(runtime.consent.audio ? '请允许使用摄像头和麦克风。' : '请允许使用摄像头。');
                    runtime.issue = await acquire('webcam', captureWebcam);
                }
                if (state.screen || state.webcam) runtime.started = true;
                if (!runtime.issue && !state.stopped) runtime.previewRequested = true;
            } finally {
                runtime.busy = false;
                if (!state.stopped) {
                    render();
                    if (runtime.issue) setStatus(runtime.issue, 'warn');
                    else ccStatus();
                    reportStatus();
                    keepAwake();
                    void beatCC();
                }
            }
        };
        $('cc-screen').addEventListener('click', () => void startCC('screen'));
        $('cc-webcam').addEventListener('click', () => void startCC('webcam', !!state.webcam));
        $('cc-device').addEventListener('change', () => void startCC('webcam', true));
        mediaDevices?.addEventListener?.('devicechange', ccDevices);
        void ccDevices();
        render();
        await beatCC();
        if (!state.stopped) runtime.timer = setInterval(beatCC, 5000);
    } catch (error) { stopCC(error === ccLimited ? ccLimited.message : '共享配对失败，请回到 CC 重新开启'); }
}
