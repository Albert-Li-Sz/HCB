// Hydro's footer can occupy much of a short window. Let the sidebar scroll in
// the remaining space instead of letting the bottom of the row push it up.
export function setupSidebar(menu) {
    const side = menu.closest('aside');
    const row = side.parentElement;
    row.classList.add('xcpcio-with-sidebar');
    function fit() {
        const bottom = row.getBoundingClientRect().bottom;
        if (bottom >= innerHeight) side.style.removeProperty('--xc-sidebar-bottom');
        else side.style.setProperty('--xc-sidebar-bottom', Math.floor(bottom) + 'px');
    }
    new ResizeObserver(fit).observe(row);
    window.addEventListener('scroll', fit, { passive: true });
    window.addEventListener('resize', fit);
    fit();

    return function positionSidebar(link, panel) {
        const style = getComputedStyle(side);
        if (style.position !== 'sticky') return;
        if (panel) {
            // Keep the panel heading on screen even in a short window.
            const top = panel.getBoundingClientRect().top;
            const inset = parseFloat(style.top);
            const limit = row.getBoundingClientRect().bottom - side.getBoundingClientRect().height;
            const delta = Math.min(top, limit) - inset;
            if (delta < 0 || top > innerHeight - inset) window.scrollBy({ top: Math.floor(delta), behavior: 'instant' });
        }
        fit();
        // Keep partially visible items under the pointer. Only reveal off-screen
        // selections made via deep links, shortcuts or history.
        const bounds = side.getBoundingClientRect();
        const item = link.getBoundingClientRect();
        if (item.top >= bounds.bottom) side.scrollTop += item.bottom - bounds.bottom;
        else if (item.bottom <= bounds.top) side.scrollTop += item.top - bounds.top;
    };
}
