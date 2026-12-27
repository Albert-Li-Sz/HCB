import { addPage, NamedPage } from '@hydrooj/ui-default';

addPage(new NamedPage('contest_create', () => {
    const { hcbScenarios, hcbScenario } = window.UiContext || {};
    const rule = document.querySelector('form[method=post] select[name=rule]');
    if (!rule || !Array.isArray(hcbScenarios) || !hcbScenarios.length || document.getElementById('hcb-create-scenario')) return;

    const fieldset = document.createElement('fieldset');
    fieldset.style.minInlineSize = '0';
    fieldset.id = 'hcb-create-scenario';
    const title = document.createElement('legend');
    title.textContent = '这场比赛怎么办？';
    const cards = document.createElement('div');
    cards.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr));gap:0.75rem;';
    const preselected = hcbScenarios.some(scenario => scenario.id === hcbScenario);
    const defaultScenario = preselected ? hcbScenario : 'casual';
    const inputs = hcbScenarios.map(({ id, name, participants, staff, media }) => {
        const label = document.createElement('label');
        label.style.cssText = 'display:block;border:1px solid #8885;padding:0.75rem;margin:0;color:inherit;overflow-wrap:anywhere;';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = 'hcbScenario';
        input.value = id;
        input.setAttribute('aria-label', name);
        input.defaultChecked = id === defaultScenario;
        const heading = document.createElement('strong');
        heading.textContent = name;
        const details = document.createElement('span');
        details.style.cssText = 'display:grid;gap:0.3rem;margin-top:0.5rem;line-height:1.45;';
        for (const [title, text] of [['选手', participants], ['工作人员', staff], ['机房与视频', media]]) {
            const row = document.createElement('span');
            row.textContent = title + ' · ' + text;
            details.append(row);
        }
        details.id = 'hcb-scenario-details-' + id;
        input.setAttribute('aria-describedby', details.id);
        label.append(input, ' ', heading, details);
        cards.append(label);
        return input;
    });
    fieldset.append(title, cards);
    const form = rule.closest('form');
    (form.querySelector('.section__body') || form).prepend(fieldset);
    const update = () => {
        fieldset.hidden = rule.value !== 'acm';
        fieldset.disabled = fieldset.hidden;
        for (const input of inputs) input.parentElement.style.borderColor = input.checked ? 'currentColor' : '';
    };
    fieldset.addEventListener('change', update);
    rule.addEventListener('change', update);
    if (preselected && rule.value !== 'acm' && Array.from(rule.options).some(option => option.value === 'acm')) {
        rule.value = 'acm';
        rule.dispatchEvent(new Event('change', { bubbles: true }));
    }
    update();
}));
