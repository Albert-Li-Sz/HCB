// Keep the original task and any local form state while another feature is enabled.
// The fresh state comes from /control inside the same-origin dialog, never the link.
import { openManagementPanel } from './management-panel.js';

export function setupServiceLink(link, activated) {
    const feature = link.dataset.hcbService;
    link.setAttribute('data-no-instant', '');
    link.setAttribute('aria-haspopup', 'dialog');
    link.addEventListener('click', event => {
        let next;
        openManagementPanel(event, {
            onFeatures: flags => { next = flags; },
            onClose() {
                if (next?.[feature] !== true) return;
                if (activated) return activated(next);
                if (link.hasAttribute('data-recheck-permissions')) {
                    // Code archive rights also depend on the user's permissions and contest phase.
                    location.reload();
                    return;
                }
                for (const other of document.querySelectorAll('[data-hcb-service]')) {
                    if (other.dataset.hcbService === feature) other.hidden = true;
                }
                let first;
                for (const item of document.querySelectorAll('[data-hcb-enabled]')) {
                    if (item.dataset.hcbEnabled !== feature) continue;
                    item.hidden = false;
                    first ??= item;
                }
                window.dispatchEvent(new CustomEvent('hcb:features', { detail: { base: link.href, features: next } }));
                first?.focus({ preventScroll: true });
            },
        });
    });
}

for (const link of document.querySelectorAll('a[data-hcb-service]')) setupServiceLink(link);
