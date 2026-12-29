export type SitePolicy = 'web' | 'agent' | 'cc';
export type SiteKind = 'onsite' | 'online';
export interface SiteSection {
    code: string;
    name: string;
    kind: SiteKind;
    policy: SitePolicy;
    capacity: number;
    /** Server-owned manual quota while the physical layout masks it. */
    capacityLimit?: number;
    rear?: boolean;
    /** Physical sequence numbers only. A copied section can use a different code. */
    desks?: { start: number; count: number; reserved: number[]; disabled: number[] };
}
export interface SiteCCOptions {
    warmup?: number;
    retention?: string;
}
export type SiteRecording = 'inherit' | 'off' | 'accepted' | 'archive' | 'both';
export interface ContestSite {
    recording?: SiteRecording;
    cc?: SiteCCOptions;
    printEnabled?: boolean;
    id: string;
    name: string;
    admins: number[];
    groups: string[];
    sections: SiteSection[];
}
export interface SiteAssignment {
    uid: number;
    members?: number[];
    siteId: string;
    section: string;
    kind: SiteKind;
    version: number;
    entered?: boolean;
    lease?: string;
    expires?: number;
}
export interface RegistrationWindow {
    registrationDeadline?: number;
    invitedTeams?: number[];
}
/** A team invitation only holds a site quota. A native signup still needs a lease. */
export interface SiteReservation {
    id: string;
    uid: number;
    name: string;
    members: number[];
    siteId: string;
    kind: SiteKind;
    expires: number;
}
export interface SiteAdmissionPreview {
    uid: number;
    name: string;
    memberCount: number;
    version: string;
    sites: { id: string; name: string; remaining: number; section: string }[];
}
export type SiteAdmissionAction =
    | { action: 'preview-admission'; uid: number }
    | { action: 'cancel-reservation'; id: string; confirm: true }
    | ({ uid: number; siteId: string; reason: string; version: string; confirm: true } & (
        | { action: 'reserve-team'; expires: number }
        | { action: 'admit-team' }
    ));
export interface SitePlan extends RegistrationWindow {
    _id: string;
    domain: string;
    tid: string;
    revision: number;
    admins: number[];
    ccDefaults?: SiteCCOptions;
    onlineGroups: string[];
    onlineUids?: number[];
    sites: ContestSite[];
    assignments: SiteAssignment[];
    reservations?: SiteReservation[];
}
export interface SiteScope {
    contest: boolean;
    siteIds: string[];
}
export interface SiteProfile {
    uid: number;
    uname: string;
    displayName: string | null;
    gender: number | null;
    school: string | null;
    major: string | null;
    enrollmentYear: string | null;
    studentId: string | null;
}
export interface SiteRosterRow {
    uid: number;
    name: string;
    siteId: string;
    section: string;
    kind?: SiteKind;
    entered?: boolean;
}
export interface SiteTemplate {
    id: string;
    name: string;
    canRemove?: boolean;
    sites: Pick<ContestSite, 'name' | 'sections'>[];
}
export interface SiteTransferPreview {
    uid: number;
    siteId: string;
    section: string;
    from: string;
    to: string;
    pending: number;
    machines: number;
    agents: number;
    cameras: number;
    backlog: number;
    expires: number;
    version: string;
}
/** GET sites/data and the response to every successful POST sites. */
export interface SiteData extends RegistrationWindow {
    /** Stable across registrations and entries. Only allows merging label changes. */
    settingsKey?: string;
    admission?: SiteAdmissionPreview;
    admissionUntil?: number;
    reservations?: Omit<SiteReservation, 'members'>[];
    reserved?: { siteId: string; kind: SiteKind; count: number }[];
    canViewProfiles?: boolean;
    transfer?: SiteTransferPreview;
    warning?: string;
    enabled: boolean;
    allowTeam?: boolean;
    services?: { presence: boolean; submit: boolean; capture: boolean; print: boolean; balloons?: boolean };
    revision: number;
    scope: SiteScope;
    sites: ContestSite[];
    admins: number[];
    groups: string[];
    ccDefaults?: SiteCCOptions;
    onlineGroups: string[];
    onlineUids?: number[];
    roster: SiteRosterRow[];
    templates: SiteTemplate[];
    rule: string;
    title: string;
    locked: boolean;
}
export type SiteAction = {
    revision: number;
} & (
    | SiteAdmissionAction
    | (RegistrationWindow & { action: 'save'; settingsKey?: string; sites: ContestSite[]; ccDefaults?: SiteCCOptions; admins?: number[]; onlineGroups?: string[]; onlineUids?: number[] })
    | { action: 'assign'; uids: number[]; siteId: string; section: string }
    | { action: 'preview-transfer'; uid: number; siteId: string; section: string }
    | { action: 'transfer'; uid: number; siteId: string; section: string; reason: string; expires: number; version: string; confirm: true }
    | { action: 'auto'; siteId?: string }
    | { action: 'enableTeam' }
    | { action: 'save-template'; name: string }
    | { action: 'remove-template'; id: string }
);
