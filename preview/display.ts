import type { ServerResponse } from 'node:http';
import { DisplayHub } from '../lib/display-sync';

export const displays = new DisplayHub();
export function watchDisplay(response: ServerResponse, topics: string[]) {
    const stream = displays.open(topics);
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
    response.once('close', () => stream.destroy());
    stream.pipe(response);
    return true;
}
