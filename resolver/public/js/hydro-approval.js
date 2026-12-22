import { bindPasteCode } from './short-code.js';

const address = document.getElementById('hcb-cc-address');
if (address) {
    address.value = location.origin + location.pathname.replace(/\/cc\/?$/, '');
    address.addEventListener('focus', () => address.select());
}
const field = document.getElementById('hcb-code');
if (field) bindPasteCode(field, document.getElementById('hcb-paste'), document.getElementById('hcb-code-status'));
for (const form of document.querySelectorAll('form.auth-device')) {
    form.addEventListener('submit', event => {
        const device = form.querySelector('strong').textContent;
        if (!confirm('撤销 ' + device + ' 的授权？该工作站将停止接收本账号的任务。')) event.preventDefault();
    });
}

// All actions on a Desktop page share a single, one-use confirmation.
const desktop = document.querySelector('.hcb-authorization');
if (desktop) {
    const buttons = desktop.querySelectorAll('button[type="submit"]');
    let pending = false;
    desktop.addEventListener('submit', event => {
        if (event.defaultPrevented) return;
        if (pending) return event.preventDefault();
        pending = true;
        for (const button of buttons) button.disabled = true;
    });
    window.addEventListener('pageshow', () => {
        pending = false;
        for (const button of buttons) button.disabled = false;
    });
}
