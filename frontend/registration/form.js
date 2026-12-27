(() => {
    // Share keyboard navigation and selection between the school search and
    // the local major picker. School names may be typed freely.
    function combobox(input, panel, search, choose) {
        const list = panel.querySelector('[role=listbox]');
        const status = panel.querySelector('[data-search-status]');
        const announcement = document.createElement('span');
        announcement.className = 'registration-profile__announcement';
        announcement.setAttribute('role', 'status');
        panel.after(announcement);
        let activeIndex = -1;
        let cancel;
        let appendMore;
        let waitingDirection = 0;

        input.setAttribute('role', 'combobox');
        input.setAttribute('aria-autocomplete', 'list');
        input.setAttribute('aria-controls', list.id);
        input.setAttribute('aria-expanded', 'false');

        function close() {
            cancel?.();
            cancel = undefined;
            appendMore = null;
            waitingDirection = 0;
            activeIndex = -1;
            announcement.textContent = '';
            panel.removeAttribute('data-open');
            panel.setAttribute('aria-hidden', 'true');
            input.removeAttribute('aria-activedescendant');
            input.setAttribute('aria-expanded', 'false');
        }

        list.addEventListener('scroll', () => {
            if (list.scrollTop + list.clientHeight >= list.scrollHeight - 40) appendMore?.();
        });

        function position() {
            if (!panel.hasAttribute('data-open')) return;
            const viewport = window.visualViewport;
            const top = viewport?.offsetTop ?? 0;
            const height = viewport?.height ?? window.innerHeight;
            const anchor = panel.parentElement.getBoundingClientRect();
            const above = anchor.top - top - 8;
            const below = top + height - anchor.bottom - 8;
            const preferredHeight = Math.min(188, height * 0.3);
            const openAbove = below < preferredHeight + status.offsetHeight && above > below;
            panel.toggleAttribute('data-above', openAbove);
            const space = (openAbove ? above : below) - status.offsetHeight;
            list.style.maxHeight = `${Math.min(preferredHeight, Math.max(44, space))}px`;
        }

        function move(direction) {
            if (direction > 0 && activeIndex === list.children.length - 1) appendMore?.();
            const index = Math.min(list.children.length - 1, Math.max(0, activeIndex + direction));
            if (index < 0 || index === activeIndex) return;
            list.children[activeIndex]?.setAttribute('aria-selected', 'false');
            const option = list.children[index];
            option.setAttribute('aria-selected', 'true');
            input.setAttribute('aria-activedescendant', option.id);
            activeIndex = index;
            // Scroll the options without moving the form underneath the popup.
            const bounds = list.getBoundingClientRect();
            const item = option.getBoundingClientRect();
            if (item.top < bounds.top) list.scrollTop += item.top - bounds.top;
            else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
        }

        const dialog = input.closest('dialog');
        const lifecycle = new AbortController();
        const { signal } = lifecycle;
        dialog?.addEventListener('close', () => {
            close();
            lifecycle.abort();
        }, { once: true });
        window.addEventListener('resize', position, { signal });
        window.addEventListener('scroll', position, { signal, passive: true });
        window.visualViewport?.addEventListener('resize', position, { signal });
        window.visualViewport?.addEventListener('scroll', position, { signal });

        function show(entries, message = '', searching = false) {
            // Keep the full native select, but create visible results only as needed.
            list.replaceChildren();
            let count = 0;
            appendMore = () => {
                const end = Math.min(entries.length, count + 24);
                const fragment = document.createDocumentFragment();
                while (count < end) {
                    const entry = entries[count];
                    const option = document.createElement('li');
                    option.id = `${list.id}-${count}`;
                    option.setAttribute('role', 'option');
                    option.setAttribute('aria-selected', 'false');
                    option.setAttribute('aria-posinset', String(count + 1));
                    option.setAttribute('aria-setsize', String(entries.length));
                    option.dataset.name = entry.name;
                    option.textContent = entry.label || entry.name;
                    fragment.append(option);
                    count++;
                }
                list.append(fragment);
                if (count === entries.length) appendMore = null;
            };
            appendMore();
            list.scrollTop = 0;
            list.hidden = !entries.length;
            status.textContent = message;
            status.hidden = !message;
            announcement.textContent = message || (entries.length ? `${list.getAttribute('aria-label')} · ${entries.length}` : '');
            panel.setAttribute('aria-hidden', 'false');
            panel.setAttribute('data-open', '');
            input.setAttribute('aria-expanded', String(!list.hidden));
            position();
            if (!searching) {
                cancel = undefined;
                if (waitingDirection && entries.length) move(waitingDirection);
                waitingDirection = 0;
            }
        }

        function update(event) {
            close();
            if (!event.isComposing) cancel = search(input.value.trim(), show);
        }

        function select(option) {
            close();
            choose(option.dataset.name);
        }

        input.addEventListener('focus', update);
        input.addEventListener('click', (event) => {
            if (!panel.hasAttribute('data-open') && !cancel) update(event);
        });
        input.addEventListener('input', update);
        input.addEventListener('compositionend', update);
        input.addEventListener('blur', close);
        input.addEventListener('keydown', (event) => {
            if (event.isComposing || event.keyCode === 229) return;
            const open = panel.hasAttribute('data-open');
            if (event.key === 'Escape' && (open || cancel)) {
                event.preventDefault();
                close();
                return;
            }
            const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
            if (!open && direction && !cancel) update(event);
            if (direction && cancel && (!panel.hasAttribute('data-open') || list.hidden)) {
                // Keep the arrow press while the school search is waiting for results.
                waitingDirection = direction;
                event.preventDefault();
                return;
            }
            if (event.key === 'Enter' && cancel && waitingDirection) {
                event.preventDefault();
                return;
            }
            if (!panel.hasAttribute('data-open') || list.hidden) return;
            const active = list.children[activeIndex];
            if (event.key === 'Enter' && active) {
                event.preventDefault();
                select(active);
                return;
            }
            if (!direction) return;
            event.preventDefault();
            move(direction);
        });
        list.addEventListener('pointerdown', (event) => {
            if (event.button === 0 && event.target.closest('[role="option"]')) event.preventDefault();
        });
        list.addEventListener('click', (event) => {
            const option = event.target.closest('[role="option"]');
            if (!option) return;
            event.preventDefault();
            select(option);
        });
        return close;
    }

    function mount(root, messages) {
        const form = root.querySelector('#registration-profile-form');
        const school = root.querySelector('#registration-profile-school');
        if (school && !school.disabled) {
            const messages = school.closest('[data-school-url]').dataset;
            combobox(school, root.querySelector('#registration-profile-school-panel'), (query, show) => {
                if (!query) return;
                const controller = new AbortController();
                const { signal } = controller;
                const timer = setTimeout(async () => {
                    const url = new URL(messages.schoolUrl, location.origin);
                    url.searchParams.set('q', query);
                    const loading = setTimeout(() => {
                        if (!signal.aborted) show([], messages.searching, true);
                    }, 240);
                    try {
                        const response = await fetch(url, { headers: { Accept: 'application/json' }, signal });
                        if (!response.ok) throw new Error(`HTTP ${response.status}`);
                        const data = await response.json();
                        if (signal.aborted) return;
                        show(data.schools, data.more ? messages.more : data.schools.length ? '' : messages.empty);
                    } catch {
                        if (!signal.aborted) show([], messages.unavailable);
                    } finally {
                        clearTimeout(loading);
                    }
                }, 180);
                return () => {
                    clearTimeout(timer);
                    controller.abort();
                };
            }, (name) => { school.value = name; });
        }

        // The native select remains the submitted control and works without JS.
        const select = form?.elements.registrationMajor || root.querySelector('select[name="major"]');
        if (select?.form && Object.hasOwn(messages, 'accountSettings')) {
            // Do not send profile fields that this tab did not edit. Another tab or
            // an approval may have changed them since this form was opened.
            const account = select.form;
            const fields = ['gender', 'school', 'studentId', 'major', 'enrollmentYear']
                .map((name) => account.elements.namedItem(name)).filter((field) => field?.name);
            const initial = fields.map((field) => [field, field.value]);
            account.addEventListener('formdata', (event) => {
                for (const [field, value] of initial) {
                    if (field.value === value) event.formData.delete(field.name);
                }
            });
        }
        if (!select || select.disabled || select.dataset.enhanced) return;
        const aliases = JSON.parse(messages.majorAliases || '{}');
        const entries = Array.from(select.options).filter((o) => o.value).map((o) => {
            const label = o.textContent.trim();
            const code = label === o.value ? '' : label.match(/ · (\d{6,7}[TK]*)$/)?.[1] || '';
            const fallback = o.value === '未分专业' || o.value === '其他';
            const text = code ? o.value : label;
            return {
                name: o.value, label, text, code, fallback, searchLabel: label.toUpperCase(),
                exact: [o.value, text, code, code.replace(/[TK]+$/, ''), ...(Object.hasOwn(aliases, o.value) ? aliases[o.value] : [])]
                    .filter(Boolean).map((value) => value.normalize('NFKC').toUpperCase()),
            };
        });
        const wrapper = document.createElement('div');
        wrapper.className = 'registration-profile__major';
        const input = document.createElement('input');
        input.className = form ? 'registration-profile__control' : 'textbox';
        input.type = 'search';
        input.autocomplete = 'off';
        input.maxLength = 64;
        input.placeholder = messages.majorSearch;
        input.setAttribute('aria-label', messages.majorLabel);
        input.required = select.required || (!!select.value && !select.dataset.allowClear);
        const panel = document.createElement('div');
        panel.className = 'registration-profile__school-panel';
        panel.setAttribute('aria-hidden', 'true');
        panel.innerHTML = '<ul class="registration-profile__school-results" id="registration-major-results" role="listbox" hidden></ul>'
            + '<p class="registration-profile__status" data-search-status hidden></p>';
        panel.firstChild.setAttribute('aria-label', messages.majorLabel);
        wrapper.append(input, panel);

        function display() {
            input.value = entries.find((e) => e.name === select.value)?.text || '';
            input.setCustomValidity('');
        }

        function setValue(name) {
            if (select.value === name) return;
            select.value = name;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }

        const closeMajor = combobox(input, panel, (value, show) => {
            const q = value.normalize('NFKC').toUpperCase();
            const exact = q && entries.find((e) => e.exact.includes(q));
            const matches = entries.filter((e) => e === exact || (e.code || e.fallback)
                && (e.searchLabel.includes(q) || e.exact.some((term) => term.includes(q))));
            setValue(exact ? exact.name : '');
            input.setCustomValidity(q && !exact ? messages.majorError : '');
            if (exact && matches[0] !== exact) {
                matches.splice(matches.indexOf(exact), 1);
                matches.unshift(exact);
            }
            if (matches.length) show(matches);
            else show(entries.filter((e) => e.fallback), messages.majorEmpty);
        }, (name) => {
            setValue(name);
            display();
        });
        input.addEventListener('focus', () => { if (select.value) input.select(); });
        input.addEventListener('blur', () => { if (select.value) display(); });
        select.form?.addEventListener('reset', () => {
            closeMajor();
            requestAnimationFrame(display);
        });
        display();
        select.before(wrapper);
        select.dataset.enhanced = 'true';
        select.parentElement.classList.remove('select-container');
        select.required = false;
        select.style.display = 'none';
    }

    const settings = document.currentScript.dataset;
    if (Object.hasOwn(settings, 'manageUsers')) {
        window.hcbRegistrationPickers = (dialog, aliases) => mount(dialog, {
            ...settings, majorAliases: JSON.stringify(aliases),
        });
    } else mount(document, settings);
})();
