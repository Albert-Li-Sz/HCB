import { addPage, AutoloadPage } from '@hydrooj/ui-default';
import { openManagementPanel } from './management-panel';
import { installResolverEntry } from './resolver-entry';

let cleanup;
addPage(new AutoloadPage('xcpcioResolver', () => {
    cleanup?.();
    cleanup = undefined;
    const ui = window.UiContext;
    const url = ui?.xcpcioResolverUrl || ui?.hcbSitesUrl;
    if (typeof url === 'string') cleanup = installResolverEntry(url, {
        openPanel: openManagementPanel, features: ui.xcpcioFeatures, mode: ui.xcpcioEntryMode,
        sites: !!ui.hcbSitesUrl, rule: ui.hcbContestRule,
        live: ui.xcpcioLiveEnabled === true, capture: ui.xcpcioCaptureEnabled === true,
    });
}));
