// CSVs and CDP use the server-rendered result, even when the browser restores unsent filters on Back.
const form = document.getElementById('results-filters');
const source = document.getElementById('results-export-source');
if (form && source) {
    const filters = [...form.querySelectorAll('select')].map(select => ({
        select, applied: [...select.options].find(option => option.defaultSelected) || select.options[0],
    }));
    const applied = name => filters.find(entry => entry.select.name === name).applied.text;
    const exports = [...document.querySelectorAll('[data-results-export]')].map(link => [link, link.getAttribute('href')]);
    const bundle = document.getElementById('bundle-preview');
    const details = document.getElementById('bundle-details');
    let generation = 0;
    bundle?.addEventListener('click', async () => {
        const request = ++generation;
        bundle.disabled = true;
        details.hidden = false;
        details.textContent = '正在核对全场成绩版本与归档权限…';
        try {
            const result = await fetch(bundle.dataset.base + '/bundle', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({
                    action:'preview', source:bundle.dataset.source,
                    choice: {
                        code: !!document.getElementById('bundle-code')?.checked,
                        dq: !!document.getElementById('bundle-dq')?.checked,
                        recordings: false,
                    },
                }),
            });
            const data = await result.json();
            if (generation !== request) return;
            if (!result.ok || !data.id) throw Error('请刷新成绩页面后重新预览。');
            const download = document.createElement('a');
            download.className = 'button primary';
            download.textContent = '确认并下载 ZIP';
            download.href = bundle.dataset.base + '/export/bundle?source=' + encodeURIComponent(data.id);
            const note = document.createElement('p');
            note.textContent = (data.final ? '最终成绩' : '暂定成绩') + ' · 全场 ' + data.teams + ' 队 · ' + data.boards
                + ' 个榜单。含成绩快照、获奖名单、CDP 和校验清单。'
                + (data.included.length ? '含受限内容（' + data.included.join('、') + '），请勿公开转发。' : '')
                + '请在 10 分钟内下载。';
            details.replaceChildren(note, download);
        } catch {
            if (generation === request) details.textContent = '未能生成归档预览，请刷新后核对权限和成绩版本。';
        } finally {
            if (generation === request) bundle.disabled = false;
        }
    });
    function sync() {
        const pending = filters.some(({ select, applied }) => select.value !== applied.value);
        if (bundle) {
            generation++;
            bundle.disabled = pending;
            details.hidden = true;
            details.replaceChildren();
        }
        source.textContent = pending ? '筛选条件已修改，请先应用再下载。'
            : '导出 ' + applied('board') + ' · ' + applied('after') + ' 的完整成绩、获奖名单或滚榜包。';
        for (const [link, url] of exports) {
            if (pending) {
                link.removeAttribute('href');
                link.setAttribute('aria-disabled', 'true');
            } else {
                link.setAttribute('href', url);
                link.removeAttribute('aria-disabled');
            }
        }
    }
    form.addEventListener('input', sync);
    form.addEventListener('change', sync);
    for (const input of document.querySelectorAll('.results-options input')) input.addEventListener('change', sync);
    window.addEventListener('pageshow', () => setTimeout(sync, 0));
    sync();
}
