import { setupSidebar } from './hydro-sidebar.js';

// Native fragment links remain usable without JavaScript. With it, show one category at a time.
for (const menu of document.querySelectorAll('[data-section-nav]')) {
    const workspace = menu.closest('.xcpcio-workspace');
    if (!workspace) continue;
    const views = [...workspace.querySelectorAll('[data-section-view]')];
    const keys = new Set(views.map(view => view.dataset.sectionView));
    const links = [...menu.querySelectorAll('a[href^="#"]')].filter(link => keys.has(link.hash.slice(1)));
    if (!links.length) continue;
    const positionSidebar = setupSidebar(menu);

    // Section shortcuts (such as Resolver's preview links) also live outside the menu.
    // Stop Hydro's body handler. Shortcuts and stacked mobile menus keep native fragment navigation.
    workspace.addEventListener('click', event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const anchor = event.target.closest('a[href^="#"]');
        if (!anchor || !links.some(link => link.hash === anchor.hash)) return;
        event.stopPropagation();
        if (!menu.contains(anchor) || getComputedStyle(menu.closest('aside')).position !== 'sticky') return;
        // A desktop category is a panel switch. Native scrolling to its id would
        // move the whole page before the old panel has been hidden.
        event.preventDefault();
        if (location.hash !== anchor.hash) history.pushState(history.state, '', anchor.hash);
        sync();
    });

    function show(key) {
        for (const view of views) view.hidden = view.dataset.sectionView !== key;
        for (const link of links) {
            const current = link.hash === '#' + key;
            link.classList.toggle('active', current);
            if (current) link.setAttribute('aria-current', 'page');
            else link.removeAttribute('aria-current');
        }
        workspace.dispatchEvent(new CustomEvent('xcpcio:sectionchange', { bubbles: true, detail: { key } }));
    }
    function sync() {
        const link = links.find(link => link.hash === location.hash) || links[0];
        const key = link.hash.slice(1);
        show(key);
        positionSidebar(link, views.find(view => view.dataset.sectionView === key));
    }
    // Native constraint validation must be able to focus a required field in another category.
    // One form submission can report several invalid fields; keep the first one's view on screen.
    let validating = false;
    workspace.addEventListener('invalid', event => {
        if (validating) {
            // Keep focus on the first invalid field when several hidden sections are unfinished.
            if (event.target.closest('[hidden], details:not([open])')) event.preventDefault();
            return;
        }
        validating = true;
        setTimeout(() => { validating = false; }, 0);
        const view = event.target.closest('[data-section-view]');
        for (let parent = event.target.parentElement; parent && parent !== workspace; parent = parent.parentElement) {
            if (parent.tagName === 'DETAILS') parent.open = true;
        }
        if (!view?.hidden) return;
        const key = view.dataset.sectionView;
        history.replaceState(history.state, '', '#' + key);
        show(key);
    }, true);
    window.addEventListener('hashchange', sync);
    sync();
}
