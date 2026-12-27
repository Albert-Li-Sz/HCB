export interface LabArea {
    code: string;
    name: string;
    start: number;
    count: number;
    reserved: string[];
    disabled: string[];
}

export interface LabTeam {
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
