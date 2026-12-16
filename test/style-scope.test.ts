import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import postcss from 'postcss';
import { dialogSizes, scopeBoardCss } from '../lib/style-scope.mjs';
import { patchBoardLayouts } from '../lib/patch-engine.mjs';

describe('embedding XCPCIO in the Hydro theme', () => {
    it('keeps mobile dialogs responsive without switching the main table to cards', () => {
        const q = '"(max-width: 1023.98px)"';
        const src = ['Modal', 'TeamModal', 'ReactionVideoModal', 'Standings'].map(name => '__name:`' + name + '`,x:m(' + q + ')').join(';');
        const result = patchBoardLayouts(src);
        expect(result.dialogs).toBe(3);
        expect(result.count).toBe(1);
        expect(result.source).toBe(src.slice(0, src.lastIndexOf(q)) + '"not all")');
    });
    it('isolates upstream dialog units from the smaller Hydro root without recolouring or duplicating fonts', () => {
        const css = '@font-face{font-family:X;src:url(x)}.tab{color:red;padding:.5rem -1rem}@media(max-width:600px){.btn{font-size:.75rem}}';
        const output = dialogSizes(scopeBoardCss(css));
        expect(output).toContain(':where(#app) .xp-overlays .tab{padding:calc(.5 * max(1rem, 16px)) calc(-1 * max(1rem, 16px))}');
        expect(output).toContain('@media(max-width:600px){:where(#app) .xp-overlays .btn{font-size:calc(.75 * max(1rem, 16px))}');
        expect(output).not.toMatch(/@font-face|color:red/);
    });
    it('ships the original declarations and keeps all built styles inside the board or its portals', () => {
        const pkg = createRequire(import.meta.url).resolve('@xcpcio/board-app/package.json');
        const upstream = path.join(path.dirname(pkg), 'dist/assets');
        const publicDir = new URL('../public/hydro-xcpcio/', import.meta.url);
        const { base } = JSON.parse(readFileSync(new URL('manifest.json', publicDir), 'utf8'));
        const files = readdirSync(upstream).filter(file => file.endsWith('.css'));
        expect(files.length).toBeGreaterThan(0);
        const declarations = (root: postcss.Root) => {
            const list: string[] = [];
            root.walkDecls(decl => {
                const text = decl.toString();
                list.push(/^(?:-webkit-)?animation(?:-name)?$/.test(decl.prop) ? text.replace(/\bxcpcio-/g, '') : text);
            });
            return list;
        };
        for (const file of files) {
            const original = postcss.parse(readFileSync(path.join(upstream, file), 'utf8'));
            const built = postcss.parse(readFileSync(new URL(base + '/assets/' + file, publicDir), 'utf8'));
            expect(declarations(built), file).toEqual(declarations(original));
            const leaks: string[] = [];
            built.walkRules(rule => {
                if (rule.parent?.type === 'atrule' && /keyframes$/.test(rule.parent.name)) return;
                for (const selector of rule.selectors) {
                    if (!/#app\b|\.v-(?:popper|toast)/.test(selector)) leaks.push(selector);
                }
            });
            expect(leaks, file).toEqual([]);
        }
    });

    it('contains global resets and ordinary component rules in the board', () => {
        const output = scopeBoardCss('html,body,#app{margin:0}*,:before{box-sizing:border-box}.nav a{color:red}');
        expect(output).not.toMatch(/(?:^|})html[,{]/);
        expect(output).toContain(':where(#app) .nav a');
        expect(output).toContain(':where(#app) *');
    });
    it('uses the host Hydro theme, including dark selectors with ancestors outside the board', () => {
        const output = scopeBoardCss('html.dark{--background:black}.dark td[data-v-x]{color:white}');
        expect(output).toContain(':where(.theme--dark) #app');
        expect(output).toContain('.theme--dark :where(#app) td[data-v-x]');
    });
    it('preserves selector lists inside functions and media queries', () => {
        const output = scopeBoardCss('@media(max-width:600px){.prose :where(h1,h2):not(.skip){color:red}}');
        const root = postcss.parse(output);
        expect(output).toContain(':where(#app) .prose :where(h1,h2):not(.skip)');
        expect(root.first?.type).toBe('atrule');
    });
    it('namespaces animations without turning keyframe steps into selectors', () => {
        const output = scopeBoardCss('@keyframes fadeIn{from{opacity:0}to{opacity:1}}.x{animation:fadeIn .2s ease-in}');
        expect(output).toContain('@keyframes xcpcio-fadeIn{from{opacity:0}to{opacity:1}}');
        expect(output).toContain('animation:xcpcio-fadeIn .2s ease-in');
    });
    it('preserves popovers and toasts rendered under body', () => {
        const output = scopeBoardCss('.v-popper__inner{color:white}.v-toast{position:fixed}.button{color:blue}');
        expect(output).toContain('.v-popper__inner{color:white}');
        expect(output).toContain('.v-toast{position:fixed}');
        expect(output).toContain(':where(#app) .button');
    });
    it('keeps generated-content pseudo-elements valid', () => {
        const output = scopeBoardCss('.icon:before{content:"x"}.dark .icon::after{color:white}');
        expect(output).toContain(':where(#app) .icon:before');
        expect(output).toContain('.theme--dark :where(#app) .icon::after');
        expect(output).not.toContain(':is(');
    });
});
