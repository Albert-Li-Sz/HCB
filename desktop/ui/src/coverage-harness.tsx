import { mount, signal, View } from 'nsh'
import type { Coverage, CoverageTeam } from '../../../resolver/public/js/capture-coverage'
import { CoveragePanel } from './coverage'
import { Btn } from './kit'
import type { Store } from './model'

function sample(lost: boolean): Coverage {
  const team: CoverageTeam = {
    uid: -1, name: '星河队', siteId: 'east', siteName: '东区', sectionName: 'A', seat: 'A1',
    connected: !lost, required: ['screen'], missing: lost ? ['screen'] : [],
  }
  return { online: lost ? 0 : 1, total: 1, teams: [team], missing: lost ? [team] : [] }
}

function Harness() {
  const coverage = signal<Coverage | undefined>(sample(false))
  const s = { d: { data: () => ({ coverage: coverage() }) } } as unknown as Store
  return (
    <View style={{ gap: 8 }}>
      <Btn id="lost" label="缺少屏幕" press={() => coverage.set(sample(true))} />
      <Btn id="back" label="屏幕在线" press={() => coverage.set(sample(false))} />
      <Btn id="clear" label="清空" press={() => coverage.set(undefined)} />
      <CoveragePanel s={s} />
    </View>
  )
}

mount(Harness)
