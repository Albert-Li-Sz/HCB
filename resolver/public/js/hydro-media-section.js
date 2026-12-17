import { el, foldable } from './hydro-manage-common.js';

export function mediaSection(title, body, actions = []) {
    return foldable(el('section', { class: 'section visible' },
        el('header', { class: 'section__header' }, el('h2', { class: 'section__title', text: title })),
        el('div', { class: 'section__body' }, ...body),
        actions.length ? el('footer', { class: 'section__footer' }, ...actions) : null), title);
}
