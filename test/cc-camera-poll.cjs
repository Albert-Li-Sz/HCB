// The browser uses a five-second interval per capture page. A second tick
// while a request is outstanding schedules one follow-up, never a parallel send.
const { histogram } = require('./cc-endurance.cjs');
const transport = new Set(['ECONNRESET', 'ECONNABORTED', 'ECONNREFUSED', 'EPIPE', 'UND_ERR_SOCKET', 'ETIMEDOUT']);

module.exports = function cameraPolls() {
    const times = histogram();
    const codes = {};
    let failed, busy = 0, missed = 0, interruptions = 0, recovered = 0, maxGapMs = 0;
    function stats() {
        if (failed) throw failed;
        return { ...times.stats(), busy, missed, codes, interruptions, recovered, maxGapMs };
    }
    function watch(name, send, online) {
        let last = Date.now(), pending, stopped = false, dirty = false, lost = false;
        async function poll() {
            if (!online()) throw Error(name + ' socket closed');
            try {
                await times.time(send);
            } catch (error) {
                const code = error.cause?.code || error.code;
                // Never forgive HTTP errors, invalid state, lost consent, a bad
                // payload or an unrecognized exception. Only the next timer may
                // recover a transport failure. Never replay pairing or writes.
                if (error.status || !transport.has(code)) throw Error(name + ' heartbeat rejected', { cause: error });
                codes[code] = (codes[code] || 0) + 1;
                missed++;
                if (!lost) interruptions++;
                lost = true;
                if (!online() || Date.now() - last > 60000) throw Error(name + ' heartbeat lost: ' + code);
                return;
            }
            const now = Date.now();
            maxGapMs = Math.max(maxGapMs, now - last);
            if (!online() || now - last > 60000) throw Error(name + ' exceeded heartbeat deadline');
            if (lost) recovered++;
            lost = false;
            last = now;
        }
        function tick() {
            if (failed || stopped) return;
            if (pending) { busy++; dirty = true; return; }
            pending = poll().catch(error => { failed ??= error; }).finally(() => {
                pending = null;
                if (dirty) { dirty = false; tick(); }
            });
        }
        const timer = setInterval(tick, 5000);
        return async function stop() {
            stopped = true;
            clearInterval(timer);
            await pending;
            if (lost) failed ??= Error(name + ' stopped before the next successful heartbeat');
        };
    }
    return { watch, stats };
};
