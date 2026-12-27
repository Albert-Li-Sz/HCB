import type { Context, Handler } from 'hydrooj';

export interface Profile {
    uid: number;
    uname: string;
    displayName: string | null;
    gender: number | null;
    school: string | null;
    major: string | null;
    enrollmentYear: string | null;
    studentId: string | null;
    locked: boolean;
    missing: string[];
    percent: number;
}

export interface ProfileChange {
    field: string;
    before: string | number | null;
    after: string | number | null;
}

interface ProfileAudit {
    uid: number;
    domainId: string;
    actor: number;
    action: string;
    diff: ProfileChange[];
    at: Date;
}

declare module 'hydrooj' {
    interface Collections { 'registration.profile.audit': ProfileAudit }
}

declare const db: Context['db'];
type Student = Pick<Profile, 'uid' | 'school' | 'studentId'>;
export interface RegistrationService {
    mode: 'off' | 'school' | 'global';
    audit: ReturnType<typeof db.collection<'registration.profile.audit'>>;
    load(domainId: string, uids: number[], docs?: unknown[]): Promise<Map<number, Profile>>;
    exclusive<T>(keys: (string | number)[], run: () => Promise<T>): Promise<T>;
    conflicts<T extends Student>(records: T[]): Promise<T[]>;
    withNumbers<T, R extends Student>(records: R[], run: () => Promise<T>, reject?: (conflicts: R[]) => T): Promise<T>;
    writeChanges(handler: Handler, uid: number, diff: ProfileChange[], action: string): Promise<void>;
    setLock(handler: Handler, uid: number, locked: boolean, before?: Profile): Promise<void>;
}

// The service belongs to this addon instance, including after a configuration reload.
// Consumers can import this file without loading Hydro or registering any hooks.
const services = new WeakMap<Context, { profiles: RegistrationService; enabled: boolean }>();
export function bindRegistration(ctx: Context, profiles: RegistrationService, enabled = true) {
    if (!services.has(ctx)) ctx.effect(() => () => { services.delete(ctx); });
    services.set(ctx, { profiles, enabled });
}

export function registrationFor(ctx: Context) {
    const service = services.get(ctx);
    return service?.enabled ? service.profiles : undefined;
}

// An installed standalone module still owns locks and duplicate checks even
// when HCB's additional contest registration requirements are disabled.
export function managedProfiles(ctx: Context) {
    return services.get(ctx)?.profiles;
}
