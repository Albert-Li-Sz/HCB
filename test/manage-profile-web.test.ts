import { existsSync } from 'node:fs';
import nunjucks from 'nunjucks';
import { type Browser, type Page, chromium } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { registrationOptions } from '../lib/manage/registration';

const chrome = process.env.CHROME_PATH || [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', chromium.executablePath(),
].find(existsSync);
const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(['templates', 'preview/templates']), { autoescape: true });
const base = '/d/school/manage/xcpcio-users';
const profiles = '/d/school/manage/registration-profiles';
const schools = '/d/school/register-profile/schools';

describe.skipIf(!chrome)('用户管理中的注册资料', () => {
    let browser: Browser;
    let page: Page;
    let errors: string[];
    // Let Playwright report launch failures before Vitest times out a cold Chromium start.
    beforeAll(async () => { browser = await chromium.launch({ executablePath: chrome, timeout: 30_000 }); }, 35_000);
    afterEach(async () => { await page?.close(); expect(errors).toEqual([]); });
    afterAll(async () => { await browser?.close(); });

    async function open(width: number, enabled = true) {
        const profile = {
            uid: 23, uname: 'member', displayName: '小明', school: '示例学校', gender: 0,
            studentId: '0002', enrollmentYear: null, major: null, locked: false, missing: ['major', 'enrollmentYear'], percent: 67,
        };
        const registration = enabled ? registrationOptions() : undefined;
        const runtimeJson = JSON.stringify({ base, dataUrl: base + '/data', domainId: 'school', registration });
        const posts: { operation: string; payload: Record<string, unknown> }[] = [];
        errors = [];
        page = await browser.newPage({ viewport: { width, height: 820 } });
        page.setDefaultTimeout(3500);
        page.on('pageerror', error => errors.push(error.message));
        await page.route('**/*', async route => {
            const req = route.request();
            const { pathname, searchParams } = new URL(req.url());
            for (const [prefix, path] of [['/preview-hydro/', 'preview/hydro/'], ['/assets/', 'resolver/public/'],
                ['/hcb-registration-profile/', 'frontend/registration/']]) {
                if (pathname.startsWith(prefix)) return route.fulfill({ path: pathname.replace(prefix, path) });
            }
            if (pathname === schools) return route.fulfill({ json: { schools: [{ name: '示例大学' }] } });
            if (pathname === base + '/data') {
                if (searchParams.get('tab') === 'profile-history') {
                    const second = searchParams.get('page') === '2';
                    return route.fulfill({ json: { page: second ? 2 : 1, pageSize: 1, total: 2,
                        history: [{ action: second ? 'Profile unlocked' : 'Admin edit', actor: 7,
                            diff: second ? [] : [{ field: 'gender', before: 1, after: 0 }] }] } });
                }
                return route.fulfill({ json: { page: 1, pageSize: 50, total: 1,
                    users: [{ ...profile, locked: null, _id: profile.uid, mail: 'member@example.org', profile: enabled ? profile : undefined }] } });
            }
            if (pathname !== base) return route.fulfill({ status: 204 });
            if (req.method() === 'GET') return route.fulfill({ contentType: 'text/html',
                body: env.render('xcpcio_manage_users.html', { runtimeJson, registrationEnabled: enabled, codeBase: '/assets',
                    global: { Hydro: { version: {} } }, _: (s: string) => s,
                    url: (name: string) => name === 'registration_profile_schools' ? schools : profiles }) });
            const { operation, payload } = req.postDataJSON();
            const data = JSON.parse(payload);
            posts.push({ operation, payload: data });
            if (operation === 'profile_lock') profile.locked = data.locked;
            return route.fulfill({ json: { ok: true } });
        });
        await page.goto('http://localhost' + base + (width < 500 ? '?theme=dark' : ''));
        return { posts, profile, registration };
    }

    for (const width of [1280, 360]) it('编辑、核验、修改记录和锁定后的账号操作 · ' + width, async () => {
        const { profile, posts, registration } = await open(width);
        const original = { ...profile };
        const dialog = page.getByRole('dialog');
        const edit = page.getByRole('button', { name: '编辑', exact: true });
        expect(await page.getByRole('link', { name: '注册资料与审批' }).getAttribute('href')).toBe(profiles);
        await edit.click();
        expect(await dialog.getByLabel('性别').inputValue()).toBe('0');
        await dialog.getByText('已填 4 / 6 项，还差专业、入学年级', { exact: true }).waitFor();
        await dialog.getByLabel('姓名').fill('小红');
        await dialog.getByLabel('性别').selectOption('1');
        await dialog.getByLabel('学校', { exact: true }).fill('示例大');
        await dialog.getByRole('option', { name: '示例大学' }).click();
        const major = dialog.getByRole('combobox', { name: '专业', exact: true });
        await major.fill('080901');
        await dialog.getByRole('option', { name: /计算机科学与技术/ }).first().click();
        await dialog.getByText('已填 5 / 6 项，还差入学年级（未保存）', { exact: true }).waitFor();
        const year = registration!.yearOptions[1][0];
        await dialog.getByLabel('入学年级').selectOption(year);
        await dialog.getByLabel('学号').fill('0003');
        await dialog.getByText('已填 6 / 6 项（未保存）', { exact: true }).waitFor();
        await dialog.locator('summary').click();
        await dialog.getByText('管理员修改').waitFor();
        expect(await dialog.locator('details').innerText()).toContain('女 → 男');
        await dialog.getByText('下一页').click();
        await dialog.getByText('解除锁定').waitFor();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        expect(await dialog.locator('form').evaluate(f => f.scrollWidth - f.clientWidth)).toBeLessThanOrEqual(1);
        if (process.env.HCB_PROFILE_SHOTS) await page.screenshot({ path: 'output/playwright/profile-' + width + '.png' });
        await dialog.getByRole('button', { name: '保存', exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
        expect(posts[0]).toEqual({ operation: 'update_user', payload: { uid: 23, before: original, edit: {
            displayName: '小红', gender: '1', school: '示例大学', major: '计算机科学与技术', enrollmentYear: year, studentId: '0003',
        } } });
        await page.getByRole('button', { name: '核验锁定' }).click();
        await dialog.getByRole('button', { name: '核验并锁定' }).click();
        await dialog.waitFor({ state: 'hidden' });
        expect(posts[1]).toEqual({ operation: 'profile_lock', payload: { uid: 23, before: original, locked: true } });
        await edit.click();
        expect(await dialog.locator('[name]:disabled').count()).toBe(6);
        await dialog.getByLabel('邮箱').fill('new@example.org');
        await dialog.getByRole('button', { name: '保存', exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
        expect(posts[2]).toEqual({ operation: 'update_user', payload: { uid: 23, edit: { mail: 'new@example.org' } } });
        await page.getByRole('button', { name: '解除锁定' }).click();
        await dialog.getByRole('button', { name: '解除锁定' }).click();
        await dialog.waitFor({ state: 'hidden' });
        expect(posts[3].payload.locked).toBe(false);
    }, 20000);

    it('关闭注册资料时保留旧编辑流程', async () => {
        const { posts } = await open(1280, false);
        await page.getByText('编辑', { exact: true }).click();
        expect(await page.locator('#manage-registration, [data-manage-users], dialog summary').count()).toBe(0);
        await page.getByLabel('显示名').fill('新显示名');
        await page.getByText('保存', { exact: true }).click();
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        expect(posts[0].payload.edit).toEqual({ displayName: '新显示名', mail: 'member@example.org', school: '示例学校', studentId: '0002' });
    });
});
