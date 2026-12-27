import { el, get, notify, postJson, runtime } from './hydro-manage-common.js';

const row = (...children) => el('div', { class: 'control-row' }, ...children);
const note = text => el('p', { class: 'help-text', text });
const button = (text, onclick, disabled = false) => el('button', { class: 'button', type: 'button', text, onclick, disabled });

function printerEditor(host, printer, rooms, save) {
    const inherited = printer.sections == null;
    const original = inherited ? host.prefixes.map(code => code.toUpperCase().replace(/-$/, '')) : printer.sections;
    const selected = new Set(original.includes('*') ? [] : original);
    const blocked = printer.status === 'missing' || host.tests?.some(test => test.printer === printer.name);
    const scope = () => selected.size ? [...selected].join('、') + ' 专用' : '考点共用';
    const state = !host.online ? '主机离线' : host.paused ? '主机暂停' : !printer.enabled ? '设备停用' :
        ({ idle: '就绪', printing: '打印中', missing: '未连接', error: '故障', paused: '暂停', offline: '离线' })[printer.status] || '未知';
    const summary = el('summary', { text: [host.name, printer.name, state, (inherited ? '继承主机 · ' : '') + scope()].join(' · ') });
    if (blocked) return el('details', {}, summary, note(printer.status === 'missing' ? '请检查设备连接。' : '请等待试打结束后再调整。'));
    const updatePrinter = change => save({
        action: 'printer', id: host.id, revision: host.revision, printer: printer.name,
        preference: { ...printer, ...change },
    });
    const apply = button('保存范围', () => updatePrinter({ sections: [...selected] }), true);
    const inherit = !inherited && button('恢复继承', () => updatePrinter({ sections: null }));
    const enable = button(printer.enabled ? '停用设备' : '启用设备', () => {
        const effect = printer.enabled ? '停用后仍保留机房分配。' : '启用后可能立即打印排队中的任务。';
        if (confirm(host.name + ' · ' + printer.name + ' · ' + effect)) updatePrinter({ enabled: !printer.enabled });
    });
    const description = note('');
    const checks = rooms.map(room => {
        const input = el('input', { type: 'checkbox', checked: selected.has(room.section), onchange: () => {
            if (input.checked) selected.add(room.section);
            else selected.delete(room.section);
            update();
        } });
        return el('label', { class: 'control-check' }, input, room.section + ' · ' + room.sectionName);
    });
    function update() {
        description.textContent = '保存后 · ' + scope();
        apply.disabled = !inherited && original.length === selected.size && original.every(code => selected.has(code));
    }
    const shared = button('考点共用', () => {
        selected.clear();
        for (const check of checks) check.firstElementChild.checked = false;
        update();
    });
    return el('details', {}, summary, row(...checks), row(shared, description, apply, inherit, enable));
}

export function sitePrinting() {
    const path = runtime.base.split('?')[0].replace(/\/control\/?$/, '/station');
    const status = el('div', { role: 'status', hidden: true });
    const body = el('div');
    const panel = el('div', {}, status, body);
    async function load(siteId, message = '') {
        body.inert = true;
        notify(status, '正在读取考点设备…');
        try {
            const data = await get({ siteId }, path);
            if (!panel.isConnected) return;
            const { sites, rooms, hosts, printEnabled, revision, siteName } = data;
            if (!data.manager || !data.siteId) return panel.remove();
            async function save(change) {
                if (body.inert) return;
                body.inert = true;
                notify(status, '保存中…');
                try {
                    await postJson(path, { ...change, siteId: data.siteId });
                    await load(data.siteId, '已保存');
                } catch (error) {
                    body.inert = false;
                    notify(status, '保存失败。' + error.message + ' 请刷新设备后重试。', true);
                }
            }
            const select = el('select', { class: 'select', 'aria-label': '打印考点',
                onchange: () => load(select.value) }, ...sites.map(site => new Option(site.name, site.id, false, site.id === data.siteId)));
            const toggle = button(printEnabled ? '暂停本考点打印' : '开启本考点打印', () => {
                if (confirm((printEnabled ? '暂停' : '开启') + '「' + siteName + '」的文档打印？其他考点不受影响。'))
                    save({ action: 'printEnabled', revision, printEnabled: !printEnabled });
            });
            const devices = hosts.filter(host => host.enabled && host.jobs.includes('documents')).flatMap(host =>
                host.printers.filter(p => p.kind === 'document').map(p => printerEditor(host, p, rooms, save)));
            body.replaceChildren(row(sites.length > 1 ? el('label', { class: 'control-field' }, '打印考点', select) : siteName,
                rooms.length ? toggle : '无现场机房', button('刷新设备', () => load(data.siteId))));
            if (rooms.length) body.append(
                note('选择机房后，该设备只接所选机房的任务。专用机故障时请联系现场维修，任务不会自动转给考点共用机。'),
                ...rooms.map(room => row(el('strong', { text: room.section + ' · ' + room.sectionName }),
                    room.dedicated ? '机房专用' : '考点共用',
                    el('span', { class: room.available ? '' : 'manage-tag--warn', text: room.available + ' 台主机可用' }),
                    room.offline.length ? el('span', { class: 'manage-tag--bad', text: '请检查维修 · ' + room.offline.join('、') }) : null)),
                el('strong', { text: '按打印机设置服务范围' }),
                ...devices, note('在 HCB Desktop 的「打印机管理」中接入主机、启用文档打印机并试打。'));
            notify(status, message);
        } catch (error) {
            body.replaceChildren(button('重试读取考点设备', () => load(siteId)));
            notify(status, (message ? message + '，但刷新失败。' : '') + error.message, true);
        } finally {
            body.inert = false;
        }
    }
    void load();
    return panel;
}
