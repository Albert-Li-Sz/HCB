import { it, expect } from 'vitest';
import { ContestLinks } from '../lib/links';
import { demoData } from './fixture';
import { applyJury } from '../lib/jury';
import { defaultSettings } from '../lib/settings';
import { defaultResolverConfig, prepareResolver, resolverBoards } from '../lib/resolver-data';

it.each([[14_399_000, 0], [14_400_000, 0], [14_401_000, 1], [14_460_000, 1]])(
    'uses the actual time %i for both scoring and the freeze', (timestamp, pending) => {
        const raw = demoData();
        raw.contest.frozen_time = 3600;
        raw.submissions = [{ ...raw.submissions[0], timestamp }];
        const legacy = { holds: [], credits: [{ teamId: '1', from: 13_200, minutes: 5 }] };
        const data = applyJury(raw, legacy, [100, 101, 102], false);
        const result = prepareResolver(
            data,
            resolverBoards(data, defaultSettings, true),
            defaultResolverConfig(defaultSettings, true),
            {
                contestId: 'test',
                ended: true,
                capturedAt: new Date(),
                logoNames: {},
            },
        );
        expect(result.snapshot.submissions[0]).toMatchObject({ contestTime: timestamp });
        expect(result.overview.pendingCount).toBe(pending);
    },
);
it('R15 distinguishes a failed link inventory from a confirmed zero', async () => {
    const links = new ContestLinks();
    let offline = true;
    links.add({
        id: 'a',
        label: 'Screen',
        status: async () => {
            if (offline) throw Error('database unavailable');
            return { count: 0, issuedAt: null };
        },
        revoke: async () => 0,
    });
    const rows = await links.status({ domainId: 'demo', docId: 'x' });
    expect(rows).toEqual([{ id: 'a', label: 'Screen', count: null, issuedAt: null, unavailable: true }]);
    offline = false;
    expect(await links.status({ domainId: 'demo', docId: 'x' })).toEqual([{ id: 'a', label: 'Screen', count: 0, issuedAt: null }]);
});
