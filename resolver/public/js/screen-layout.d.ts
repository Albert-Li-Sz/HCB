export interface PaneReference { type: string; scale?: number; blank?: boolean }
export interface ScreenArrangement {
    name: string;
    positions: string[];
    sizes: { x: number; y: number; w: number; h: number; score: number; column: number; row: number }[];
    score: number;
    columns: string;
    rows: string;
}
export function paneCanvasSize(w: number, h: number, dpr: number, type: string, problems: number, scale?: number): { width: number; height: number };
export function screenLayout(width: number, height: number, panes: PaneReference[], prior?: string, lock?: boolean): ScreenArrangement;
