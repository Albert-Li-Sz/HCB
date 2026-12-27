export interface CoverageTeam {
    uid: number;
    siteId: string;
    siteName: string;
    sectionName: string;
    seat: string;
    name: string;
    required: ('screen' | 'webcam' | 'rear')[];
    missing: ('screen' | 'webcam' | 'rear')[];
    connected: boolean;
}
export interface Coverage {
    online: number;
    total: number;
    teams: CoverageTeam[];
    missing: CoverageTeam[];
}
export function streamStatus(team?: CoverageTeam): string;
export function teamLocation(team: CoverageTeam): string;
export function coverageSummary(coverage: Coverage): string;
export function coverageChanges(previous?: Coverage, current?: Coverage): { text: string; warn: boolean };
