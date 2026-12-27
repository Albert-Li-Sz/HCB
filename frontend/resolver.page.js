import { addPage, AutoloadPage } from '@hydrooj/ui-default';
import { openManagementPanel } from './management-panel';
import { installResolverEntry } from './resolver-entry';

let cleanup;
addPage(new AutoloadPage('xcpcioResolver', () => {
    cleanup?.();
    cleanup = undefined;
    const url = window.UiContext?.xcpcioResolverUrl;
    if (typeof url === 'string') cleanup = installResolverEntry(url, { openPanel: openManagementPanel, features: window.UiContext?.xcpcioFeatures,
        mode: window.UiContext?.xcpcioEntryMode, live: window.UiContext?.xcpcioLiveEnabled === true, capture: window.UiContext?.xcpcioCaptureEnabled === true });
}));
