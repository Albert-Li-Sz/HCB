import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { screenTypes, type ScreenType } from './screens-data';

export const newScreenLinkKey = () => randomBytes(32).toString('hex');

const screenToken = (key: string, type: ScreenType) => createHmac('sha256', Buffer.from(key, 'hex')).update(type).digest('hex');

export const screenLink = (base: string, key: string, type: ScreenType) => `${base}/screen/${screenToken(key, type)}/${type}`;

export const screenLinks = (base: string, key: string) =>
    Object.fromEntries(screenTypes.map(type => [type, screenLink(base, key, type)]));

export function matchesScreenToken(key: string, type: ScreenType, given: string) {
    return /^[a-f0-9]{64}$/.test(given) && timingSafeEqual(Buffer.from(given), Buffer.from(screenToken(key, type)));
}
