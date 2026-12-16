// Only expose the contest body. Keep script execution, site navigation, and
// arbitrary theme URLs out of the client even for alternate Hydro layouts.
function attr(tag: string, name: string) {
    const fields = /\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
    for (const match of tag.matchAll(fields)) {
        if (match[1].toLowerCase() === name) return match[2] ?? match[3] ?? match[4] ?? '';
    }
    return '';
}

export function ccDocument(source: string, origin: string) {
    const cleaned = source.replace(/<!--[\s\S]*?-->|<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
    let theme = '', start = -1, end = cleaned.length;
    for (const token of cleaned.matchAll(/<(link|main|div|section|footer|article)\b[^>]*>/gi)) {
        const tag = token[0], name = token[1].toLowerCase();
        if (name === 'link' && start < 0) {
            const href = attr(tag, 'href');
            if (!href) continue;
            try {
                const url = new URL(href, origin);
                if (url.origin === origin && /^\/(?:[\w-]+\/){0,6}theme[-.][\w.-]+\.css$/i.test(url.pathname))
                    theme ||= url.pathname.slice(1);
            } catch { /* A custom icon link is optional. */ }
            continue;
        }
        const classes = attr(tag, 'class').split(/\s+/);
        if (start < 0) {
            if (name === 'main' || attr(tag, 'role') === 'main' || classes.includes('main') || attr(tag, 'id') === 'main')
                start = token.index!;
        } else if (name === 'footer' || classes.includes('footer') || attr(tag, 'role') === 'contentinfo') {
            end = token.index!;
            break;
        }
    }
    if (start < 0) return null;
    const html = cleaned.slice(start, end).split(/<\/(?:main|body|html)\s*>/i, 1)[0]
        .replace(/<(nav|header)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, (block, kind) =>
            kind.toLowerCase() === 'header' && /\bsection__header\b/.test(block) ? block : '');
    return { html, theme };
}
