import { addPage, NamedPage } from '@hydrooj/ui-default';

// Move Hydro's checkbox itself. Its value, listeners and irreversible-choice
// warning stay intact, including when the organizer switches scoring rules.
function teamOption(form, fieldset) {
    const option = form.querySelector('input[type=checkbox][name=allowTeam]')?.closest('.checkbox-container');
    const item = option?.closest('.form__item');
    if (!item || item.hidden) return () => {};
    const home = option.parentElement;
    const help = item.querySelector('.help-text');
    const margin = help?.style.marginTop;
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;column-gap:0.8rem;margin-top:0.5rem;';
    fieldset.append(row);
    return show => {
        if (show === (option.parentElement === row)) return;
        item.hidden = show;
        (show ? row : home).append(option);
        if (help) {
            help.style.marginTop = show ? '0' : margin;
            (show ? row : item).append(help);
        }
    };
}

addPage(new NamedPage('contest_create', () => {
    const { hcbScenarios, hcbScenario } = window.UiContext || {};
    const rule = document.querySelector('form[method=post] select[name=rule]');
    if (!rule || !Array.isArray(hcbScenarios) || !hcbScenarios.length || document.getElementById('hcb-create-scenario')) return;

    const fieldset = document.createElement('fieldset');
    fieldset.style.cssText = 'min-inline-size:0;margin:0 0 0.35rem;border:0;padding:0;';
    fieldset.id = 'hcb-create-scenario';
    const title = document.createElement('legend');
    title.textContent = '办赛方式';
    title.style.marginBottom = '0.4rem';
    const cards = document.createElement('div');
    cards.style.cssText = 'display:flex;flex-wrap:wrap;gap:0.5rem;';
    const details = document.createElement('div');
    details.id = 'hcb-scenario-details';
    details.style.cssText = 'font-size:max(13px,0.9rem);margin-top:0.45rem;line-height:1.6;overflow-wrap:anywhere;text-wrap:pretty;';
    details.setAttribute('role', 'status');
    details.setAttribute('aria-atomic', 'true');
    const preselected = hcbScenarios.some(scenario => scenario.id === hcbScenario);
    const defaultScenario = preselected ? hcbScenario : 'casual';
    const inputs = hcbScenarios.map(({ id, name }) => {
        const label = document.createElement('label');
        label.className = 'radiobox';
        label.style.cssText = 'display:flex;align-items:center;gap:0.4rem;flex:1 1 auto;border:1px solid #8885;padding:0.65rem;margin:0;color:inherit;cursor:pointer;';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = 'hcbScenario';
        input.value = id;
        input.setAttribute('aria-label', name);
        input.defaultChecked = id === defaultScenario;
        label.append(input, name);
        cards.append(label);
        return input;
    });
    fieldset.append(title, cards, details);
    const form = rule.closest('form');
    (form.querySelector('.section__body') || form).prepend(fieldset);
    const showTeam = teamOption(form, fieldset);
    const supported = () => ['acm', 'ioi', 'strictioi'].includes(rule.value);
    const update = () => {
        fieldset.hidden = !supported();
        fieldset.disabled = fieldset.hidden;
        showTeam(!fieldset.hidden);
        if (fieldset.hidden) return;
        for (const input of inputs) {
            input.parentElement.style.borderColor = input.checked ? 'currentColor' : '#8885';
            if (input.checked) input.setAttribute('aria-describedby', details.id);
            else input.removeAttribute('aria-describedby');
        }
        const scenario = hcbScenarios[inputs.findIndex(input => input.checked)];
        if (!scenario) return;
        const score = rule.value === 'ioi' ? 'IOI 取每题历次最高分。'
            : rule.value === 'strictioi' ? '严格 IOI 合并各子任务历次最高分。' : '';
        details.textContent = scenario.participants + '。' + scenario.staff + '。' + scenario.media + score;
    };
    cards.addEventListener('change', update);
    rule.addEventListener('change', update);
    form.addEventListener('reset', () => requestAnimationFrame(update));
    if (preselected && !supported() && Array.from(rule.options).some(option => option.value === 'acm')) {
        rule.value = 'acm';
        rule.dispatchEvent(new Event('change', { bubbles: true }));
    }
    update();
}));
