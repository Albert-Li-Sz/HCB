import assert from 'node:assert/strict';

// The standalone preview has no Hydro domain / NSH process. Adapt the ticket bridge
// there only, and exercise the shipped isolated picture template and WebRTC viewer.
export async function surface(page, base) {
    const url = new URL('/hcb-desktop/picture', base).href;
    await page.addInitScript(() => {
        window.nsh = { postMessage: (message) => Object.assign(window, JSON.parse(message)) };
    });
    await page.goto(url);
    await page.waitForFunction(() => window.loaded === true);
    await command(page, { ticket: 'test-only' });
    await page.waitForFunction(() => window.ready === true);
}
export const command = (page, message) => page.evaluate((m) => window.postMessage(JSON.stringify(m), location.origin), message);
export async function streamFixture(page, base, stream = 'screen', count = 1) {
    const { devices } = await (await page.request.get(base + '/live/capture/data')).json();
    const feeds = devices
        .filter((x) => x.online && x.streams.includes(stream))
        .slice(0, count)
        .map((x) => ({ id: x.id, name: x.name, stream }));
    assert.equal(feeds.length, count);
    await surface(page, base);
    await command(page, { feeds });
    await page.waitForFunction(
        (n) => [...document.querySelectorAll('figure video')].filter((v) => v.videoWidth && v.currentTime > 0).length === n,
        count,
        { timeout: 45000 },
    );
    return feeds;
}
