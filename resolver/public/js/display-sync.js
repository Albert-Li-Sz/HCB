// The stream contains only wake-ups, never playback state. An older Hydro
// installation or a buffering proxy can always fall back to the normal poll.
export function watchDisplay(url, headers, wake) {
    let binding, controller, retry;
    let failures = 0;
    function stop() {
        binding = undefined;
        clearTimeout(retry);
        controller?.abort();
        controller = undefined;
    }
    async function listen() {
        const active = new AbortController();
        controller = active;
        let watchdog;
        const arm = () => {
            clearTimeout(watchdog);
            watchdog = setTimeout(() => active.abort(), 28000);
        };
        try {
            arm();
            const response = await fetch(url, {
                cache: 'no-store', mode: 'same-origin', signal: active.signal,
                headers: { ...headers, 'X-HCB-Watch': '1' },
            });
            if (!response.ok || !response.headers.get('content-type')?.startsWith('application/octet-stream')) {
                await response.body?.cancel();
                return;
            }
            const reader = response.body.getReader();
            while (controller === active) {
                const { done, value } = await reader.read();
                if (done || controller !== active) break;
                arm();
                failures = 0;
                if (value.includes(33)) wake(); // '!' includes the initial resync
            }
        } catch { /* polling continues while the stream is down */ }
        finally {
            clearTimeout(watchdog);
            if (controller === active) {
                retry = setTimeout(listen, Math.min(30000, 800 * 2 ** Math.min(failures++, 6)) + Math.random() * 500);
            }
        }
    }
    function start(id) {
        if (binding === id || !window.ReadableStream) return;
        stop();
        binding = id;
        failures = 0;
        void listen();
    }
    window.addEventListener('pagehide', stop);
    window.addEventListener('pageshow', event => { if (event.persisted) wake(); });
    return { start, stop };
}
