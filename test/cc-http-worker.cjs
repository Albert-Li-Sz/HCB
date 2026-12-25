// Local admission rehearsal only. If all fetches start in Hydro's own event
// loop, the listener cannot accept sockets until the entire burst is queued.
// Keep the original concurrency, HTTP bodies and status checks. No retries.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const assert = require('node:assert/strict');

if (!isMainThread) {
    assert.match(workerData, /^http:\/\/127\.0\.0\.1:\d+$/);
    parentPort.on('message', async ({ id, url, options }) => {
        let response;
        try {
            const endpoint = new URL(url);
            assert.equal(endpoint.origin, workerData);
            const camera = process.env.HCB_CC_CAMERA_RECOVERY === '1' && endpoint.pathname.endsWith('/cc-camera');
            response = await fetch(url, { ...options, redirect: 'manual', signal: camera ? AbortSignal.timeout(8500) : undefined });
            const bytes = await response.arrayBuffer();
            parentPort.postMessage({ id, bytes, status: response.status, headers: [...response.headers] }, [bytes]);
        } catch (err) {
            const error = err.name === 'TimeoutError' ? 'ETIMEDOUT' : err.cause?.code || err.code || 'HTTP request failed';
            parentPort.postMessage({ id, error, status: response?.status });
        }
    });
} else {
    module.exports = host => {
        const worker = new Worker(__filename, { workerData: host, execArgv: [] });
        const pending = new Map();
        let last = 0, closed;
        const stop = error => {
            closed = error;
            for (const job of pending.values()) job.reject(error);
            pending.clear();
        };
        worker.on('error', stop);
        worker.on('exit', () => stop(Error('CC HTTP worker exited')));
        worker.on('message', ({ id, bytes, status, headers, error }) => {
            const job = pending.get(id);
            if (!job) return;
            pending.delete(id);
            if (error) job.reject(Object.assign(Error(error), { code: error, status }));
            else job.resolve(new Response([204, 205, 304].includes(status) ? null : bytes, { status, headers }));
        });
        return {
            send(url, options) {
                if (closed) return Promise.reject(closed);
                const id = ++last;
                return new Promise((resolve, reject) => {
                    pending.set(id, { resolve, reject });
                    worker.postMessage({ id, url, options });
                });
            },
            close: () => worker.terminate(),
        };
    };
}
