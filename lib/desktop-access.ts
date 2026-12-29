import { createHash, randomBytes, randomInt } from 'node:crypto';

export const desktopId = (s: string) => createHash('sha256').update(s).digest('hex');
export const desktopSecret = () => randomBytes(32).toString('hex');
export const desktopCode = () => randomInt(10000000, 100000000).toString();
export const isSecret = (s: unknown): s is string => typeof s === 'string' && /^[\da-f]{64}$/.test(s);
export const requestTime = 3 * 60_000;
export const shiftTime = 8 * 3600_000;

// A workstation is never a general Hydro login. No wildcard access to /manage,
// user credentials, print-worker pairing, arbitrary contests or the public API.
const reads =
    /^(?:qualification|workstations\/(?:seats|map|staff|lab)|station|control\/(?:data|checks|history|divisions|copy|audit|center)|overview\/data|desktop-board|results(?:\/reconcile|\/bundle|\/export\/(?:standings|awards|cdp|code|bundle|reconcile))?|resolver(?:\/sessions(?:\/[\w-]+(?:\/(?:playback|script))?)?)?|screens(?:\/devices)?|balloons\/data|presence\/data|monitor\/data|jury\/data|clarification-desk\/data|live(?:\/overlays|\/api\/admin\/(?:capture|workstation|scoreboard|queue|statistics|fullScreenClock|ticker|teamView|firstSolve)|\/capture\/(?:data|tests|recordings\/data))?|reactions\/manage\/data)$/;
const writes =
    /^(?:qualification|presence\/data|workstations\/(?:seats|map|staff|lab)|station|control|control\/(?:copy|checks|center)|results\/(?:bundle|reconcile)|screens|reactions\/manage|resolver\/(?:preview|sessions(?:\/[\w-]+\/(?:playback|delete|rename))?)|screens\/devices|balloons|clarification-desk\/data|jury|live\/(?:overlays|capture(?:\/(?:tests|recordings))?|api\/admin\/(?:(?:queue|statistics|fullScreenClock|ticker|firstSolve|scoreboard)\/(?:hide|show)|teamView\/(?:hide|SINGLE\/show_with_settings))))$/;
export function desktopRoute(path: string, method: string, lens: boolean) {
    if (!lens && path === '/hcb-desktop/contests' && method === 'GET') return true;
    const match = /^\/contest\/([\da-f]{24})\/(.+)$/.exec(path);
    if (!match) return false;
    if (!lens && ((method === 'GET' && match[2] === 'sites/data') || (method === 'POST' && match[2] === 'sites'))) return true;
    if (lens)
        return (
            method === 'GET' &&
            /^(?:live\/ws\/capture|live\/capture\/recordings\/media\/[\w-]+|reactions\/manage\/video\/[\w.~\-]+)$/.test(match[2])
        );
    if (!lens && method === 'GET' && match[2] === 'live/api/admin/workstation/catalog') return true;
    if (!lens && method === 'POST' && match[2].startsWith('live/api/admin/')) {
        const op = match[2].slice('live/api/admin/'.length);
        return (
            /^(?:queue|statistics|overview|medalCutoff|teamLocator|problemFocus|fullScreenClock|ticker|firstSolve|scoreboard)\/(?:hide|show|show_with_settings)$/.test(
                op,
            ) ||
            /^workstation\/(?:layout|widget|highlight)$/.test(op) ||
            /^(?:teamView|teamPVP|splitScreen)\/hide$/.test(op) ||
            /^(?:teamView\/SINGLE|teamPVP\/PVP_(?:TOP|BOTTOM)|splitScreen\/(?:TOP|BOTTOM)_(?:LEFT|RIGHT))\/(?:hide|show_with_settings)$/.test(
                op,
            ) ||
            /^(?:tickerMessage|advertisement|picture|title)(?:\/(?:create_and_show_with_ttl|[\w-]+\/(?:show|hide|edit|delete)))?$/.test(op)
        );
    }
    if (match[2] === 'balloons/dispatch') return method === 'GET' || method === 'POST';
    if (match[2].startsWith('reactions/desktop/')) {
        const action = match[2].slice('reactions/desktop/'.length);
        if (method === 'GET')
            return /^(?:reactions\/(?:layouts\.json|fullRuns\/[a-f\d]{24})|files\/(?:segments|assets)\/[\w-]+|clips\/[a-f\d]{24}\/(?:screen|webcam))$/.test(
                action,
            );
        if (method === 'PUT') return /^reactions\/results\/[a-f\d]{24}\/[\w-]+$/.test(action);
        return method === 'POST' && /^(?:reactions\/worker|reactions\/results\/[a-f\d]{24}\/[\w-]+\/error)$/.test(action);
    }
    return (method === 'GET' && reads.test(match[2])) || (method === 'POST' && writes.test(match[2]));
}

const controlSettings = ['schedule', 'divisions', 'features', 'enable_feature', 'feature_preset', 'preset', 'board', 'balloons', 'print', 'participation', 'emergency', 'contest_scenario'];

