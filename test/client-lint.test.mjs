import { describe, expect, it } from 'vitest';
import { patchIssues, scriptIssues, styleIssues } from '../scripts/lint-clients.mjs';

describe('third-party UI lint', () => {
    it.each([
        "for (const b of modal.querySelectorAll('button')) b.classList.add('button', 'primary')",
        "control.classList.toggle('textbox', enabled)",
        "control.classList.replace('original', 'checkbox')",
        "control['className'] = active ? 'rounded button' : ''",
        "control.setAttribute('class', 'menu__link')",
        "control.className = ['rounded', 'button'].join(' ')",
        "new MutationObserver(() => button.style.color = 'red')",
        "new MutationObserver(decorate); function decorate() { button.style.setProperty('color', 'red'); }",
        "const decorate = () => el['classList'].add('host-ui'); new window.MutationObserver(decorate)",
    ])('flags %s', source => {
        expect(scriptIssues(source)).toHaveLength(1);
    });

    it('allows observation for accessibility, translation and host title sync', () => {
        expect(scriptIssues("new MutationObserver(() => { document.title = title; button.setAttribute('aria-label', text); })")).toEqual([]);
        expect(scriptIssues("new MutationObserver(() => { /* button.className = 'x' */ measure(el.style.width) })")).toEqual([]);
        expect(scriptIssues("// b.classList.add('button')\nrow.classList.toggle('xp-team-row', active)")).toEqual([]);
    });

    it('rejects every occurrence of previously tolerated modal overrides', () => {
        const source = "for (const b of modal.querySelectorAll('button')) b.classList.add('button')";
        expect(scriptIssues(source + ';' + source)).toHaveLength(2);
        expect(styleIssues('#app .xp-modal-menu button { color: red } .xp-toggle > div { display: none }', 'test.css')).toHaveLength(2);
    });

    it('checks CSS selectors inside media queries and keeps plugin controls legal', () => {
        const css = '@media (max-width:500px){.ok, #app .button{background:red}.MuiDrawer-paper{color:red}}';
        expect(styleIssues(css, 'test.css')).toHaveLength(2);
        expect(styleIssues('.xp-modal input{border:0}', 'test.css')).toHaveLength(1);
        expect(styleIssues('.xp-page-actions .button{color:red}#app .xp-modal{max-height:90vh}', 'test.css')).toEqual([]);
    });

    it('inspects patch additions without flagging existing MUI context, deletions or translations', () => {
        const patch = [
            '+++ b/admin.tsx', ' <ThemeProvider theme={tableTheme}>', '-const old = createTheme()',
            '+localeText={zhCN.components.MuiDataGrid.defaultProps.localeText}',
            '+const replacement = createTheme({})', '+.MuiButton-root { color: red }', '+new MutationObserver(decorate)',
            '+<Button className={"rounded button"} />', '+<Banner className="button-row" />',
        ].join('\n');
        expect(patchIssues(patch).map(issue => issue.line)).toEqual([5, 6, 7, 8]);
    });
});
