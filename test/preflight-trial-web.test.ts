import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { describe, expect, it } from 'vitest';

const chrome = process.env.CHROME_PATH || [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', chromium.executablePath(),
].find(existsSync);

describe.skipIf(!chrome)('赛前试交 Web 交互', () => {
    it('仅主动检查时试交，常规读取和结果轮询不重复投递，无配置时可手填题号', async () => {
        const browser = await chromium.launch({ executablePath: chrome });
        try {
            const page = await browser.newPage();
            const posts: unknown[] = [];
            let warmup: number | undefined = 13;
            let done = false;
            const errors: string[] = [];
            page.on('pageerror', e => errors.push(e.message));
            page.setDefaultTimeout(10000);
            await page.route('**/*', route => {
                const req = route.request(), url = new URL(req.url());
                if (url.pathname.startsWith('/assets/')) return route.fulfill({ path: url.pathname.replace('/assets/', 'resolver/public/') });
                if (url.pathname === '/checks') {
                    if (req.method() === 'POST') {
                        posts.push(req.postDataJSON());
                        return route.fulfill({ json: { judgeTrial: { available: true, state: 'pending', text: '评测中' } } });
                    }
                    if (url.searchParams.get('view') === 'trial') done = true;
                    return route.fulfill({ json: {
                        checkedAt: Date.now(),
                        report: { items: [], counts: { blocked: 0, unknown: 0 } },
                        judgeTrial: { available: true, state: done ? 'passed' : 'idle', text: done ? '已验证输出' : '未试交', warmup },
                    } });
                }
                return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8">
                    <link rel="stylesheet" href="/assets/hydro-manage.css">
                    <script id="manage-runtime" type="application/json">{"dataUrl":"/data"}</script>
                    <body class="xcpcio-control"><script type="module">
                    import {checks} from '/assets/js/hydro-control-review.js';
                    document.body.append(checks({ contest: {phase:'before', rule:'ioi'}, board:{}, balloons:{}, links:{},
                        services:{current:{features:{}}} }, () => {}));
                    </script></body>` });
            });
            await page.goto('http://trial.test/');
            const submit = page.getByRole('button', { name: '自动试交' });
            const full = page.getByRole('button', { name: '一键检查' });
            await submit.waitFor();
            expect(posts).toEqual([]);
            await full.click();
            await page.getByText('评测中', { exact: true }).waitFor();
            expect(await submit.isDisabled()).toBe(true);
            await page.getByText('已验证输出', { exact: true }).waitFor();
            expect(posts).toEqual([{ pid: 13 }]);
            warmup = undefined;
            done = false;
            await page.setViewportSize({ width: 360, height: 740 });
            await page.reload();
            await submit.waitFor();
            await full.click();
            await submit.waitFor();
            expect(posts).toHaveLength(1);
            await page.getByLabel('试交题号').fill('17');
            await submit.click();
            await page.getByText('评测中', { exact: true }).waitFor();
            expect(posts).toEqual([{ pid: 13 }, { pid: 17 }]);
            expect(errors).toEqual([]);
        } finally {
            await browser.close();
        }
    }, 45000);
});
