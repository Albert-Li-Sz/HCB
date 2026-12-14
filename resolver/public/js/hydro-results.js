// CSVs and CDP use the server-rendered result, even when the browser restores unsent filters on Back.
const form = document.getElementById('results-filters');
const source = document.getElementById('results-export-source');
if (form && source) {
    const filters = [...form.querySelectorAll('select')].map(select => ({
        select, applied: [...select.options].find(option => option.defaultSelected) || select.options[0],
    }));
    const applied = name => filters.find(entry => entry.select.name === name).applied.text;
    const exports = [...document.querySelectorAll('[data-results-export]')].map(link => [link, link.getAttribute('href')]);
    function sync() {
        const pending = filters.some(({ select, applied }) => select.value !== applied.value);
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
    window.addEventListener('pageshow', () => setTimeout(sync, 0));
    sync();
}
