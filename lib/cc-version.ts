import { createPublicKey, verify } from 'node:crypto';
import type { Channel } from './cc-contest-version-types';

export type { Channel } from './cc-contest-version-types';

// CC verifies the very same signed bytes again. Never send an unsigned version
// number as an alternative to the official channel.
const key = createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'),
        Buffer.from('hHLB7NDoh1rJMboXEuer7/k3FZGqqOnENFtxwWEN4HE=', 'base64')]),
    type: 'spki', format: 'der',
});
const prefix = Buffer.from('nsh-updater-manifest\0');
const root = 'https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/.github/cc-updates/';
export type Report = { manifest: string; signature: string; checkedAt: number };
export class CCVerificationError extends Error {}

export function verifyCCManifest(channel: Channel, manifest: Buffer, signature: string, checkedAt: number): Report {
    if (manifest.length > 1 << 20 || typeof signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signature)
        || Buffer.from(signature, 'base64').toString('base64') !== signature
        || !verify(null, Buffer.concat([prefix, manifest]), key, Buffer.from(signature, 'base64'))) throw new CCVerificationError('CC 签名无效');
    const doc = JSON.parse(manifest.toString());
    if (doc?.id !== 'org.hcb.contest-center' || typeof doc.version !== 'string'
        || !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-rc\.[1-9]\d*)?$/.test(doc.version)
        || !doc.version.split(/\.|-rc\./).every((v: string) => Number.isSafeInteger(+v))
        || doc.version.includes('-') !== (channel === 'preview')
        || !doc.platforms || !Object.keys(doc.platforms).length) throw new CCVerificationError('CC 清单无效');
    return { manifest: manifest.toString('base64'), signature, checkedAt };
}

export function verifyCCReport(channel: Channel, report: Report) {
    if (!Number.isSafeInteger(report?.checkedAt) || report.checkedAt < 0 || typeof report.manifest !== 'string'
        || report.manifest.length > 2 << 20) throw new CCVerificationError('CC 核验记录无效');
    const signed = verifyCCManifest(channel, Buffer.from(report.manifest, 'base64'), report.signature, report.checkedAt);
    if (signed.manifest !== report.manifest) throw new CCVerificationError('CC 清单编码无效');
    return signed;
}

// Only use the version contained in previously verified publisher bytes.
export function ccRelease(report: Report): string {
    return JSON.parse(Buffer.from(report.manifest, 'base64').toString()).version;
}

export function checkCCReleaseOrder(previous: Report, current: Report) {
    if (previous.signature === current.signature) return;
    const numbers = (report: Report) => ccRelease(report).split(/\.|-rc\./).map(Number);
    const before = numbers(previous), after = numbers(current);
    const changed = after.findIndex((v, i) => v !== before[i]);
    if (changed < 0 || after[changed] < before[changed])
        throw new CCVerificationError('官方清单版本回退或同版签名变化，请核对更新源');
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
export function makeCCVersionSource(read = official, now = Date.now,
    remember?: (channel: Channel, report: Report) => Promise<void>) {
    const entries = new Map<Channel, { until: number; pending: Promise<Report> }>();
    const successes = new Map<Channel, Report[]>();
    const latest = (channel: string, refresh = false) => {
        if (channel !== 'stable' && channel !== 'preview') throw Error('未知的 CC 通道');
        const current = entries.get(channel);
        if (!refresh && current && now() < current.until) return current.pending;
        const started = now();
        const pending = read(channel).then(async value => {
            const report = verifyCCReport(channel, value);
            if (report.checkedAt < started || report.checkedAt > now())
                throw new CCVerificationError('CC 核验时间异常，请检查服务器时钟');
            const seen = successes.get(channel)?.[0];
            if (seen) checkCCReleaseOrder(seen, report);
            await remember?.(channel, report);
            return report;
        });
        const entry = { until: started + 60_000, pending };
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
