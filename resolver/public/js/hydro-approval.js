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
