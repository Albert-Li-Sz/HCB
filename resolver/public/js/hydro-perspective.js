// Submit a Hydro uid to open the contest as the selected team.
const { teams } = JSON.parse(document.getElementById('perspective-runtime').textContent);
const list = document.querySelector('#perspective-teams tbody');
const search = document.getElementById('perspective-search');
const empty = document.getElementById('perspective-empty');
const key = (value) => String(value ?? '').normalize('NFKC').toLowerCase();

const rows = teams.map(team => {
    const row = list.insertRow();
    row.insertCell().textContent = team.name;
    row.insertCell().textContent = team.school || '—';
    const button = document.createElement('button');
    button.type = 'submit';
    button.name = 'uid';
    button.value = String(team.uid);
    button.className = 'compact button';
    button.textContent = '查看视角';
    button.setAttribute('aria-label', '查看 ' + team.name + ' 的视角');
    row.insertCell().append(button);
    return { row, text: key(team.name + ' ' + team.school + ' ' + team.uid) };
});

function filter() {
    const query = key(search.value).trim();
    for (const { row, text } of rows) row.hidden = !text.includes(query);
    empty.hidden = rows.some(({ row }) => !row.hidden);
}
search.addEventListener('input', filter);
filter();