// A settings request is authorized independently of operational jobs. A contest
// owner can configure recording without gaining access to a camera or replay.
export function desktopConfiguration(resource: string, method: string, body: Record<string, unknown>, view?: unknown) {
    if (resource === 'control/center' || resource === 'sites/data' || resource === 'sites' || (resource === 'control/checks' && method === 'POST')) return true;
    if (resource === 'qualification' || resource === 'control/audit' || resource === 'control/copy' || resource === 'control/divisions' || resource === 'workstations/staff' || resource === 'workstations/seats' || (resource === 'workstations/map' && method === 'POST')) return true;
    if (method === 'GET') return resource === 'live/capture/tests' || (view === 'settings' &&
        ['control/data', 'live/capture/data', 'reactions/manage/data'].includes(resource));
    if (method !== 'POST') return false;
    return (resource === 'control' && controlSettings.includes(body.operation as string))
        || resource === 'live/capture'
        || (resource === 'live/capture/tests' && body.operation === 'start')
        || (resource === 'live/capture/recordings' && body.operation === 'estimate')
        || (resource === 'reactions/manage' && body.action === 'public');
}

// Both the browser form and the Desktop bridge must target the snapshot
// displayed by the operator. A stale release cannot remove a newer freeze.
export function validVersionChange(body: unknown): body is import('./cc-contest-version-types').CCVersionChange {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
    const input = body as Record<string, unknown>;
    if (!Number.isSafeInteger(input.beginAt) || Number(input.beginAt) <= 0 || Number(input.beginAt) > 8_640_000_000_000_000
        || (input.channel !== 'stable' && input.channel !== 'preview')) return false;
    const release = input.action === 'release';
    if (release ? !Number.isSafeInteger(input.frozenAt) : input.action !== 'freeze') return false;
    return Object.keys(input).every(key => ['action', 'channel', 'beginAt'].includes(key) || release && key === 'frozenAt');
}

