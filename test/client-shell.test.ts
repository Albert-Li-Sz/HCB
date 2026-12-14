import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { adminRuntime, liveUrls, previewRuntime, shell } from '../lib/live/api';

describe('ICPC Live standalone documents', () => {
    const urls = { ...liveUrls('/d/school/contest/demo', 'demo-obs', 'demo-media'), version: 'test' };
    const cases = [
        ['director', 'admin', adminRuntime(urls)],
        ['preview', 'overlay', previewRuntime(urls)],
        ['OBS', 'overlay', urls],
    ] as const;

    it.each(cases)('keeps the original %s body and assets when injecting contest routes', (name, app, runtime) => {
        const upstream = readFileSync(new URL('../live/dist/' + app + '/index.html', import.meta.url), 'utf8');
        const html = shell(app, runtime, '测试赛', 1234);
        const body = (text: string) => text.slice(text.indexOf('<body'));
        const links = (text: string) => text.match(/<link\b[^>]*rel="stylesheet"[^>]*>/g);
        const scripts = (text: string) => Array.from(text.matchAll(/<script\b[^>]*src="([^"]+)"/g), match => match[1]);
        const assets = scripts(upstream);
        if (name === 'OBS') assets.unshift('/hydro-resolver/test/js/hydro-live-overlay.js');

        expect(body(html)).toBe(body(upstream));
        expect(links(html)).toEqual(links(upstream));
        expect(scripts(html)).toEqual(assets);
        expect(html).not.toMatch(/<style\b|MutationObserver|\.classList\b/);
        const injected = html.match(/window\.__HYDRO_LIVE__=(.*?);\(function/);
        expect(JSON.parse(injected![1])).toEqual(runtime);
        if (name === 'director') expect(runtime.overlay).toBe('/d/school/contest/demo/live/preview');
        if (name === 'preview') expect(runtime.controlWs).toBe('');
    });
});
