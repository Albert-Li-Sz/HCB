// Shared by the screen chooser and the active editor, never injected into a display.
const paths = {
    scoreboard: 'M3 4h18v16H3zM3 9h18M3 14h18M9 9v11',
    leaders: 'M7 3h10v6a5 5 0 0 1-10 0zM7 5H3v2a5 5 0 0 0 5 5M17 5h4v2a5 5 0 0 1-5 5M12 14v6M8 21h8',
    tiles: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    'first-solves': 'M5 22V4c5-4 9 4 15 0v10c-6 4-10-4-15 0',
    queue: 'M2 5l2 2 4-4M11 5h10M2 12l2 2 4-4M11 12h10M3 19h3M11 19h10',
    clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2',
    countdown: 'M5 3h14M5 21h14M7 3v3q0 3 5 6 5 3 5 6v3M17 3v3q0 3-5 6-5 3-5 6v3M9 18h6',
    message: 'M5 3h14q2 0 2 2v10q0 2-2 2H9l-6 4V5q0-2 2-2zM7.5 8h9M7.5 12h6',
    resolver: 'M2 4h20v13H2zM12 17v4M8 21h8M10 7.5v6l5-3z',
    'problem-stats': 'M3 20h18M5 16v-6M12 16V3M19 16V7',
    'rank-trend': 'M2 18l7-7 4 4 8-9M15 6h6v6',
    outcomes: 'M10 3a9 9 0 1 0 11 11H10zM14 2v8h8a9 9 0 0 0-8-8z',
    groups: 'M3 10a9 9 0 0 1 16-3l2 3M21 5v5h-5M21 14a9 9 0 0 1-16 3l-2-3M3 19v-5h5',
    'logo-wall': 'M2 8l10-6 10 6zM6 11v6M12 11v6M18 11v6M3 21h18',
    'team-intro': 'M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M2 21v-2q0-5 7-5t7 5v2M17 4a4 4 0 0 1 0 7M18 15q4 1 4 6',
    reactions: 'M4 5h10q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2zM16 10l6-4v12l-6-4',
    floor: 'M2 6l7-3 6 3 7-3v15l-7 3-6-3-7 3zM9 3v15M15 6v15',
    balloons: 'M19 9c0 4-4 8-7 8S5 13 5 9a7 7 0 0 1 14 0zM9 8q0-2 2-2M12 17l-1 2h2l-1-2M12 19q2 2 0 3',
    announce: 'M3 9h6l11-5v16L9 15H3zM9 9v6M5 15l2 6h4l-2-6',
    judges: 'M3 4h18v6H3zM3 14h18v6H3zM6 7h2M6 17h2',
    poster: 'M3 3h18v18H3zM3 17l6-6 5 5 3-3 4 4M17 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
    clarifications: 'M19 19V4H3v15q0 2 2 2h15q2 0 2-2V9M7 8h8M7 12h8M7 16h5',
    'problem-list': 'M8 4H5v17h14V4h-3M8 2h8v5H8zM9 11h6M9 16h6',
    copy: 'M8 8h13v13H8zM4 16H3V3h13v1',
    preview: 'M2 12q10-16 20 0-10 16-20 0zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
    open: 'M11 5H4v15h15v-7M14 3h7v7M21 3l-10 10',
    device: 'M2 4h20v13H2zM12 17v4M8 21h8',
    connect: 'M12 5v14M5 12h14',
};

export function screenIcon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'screen-icon');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', paths[name] || paths.device);
    svg.append(path);
    return svg;
}
