import { describe, expect, it } from 'vitest';
import { allowedGrant, desktopCode, desktopConfiguration, desktopId, desktopMutation, desktopRoute, desktopSecret, isSecret } from '../lib/desktop-access';
import { routeAllowed, builtIn } from '../lib/contest-features';

const root = '/contest/' + '1'.repeat(24) + '/';
describe('desktop authorization boundary', () => {
    it('keeps the device secret, short code and per-domain shift separate', () => {
        const key = desktopSecret(),
            code = desktopCode();
        expect(isSecret(key)).toBe(true);
        expect(isSecret(code)).toBe(false);
        expect(isSecret('hcb-pair:' + key)).toBe(false);
        expect(desktopId(key)).not.toBe(key);
        expect(code).toMatch(/^\d{8}$/);
        const grant = {
            _id: desktopId(key),
            created: new Date(0),
            ip: '127.0.0.1',
            uid: 7,
            domain: 'training',
            active: true,
            expires: new Date(200),
        };
        expect(allowedGrant(grant, 'training', 199)).toBe(true);
        expect(allowedGrant(grant, 'training', 200)).toBe(false);
        expect(allowedGrant(grant, 'other', 1)).toBe(false);
        expect(allowedGrant({ ...grant, active: false }, 'training', 1)).toBe(false);
        expect(allowedGrant(null, 'training', 0)).toBe(false);
    });

    it('limits deletion to a single device or a versioned resolver session', () => {
        const remove = root + 'resolver/sessions/show-1/delete';
        expect(desktopRoute(remove, 'POST', false)).toBe(true);
        expect(desktopRoute(remove, 'POST', true)).toBe(false);
        expect(desktopMutation(remove, { revision: 0 })).toBe(true);
        for (const revision of [undefined, -1, 0.2, '1', null]) expect(desktopMutation(remove, { revision })).toBe(false);
        expect(desktopMutation(remove, { revision: 1, operation: 'delete' })).toBe(false);
        const screen = (id: unknown) => desktopMutation(root + 'screens/devices', { payload: JSON.stringify({ action: 'delete', id }) });
        expect(screen('a'.repeat(24))).toBe(true);
        for (const id of [undefined, 'all', { $ne: 1 }, ['a'.repeat(24)]]) expect(screen(id)).toBe(false);
    });

    it('the media surface only receives stream and playback paths', () => {
        for (const endpoint of ['live/ws/capture', 'reactions/manage/video/run~layout', 'live/capture/recordings/media/file-1']) {
            expect(desktopRoute(root + endpoint, 'GET', true)).toBe(true);
            expect(desktopRoute(root + endpoint, 'POST', true)).toBe(false);
            expect(desktopRoute(root + endpoint, 'GET', false)).toBe(false);
        }
        for (const endpoint of ['control/data', 'results/export/code', 'screens', 'live/api/admin/queue', 'jury/data']) {
            expect(desktopRoute(root + endpoint, 'GET', true)).toBe(false);
            expect(desktopRoute(root + endpoint, 'GET', false)).toBe(true);
        }
        for (const endpoint of [
            '/login',
            '/manage/users',
            '/hcb-desktop/device',
            root + 'screens/../settings',
            root + 'print',
            root + 'live/api/admin/credentials',
        ]) {
            expect(desktopRoute(endpoint, 'GET', false)).toBe(false);
        }
    });

    it('separates settings from media, rendering and storage jobs', () => {
        for (const path of ['live/capture/data', 'control/data', 'reactions/manage/data']) {
            expect(desktopConfiguration(path, 'GET', {}, 'settings')).toBe(true);
            expect(desktopConfiguration(path, 'GET', {})).toBe(false);
        }
        expect(desktopConfiguration('live/capture/recordings/data', 'GET', {}, 'settings')).toBe(false);
        for (const [path, operation] of [['live/capture', 'settings'], ['live/capture', 'relay'], ['live/capture/tests', 'start'],
            ['live/capture/recordings', 'estimate'], ['control', 'feature_preset'], ['control', 'board']]) {
            const body = { operation, payload: '{}' };
            expect(desktopRoute(root + path, 'POST', false)).toBe(true);
            expect(desktopMutation(root + path, body)).toBe(true);
            expect(desktopConfiguration(path, 'POST', body)).toBe(true);
        }
        expect(desktopConfiguration('live/capture/tests', 'POST', { operation: 'storage' })).toBe(false);
        expect(desktopMutation(root + 'live/capture', { operation: 'delete', payload: '{}' })).toBe(false);
        expect(desktopConfiguration('reactions/manage', 'POST', { action: 'public' })).toBe(true);
        expect(desktopConfiguration('reactions/manage', 'POST', { action: 'retry' })).toBe(false);
    });

    it('blocks other operations on a shared Hydro route', () => {
        expect(desktopMutation(root + 'jury', { operation: 'hold' })).toBe(true);
        expect(desktopMutation(root + 'jury', { operation: 'verdict' })).toBe(false);
        expect(desktopMutation(root + 'control', { operation: 'features' })).toBe(true);
        expect(desktopMutation(root + 'control', { operation: 'enable_feature' })).toBe(true);
        expect(desktopConfiguration('control', 'POST', { operation: 'enable_feature' })).toBe(true);
        expect(desktopMutation(root + 'control', { operation: 'capture' })).toBe(false);
        expect(desktopMutation(root + 'screens/devices', { payload: '{"action":"claim"}' })).toBe(true);
        expect(desktopMutation(root + 'screens/devices', { payload: '{"action":"reset"}' })).toBe(false);
        expect(desktopMutation(root + 'screens/devices', { payload: 'bad' })).toBe(false);
        expect(desktopMutation(root + 'screens/devices', { payload: '{"action":"edit"}', operation: 'reset_token' })).toBe(false);
        expect(desktopMutation(root + 'reactions/manage', { action: 'retry', payload: '{"action":"public"}' })).toBe(false);
        expect(desktopMutation(root + 'live/capture/recordings', { operation: 'delete', payload: '{"all":true}' })).toBe(false);
        expect(
            desktopMutation(root + 'live/capture/recordings', { operation: 'preview_delete', payload: '{"kind":"clip","teamUid":5}' }),
        ).toBe(true);
        expect(desktopMutation(root + 'balloons', { operation: 'reprint', payload: '{"all":true}' })).toBe(false);
        expect(desktopMutation(root + 'live/overlays', { action: 'reload' })).toBe(true);
        expect(desktopMutation(root + 'live/overlays', { action: 'start' })).toBe(false);
        expect(desktopMutation(root + 'live/api/admin/teamView/SINGLE/show_with_settings', {})).toBe(true);
        expect(desktopMutation(root + 'live/api/admin/teamView/anything', {})).toBe(false);
    });

    it('does not require the export module for a live board', () => {
        const profile = builtIn('training');
        profile.features.results = false;
        const doc = { xcpcioProfile: profile };
        expect(routeAllowed(doc, 'desktop-board')).toBe(true);
        expect(routeAllowed(doc, 'results')).toBe(false);
        profile.features.board = false;
        expect(routeAllowed(doc, 'desktop-board')).toBe(false);
    });
});
