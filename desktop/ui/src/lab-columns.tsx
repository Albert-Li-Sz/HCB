import { computed, signal, View } from 'nsh'
import { Btn, fill, H2, row, Small } from './kit'
import { LabSelect } from './lab-select'
import { Line, Note, Table } from './parts'

type Kind = 'team' | 'area'
export type Mapping = { kind: Kind; fields: string[] }
export type Sheet = Mapping & { sheet: string; headers: { label: string; blocked?: boolean }[] }
export type RosterSource = { token: string; sheets: Sheet[]; text?: string }
const names: Record<Kind, Record<string, string>> = {
  team: { name: '中文队名', english: '英文队名', school: '学校', username: '参赛账号', account: '账号处理',
    rank: '正式或打星', area: '区域编号', seat: '完整座位号', members: '队员名单', member1: '队员一', member2: '队员二',
    member3: '队员三', coach: '教练' },
  area: { code: '区域编号', name: '区域名称', start: '起始序号', count: '座位数量', reserved: '备用座位', disabled: '停用座位' },
}
const wrap = { ...row, flexWrap: 'wrap' } as const

export function sourceHint(source: RosterSource | null) {
  if (!source) return ''
  let skipped = 0, used = 0, blocked = 0
  for (const sheet of source.sheets) sheet.fields.forEach((field, i) => {
    if (field) used++
    else if (sheet.headers[i].blocked) blocked++
    else if (sheet.headers[i].label) skipped++
  })
  return ['已对应 ' + used + ' 列', skipped ? skipped + ' 列未使用' : '', blocked ? '已跳过 ' + blocked + ' 个敏感或公式列' : '']
    .filter(Boolean).join(' · ')
}

export function LabColumns(p: {
  source: RosterSource; disabled: boolean; apply: (mapping: Mapping[]) => void; cancel: () => void
}) {
  const sheets = p.source.sheets
  const mapping = signal<Mapping[]>(sheets.map(({ kind, fields }) => ({ kind, fields: [...fields] })))
  const index = signal(0)
  const current = () => mapping()[index()]
  const sheet = () => sheets[index()]
  const options = computed(() => [{ value: 'ignore', title: '不导入' },
    ...Object.entries(names[current().kind]).map(([value, title]) => ({ value, title }))])
  const items = computed(() => sheet().headers.map((header, i) => ({
    ...header, i, field: current().fields[i], title: String(i + 1) + ' · ' + (header.label || '未命名列'),
    duplicate: !!current().fields[i] && current().fields.indexOf(current().fields[i]) !== i,
  })))
  const issue = computed(() => {
    const seen = new Set<string>()
    for (const [i, m] of mapping().entries()) {
      const title = sheets[i].sheet || '本表'
      if (seen.has(m.kind)) return '工作表类型不能重复，请分别指定区域和队伍。'
      seen.add(m.kind)
      const assigned = m.fields.filter(Boolean)
      if (!assigned.length) return title + '还没有指定要导入的列。'
      if (new Set(assigned).size !== assigned.length) return title + '中有多列对应同一字段，请只保留一列。'
    }
    return ''
  })
  function replace(next: Mapping) {
    if (!p.disabled) mapping.set(mapping().map((m, i) => i === index() ? next : m))
  }
  function changeKind(kind: Kind) {
    if (kind === current().kind) return
    replace({ kind, fields: sheet().fields.map(field => kind === sheet().kind ? field : '') })
  }
  function assign(column: number, field: string) {
    const next = [...current().fields]
    next[column] = field === 'ignore' ? '' : field
    replace({ kind: current().kind, fields: next })
  }
  return (
    <View style={{ gap: 10 }}>
      <View style={wrap}>
        <H2>调整对应列</H2>
        <View style={fill} />
        <Btn id="lab-columns-cancel" label="取消" disabled={p.disabled} press={p.cancel} />
        <Btn id="lab-columns-save" label="按新列重读" primary disabled={p.disabled || !!issue()} press={() => p.apply(mapping())} />
      </View>
      <Small>左边是原表的列名，右边选导入用途。不需要的列选「不导入」。重读只更新本地预览。</Small>
      <If when={sheets.length > 1}>
        <View style={wrap}><Each of={sheets}>
          {(item, i) => <Btn id={'lab-columns-sheet-' + i()} label={item().sheet} primary={index() === i()} press={() => index.set(i())} />}
        </Each></View>
      </If>
      <View style={wrap}>
        <Small>表格内容</Small>
        <Btn id="lab-columns-team" label="队伍" primary={current().kind === 'team'} disabled={p.disabled} press={() => changeKind('team')} />
        <Btn id="lab-columns-area" label="区域" primary={current().kind === 'area'} disabled={p.disabled} press={() => changeKind('area')} />
      </View>
      <If when={!!issue()}><Note warn text={issue()} /></If>
      <Table items={items()} hint="搜索原表列名" empty="没有匹配的列" hideSearch={items().length <= 12}>
        {item => <Line title={item().title} hint={item().duplicate ? '重复指定' : ''} warn={item().duplicate}>
          <If when={item().blocked}><Small>已跳过</Small></If>
          <If when={!item().blocked}>
            <LabSelect id={'lab-column-' + item().i} label={item().title} items={options()} placeholder="不导入"
              value={item().field || 'ignore'} disabled={p.disabled} select={v => assign(item().i, v)} />
          </If>
        </Line>}
      </Table>
    </View>
  )
}
