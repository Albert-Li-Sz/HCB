export interface LabArea {
    code: string;
    name: string;
    start: number;
    count: number;
    reserved: string[];
    disabled: string[];
}

export interface LabTeam {
    /** Assigned by the server on publication. Never accepted from a draft. */
    siteVersion?: number;
    id: string;
    uid: number;
    team: number;
    username: string;
    name: string;
    english: string;
    school: string;
    emblem?: string;
    members?: string[];
    coach?: string;
    area: string;
    seat: string;
    fixed: boolean;
}

export interface LabDraft {
    areas: LabArea[];
    teams: LabTeam[];
}
