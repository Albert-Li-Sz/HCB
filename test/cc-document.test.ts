import { describe, expect, it } from 'vitest';
import { ccDocument } from '../lib/cc-document';

describe('CC theme landmarks', () => {
    const origin = 'https://contest.invalid';
    it('retains participant content and nested theme paths, excluding site navigation and scripts', () => {
        const page = ccDocument(`<!--<main>trap--><link href="/assets/v2/theme-dark.css?stamp=3">
            <header>outside</header><main id='contest'><nav>outside</nav><script>outside</script>
            <article class="section">statement</article></main><footer>outside</footer>`, origin);
        expect(page?.html).toContain('statement');
        expect(page?.html).not.toMatch(/outside|trap/);
        expect(page?.theme).toBe('assets/v2/theme-dark.css');
    });
    it('supports alternative landmarks, never forwarding remote stylesheets or unrecognized layouts', () => {
        for (const marker of ['id=main', 'role="main"', 'class="wrap main"']) {
            const out = ccDocument(`<link href="//other.invalid/theme-a.css"><div ${marker}>keep</div><div role=contentinfo>omit</div>`, origin);
            expect(out?.theme).toBe('');
            expect(out?.html).toContain('keep');
            expect(out?.html).not.toContain('omit');
        }
        expect(ccDocument('<body>not a participant document</body>', origin)).toBeNull();
    });
});
