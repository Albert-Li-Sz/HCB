'use strict';
const field = id => document.getElementById(id);
const refresh = field('refresh');
const caption = refresh.querySelector('span');
const historyBar = field('history');
const samples = [];
for (let i = 0; i < 20; i++) historyBar.append(document.createElement('span'));
let timer;
async function probe() {
    if (document.hidden || refresh.disabled) return;
    clearTimeout(timer);
    const focused = document.activeElement === refresh;
    refresh.disabled = true;
    refresh.setAttribute('aria-busy', 'true');
    caption.textContent = '检查中…';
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
    const checked = new Date().toLocaleTimeString('zh-CN', { hourCycle: 'h23' });
    const state = field('state');
    const value = ok ? 'ok' : 'down';
    if (state.dataset.state !== value) {
        state.dataset.state = value;
        state.textContent = ok ? '中转服务可访问' : '暂时无法访问，将自动重试';
    }
    field('checked').textContent = checked;
    field('delay').textContent = ok ? delay + ' ms' : '—';
    if (samples.length >= 20) samples.shift();
    const mark = document.createElement('span');
    mark.dataset.state = value;
    mark.title = checked + (ok ? ' 成功，' + delay + ' ms' : ' 失败');
    samples.push(mark);
    field('success').textContent = samples.filter(s => s.dataset.state === 'ok').length + ' / ' + samples.length;
    historyBar.firstElementChild.remove();
    historyBar.append(mark);
    historyBar.setAttribute('aria-label', samples.map(s => s.title).join('，'));
    refresh.disabled = false;
    refresh.removeAttribute('aria-busy');
    caption.textContent = '重新检查';
    if (focused && document.activeElement === document.body) refresh.focus({ preventScroll: true });
    if (!document.hidden) timer = setTimeout(probe, 15000);
}
refresh.addEventListener('click', probe);
document.addEventListener('visibilitychange', () => document.hidden ? clearTimeout(timer) : probe());
void probe();
