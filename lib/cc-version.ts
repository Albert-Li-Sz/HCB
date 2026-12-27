import { createPublicKey, verify } from 'node:crypto';

// CC verifies the very same signed bytes again. Never send an unsigned version
// number as an alternative to the official channel.
const key = createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'),
        Buffer.from('hHLB7NDoh1rJMboXEuer7/k3FZGqqOnENFtxwWEN4HE=', 'base64')]),
    type: 'spki', format: 'der',
});
const prefix = Buffer.from('nsh-updater-manifest\0');
const root = 'https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/.github/cc-updates/';
export type Channel = 'preview' | 'stable';
export type Report = { manifest: string; signature: string; checkedAt: number };

export function verifyCCManifest(channel: Channel, manifest: Buffer, signature: string, checkedAt: number): Report {
    if (manifest.length > 1 << 20 || !/^[A-Za-z0-9+/]{86}==$/.test(signature)
        || !verify(null, Buffer.concat([prefix, manifest]), key, Buffer.from(signature, 'base64'))) throw Error('CC 签名无效');
    const doc = JSON.parse(manifest.toString());
    if (doc?.id !== 'org.hcb.contest-center' || typeof doc.version !== 'string'
        || !/^\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?$/.test(doc.version)
        || doc.version.includes('-') !== (channel === 'preview')
        || !doc.platforms || !Object.keys(doc.platforms).length) throw Error('CC 清单无效');
    return { manifest: manifest.toString('base64'), signature, checkedAt };
}

class TemporaryFailure extends Error {}

async function downloadOnce(url: string, limit: number, signal: AbortSignal) {
    const response = await fetch(url, { signal, redirect: 'error', headers: { 'Cache-Control': 'no-cache' } });
    if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > limit) {
        await response.body?.cancel();
        if ([408, 500, 502, 503, 504].includes(response.status) && !response.headers.has('retry-after')) {
            throw new TemporaryFailure('CC 清单暂时不可用');
        }
        throw Error('CC 清单不可用');
    }
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return Buffer.concat(parts, total);
        total += value.length;
        if (total > limit) {
            await reader.cancel();
            throw Error('CC 清单过大');
        }
        parts.push(value);
    }
}

// A lab shares one check. Retry a broken transfer only once, within the same
// five-second deadline, without fetching the other file a second time.
async function download(url: string, limit: number, signal: AbortSignal) {
    try {
        return await downloadOnce(url, limit, signal);
    } catch (error) {
        // Fetch and interrupted response streams report transport errors as TypeError.
        if (signal.aborted || !(error instanceof TypeError || error instanceof TemporaryFailure)) throw error;
        return downloadOnce(url, limit, signal);
    }
}

async function official(channel: Channel) {
    const url = root + channel + '/latest.json';
    const signal = AbortSignal.timeout(5000);
    const [data, sig] = await Promise.all([download(url, 1 << 20, signal), download(url + '.sig', 512, signal)]);
    return verifyCCManifest(channel, data, sig.toString('utf8').trim(), Date.now());
}

// Share a single origin request across simultaneous lab logins. Failed lookups
// are briefly throttled, never replaced with an expired success.
export function makeCCVersionSource(read = official, now = Date.now) {
    const entries = new Map<Channel, { until: number; pending: Promise<Report> }>();
    const successes = new Map<Channel, Report[]>();
    const latest = (channel: string) => {
        if (channel !== 'stable' && channel !== 'preview') throw Error('未知的 CC 通道');
        const current = entries.get(channel);
        if (current && now() < current.until) return current.pending;
        const entry = { until: now() + 60_000, pending: read(channel) };
        entries.set(channel, entry);
        entry.pending.then(report => {
            // Keep the previous success only for contests starting while we refresh.
            successes.set(channel, [report, ...(successes.get(channel) ?? [])].slice(0, 2));
        }, () => { entry.until = now() + 5000; });
        return entry.pending;
    };
    latest.atStart = (channel: Channel, beginAt: number) => (successes.get(channel) ?? []).find(report =>
        report.checkedAt <= beginAt && report.checkedAt >= beginAt - 90_000 && now() - report.checkedAt <= 90_000);
    return latest;
}
