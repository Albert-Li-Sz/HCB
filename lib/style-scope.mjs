import postcss from 'postcss';

// Hydro reduces the root font to 13px on phones. Restore the upstream scale
// inside the detached dialog layer only, including its paddings and hit areas.
// Derive sizes from the pinned utilities, and keep larger user settings.
export function dialogSizes(scoped, from) {
    const root = postcss.parse(scoped, { from });
    root.walkRules(rule => {
        const selectors = rule.selectors.filter(s => s.includes(':where(#app) '));
        if (!selectors.length) return rule.remove();
        rule.selectors = selectors.map(s => s.replace(':where(#app) ', ':where(#app) .xp-overlays '));
        rule.walkDecls(decl => {
            if (!/\drem\b/.test(decl.value) || /url\(|["']/.test(decl.value)) return decl.remove();
            decl.value = decl.value.replace(/(-?\d*\.?\d+)rem\b/g, 'calc($1 * max(1rem, 16px))');
        });
        if (!rule.nodes.length) rule.remove();
    });
    root.walkAtRules(rule => {
        if (!rule.nodes?.length || !/^(media|supports|container|layer)$/.test(rule.name)) rule.remove();
    });
    root.walkComments(comment => comment.remove());
    return root.toString();
}

// Keep XCPCIO's UnoCSS resets inside the board, away from Hydro's shell.
export function scopeBoardCss(css, from) {
    const root = postcss.parse(css, { from });
    const animations = new Map();
    root.walkAtRules(/keyframes$/, (rule) => {
        const name = rule.params.trim();
        animations.set(name, `xcpcio-${name}`);
        rule.params = animations.get(name);
    });
    root.walkDecls(/^(?:-webkit-)?animation(?:-name)?$/, (declaration) => {
        declaration.value = declaration.value.replace(/[\w-]+/g, (word) => animations.get(word) || word);
    });
    root.walkRules((rule) => {
        if (rule.parent?.type === 'atrule' && /keyframes$/.test(rule.parent.name)) return;
        rule.selectors = rule.selectors.map((original) => {
            const selector = original.replace(/(^|[\s,])(?:html)?\.dark(?=[\s>+~]|$)/g, '$1.theme--dark');
            if (['html', 'body', ':root', ':host', '#app'].includes(selector)) return ':where(#app)';
            if (selector === '.theme--dark') return ':where(.theme--dark) #app';
            // The two libraries append popovers/toasts to body. Their unique
            // class namespaces need to work outside the board root as well.
            if (/\.v-(?:popper|toast)/.test(selector)) return selector;
            if (selector.startsWith('.theme--dark ')) return selector.replace('.theme--dark ', '.theme--dark :where(#app) ');
            if (selector.startsWith('#app ')) return selector;
            // A plain prefix also preserves pseudo-elements, which :is() does
            // not accept (icons and generated content depend on them).
            return `:where(#app) ${selector}`;
        });
        // The host button reset sets border-style:none. Give the upstream
        // universal reset equal specificity to that type selector only here.
        if (rule.selectors.includes(':where(#app) *') && rule.nodes.some(n => n.prop === 'border-style')) {
            rule.selectors = [...rule.selectors, ':where(#app .xp-overlays) :is(button,input,select,textarea)'];
        }
    });
    return root.toString();
}
