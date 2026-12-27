// Shared by the Web and Desktop monitors. Count only newly missing feeds. A lost requirement
// or an out-of-scope team must never be reported as a recovered feed.
const names = { screen: '屏幕', webcam: '前摄', rear: '后置' };

export function streamStatus(team) {
    if (!team) return '';
    return [team.connected ? '主设备在线' : '主设备离线',
        ...team.required.map(key => names[key] + (team.missing.includes(key) ? '缺失' : '正常'))].join(' · ');
}

export function teamLocation(team) {
    return [team.siteName, team.sectionName, team.seat, team.name].filter(Boolean).join(' · ');
}

export function coverageSummary(coverage) {
    const first = coverage.missing[0];
    const connected = coverage.teams.filter(team => team.connected).length;
    return '主设备在线 ' + connected + ' / ' + coverage.total + ' 队 · ' +
        (first ? coverage.missing.length + ' 队画面缺失 · ' + teamLocation(first) + ' 缺少' +
            first.missing.map(key => names[key]).join('、') : '所需画面齐全');
}

export function coverageChanges(previous, current) {
    if (!previous || !current) return { text: '', warn: false };
    const before = new Map(previous.teams.map(team => [team.uid, team]));
    const lost = [], restored = [];
    for (const team of current.teams) {
        const old = before.get(team.uid);
        if (!old || old.siteId !== team.siteId) continue;
        const added = team.missing.filter(key => !old.missing.includes(key));
        const back = old.missing.filter(key => team.required.includes(key) && !team.missing.includes(key));
        if (added.length) lost.push(teamLocation(team) + ' ' + added.map(key => names[key]).join('、'));
        if (back.length) restored.push(teamLocation(team) + ' ' + back.map(key => names[key]).join('、'));
    }
    const format = (label, items) => items.length ? label + items.slice(0, 2).join('，') +
        (items.length > 2 ? ' 等 ' + items.length + ' 队' : '') : '';
    return { text: [format('新增缺失 · ', lost), format('已恢复 · ', restored)].filter(Boolean).join(' / '), warn: !!lost.length };
}
