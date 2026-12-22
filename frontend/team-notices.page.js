import { addPage, AutoloadPage } from '@hydrooj/ui-default';

// A team can have several browser tabs or team members. Acknowledge only the
// displayed revision, never a newer notice that arrived while reading it.
let cleanup;
addPage(new AutoloadPage('hcbTeamNotices', () => {
    cleanup?.();
    cleanup = undefined;
    const url = window.UiContext?.hcbNotices;
    const host = document.querySelector('.main .section') || document.querySelector('.section');
    if (!host || !url || new URL(url, location.href).origin !== location.origin) return;
    const panel = document.createElement('section');
    panel.className = 'section';
    panel.setAttribute('aria-live', 'polite');
    panel.hidden = true;
    const body = document.createElement('div');
    body.className = 'section__body';
    const title = document.createElement('strong');
    const message = document.createElement('p');
    message.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;max-height:28vh;overflow:auto;margin:8px 0';
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.className = 'button primary';
    const status = document.createElement('span');
    body.append(title, message, confirm, status);
    panel.append(body);
    host.before(panel);
    let busy = false, closed = false, current = '';
    const controller = new AbortController();
    async function poll(id = '') {
        if (closed || busy || (!id && document.hidden)) return;
        busy = true;
        confirm.disabled = true;
        try {
            const res = await fetch(url, {
                method: 'POST', credentials: 'same-origin', signal: controller.signal,
                headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: new URLSearchParams({ id }),
            });
            if (res.status === 403) { dispose(); return; }
            if (res.status === 409) {
                status.textContent = '公告已更新，请重新确认';
                current = '';
                if (id) queueMicrotask(refresh);
                return;
            }
            if (!res.ok) throw Error();
            const { items } = await res.json();
            if (closed || !Array.isArray(items)) return;
            panel.hidden = !items.length;
            const notice = items[0];
            if (notice?.id !== current) {
                current = notice?.id || '';
                message.textContent = notice?.text || '';
                message.scrollTop = 0;
            }
            const heading = notice?.correctedAt ? '公告更正 · ' + new Date(notice.correctedAt).toLocaleTimeString() + ' 生效' : '重要公告';
            title.textContent = items.length > 1 ? heading + ' · ' + items.length + ' 条待确认' : heading;
            confirm.textContent = '我已阅读，代表本队确认';
            status.textContent = '';
        } catch {
            status.textContent = '同步失败，请检查网络后重试';
        } finally {
            busy = false;
            confirm.disabled = false;
        }
    }
    confirm.onclick = () => void poll(current);
    const refresh = () => void poll();
    const timer = setInterval(refresh, 12000);
    function dispose() {
        closed = true;
        clearInterval(timer);
        controller.abort();
        document.removeEventListener('visibilitychange', refresh);
        panel.remove();
    }
    cleanup = dispose;
    document.addEventListener('visibilitychange', refresh);
    refresh();
}));
