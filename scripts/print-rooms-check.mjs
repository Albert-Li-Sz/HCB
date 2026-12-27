import assert from 'node:assert/strict';

// The web preview has no Desktop print worker. Mock station state only and
// exercise the production control page, including its scoped POST payloads.
export async function printRooms(context, base) {
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const sites = [{ id: 'main', name: '东校区' }, { id: 'west', name: '西校区' }];
    const posts = [], errors = [];
    let enabled = false, sections = ['A'], conflict = false;
    page.on('pageerror', err => errors.push(err.message));
    page.on('dialog', dialog => dialog.accept());
    const button = name => page.getByRole('button', { name, exact: true });
    try {
        await page.route(base + '/control/data*', async route => {
            const data = await (await route.fetch()).json();
            data.participation.bySite = true;
            data.siteAccess = sites;
            await route.fulfill({ json: data });
        });
        await page.route(base + '/station*', async route => {
            const request = route.request();
            if (request.method() === 'POST') {
                const body = request.postDataJSON();
                posts.push(body);
                if (conflict) return route.fulfill({ status: 409, json: { error: '主机配置已变化' } });
                if (body.action === 'printEnabled') enabled = body.printEnabled;
                else sections = body.preference.sections;
                return route.fulfill({ json: { ok: true } });
            }
            const siteId = new URL(request.url()).searchParams.get('siteId') || 'main';
            const siteName = sites.find(s => s.id === siteId).name;
            await route.fulfill({ json: { siteId, siteName, sites, manager: true, revision: 8, printEnabled: enabled,
                rooms: [{ section: 'A', sectionName: siteName + '机房', dedicated: true, available: 0, offline: ['主机 / Laser'] }],
                hosts: [{ id: 'desk', name: '主机', enabled: true, online: false, prefixes: ['A'], jobs: ['documents'], revision: 4,
                    printers: [{ name: 'Laser', kind: 'document', enabled: true, weight: 2, sections }] }],
            } });
        });
        await page.goto(base + '/control?phase=before#venue');
        await page.locator('strong').filter({ hasText: 'A · 东校区机房' }).waitFor();
        await page.getByLabel('打印考点').selectOption('west');
        await page.locator('strong').filter({ hasText: 'A · 西校区机房' }).waitFor();
        await button('开启本考点打印').click();
        await button('暂停本考点打印').waitFor();
        assert.deepEqual(posts[0], { action: 'printEnabled', siteId: 'west', printEnabled: true, revision: 8 });
        await page.setViewportSize({ width: 360, height: 780 });
        await page.getByText('请检查维修 · 主机 / Laser').waitFor();
        const printer = page.locator('summary').filter({ hasText: 'Laser' });
        await printer.click();
        await button('考点共用').click();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await button('保存范围').click();
        await printer.filter({ hasText: '考点共用' }).waitFor();
        assert.deepEqual(posts[1], { action: 'printer', siteId: 'west', revision: 4, id: 'desk', printer: 'Laser',
            preference: { name: 'Laser', kind: 'document', enabled: true, weight: 2, sections: [] } });
        conflict = true;
        await printer.click();
        await button('恢复继承').click();
        await page.getByText(/保存失败。主机配置已变化/).waitFor();
        assert.equal(posts[2].preference.sections, null);
        assert.deepEqual(errors, []);
    } finally { await page.close(); }
}
