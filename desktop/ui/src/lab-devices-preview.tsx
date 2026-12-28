import { computed, Image, signal, Text, View } from 'nsh'
import { Btn, fill, H2, Panel, row, Small } from './kit'
import { bySeat, logoDataURL, previewNames, releaseAt, type LabDeviceLogo, type LabDeviceSettings } from './lab-devices-model'
import { shortSeat, teamLabel, type LabDraft, type LabTeam } from './lab-model'
import { Field, Note, Pager } from './parts'
import { clock } from './workspace'

const previewInk = '#000000'

function PreviewLogo(p: { school: string; src: string }) {
  const failed = signal('')
  return (
    <View style={{ height: 72, justifyContent: 'center', alignItems: 'center' }}>
      <If when={p.src && failed() !== p.src}>
        <Each of={[p.src]} key={src => src}>
          {src => <Image testID="lab-preview-logo" src={src()} accessibilityLabel={p.school}
            onError={() => failed.set(src())} style={{ width: 72, height: 72, objectFit: 'contain' }} />}
        </Each>
      </If>
      <If when={!p.src || failed() === p.src}>
        <Text style={{ color: previewInk, textAlign: 'center', fontSize: 15 }}>{p.school || '—'}</Text>
      </If>
    </View>
  )
}

function PreviewName(p: { value: string; primary?: boolean }) {
  return (
    <Text style={{
      color: previewInk,
      fontSize: p.value.length > 52 ? 13 : p.value.length > 30 ? 16 : p.primary ? 23 : 18,
      fontWeight: p.primary ? 700 : 500,
      textAlign: 'center',
      numberOfLines: 2,
      textOverflow: 'ellipsis',
    }}>{p.value || '—'}</Text>
  )
}

function WaitingScreen(p: {
  team: LabTeam
  settings: LabDeviceSettings
  beginAt: number
  logo?: LabDeviceLogo
}) {
  const names = () => previewNames(p.settings, p.team)
  const opensAt = () => p.settings.gate === 'auto' ? releaseAt(p.beginAt, p.settings.minutes) : 0
  const image = () => p.logo?.status === 'matched' ? logoDataURL(p.logo.url) : ''
  return (
    <View style={{ gap: 8 }}>
      <View testID="lab-waiting-preview-screen" style={{
        backgroundColor: '#FFFFFF', borderRadius: 8, borderWidth: 1, borderColor: '#D4D4D8',
        minHeight: 280, padding: 18, justifyContent: 'space-between', gap: 12,
      }}>
        <View style={{ gap: 3 }}>
          <PreviewName value={names()[0]} primary />
          <PreviewName value={names()[1]} />
        </View>
        <PreviewLogo school={p.team.school} src={image()} />
        <View style={{ gap: 3 }}>
          <Text style={{ color: previewInk, textAlign: 'center', fontSize: 13 }}>
            {opensAt() ? '桌面开放时间 ' + clock(opensAt()) : '等待裁判开放桌面'}
          </Text>
          <Text style={{ color: previewInk, textAlign: 'center', fontSize: 12 }}>
            {opensAt() ? 'Desktop opens at ' + clock(opensAt()) : 'Waiting for the jury to open the desktop'}
          </Text>
        </View>
        <View style={{ gap: 3 }}>
          <PreviewName value={shortSeat(p.team.seat) + '   ' + (names()[2] || '—')} primary />
          <PreviewName value={shortSeat(p.team.seat) + '   ' + (names()[3] || '—')} />
        </View>
      </View>
      <If when={names().some(name => !name)}>
        <Note warn text={'缺少' + ['中文比赛名', '英文比赛名', '中文队名', '英文队名'].filter((_, i) => !names()[i]).join('、') + '。'} />
      </If>
      <If when={names().some(name => name.length > 52)}>
        <Small>较长的名称已缩小，请在实际候赛分辨率上核对。</Small>
      </If>
      <If when={!!p.team.school && p.logo?.status !== 'matched'}>
        <Small>学校校徽尚未匹配，候赛页显示学校名称。</Small>
      </If>
      <If when={!p.team.school}>
        <Small>本队尚未填写学校。</Small>
      </If>
    </View>
  )
}

export function LabWaitingPreview(p: {
  published: LabDraft | null | undefined
  settings: LabDeviceSettings
  beginAt: number
  logo: (school: string) => LabDeviceLogo | undefined
  teamId: string
  select: (id: string) => void
  close: () => void
}) {
  const query = signal('')
  const page = signal(1)
  const teams = computed(() => (p.published?.teams ?? []).filter(team => !!team.seat).sort(bySeat))
  const filtered = computed(() => {
    const value = query().trim().toLowerCase()
    return value ? teams().filter(team => [team.seat, team.name, team.english, team.school]
      .some(text => text.toLowerCase().includes(value))) : teams()
  })
  const current = () => Math.min(page(), Math.max(1, Math.ceil(filtered().length / 5)))
  const visible = computed(() => filtered().slice((current() - 1) * 5, current() * 5))
  const team = computed(() => teams().find(item => item.id === p.teamId))
  return (
    <Panel>
      <View style={{ padding: 14, gap: 10 }}>
        <View style={row}>
          <View style={fill}><H2>候赛预览</H2></View>
          <Btn id="lab-preview-close" label="返回设备列表" press={p.close} />
        </View>
        <If when={!teams().length}>
          <Note text="发布含已排座队伍的座位表后，可以按座位预览。" />
        </If>
        <If when={teams().length > 0}>
          <Field id="lab-preview-search" value={query()} hint="按座位、队名或学校搜索已发布队伍"
            set={value => { query.set(value); page.set(1) }} />
          <If when={!filtered().length}><Small>未找到符合条件的已发布队伍。</Small></If>
          <Each of={visible()} key={item => item.id}>
            {item => (
              <View style={{ ...row, justifyContent: 'space-between' }}>
                <View style={fill}><Small>{shortSeat(item().seat) + ' · ' + teamLabel(item())}</Small></View>
                <Btn id={'lab-preview-select-' + item().id} label={p.teamId === item().id ? '正在预览' : '预览'}
                  disabled={p.teamId === item().id} press={() => p.select(item().id)} />
              </View>
            )}
          </Each>
          <If when={filtered().length > 5}><Pager at={current()} next={current() * 5 < filtered().length} set={page.set} /></If>
          <If when={!!team()}>
            <WaitingScreen team={team()!} settings={p.settings} beginAt={p.beginAt} logo={p.logo(team()!.school)} />
          </If>
        </If>
      </View>
    </Panel>
  )
}
