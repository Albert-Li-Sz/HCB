import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { deviceTopic, DisplayHub, playbackTopic, screenTopics } from '../lib/display-sync';
import { CaptureHeartbeat } from '../lib/live/capture-heartbeat';

it('notifies only the selected contest, session or device and never sends the state', async () => {
    const forward = vi.fn(), hub = new DisplayHub(forward);
    const screen = hub.open(screenTopics('d/1', 's', 'left'));
    const other = hub.open(screenTopics('d/1', 'other', 'right'));
    for (const s of [screen, other]) expect(s.read().toString()).toBe('!');
    hub.publish(playbackTopic('d/2', 's'));
    hub.publish(playbackTopic('d/1', 's'));
    hub.deliver(deviceTopic('d/1', 'left'));
    expect(screen.read().toString()).toBe('!!');
    expect(other.read()).toBeNull();
    hub.publish('d/1');
    expect(other.read().toString()).toBe('!');
    expect(forward).toHaveBeenCalledTimes(3);
    const closed = once(screen, 'close');
    screen.destroy();
    await closed;
    for (let i = 0; i < 512; i++) hub.publish('d/1');
    expect(other.destroyed).toBe(true);
});

it('keeps the latest heartbeat, serializes writes, retries after an error and never suppresses a source change', async () => {
    const beat = new CaptureHeartbeat();
    const writes: string[] = [];
    const write = (value: string, at: number) => beat.report(value, at, async changed => { writes.push(value + changed); });
    await Promise.all([write('A', 1), write('B', 2), write('C', 3)]);
    await write('C', 3000);
    await write('C', 15000);
    await expect(beat.report('D', 15500, async () => { throw Error('DB'); })).rejects.toThrow('DB');
    await write('D', 15501);
    expect(writes).toEqual(['Atrue', 'Ctrue', 'Cfalse', 'Dtrue']);
    await Promise.all([beat.report('E', 16000, async () => { throw Error('DB'); }), write('D', 16500)]);
    expect(writes).toEqual(['Atrue', 'Ctrue', 'Cfalse', 'Dtrue', 'Dtrue']);
});
