const field = id => document.getElementById(id);
const refresh = field('refresh');
const historyBar = field('history');
const samples = [];
let timer;
async function probe() {
    if (document.hidden || refresh.disabled) return;
    clearTimeout(timer);
    refresh.disabled = true;
    refresh.textContent = '检查中…';
    const start = performance.now();
    let ok = false;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
        const res = await fetch('./healthz', { signal: controller.signal, credentials: 'omit', cache: 'no-store', redirect: 'error' });
        ok = res.ok && await res.json() === true;
    } catch {
        // The same offline state covers timeouts and malformed gateways.
    } finally {
        clearTimeout(timeout);
    }
    const delay = Math.round(performance.now() - start);
    const checked = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const state = field('state');
    const value = ok ? 'ok' : 'down';
    if (state.dataset.state !== value) {
        state.dataset.state = value;
        state.textContent = ok ? '中转服务可访问' : '暂时无法访问，将自动重试';
    }
    field('checked').textContent = checked;
    field('delay').textContent = ok ? delay + ' ms' : '—';
    if (samples.length >= 20) samples.shift();
    samples.push({ value, text: checked + (ok ? ' 成功，' + delay + ' ms' : ' 失败') });
    field('success').textContent = samples.filter(s => s.value === 'ok').length + ' / ' + samples.length;
    historyBar.replaceChildren(...Array.from({ length: 20 }, (_, index) => {
        const sample = samples[samples.length - 20 + index];
        const mark = document.createElement('span');
        if (sample) {
            mark.dataset.state = sample.value;
            mark.title = sample.text;
        }
        return mark;
    }));
    historyBar.setAttribute('aria-label', samples.map(s => s.text).join('，'));
    refresh.disabled = false;
    refresh.textContent = '重新检查';
    if (!document.hidden) timer = setTimeout(probe, 15000);
}
refresh.addEventListener('click', probe);
document.addEventListener('visibilitychange', () => document.hidden ? clearTimeout(timer) : probe());
void probe();