// The Hydro dispatcher invokes post<Operation> in addition to post().
// Bind the body to the endpoint as well, including commands nested in payload.
export function desktopMutation(path: string, body: Record<string, unknown>) {
    if (!desktopRoute(path, 'POST', false)) return false;
    const resource = path.split('/').slice(3).join('/');
    const op = body.operation;
    if (resource === 'sites') {
        if (op !== undefined || !Number.isSafeInteger(body.revision) || Number(body.revision) < 0) return false;
        switch (body.action) {
            case 'enableTeam': return true;
            case 'save': return Array.isArray(body.sites);
            case 'assign': return Array.isArray(body.uids) && typeof body.siteId === 'string' && typeof body.section === 'string';
            case 'preview-admission': return Number.isSafeInteger(body.uid) && Number(body.uid) < 0;
            case 'cancel-reservation': return typeof body.id === 'string' && !!body.id && body.confirm === true;
            case 'reserve-team':
            case 'admit-team':
                return Number.isSafeInteger(body.uid) && Number(body.uid) < 0 && typeof body.siteId === 'string' && !!body.siteId
                    && isSecret(body.version) && typeof body.reason === 'string' && body.confirm === true
                    && (body.action === 'admit-team' || Number.isSafeInteger(body.expires));
            case 'preview-transfer':
            case 'transfer':
                return Number.isSafeInteger(body.uid) && !!body.uid && typeof body.siteId === 'string' && typeof body.section === 'string'
                    && (body.action === 'preview-transfer' || (typeof body.version === 'string' && Number.isSafeInteger(body.expires)
                        && typeof body.reason === 'string' && body.confirm === true));
            case 'auto': return body.siteId === undefined || typeof body.siteId === 'string';
            case 'save-template': return typeof body.name === 'string';
            case 'remove-template': return typeof body.id === 'string';
            default: return false;
        }
    }
    switch (resource) {
        case 'workstations/lab':
            if (!Number.isSafeInteger(body.revision) || Number(body.revision) < 0 || typeof body.action !== 'string') return false;
            if (body.action === 'devices') return op === undefined && typeof body.deviceAction === 'string'
                && ['approve', 'revoke', 'unbind', 'release', 'hold', 'follow', 'manual'].includes(body.deviceAction) && Array.isArray(body.ids);
            return op === undefined && ['areas', 'team', 'remove-team', 'sync', 'roster-preview', 'roster-apply', 'manual', 'join',
                'random-area', 'random-all', 'fixed', 'undo', 'publish', 'unpublish', 'settings', 'pairing', 'replace', 'repair',
                'logo', 'logo-search', 'logo-set', 'assets', 'deploy-issue', 'deploy-revoke'].includes(body.action);
        case 'presence/data':
            return op === undefined && body.action === 'review' && typeof body.ref === 'string' && /^[a-f0-9]{24}$/.test(body.ref);
        case 'control':
            return op === 'unlock' || controlSettings.includes(op as string);
        case 'live/capture':
            return (op === 'settings' || op === 'relay' || op === 'capacity') && typeof body.payload === 'string';
        case 'jury':
            return op === 'hold' || op === 'release' || op === 'review' || op === 'correction';
        case 'balloons/dispatch':
            return op === undefined && !!body.versions && !!body.tickets;
        case 'balloons': {
            if (op !== 'deliver' && op !== 'reprint') return false;
            try {
                const selected = JSON.parse(String(body.payload));
                return !selected.all && Array.isArray(selected.ids) && selected.ids.length === 1;
            } catch {
                return false;
            }
        }
        case 'screens':
            return op === 'bind_resolver';
        case 'live/capture/tests':
            return op === 'storage' || (op === 'start' && typeof body.payload === 'string');
        case 'live/capture/recordings': {
            if (op === 'estimate') return typeof body.payload === 'string';
            if (op !== 'preview_delete' && op !== 'delete') return false;
            try {
                const selected = JSON.parse(String(body.payload));
                return (
                    !selected.all && Number.isSafeInteger(selected.teamUid) && ['archive', 'reaction', 'clip'].includes(selected.kind)
                );
            } catch {
                return false;
            }
        }
    }
    if (op !== undefined) return false;
    if (/^resolver\/sessions\/[\w-]+\/(?:delete|rename)$/.test(resource))
        return Number.isSafeInteger(body.revision) && Number(body.revision) >= 0;
    if (resource === 'qualification') return ['disqualify', 'restore'].includes(body.action as string)
        && Number.isSafeInteger(body.revision) && Number.isSafeInteger(body.uid);
    if (resource === 'results/reconcile') return body.action === 'report' && op === undefined;
    if (resource === 'results/bundle') return body.action === 'preview' && typeof body.source === 'string';
    if (resource === 'control/center') return validVersionChange(body);
    if (resource === 'control/checks') return Number.isSafeInteger(body.pid) && Number(body.pid) > 0 && Number(body.pid) <= 2147483647;
    if (resource === 'control/copy') return ['preview', 'apply'].includes(body.action as string);
    if (resource === 'workstations/staff') return Number.isSafeInteger(body.revision) && body.action === 'grant' && Number.isSafeInteger(body.uid) && Array.isArray(body.jobs);
    if (resource === 'workstations/map') return Number.isSafeInteger(body.revision) && body.action === 'layout';
    if (resource === 'workstations/seats') return Number.isSafeInteger(body.revision)
        && (['assign','unassign','policy','code'].includes(String(body.action)) || (['venue','preview_seats'].includes(String(body.action))
            && typeof body.seats === 'string' && ['ip','manual','mixed'].includes(body.policy as string)));
    if (resource === 'station') return ['connect', 'printer', 'area', 'take', 'resolve', 'release', 'configure', 'printEnabled', 'remove', 'test', 'cancelTest', 'settleTest', 'forget'].includes(String(body.action));
    if (resource === 'live/overlays') return body.action === 'identify' || body.action === 'reload';
    if (resource === 'reactions/manage')
        return body.payload === undefined && ['hide', 'restore', 'retry', 'public'].includes(body.action as string);
    if (resource === 'screens/devices' || resource === 'clarification-desk/data') {
        if (typeof body.payload !== 'string') return false;
        try {
            const { action, id } = JSON.parse(body.payload);
            if (resource === 'screens/devices' && action === 'delete') return typeof id === 'string' && /^[a-f0-9]{24}$/.test(id);
            return (
                resource === 'screens/devices'
                    ? ['identify', 'reload', 'key', 'edit', 'claim', 'layout', 'project', 'preview']
                    : ['announce', 'reply', 'claim', 'release', 'announcement-edit', 'announcement-remove', 'announcement-remind']
            ).includes(action);
        } catch {
            return false;
        }
    }
    return true;
}

export interface DeskGrant {
    _id: string;
    domain: string;
    code?: string;
    uid?: number;
    scope?: string;
    expires: Date;
    created: Date;
    active?: boolean;
    ip: string;
    ticket?: string;
    ticketUntil?: Date;
}

export function allowedGrant(grant: DeskGrant | null, domain: string, now: number) {
    return !!(grant?.active && grant.uid && grant.domain === domain && grant.expires.getTime() > now);
}

/** Only endpoints which re-check the site and filter their response can be used
 * by a site administrator. The same allow-list is applied when a lens renews. */
export function siteResource(path: string, method: string, view: unknown) {
    if (path === 'sites/data' || path === 'sites' || path === 'control/data' && view === 'profile') return true;
    if (/^workstations\/(lab|seats|map)$/.test(path) || path === 'station' || path === 'presence/data'
        || ['balloons', 'balloons/dispatch', 'balloons/data'].includes(path)) return true;
    if (method !== 'GET') return false;
    if (path === 'live/capture/data') return !view || view === 'watch';
    if (path === 'live/capture/recordings/data') return view === 'replay' || view === 'integrity';
    return path === 'live/ws/capture' || /^live\/capture\/recordings\/media\/[\w-]+$/.test(path);
}
