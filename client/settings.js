import { bulkSelection, createMemberSearch, fieldValues, normalize } from './member-filter.mjs';

const root = document.getElementById('xp-settings');
if (root) {
    const data = JSON.parse(document.getElementById('xp-data').textContent);
    const { teams, filterFields, fields } = data;
    for (const [id, key] of Object.entries({ 'tie-break': 'tieBreak', 'unfreeze-policy': 'unfreezePolicy', 'auto-unfreeze': 'autoUnfreezeMinutes',
        'public-access': 'publicAccess', 'show-identity': 'showIdentity', 'ccs-api': 'ccsApi', 'ignore-after-accept': 'ignoreAfterAccept' })) {
        const input = document.getElementById('xp-' + id);
        const field = fields[key];
        const label = input.closest('label')?.querySelector('span') || input.labels?.[0];
        if (label) label.textContent = field.label;
        if (field.options) input.replaceChildren(...field.options.map(([value, text]) => new Option(text, value)));
        const hint = document.getElementById(input.getAttribute('aria-describedby'));
        if (hint) hint.textContent = field.hint;
        else {
            const help = document.createElement('small');
            help.className = 'xp-muted';
            help.id = input.id + '-help';
            help.textContent = field.hint;
            input.setAttribute('aria-describedby', help.id);
            (input.closest('label') || input).after(help);
        }
    }
    let { settings } = data;
    // A submission the server rejects leaves this page; keep what was sent so going back does not lose the edits.
    const draftKey = `xp-settings-draft:${location.pathname}`;
    const store = { get: () => { try { return sessionStorage.getItem(draftKey); } catch { return null; } },
        set: (value) => { try { sessionStorage.setItem(draftKey, value); } catch { /* storage unavailable */ } },
        clear: () => { try { sessionStorage.removeItem(draftKey); } catch { /* storage unavailable */ } } };
    let restored = false, outdated = false;
    if (new URLSearchParams(location.search).get('saved') === '1') store.clear();
    else {
        try {
            const draft = JSON.parse(store.get() || 'null');
            if (draft && draft.baseVersion !== data.baseVersion) outdated = true;
            else if (draft && Array.isArray(draft.manualBoards) && draft.medals) {
                settings = { ...settings, ...draft, unofficialFirstSolve: draft.unofficialFirstSolve ?? draft.unofficialAwards ?? settings.unofficialFirstSolve };
                restored = true;
            }
        } catch { store.clear(); }
    }
    const form = document.getElementById('xp-form');
    const container = document.getElementById('xp-boards');
    const medals = ['gold', 'silver', 'bronze'];
    for (const key of medals) root.querySelector(`[data-medal="${key}"]`).value = settings.medals[key];
    // 按比例设奖: the same three inputs hold percentages (labels and limits follow the choice).
    const basisLabels = { gold: '金牌', silver: '银牌', bronze: '铜牌' };
    // 按比例 lets each tier hold a number of teams instead (金 15 队, 银 20%, 铜 30%).
    function fixedSelectOf(input, tier) {
        if (!input.fixedSelect) {
            const select = document.createElement('select');
            select.className = 'select xp-medal-fixed';
            select.append(new Option('%', 'percent'), new Option('队', 'count'));
            select.setAttribute('aria-label', `${basisLabels[tier] || tier}单位`);
            input.after(select);
            input.fixedSelect = select;
        }
        return input.fixedSelect;
    }
    const isFixed = (input, basis) => basis === 'ratio' && input.fixedSelect?.value === 'count';
    const readFixed = (inputs) => Object.fromEntries(medals.map((key) => [key, inputs[key]?.fixedSelect?.value === 'count']));
    const setFixed = (inputs, fixed = {}) => { for (const [tier, input] of Object.entries(inputs)) fixedSelectOf(input, tier).value = fixed[tier] ? 'count' : 'percent'; };
    // Percentages may not add up to more than the whole board (the server checks the same on save).
    function checkRatio(inputs, basis) {
        const sum = Object.values(inputs).filter((input) => !isFixed(input, basis)).reduce((total, input) => total + (Number(input.value) || 0), 0);
        inputs.gold?.setCustomValidity(basis === 'ratio' && sum > 100 ? `金银铜比例之和为 ${sum}%，不能超过 100%` : '');
    }
    function applyBasis(inputs, basis) {
        for (const [tier, input] of Object.entries(inputs)) {
            const select = fixedSelectOf(input, tier);
            if (!input.dataset.ratioWatched) {
                input.dataset.ratioWatched = '1';
                input.addEventListener('input', () => checkRatio(inputs, input.dataset.basis));
                select.addEventListener('change', () => applyBasis(inputs, input.dataset.basis));
            }
            input.dataset.basis = basis;
            select.hidden = basis !== 'ratio';
            select.disabled = input.disabled;
        }
        checkRatio(inputs, basis);
        for (const [tier, input] of Object.entries(inputs)) {
            // 金牌倍数: gold is a percentage, silver and bronze are multiples of the gold count.
            const fixed = isFixed(input, basis);
            const ratio = (basis === 'ratio' && !fixed) || (basis === 'multiple' && tier === 'gold');
            const times = basis === 'multiple' && tier !== 'gold';
            input.max = ratio ? '100' : times ? '20' : '100000';
            input.title = ratio ? '占队伍的百分比' : times ? '金牌数的倍数' : '获奖队伍数';
            const caption = input.closest('label')?.querySelector('.xp-medal-unit');
            if (caption) caption.textContent = ratio ? '（%）' : times ? '（倍）' : fixed ? '（队）' : '';
            input.setAttribute('aria-label', `${basisLabels[tier] || tier}${ratio ? '比例（%）' : times ? '倍数' : '数量'}`);
        }
    }
    const defaultMedalInputs = Object.fromEntries(medals.map((key) => [key, root.querySelector(`[data-medal="${key}"]`)]));
    for (const input of Object.values(defaultMedalInputs)) {
        const unit = document.createElement('small'); unit.className = 'xp-medal-unit';
        input.closest('label').querySelector('span')?.append(unit);
    }
    const medalBasis = document.getElementById('xp-medal-basis');
    const basisValue = (value) => (['ratio', 'multiple'].includes(value) ? value : 'count');
    medalBasis.value = basisValue(settings.medalBasis);
    const medalBase = document.getElementById('xp-medal-base');
    const medalRounding = document.getElementById('xp-medal-rounding');
    medalBase.value = ['submitted', 'registered'].includes(settings.medalBase) ? settings.medalBase : 'solved';
    medalRounding.value = settings.medalRounding === 'cumulative' ? 'cumulative' : 'tier';
    setFixed(defaultMedalInputs, settings.medalFixed);
    // The base counts for both shares; rounding only for 按比例.
    const syncMedalRule = (basis, baseField, roundingField) => {
        baseField.hidden = basis === 'count';
        roundingField.hidden = basis !== 'ratio';
    };
    const syncDefaultBasis = () => {
        applyBasis(defaultMedalInputs, medalBasis.value);
        syncMedalRule(medalBasis.value, document.getElementById('xp-medal-base-field'), document.getElementById('xp-medal-rounding-field'));
    };
    syncDefaultBasis();
    medalBasis.addEventListener('change', syncDefaultBasis);
    const defaultMedalRule = () => ({ medalBasis: medalBasis.value, medalBase: medalBase.value, medalRounding: medalRounding.value, medalFixed: readFixed(defaultMedalInputs) });
    const tieBreak = document.getElementById('xp-tie-break');
    tieBreak.value = ['icpc', 'ccpc'].includes(settings.tieBreak) ? settings.tieBreak : 'hydro';
    // CCPC 新榜单模式: the threshold shows only while the mode is on.
    const ccpcBoard = document.getElementById('xp-ccpc-board');
    const ccpcReveal = document.getElementById('xp-ccpc-reveal');
    const revealValue = document.getElementById('xp-ccpc-reveal-value');
    const revealBasis = document.getElementById('xp-ccpc-reveal-basis');
    const revealPercent = document.getElementById('xp-ccpc-reveal-percent');
    const revealPercentField = document.getElementById('xp-ccpc-reveal-percent-field');
    const autoUnfreeze = document.getElementById('xp-auto-unfreeze');
    const policy = document.getElementById('xp-unfreeze-policy');
    policy.value = settings.unfreezePolicy || 'scheduled';
    autoUnfreeze.value = settings.autoUnfreezeMinutes ?? '';
    const ignoreAfterAccept = document.getElementById('xp-ignore-after-accept');
    const boardMode = settings.ccpcBoard || { enabled: false, revealBasis: 'count', reveal: 50, revealPercent: 20 };
    ccpcBoard.checked = !!boardMode.enabled;
    revealBasis.value = ['percent', 'min'].includes(boardMode.revealBasis) ? boardMode.revealBasis : 'count';
    revealValue.value = boardMode.reveal;
    revealPercent.value = boardMode.revealPercent ?? 20;
    ignoreAfterAccept.checked = !!settings.ignoreAfterAccept;
    const syncReveal = () => {
        ccpcReveal.hidden = !ccpcBoard.checked;
        for (const input of [revealValue, revealBasis, revealPercent]) input.disabled = !ccpcBoard.checked;
        revealValue.max = revealBasis.value === 'percent' ? '100' : '100000';
        revealPercentField.hidden = revealBasis.value !== 'min';
        revealPercent.disabled ||= revealBasis.value !== 'min';
    };
    ccpcBoard.addEventListener('change', syncReveal);
    revealBasis.addEventListener('change', syncReveal);
    syncReveal();
    const publicAccess = document.getElementById('xp-public-access');
    publicAccess.checked = settings.publicAccess;
    document.getElementById('xp-replace-native').checked = settings.replaceNative;
    const showIdentity = document.getElementById('xp-show-identity');
    showIdentity.checked = settings.showIdentity;
    const ccsApi = document.getElementById('xp-ccs-api');
    ccsApi.checked = !!settings.ccsApi;
    const ccsLink = document.getElementById('xp-ccs-url');
    const autoFinalize = document.getElementById('xp-ccs-auto-finalize');
    autoFinalize.checked = !!settings.ccsAutoFinalize;
    const finalize = document.getElementById('xp-ccs-finalize');
    const ccsStatus = document.getElementById('xp-ccs-status');
    let confirmingCcs = false;
    const updateCcsLink = () => {
        document.getElementById('xp-ccs-url-wrap').hidden = !ccsApi.checked || !data.settings.ccsApi;
        document.getElementById('xp-ccs-controls').hidden = !ccsApi.checked;
        finalize.disabled = confirmingCcs || !data.settings.ccsApi || !ccsApi.checked;
        if (!data.settings.ccsApi) ccsStatus.textContent = '请先保存“开放 CCS API”设置。';
    };
    ccsApi.addEventListener('change', updateCcsLink); updateCcsLink();
    const copyCcs = document.getElementById('xp-copy-ccs-url');
    copyCcs.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(ccsLink.href); copyCcs.textContent = '已复制'; } catch { copyCcs.textContent = '请手动复制'; }
        setTimeout(() => { copyCcs.textContent = '复制链接'; }, 2000);
    });
    finalize.addEventListener('click', async () => {
        if (!confirm('确认后 CCS 结果固定，之后的成绩变更不再同步。继续？')) return;
        confirmingCcs = true;
        finalize.disabled = true;
        try {
            const response = await fetch(`${ccsLink.href.replace(/\/$/, '')}/finalize`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', credentials: 'same-origin',
            });
            const result = await response.json();
            if (!response.ok) throw new Error(result.message || '确认失败');
            ccsStatus.textContent = result.message;
        } catch (error) {
            confirmingCcs = false;
            ccsStatus.textContent = error.message || '确认失败';
            updateCcsLink();
        }
    });
    function updatePublicLink() {
        const ready = data.boardEnabled !== false && publicAccess.checked && data.settings.publicAccess;
        document.getElementById('xp-public-url-wrap').hidden = !ready;
        const unavailable = document.getElementById('xp-public-disabled');
        unavailable.hidden = ready;
        unavailable.querySelector('td span').textContent = data.boardEnabled === false ? '本场比赛未启用 XCPCIO 榜单。' : publicAccess.checked ? '请先保存“公开榜单”设置。'
            : data.settings.publicAccess ? '保存后公开链接将失效。' : '尚未公开。';
    }
    window.addEventListener('hcb:features', event => {
        if (event.detail?.features?.board === true && data.boardEnabled === false) {
            data.boardEnabled = true;
            updatePublicLink();
        }
    });
    publicAccess.addEventListener('change', updatePublicLink); updatePublicLink();
    const publicLink = document.getElementById('xp-public-url');
    const copyButton = document.getElementById('xp-copy-url');
    copyButton.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(publicLink.href); copyButton.textContent = '已复制'; } catch { copyButton.textContent = '请手动复制'; }
        setTimeout(() => { copyButton.textContent = '复制链接'; }, 2000);
    });
    const savedNotice = document.getElementById('xp-saved');
    const query = new URLSearchParams(location.search);
    savedNotice.hidden = query.get('saved') !== '1';
    if (query.has('saved')) {
        // A reload should not repeat the notice for changes made afterwards.
        query.delete('saved');
        history.replaceState(null, '', `${location.pathname}${query.toString() ? `?${query}` : ''}${location.hash}`);
    }
    let dirty = false;
    const saveHint = document.getElementById('xp-save-hint');
    const markDirty = () => {
        dirty = true; form.setAttribute('data-dirty', ''); savedNotice.hidden = true; saveHint.textContent = '有未保存的更改';
    };
    form.addEventListener('input', (event) => { if (!event.target.closest('.xp-search, .xp-value-search, .xp-filter-panel')) markDirty(); });
    form.addEventListener('change', (event) => { if (!event.target.closest('.xp-search, .xp-filter-panel')) markDirty(); });
    form.addEventListener('invalid', (event) => {
        if (event.target !== form.querySelector('input:invalid, select:invalid, textarea:invalid')) return;
        const label = event.target.getAttribute('aria-label') || event.target.labels?.[0]?.textContent.trim() || '表单';
        saveHint.textContent = label + ' · ' + event.target.validationMessage;
    }, true);
    let submitting = false;
    addEventListener('beforeunload', (event) => { if (dirty && !submitting) event.preventDefault(); });
    // Returning from a failed save through the back/forward cache: the edits are still unsaved.
    addEventListener('pageshow', () => { submitting = false; updatePublicLink(); updateCcsLink(); syncReveal(); });
    if (restored || outdated) {
        const notice = document.getElementById('xp-restored'); notice.hidden = false;
        if (outdated) {
            notice.querySelector('span').textContent = '其他页面已更新设置。当前显示最新配置，请对照旧草稿重新编辑。';
            const download = document.createElement('a');
            download.textContent = '下载旧草稿';
            download.className = 'button';
            download.download = 'xcpcio-settings-draft.json';
            download.href = URL.createObjectURL(new Blob([store.get() || '{}'], { type: 'application/json' }));
            notice.querySelector('span').after(download);
        }
        document.getElementById('xp-discard').addEventListener('click', () => { store.clear(); dirty = false; location.reload(); });
        if (restored) markDirty();
    }
    const editors = [];
    const nameKey = (name) => normalize(name);
    // Mirrors the server's save-time check so a clash is reported on the field instead of an error page.
    function checkNames() {
        const taken = new Set(['所有队伍', '主榜', '总榜'].map(nameKey));
        for (const editor of editors) {
            const key = nameKey(editor.name.value);
            editor.name.setCustomValidity(key && taken.has(key) ? '已有同名榜单，请改用不同的名称' : '');
            taken.add(key);
        }
    }
    const make = (tag, text, className) => {
        const element = document.createElement(tag);
        if (text !== undefined) element.textContent = text;
        element.className = [tag === 'button' ? 'button' : tag === 'select' ? 'select' : '', className || ''].filter(Boolean).join(' ');
        return element;
    };
    function settingsRow(label, ...controls) {
        const row = make('tr');
        const heading = make('th', label); heading.scope = 'row';
        const cell = make('td'); cell.append(...controls);
        row.append(heading, cell);
        return row;
    }
    function settingsTable(...rows) {
        const table = make('table', undefined, 'data-table xp-form-table');
        table.createTBody().append(...rows);
        return table;
    }
    function awardFields(parent, initial, includeCounts) {
        const fields = {};
        let basis = null;
        let base = null;
        let rounding = null;
        let baseWrapper = null;
        let roundingWrapper = null;
        if (includeCounts) {
            const rule = make('div', undefined, 'xp-inline-fields xp-medal-rule');
            const select = (caption, options, value) => {
                const wrapper = make('label', caption, 'xp-field');
                const element = make('select');
                for (const [optionValue, text] of options) { const option = make('option', text); option.value = optionValue; element.append(option); }
                element.value = value; element.setAttribute('aria-label', caption);
                wrapper.append(element); rule.append(wrapper);
                return [wrapper, element];
            };
            [, basis] = select('奖牌名额', [['count', '固定数量'], ['ratio', '按队伍比例（%）'], ['multiple', '金牌比例，银铜为金牌倍数']], basisValue(initial.medalBasis));
            [baseWrapper, base] = select('比例的分母', [['solved', '至少过一题的正式队'], ['submitted', '至少提交一次的正式队'], ['registered', '全部正式队']],
                ['submitted', 'registered'].includes(initial.medalBase) ? initial.medalBase : 'solved');
            [roundingWrapper, rounding] = select('取整', [['tier', '各档分别向上取整'], ['cumulative', '累计向上取整（CCPC）']],
                initial.medalRounding === 'cumulative' ? 'cumulative' : 'tier');
            parent.append(settingsRow('名额计算', rule));
        }
        const grid = make('div', undefined, 'xp-medals');
        for (const [tier, label] of [['gold', '金奖'], ['silver', '银奖'], ['bronze', '铜奖']]) {
            const group = make('div');
            for (const [key, caption, value, type] of [
                ...(includeCounts ? [[tier, `${label}名额`, initial.medals[tier], 'number']] : []),
                [`${tier}Citation`, `${label}名称`, initial[`${tier}Citation`], 'text'],
            ]) {
                const wrapper = make('label', caption);
                const input = make('input', undefined, 'textbox'); input.type = type; input.value = value;
                input.setAttribute('aria-label', caption); input.required = true;
                if (type === 'number') { input.min = '0'; input.max = '100000'; input.step = '1'; }
                else input.maxLength = 80;
                wrapper.append(input); group.append(wrapper); fields[key] = input;
            }
            grid.append(group);
        }
        parent.append(settingsRow('奖牌名称', grid));
        const checks = make('div', undefined, 'xp-checks');
        for (const [key, text] of [['medalSameScore', '并列同奖'], ['unofficialMedals', '允许打星队获奖牌'], ['firstSolve', '一血奖'], ['podiumEnabled', '奖杯'], ['unofficialFirstSolve', '允许打星选手获一血奖']]) {
            const label = make('label', undefined, 'checkbox'); const input = make('input'); input.type = 'checkbox'; input.checked = initial[key];
            input.setAttribute('aria-label', text); label.append(input, make('span', text)); checks.append(label); fields[key] = input;
        }
        parent.append(settingsRow('获奖资格', checks));
        // How medals and trophies are ranked; the trophy choices show with the trophies.
        const choices = make('div', undefined, 'xp-award-choices');
        const trophyFields = [];
        for (const [key, caption, options, trophy] of [
            ['medalRanking', '奖牌依据', [['team', '队伍名次'], ['school', '学校名次']], false],
            ['podiumBasis', '奖杯依据', [['team', '队伍名次'], ['school', '学校名次']], true],
            ['podiumTie', '奖杯并列', [['lastAccept', '最晚通过早者得'], ['shared', '共享']], true],
        ]) {
            const wrapper = make('label', caption, 'xp-field');
            const select = make('select');
            for (const [value, text] of options) { const option = make('option', text); option.value = value; select.append(option); }
            select.value = initial[key] || options[0][0];
            select.setAttribute('aria-label', caption);
            wrapper.append(select); choices.append(wrapper); fields[key] = select;
            if (trophy) trophyFields.push(wrapper);
        }
        const namesWrapper = make('label', '奖杯名称', 'xp-field');
        const names = make('input', undefined, 'textbox'); names.type = 'text'; names.maxLength = 400; names.required = true;
        names.value = (initial.podiumNames || ['冠军', '亚军', '季军']).join('、'); names.setAttribute('aria-label', '奖杯名称');
        names.dataset.list = '1';
        namesWrapper.append(names); choices.append(namesWrapper); fields.podiumNames = names; trophyFields.push(namesWrapper);
        parent.append(settingsRow('排名依据', choices));
        const quotaRow = make('div', undefined, 'xp-inline-fields');
        let quotaInputs = [];
        const readQuotas = () => quotaInputs.map(input => Number(input.value));
        const renderQuotas = (counts) => {
            quotaRow.replaceChildren();
            quotaInputs = names.value.trim().split(/[、,，;；\s]+/).filter(Boolean).map((name, index) => {
                const caption = name + '奖杯数量';
                const label = make('label', caption, 'xp-field');
                const input = make('input', undefined, 'textbox');
                input.type = 'number'; input.required = true; input.min = '0'; input.max = '100000'; input.step = '1';
                input.value = String(counts[index] ?? 1); input.disabled = names.disabled;
                input.setAttribute('aria-label', caption);
                label.append(input); quotaRow.append(label);
                return input;
            });
        };
        renderQuotas(initial.podiumCounts || []);
        names.addEventListener('change', () => renderQuotas(readQuotas()));
        const quotaSetting = settingsRow('奖杯数量', quotaRow);
        parent.append(quotaSetting); trophyFields.push(quotaSetting);
        // ICPC World Finals Honors: the last place of each tier.
        const honors = initial.honors || { enabled: false, highest: 25, high: 50, standard: 100 };
        const honorsRow = make('div', undefined, 'xp-inline-fields xp-honors');
        const honorsCheck = make('label', undefined, 'checkbox');
        const honorsEnabled = make('input'); honorsEnabled.type = 'checkbox'; honorsEnabled.checked = !!honors.enabled;
        honorsEnabled.setAttribute('aria-label', 'Honors');
        honorsCheck.append(honorsEnabled, make('span', 'Honors（按 WF place）'));
        honorsRow.append(honorsCheck);
        const honorsPlaces = {};
        for (const [key, caption] of [['highest', 'Highest Honors 至第'], ['high', 'High Honors 至第'], ['standard', 'Honors 至第']]) {
            const wrapper = make('label', caption, 'xp-field');
            const input = make('input', undefined, 'textbox'); input.type = 'number'; input.min = '1'; input.max = '100000'; input.step = '1'; input.required = true;
            input.value = String(honors[key]); input.setAttribute('aria-label', caption);
            wrapper.append(input); honorsRow.append(wrapper); honorsPlaces[key] = { wrapper, input };
        }
        parent.append(settingsRow('荣誉奖', honorsRow));
        const syncHonors = () => {
            for (const { wrapper, input } of Object.values(honorsPlaces)) {
                wrapper.hidden = !honorsEnabled.checked;
                input.disabled = wrapper.hidden || honorsEnabled.disabled;
            }
        };
        honorsEnabled.addEventListener('change', syncHonors); syncHonors();
        const readHonors = () => ({ enabled: honorsEnabled.checked, ...Object.fromEntries(Object.entries(honorsPlaces).map(([key, { input }]) => [key, input.disabled ? honors[key] : Number(input.value)])) });
        const syncTrophies = () => {
            for (const wrapper of trophyFields) {
                wrapper.hidden = !fields.podiumEnabled.checked;
                for (const input of wrapper.querySelectorAll('input, select')) {
                    input.disabled = wrapper.hidden || fields.podiumEnabled.disabled;
                }
            }
        };
        fields.podiumEnabled.addEventListener('change', syncTrophies); syncTrophies();
        if (basis) {
            const counts = Object.fromEntries(medals.map((key) => [key, fields[key]]));
            for (const input of Object.values(counts)) {
                const unit = make('small', '', 'xp-medal-unit'); input.closest('label').firstChild?.after?.(unit);
            }
            setFixed(counts, initial.medalFixed);
            const sync = () => { applyBasis(counts, basis.value); syncMedalRule(basis.value, baseWrapper, roundingWrapper); };
            basis.addEventListener('change', sync); sync();
        }
        return {
            read: () => ({ ...(includeCounts ? { medals: Object.fromEntries(medals.map((key) => [key, Number(fields[key].value)])),
                medalBasis: basis.value, medalBase: base.value, medalRounding: rounding.value,
                medalFixed: readFixed(Object.fromEntries(medals.map((key) => [key, fields[key]]))) } : {}),
                ...Object.fromEntries(Object.entries(fields).filter(([key]) => !medals.includes(key)).map(([key, input]) => [key,
                    input.type === 'checkbox' ? input.checked : input.dataset.list ? input.value.split(/[、,，;；\s]+/).filter(Boolean) : input.value.trim()])),
                ...(fields.podiumEnabled.checked ? { podiumCounts: readQuotas() } : {
                    podiumNames: initial.podiumNames || ['冠军', '亚军', '季军'], podiumCounts: initial.podiumCounts || [1, 1, 1],
                }),
                honors: readHonors() }),
            set: (values) => {
                for (const [key, input] of Object.entries(fields)) {
                    const value = medals.includes(key) ? values.medals[key] : values[key];
                    if (value === undefined) continue;
                    if (input.type === 'checkbox') input.checked = value; else input.value = Array.isArray(value) ? value.join('、') : value;
                    input.dispatchEvent(new Event('change'));
                }
                if (values.podiumCounts) renderQuotas(values.podiumCounts);
                if (values.honors) {
                    honorsEnabled.checked = !!values.honors.enabled;
                    for (const [key, { input }] of Object.entries(honorsPlaces)) if (values.honors[key]) input.value = String(values.honors[key]);
                    syncHonors();
                }
                if (base && values.medalBase) base.value = values.medalBase;
                if (rounding && values.medalRounding) rounding.value = values.medalRounding;
                if (basis && values.medalFixed) setFixed(Object.fromEntries(medals.map((key) => [key, fields[key]])), values.medalFixed);
                if (basis && values.medalBasis) { basis.value = values.medalBasis; basis.dispatchEvent(new Event('change')); }
            },
            disable: (disabled) => {
                for (const input of [...Object.values(fields), ...quotaInputs, ...basis ? [basis, base, rounding] : [], honorsEnabled, ...Object.values(honorsPlaces).map(({ input }) => input),
                    ...medals.map((key) => fields[key]?.fixedSelect).filter(Boolean)]) input.disabled = disabled;
                syncHonors(); syncTrophies();
            },
        };
    }
    const defaultAwardEditor = awardFields(document.getElementById('xp-default-award-options'), settings, false);
    const specialEditors = [];
    const awardEditors = new Map();
    function describeAwards(id, editor) {
        if (id === 'all') { editor.summary.textContent = '配置奖项'; return; }
        const rules = editor.read();
        const configured = rules.firstSolve || rules.podiumEnabled || rules.honors.enabled
            || Object.values(rules.medals).some(n => n > 0) || specialEditors.some(e => e.board.value === id);
        editor.summary.textContent = configured ? '配置奖项 · 已设置' : '配置奖项 · 未设置，本榜不发奖';
    }
    function refreshAwardStatus() {
        for (const [id, editor] of awardEditors) describeAwards(id, editor);
    }
    function refreshAwardEditors() {
        const boards = [{ id: 'all', name: '主榜' },
            ...editors.map((editor) => ({ id: `manual-${editor.board.id}`, name: editor.name.value.trim() || '未命名分榜', medals: editor.board.medals }))];
        const target = document.getElementById('xp-board-awards');
        target.replaceChildren();
        for (const board of boards) {
            let editor = awardEditors.get(board.id);
            if (!editor) {
                const saved = settings.boardAwards?.[board.id] || (board.medals ? { ...settings, medals: board.medals } : null);
                const card = make('details', undefined, 'xp-board'); const summary = make('summary'); card.append(summary);
                const label = make('label', undefined, 'checkbox'); const enabled = make('input'); enabled.type = 'checkbox'; enabled.checked = board.id !== 'all' || !!saved;
                label.append(enabled, make('span', '单独设置此榜奖项'));
                if (board.id === 'all') card.append(label);
                else card.append(make('p', '独立设置本榜奖项。名额为 0 且未开启其他奖项时不发奖。', 'supplementary'));
                const options = settingsTable(); const body = options.tBodies[0]; card.append(options);
                const initial = saved || { ...settings, ...defaultAwardEditor.read(), ...defaultMedalRule(), medals: Object.fromEntries(medals.map((key) => [key, Number(root.querySelector(`[data-medal="${key}"]`).value)])) };
                const fields = awardFields(body, saved || board.id === 'all' ? initial : {
                    ...initial, medals: { gold: 0, silver: 0, bronze: 0 }, medalBasis: 'count',
                    medalFixed: { gold: false, silver: false, bronze: false }, podiumEnabled: false,
                    firstSolve: false, honors: { ...initial.honors, enabled: false },
                }, true);
                const toggle = () => { options.hidden = !enabled.checked; fields.disable(!enabled.checked); };
                enabled.addEventListener('change', () => {
                    if (enabled.checked && !saved) fields.set({ ...defaultAwardEditor.read(), ...defaultMedalRule(), medals: Object.fromEntries(medals.map((key) => [key, Number(root.querySelector(`[data-medal="${key}"]`).value)])) });
                    toggle();
                }); toggle();
                editor = { card, summary, enabled, read: fields.read }; awardEditors.set(board.id, editor);
                card.addEventListener('input', () => describeAwards(board.id, editor));
            }
            describeAwards(board.id, editor);
            editor.enabled.setAttribute('aria-label', `单独设置${board.name}奖项`);
            target.append(settingsRow(board.name, editor.card));
        }
    }
    function readBoardAwards() {
        const result = { ...settings.boardAwards };
        for (const [id, editor] of awardEditors) {
            if (editor.enabled.checked) result[id] = editor.read(); else delete result[id];
        }
        const manualIds = new Set(editors.map((editor) => `manual-${editor.board.id}`));
        for (const id of Object.keys(result)) if (id.startsWith('manual-') && !manualIds.has(id)) delete result[id];
        return result;
    }
    function editorField(caption, control) {
        const label = make('label', caption, 'xp-field');
        label.append(control);
        return label;
    }
    const teamById = new Map(teams.map((team) => [team.team_id, team]));
    const searchMembers = createMemberSearch(teams);
    const fieldChoices = new Map();
    const collator = new Intl.Collator('zh-CN');
    function optionsFor(field) {
        if (!fieldChoices.has(field)) {
            const values = new Set(teams.flatMap(team => fieldValues(team, field)).filter(Boolean));
            fieldChoices.set(field, [...values].sort(collator.compare));
        }
        return fieldChoices.get(field);
    }
    function addBoard(board) {
        const card = make('div', undefined, 'xp-board section__body');
        const title = make('div', undefined, 'xp-line xp-board-header');
        const name = make('input', undefined, 'textbox xp-board-title');
        name.type = 'text'; name.required = true; name.maxLength = 64;
        name.placeholder = '例如：新生榜'; name.setAttribute('aria-label', '分榜名称'); name.value = board.name;
        const remove = make('button', '删除分榜', 'xp-delete xc-danger'); remove.type = 'button';
        const editor = { board, card, name };
        remove.addEventListener('click', () => {
            const label = name.value.trim() || '未命名分榜';
            if (selected.size && !confirm(`删除“${label}”及其 ${selected.size} 名成员？保存后生效。`)) return;
            const index = editors.indexOf(editor);
            editors.splice(index, 1); card.remove(); markDirty(); updateAddButton(); checkNames(); refreshAwardEditors(); refreshSpecialBoards();
            (editors[index]?.name || editors[index - 1]?.name || addButton).focus();
        });
        const nameLabel = make('label', '分榜名称');
        nameLabel.append(name);
        title.append(nameLabel, remove);
        const details = make('details', undefined, 'xp-member-picker'); details.open = !board.name;
        const summary = make('summary');
        // Members who left the contest are dropped on save; say so instead of listing them as choices.
        const stale = board.teamIds.filter((id) => !teamById.has(id));
        let selected = new Set(board.teamIds.filter((id) => teamById.has(id)));
        let matches = teams;
        editor.hasMember = id => selected.has(id);
        const updateSummary = () => {
            summary.textContent = `选择成员（已选 ${selected.size} 人）`;
            for (const special of specialEditors) if (special.board.value === 'manual-' + board.id) special.validate();
        };
        updateSummary();
        const search = make('input', undefined, 'textbox xp-search'); search.type = 'search'; search.placeholder = '搜索姓名、学校、用户 ID 或其他字段'; search.setAttribute('aria-label', '搜索参赛选手');
        const filterPanel = make('div', undefined, 'xp-filter-panel');
        const filterHeader = make('div', undefined, 'xp-line');
        const modeLabel = make('label', '组合条件');
        const mode = make('select'); mode.setAttribute('aria-label', '组合条件');
        for (const [value, text] of [['all', '满足全部条件'], ['any', '满足任一条件']]) { const option = make('option', text); option.value = value; mode.append(option); }
        modeLabel.append(mode);
        const addFilter = make('button', '＋ 添加筛选条件'); addFilter.type = 'button';
        const onlySelected = make('input'); onlySelected.type = 'checkbox';
        const onlySelectedLabel = make('label', undefined, 'checkbox'); onlySelectedLabel.append(onlySelected, document.createTextNode('只看已选成员'));
        const clearFilters = make('button', '重置筛选'); clearFilters.type = 'button';
        filterHeader.append(onlySelectedLabel, addFilter, modeLabel, clearFilters);
        const conditions = make('div'); const filters = [];
        const filterCount = make('p', undefined, 'xp-muted'); filterCount.setAttribute('aria-live', 'polite');
        filterPanel.append(filterHeader, conditions, filterCount);
        const list = make('div', undefined, 'xp-members');
        list.setAttribute('role', 'group'); list.setAttribute('aria-label', '分榜候选成员');
        const inputs = new Map();
        const bulkButtons = [];
        const emptyList = make('p', '没有匹配的选手，请调整筛选条件。', 'xp-empty');
        function mountList() {
            if (!details.open || emptyList.isConnected) return;
            const rows = document.createDocumentFragment();
            for (const team of teams) {
                const label = make('label', undefined, 'checkbox xp-member');
                const input = make('input'); input.type = 'checkbox'; input.checked = selected.has(team.team_id); input.value = team.team_id;
                const description = `${team.organization || '未填写学校'} · ID ${team.team_id} · ${team.group.includes('official') ? '正式' : '非正式'}`;
                input.setAttribute('aria-label', `${team.name} · ${description}`);
                const info = make('span', undefined, 'xp-member-info');
                info.append(make('strong', team.name), make('span', description, 'xp-muted'));
                label.append(input, info); rows.append(label);
                inputs.set(team.team_id, { label, input });
            }
            list.append(rows, emptyList);
            applyFilters();
        }
        // Membership and validation work even when the list has never been expanded.
        // A contest with 800 competitors and 20 boards should not create 16,000 checkboxes.
        details.addEventListener('toggle', mountList);
        list.addEventListener('change', ({ target }) => {
            const id = target.value;
            if (target.checked) selected.add(id); else selected.delete(id);
            undo.disabled = true;
            updateSummary();
            if (onlySelected.checked) {
                const index = matches.findIndex(team => team.team_id === id);
                applyFilters();
                if (!target.checked) {
                    const next = matches[index] || matches[index - 1];
                    (next ? inputs.get(next.team_id).input : onlySelected).focus();
                }
            }
        });
        function applyFilters() {
            matches = searchMembers({ query: search.value, mode: mode.value, rules: filters.map((filter) => filter.read()) });
            if (onlySelected.checked) matches = matches.filter((team) => selected.has(team.team_id));
            const ids = new Set(matches.map((team) => team.team_id));
            for (const [id, entry] of inputs) {
                const hidden = !ids.has(id);
                if (entry.label.hidden !== hidden) entry.label.hidden = hidden;
            }
            filterCount.textContent = `当前匹配 ${matches.length} 人 / 共 ${teams.length} 人`;
            emptyList.hidden = matches.length > 0;
            clearFilters.disabled = !filters.length && !search.value && !onlySelected.checked;
            modeLabel.hidden = filters.length < 2;
            for (const [button, title] of bulkButtons) {
                button.textContent = `${title}（${matches.length}）`;
                button.disabled = !matches.length;
            }
        }
        clearFilters.addEventListener('click', () => {
            search.value = ''; onlySelected.checked = false; mode.value = 'all';
            filters.length = 0; conditions.replaceChildren(); applyFilters(); search.focus();
        });
        details.addEventListener('keydown', event => {
            if (event.key === 'Enter' && !event.isComposing && event.target.matches('.xp-search,.xp-value-search,.xp-filter-text')) event.preventDefault();
        });
        function addCondition() {
            const row = make('div', undefined, 'xp-filter-row');
            const field = make('select'); field.setAttribute('aria-label', '筛选字段');
            for (const definition of filterFields) { const option = make('option', definition.label); option.value = definition.key; field.append(option); }
            const operator = make('select'); operator.setAttribute('aria-label', '匹配方式');
            for (const [value, text] of [['is', '属于选中值'], ['not', '排除选中值'], ['contains', '包含关键词'], ['empty', '未填写'], ['not-empty', '已填写']]) {
                const option = make('option', text); option.value = value; operator.append(option);
            }
            const values = make('div', undefined, 'xp-filter-values'); values.setAttribute('role', 'group'); values.setAttribute('aria-label', '筛选取值');
            const valueSearch = make('input', undefined, 'textbox xp-value-search'); valueSearch.type = 'search'; valueSearch.placeholder = '搜索取值，可勾选多个'; valueSearch.setAttribute('aria-label', '搜索筛选取值');
            const valueOptions = make('div', undefined, 'xp-value-options');
            const valueCount = make('p', undefined, 'xp-muted xp-value-count');
            const noValues = make('p', '没有匹配的取值', 'xp-muted xp-value-empty');
            const selectedValues = new Set();
            const valueLabels = new Map();
            values.append(valueSearch, valueOptions, valueCount);
            const text = make('input', undefined, 'textbox xp-filter-text'); text.type = 'text'; text.placeholder = '多个值用逗号分隔'; text.setAttribute('aria-label', '筛选关键词');
            const remove = make('button', '删除条件', 'xp-delete'); remove.type = 'button';
            const filter = { read: () => ({
                field: field.value, operator: operator.value,
                values: values.hidden ? text.value.split(/[,，;；\n]/).map((value) => value.trim()).filter(Boolean) : [...selectedValues],
            }) };
            function filterValues() {
                const keyword = normalize(valueSearch.value);
                let count = 0;
                for (const [option, value] of valueLabels) {
                    option.hidden = !value.includes(keyword);
                    if (!option.hidden) count++;
                }
                noValues.hidden = count > 0;
            }
            valueSearch.addEventListener('input', filterValues);
            function updateValues(reset = false) {
                const categorical = !['name', 'username', 'id'].includes(field.value);
                const empty = ['empty', 'not-empty'].includes(operator.value);
                values.hidden = empty || !categorical || operator.value === 'contains';
                text.hidden = empty || !values.hidden;
                if (reset) {
                    valueOptions.replaceChildren(); valueLabels.clear(); selectedValues.clear(); text.value = ''; valueSearch.value = '';
                    for (const value of categorical ? optionsFor(field.value) : []) {
                        const label = make('label', undefined, 'checkbox'); const input = make('input'); input.type = 'checkbox'; input.value = value;
                        input.addEventListener('change', () => {
                            if (input.checked) selectedValues.add(value); else selectedValues.delete(value);
                            valueCount.textContent = `已选 ${selectedValues.size} 个值，可连续点选`;
                            applyFilters();
                        });
                        valueLabels.set(label, normalize(value));
                        label.append(input, make('span', value)); valueOptions.append(label);
                    }
                    valueOptions.append(noValues); valueCount.textContent = '可勾选多个值'; filterValues();
                }
                applyFilters();
            }
            field.addEventListener('change', () => { operator.value = ['name', 'username', 'id'].includes(field.value) ? 'contains' : 'is'; updateValues(true); });
            operator.addEventListener('change', () => updateValues());
            text.addEventListener('input', applyFilters);
            remove.addEventListener('click', () => { filters.splice(filters.indexOf(filter), 1); row.remove(); applyFilters(); addFilter.focus(); });
            filters.push(filter); row.append(field, operator, values, text, remove); conditions.append(row); updateValues(true);
            field.focus();
        }
        addFilter.addEventListener('click', addCondition); mode.addEventListener('change', applyFilters); onlySelected.addEventListener('change', applyFilters); search.addEventListener('input', applyFilters);
        const bulk = make('div', undefined, 'xp-line xp-bulk');
        const undo = make('button', '撤销批量操作'); undo.type = 'button'; undo.disabled = true;
        let beforeBulk;
        const show = () => {
            for (const [id, entry] of inputs) entry.input.checked = selected.has(id);
            updateSummary(); markDirty();
            if (onlySelected.checked) applyFilters();
        };
        for (const [operation, title] of [['add', '勾选筛选结果'], ['remove', '取消勾选筛选结果'], ['replace', '替换为筛选结果']]) {
            const button = make('button', title); button.type = 'button';
            button.addEventListener('click', () => {
                beforeBulk = selected; undo.disabled = false;
                selected = bulkSelection(selected, matches, operation); show();
            }); bulk.append(button); bulkButtons.push([button, title]);
        }
        undo.addEventListener('click', () => { selected = beforeBulk; undo.disabled = true; show(); });
        bulk.append(undo);
        if (stale.length) card.append(make('blockquote', `${stale.length} 名成员已不在参赛名单（ID ${stale.join(', ')}），保存后将从此分榜移除。`, 'warn'));
        details.append(summary, search, filterPanel, bulk, list); card.append(title, details); container.append(card); mountList();
        editor.read = () => ({ id: board.id, name: name.value.trim(), teamIds: [...selected], ...(board.identityOnly ? { identityOnly: true } : {}) });
        editors.push(editor); name.addEventListener('input', () => { checkNames(); refreshAwardEditors(); });
    }
    const addButton = document.getElementById('xp-add');
    function updateAddButton() {
        document.getElementById('xp-no-boards').hidden = editors.length > 0;
        addButton.disabled = editors.filter(e => !e.board.id.startsWith('legacy-')).length >= 50;
        document.getElementById('xp-add-limit').hidden = !addButton.disabled;
    }
    for (const board of settings.manualBoards) addBoard(board);
    refreshAwardEditors();
    checkNames();
    updateAddButton();
    function randomBoardId() {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID().slice(0, 8);
        if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
            return [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, '0')).join('');
        }
        return Math.random().toString(36).slice(2, 10).padEnd(8, '0');
    }
    addButton.addEventListener('click', () => {
        if (editors.filter(e => !e.board.id.startsWith('legacy-')).length >= 50) return;
        addBoard({ id: `g-${randomBoardId()}`, name: '', teamIds: [] });
        editors.at(-1).name.focus(); markDirty(); updateAddButton(); refreshAwardEditors(); refreshSpecialBoards();
    });
    // 特别奖: a name, how the winner is found, and on which board.
    const specialKinds = [['rank', '分榜名次'], ['lastAccept', '最晚通过'], ['lastSolver', '有过题的最后几名'], ['firstSolution', '全场首个通过'],
        ['honorable', '其余过题队伍'], ['manual', '指定队伍']];

    const specialList = document.getElementById('xp-specials');
    const addSpecialButton = document.getElementById('xp-add-special');
    const teamLabel = (team) => `${team.name}${team.organization && team.organization !== '未填写学校' ? ` · ${team.organization}` : ''}`;
    const teamChoices = make('datalist');
    teamChoices.id = 'xp-special-team-choices';
    for (const team of teams) teamChoices.append(new Option(teamLabel(team), `${teamLabel(team)} #${team.team_id}`));
    specialList.after(teamChoices);
    function boardChoices() {
        return [{ id: 'all', name: '主榜' },
            ...editors.map((editor) => ({ id: `manual-${editor.board.id}`, name: editor.name.value.trim() || '未命名分榜' }))];
    }
    function refreshSpecialBoards() {
        const choices = boardChoices();
        for (const editor of specialEditors) {
            const current = editor.board.value || editor.award.board;
            editor.board.replaceChildren(...choices.map((board) => new Option(board.name, board.id, false, board.id === current)));
            // Preserve the selection even if a switch disabled the board, or saving should remove the award.
            if (current && !choices.some((board) => board.id === current)) {
                const label = current.startsWith('manual-') ? '分榜已删除，保存后移除此奖' : '所选分榜当前不可用';
                editor.board.add(new Option(label, current, false, true));
            }
            editor.validate();
        }
    }
    function addSpecial(award) {
        const card = make('div', undefined, 'xp-board xp-special-card');
        const head = make('div', undefined, 'xp-line xp-board-header');
        const name = make('input', undefined, 'textbox xp-board-title');
        name.type = 'text'; name.required = true; name.maxLength = 40; name.value = award.name;
        name.placeholder = '最佳女队'; name.setAttribute('aria-label', '特别奖名称');
        const kind = make('select'); kind.setAttribute('aria-label', '获奖方式');
        for (const [value, text] of specialKinds) kind.append(new Option(text, value, false, value === award.kind));
        const remove = make('button', '删除', 'xp-delete'); remove.type = 'button';
        head.append(editorField('特别奖名称', name), editorField('获奖方式', kind), remove);
        const rule = make('div', undefined, 'xp-line');
        const board = make('select'); board.setAttribute('aria-label', '榜单');
        const rankLabel = make('label', undefined, 'xp-inline');
        const rank = make('input', undefined, 'textbox xp-rank'); rank.type = 'number'; rank.min = '1'; rank.max = '1000'; rank.step = '1'; rank.value = String(award.rank || 1);
        rank.setAttribute('aria-label', '名次');
        rankLabel.append('第', rank, '名');
        const unofficial = make('input'); unofficial.type = 'checkbox'; unofficial.checked = !!award.unofficial;
        const ties = make('input'); ties.type = 'checkbox'; ties.checked = award.ties !== false;
        const unofficialLabel = make('label', undefined, 'checkbox'); unofficialLabel.append(unofficial, make('span', '打星队伍可获'));
        const tiesLabel = make('label', undefined, 'checkbox'); tiesLabel.append(ties, make('span', '并列同奖'));
        const countLabel = make('label', undefined, 'xp-inline');
        const count = make('input', undefined, 'textbox xp-rank'); count.type = 'number'; count.min = '1'; count.max = '10'; count.step = '1'; count.value = String(award.count || 1);
        count.setAttribute('aria-label', '获奖队数');
        countLabel.append(count, '队');
        rule.append(board, rankLabel, countLabel, unofficialLabel, tiesLabel);
        // Conditions: enough teams on the board, a standing no lower than a medal line, no medal of its own.
        const conditions = make('div', undefined, 'xp-line');
        const minLabel = make('label', undefined, 'xp-inline');
        const minTeams = make('input', undefined, 'textbox xp-rank'); minTeams.type = 'number'; minTeams.min = '0'; minTeams.max = '100000'; minTeams.step = '1';
        minTeams.value = String(award.minTeams || 0); minTeams.setAttribute('aria-label', '榜上至少队数');
        minLabel.append('榜上至少', minTeams, '队');
        const solvedLabel = make('label', undefined, 'xp-inline');
        const minSolved = make('input', undefined, 'textbox xp-rank'); minSolved.type = 'number'; minSolved.min = '1'; minSolved.max = '1000'; minSolved.step = '1';
        minSolved.value = String(award.minSolved || 1); minSolved.setAttribute('aria-label', '至少通过题数');
        solvedLabel.append('至少通过', minSolved, '题');
        const floor = make('select'); floor.setAttribute('aria-label', '成绩线');
        for (const [value, text] of [['none', '成绩不限'], ['gold', '不低于金奖末位'], ['silver', '不低于银奖末位'], ['bronze', '不低于铜奖末位']]) {
            floor.append(new Option(text, value, false, value === (award.floor || 'none')));
        }
        const excludeMedalists = make('input'); excludeMedalists.type = 'checkbox'; excludeMedalists.checked = !!award.excludeMedalists;
        const excludeLabel = make('label', undefined, 'checkbox'); excludeLabel.append(excludeMedalists, make('span', '不含获奖牌队伍'));
        conditions.append(minLabel, solvedLabel, floor, excludeLabel);
        // 指定队伍: chosen from the participants by name or school.
        const picked = new Set(award.teamIds || []);
        const pick = make('div', undefined, 'xp-line xp-special-teams');
        const chips = make('div', undefined, 'xp-chips');
        const search = make('input', undefined, 'textbox xp-search'); search.type = 'search'; search.placeholder = '队伍名称或学校';
        search.setAttribute('aria-label', '添加获奖队伍');
        search.setAttribute('list', teamChoices.id);
        const renderChips = () => {
            chips.replaceChildren(...[...picked].map((id) => {
                const team = teamById.get(id);
                const label = team ? teamLabel(team) : `当前参赛名单中无队伍 #${id}`;
                const chip = make('span', label, 'xp-chip');
                const drop = make('button', '×', 'xp-chip-remove'); drop.type = 'button'; drop.setAttribute('aria-label', `移除${team?.name ?? id}`);
                drop.addEventListener('click', () => { picked.delete(id); renderChips(); markDirty(); validate(); });
                chip.append(drop);
                return chip;
            }));
        };
        const validate = () => {
            const selected = editors.find(e => 'manual-' + e.board.id === board.value);
            const outside = selected && [...picked].some(id => !selected.hasMember(id));
            search.setCustomValidity(kind.value !== 'manual' ? '' : !picked.size ? '请指定获奖队伍' : outside ? '获奖队伍须属于所选分榜' : '');
            search.disabled = picked.size >= 100 && !outside;
            search.placeholder = picked.size >= 100 ? '已选满 100 支队伍' : '队伍名称或学校';
        };
        search.addEventListener('change', () => {
            const id = /#(-?\d+)$/.exec(search.value)?.[1];
            if (id && teamById.has(id) && picked.size < 100) { picked.add(id); search.value = ''; renderChips(); markDirty(); validate(); }
        });
        pick.append(chips, search);
        const ruleRow = settingsRow('规则', rule), conditionsRow = settingsRow('参选条件', conditions), pickRow = settingsRow('获奖队伍', pick);
        card.append(settingsTable(settingsRow('奖项', head), ruleRow, conditionsRow, pickRow));
        const counted = () => ['lastAccept', 'lastSolver'].includes(kind.value);
        const editor = { award, card, board, validate, read: () => ({
            id: award.id, name: name.value.trim(), kind: kind.value, board: board.value || 'all', rank: kind.value === 'rank' ? Number(rank.value) : 1,
            teamIds: kind.value === 'manual' ? [...picked] : [], unofficial: kind.value !== 'manual' && unofficial.checked, ties: ties.checked,
            count: counted() ? Math.min(10, Math.max(1, Number(count.value) || 1)) : 1, minTeams: kind.value === 'manual' ? 0 : Math.max(0, Number(minTeams.value) || 0),
            minSolved: kind.value === 'manual' ? 1 : Math.min(1000, Math.max(1, Number(minSolved.value) || 1)),
            floor: kind.value === 'manual' ? 'none' : floor.value, excludeMedalists: !['manual', 'honorable'].includes(kind.value) && excludeMedalists.checked,
        }) };
        const layout = () => {
            const manual = kind.value === 'manual';
            unofficialLabel.hidden = tiesLabel.hidden = manual;
            conditionsRow.hidden = manual; pickRow.hidden = !manual;
            rankLabel.hidden = kind.value !== 'rank';
            countLabel.hidden = !counted();
            excludeLabel.hidden = kind.value === 'honorable';
            rank.disabled = rankLabel.hidden;
            count.disabled = countLabel.hidden;
            for (const field of [minSolved, minTeams, floor]) field.disabled = manual;
            rank.required = kind.value === 'rank';
            validate();
        };
        board.addEventListener('change', () => { validate(); refreshAwardStatus(); });
        kind.addEventListener('change', layout);
        remove.addEventListener('click', () => {
            specialEditors.splice(specialEditors.indexOf(editor), 1); card.remove(); markDirty(); updateSpecialButton();
        });
        specialEditors.push(editor);
        specialList.append(card);
        refreshSpecialBoards();
        renderChips();
        layout();
        return editor;
    }
    function updateSpecialButton() {
        document.getElementById('xp-no-specials').hidden = specialEditors.length > 0;
        addSpecialButton.disabled = specialEditors.length >= 20;
        refreshAwardStatus();
    }
    for (const award of settings.specialAwards || []) addSpecial(award);
    updateSpecialButton();
    addSpecialButton.addEventListener('click', () => {
        if (specialEditors.length >= 20) return;
        const editor = addSpecial({ id: `s-${randomBoardId()}`, name: '', kind: 'rank', board: 'all', rank: 1, teamIds: [], unofficial: false, ties: true,
            count: 1, minTeams: 0, minSolved: 1, floor: 'none', excludeMedalists: false });
        editor.card.querySelector('input').focus(); markDirty(); updateSpecialButton();
    });
    specialList.closest('form').addEventListener('input', (event) => { if (event.target.classList.contains('xp-board-title') && !event.target.closest('.xp-special-card')) refreshSpecialBoards(); });
    const submit = form.querySelector('button[type=submit]');
    const reload = document.getElementById('xp-reload');
    reload.addEventListener('click', () => {
        if (!confirm('重新加载会丢弃本页未保存的输入，确认继续？')) return;
        dirty = false; form.removeAttribute('data-dirty');
        store.clear();
        location.reload();
    });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (submitting) return;
        submitting = true;
        const payload = document.getElementById('xp-payload');
        payload.value = JSON.stringify({
            baseVersion: data.baseVersion, versions: data.versions, unfreezePolicy: policy.value,
            medals: Object.fromEntries(medals.map((key) => [key, Number(root.querySelector(`[data-medal="${key}"]`).value)])),
            ...defaultMedalRule(),
            tieBreak: tieBreak.value,
            ccpcBoard: ccpcBoard.checked ? { enabled: true, revealBasis: revealBasis.value, reveal: Number(revealValue.value),
                revealPercent: revealPercent.disabled ? boardMode.revealPercent ?? 20 : Number(revealPercent.value) } : { ...boardMode, enabled: false },
            ignoreAfterAccept: ignoreAfterAccept.checked,
            autoUnfreezeMinutes: autoUnfreeze.value === '' ? null : Number(autoUnfreeze.value),
            manualOnly: true,
            ...defaultAwardEditor.read(),
            boardAwards: readBoardAwards(),
            publicAccess: publicAccess.checked,
            replaceNative: document.getElementById('xp-replace-native').checked,
            showIdentity: showIdentity.checked,
            ccsApi: ccsApi.checked,
            ccsAutoFinalize: autoFinalize.checked,
            manualBoards: editors.map((editor) => editor.read()),
            specialAwards: specialEditors.map((editor) => editor.read()),
        });
        store.set(payload.value);
        submit.disabled = true;
        form.inert = true;
        saveHint.textContent = '保存中…';
        try {
            const response = await fetch(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)), headers: { Accept: 'application/json' } });
            const result = await response.clone().json().catch(() => null);
            const target = result?.url || response.url;
            const saved = new URL(target, location.href);
            if (!response.ok || result?.error || saved.origin !== location.origin || saved.pathname !== location.pathname || saved.searchParams.get('saved') !== '1') {
                const message = result?.error?.message || result?.error;
                throw new Error(typeof message === 'string' ? message : response.status === 409 ? '其他管理员已修改设置，请重新加载后核对。' : '请检查登录状态或配置后重试。');
            }
            store.clear();
            dirty = false; form.removeAttribute('data-dirty');
            location.assign(saved.href + location.hash);
        } catch (error) {
            form.inert = false;
            submitting = false;
            submit.disabled = false;
            submit.textContent = '重试保存';
            saveHint.textContent = '保存失败，输入已保留。' + error.message;
            reload.hidden = false;
        }
    });
}
