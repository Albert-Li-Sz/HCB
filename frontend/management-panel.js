// Reuse Hydro's authenticated forms. Modified clicks and browsers without dialog
// support still have ordinary URLs. A second editor uses the existing title bar.
export function openManagementPanel(event, options = {}) {
    const anchor = event.currentTarget;
    const url = new URL(anchor.href, location.href);
    if (event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey
        || url.origin !== location.origin || !window.HTMLDialogElement?.prototype.showModal) return;
    event.preventDefault();
    const title = anchor.getAttribute('data-panel-title') || anchor.textContent.trim();
    const host = window.frameElement?.closest('.hcb-settings-panel');
    if (host?.showEditor) return host.showEditor({ ...options, anchor, title, url });
    const panel = document.createElement('dialog');
    panel.className = 'hcb-settings-panel';
    panel.style.cssText = 'border:0;padding:0;margin:auto;max-width:100%;max-height:94vh;box-shadow:0 10px 40px #0004;color:inherit;flex-direction:column;';
    panel.style.background = document.querySelector('.theme--dark') ? '#323334' : '#fff';
    const bar = document.createElement('div');
    bar.style.cssText = 'display:flex;gap:8px 12px;align-items:center;padding:8px 12px;flex-wrap:wrap;border-bottom:1px solid #8885;';
    const heading = document.createElement('strong');
    heading.style.marginRight = 'auto';
    const separate = document.createElement('a');
    separate.textContent = '新窗口打开';
    separate.target = '_blank';
    separate.rel = 'noopener';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'button';
    close.style.margin = '0';
    const stack = [];
    function size(entry) {
        const compact = entry.url.searchParams.has('setup');
        panel.style.width = compact ? 'min(860px,96vw)' : 'min(1220px,96vw)';
        panel.style.height = entry.height ? `min(${entry.height}px,94vh)` : compact ? 'min(560px,94vh)' : '94vh';
    }
    function show(entry) {
        entry.frame.style.display = 'block';
        size(entry);
        panel.setAttribute('aria-label', entry.title);
        heading.textContent = entry.title;
        separate.href = entry.url.href;
        close.textContent = stack.length > 1 ? '上一步' : '返回原页';
        close.focus();
    }
    function requestClose() {
        const entry = stack.at(-1);
        if (!entry) return;
        const doc = entry.frame.contentDocument;
        if (doc?.querySelector('#manage-root[aria-busy="true"],#hcb-venue[data-saving],#hcb-sites[data-saving],dialog[open] button[type=submit]:disabled')) return;
        const dirty = doc?.querySelector('form[data-dirty],#manage-root[data-dirty],#control-draft:not([hidden]),#control-retry:not([hidden])')
            || (doc && !doc.dispatchEvent(new Event('hcb:check-clean', { cancelable: true })));
        if (dirty && !confirm('有尚未保存的修改，仍要返回吗？')) return;
        stack.pop();
        entry.observer?.disconnect();
        entry.frame.remove();
        if (stack.length) show(stack.at(-1));
        else panel.close();
        entry.anchor.focus();
        entry.onClose?.();
    }
    const receive = ({ origin, source, data }) => {
        if (origin !== location.origin || data?.type !== 'hcb:features' || typeof data.base !== 'string') return;
        const item = stack.find(entry => source === entry.frame.contentWindow);
        if (item && new URL(data.base, location.href).pathname === item.url.pathname) item.onFeatures?.(data.features, data.mode);
    };
    panel.showEditor = entry => {
        const frame = document.createElement('iframe');
        frame.title = entry.title;
        frame.style.cssText = 'border:0;width:100%;flex:1;min-height:0;';
        frame.addEventListener('load', () => {
            entry.observer?.disconnect();
            const doc = frame.contentDocument;
            if (!doc || doc.location.pathname !== entry.url.pathname) return;
            // Escape inside an iframe does not reach the parent dialog. Give any
            // open editor dialog, tooltip or search field the first Escape.
            doc.defaultView.addEventListener('keydown', event => {
                if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat
                    || stack.at(-1)?.frame !== frame || doc.querySelector('dialog[open], [aria-expanded="true"][aria-haspopup]')
                    || (event.target.matches?.('input[type=search]') && event.target.value)) return;
                event.preventDefault();
                requestClose();
            });
            // Keep the editor's own navigation and omit unrelated site-wide menus.
            for (const el of doc.querySelectorAll('body > .nav, #panel > .nav, #panel > .footer, .preview-footer, #hcb-venue .section__header a[href$="/control"]')) el.hidden = true;
            if (doc.querySelector('#hydro-resolver-config[data-page="printers"]')) {
                const column = doc.querySelector('#hydro-resolver-config').closest('.columns');
                if (column) {
                    column.style.width = '100%';
                    for (const sibling of column.parentElement.children) if (sibling !== column && sibling.matches('.columns')) sibling.hidden = true;
                }
            }
            // Measure the form, not the document, which may have a viewport-sized
            // minimum height. Keep a long form scrollable inside the same panel.
            const form = doc.querySelector(entry.url.searchParams.has('setup')
                ? '.xcpcio-control' : '#hydro-resolver-config[data-page="printers"]');
            if (form && window.ResizeObserver) {
                entry.observer = new ResizeObserver(() => {
                    if (stack.at(-1) !== entry || !form.offsetHeight) return;
                    const bounds = form.getBoundingClientRect();
                    const inset = Math.max(0, bounds.top + doc.defaultView.scrollY);
                    entry.height = Math.ceil(bar.offsetHeight + inset + bounds.height + Math.max(12, inset));
                    size(entry);
                });
                entry.observer.observe(form);
                entry.observer.observe(bar);
            }
        });
        frame.src = entry.url.href;
        if (stack.length) stack.at(-1).frame.style.display = 'none';
        entry.frame = frame;
        stack.push(entry);
        panel.append(frame);
        show(stack.at(-1));
        return panel;
    };
    close.onclick = requestClose;
    panel.addEventListener('cancel', e => { e.preventDefault(); requestClose(); });
    bar.append(heading, separate, close);
    panel.append(bar);
    window.addEventListener('message', receive);
    panel.addEventListener('close', () => {
        window.removeEventListener('message', receive);
        panel.remove();
    }, { once: true });
    document.body.append(panel);
    panel.showModal();
    panel.style.display = 'flex';
    return panel.showEditor({ ...options, anchor, title, url });
}
