import { cleanup, computed, effect, openUrl, signal, Text, untracked, View } from 'nsh'
import { Input } from 'nsh/base'
import { DeployInventory } from './deploy-inventory'
import { controllerURL, deployment, type Deployment } from './deploy-model'
import { clearDeployOverview, rememberDeployOverview } from './deploy-overview'
import { Btn, Chip, fill, H2, Panel, row, Small } from './kit'
import { DeviceCheck } from './lab-devices-check'
import type { LabDeployBatch, LabDevice, LabDeviceData } from './lab-devices-model'
import { confirmLab, labPath } from './lab-model'
import { Field, Note, type Props } from './parts'
import { clock } from './workspace'

const wrapped = { ...row, flexWrap: 'wrap' } as const

export function DeployPanel(p: Props & { inspect: (device: LabDevice) => void }) {
  const d = p.s.d
  const data = () => d.data() as Partial<LabDeviceData>
  const grants = () => data().deployBatches || []
  const outstanding = computed(() => grants().reduce((sum, b) => sum + b.remaining, 0))
  const scope = () => JSON.stringify([d.base(), d.owner(), data().operator, data().siteId, data().siteRevision])
  const open = signal(false)
  const address = signal('')
  const token = signal('')
  const allowLAN = signal(false)
  const busy = signal(false)
  const snapshot = signal<Deployment | null>(null)
  const warning = signal('')
  const disconnected = signal(false)
  const updated = signal(0)
  const blocked = () => d.busy() || d.unsaved() || busy()
  const plain = () => [address().trim(), d.base()].some(raw => /^http:\/\//.test(raw) && !/^http:\/\/(?:127\.|\[::1\])/.test(raw))
  const canConnect = () => !blocked() && (!plain() || allowLAN()) && !!address().trim() && /^[a-f0-9]{64}$/.test(token().trim())
  let context = scope()
  let interval: ReturnType<typeof setTimeout> | undefined
  let request = 0
  let active = true

  function forget(session?: string) {
    if (session) void d.rpc('labDeployDisconnect', { path: d.owner(), body: { session } }).catch(() => {})
  }
  function disconnect(clearOverview = true) {
    request++
    clearTimeout(interval)
    if (clearOverview) clearDeployOverview(d.owner)
    forget(snapshot()?.session)
    snapshot.set(null)
    busy.set(false)
    disconnected.set(false)
    token.set('')
    allowLAN.set(false)
  }
  cleanup(() => {
    active = false
    request++
    clearTimeout(interval)
    if (data().siteId && !data().permissions?.pair) clearDeployOverview(d.owner)
    forget(snapshot()?.session)
  })
  effect(() => {
    const key = scope()
    if (key !== context) {
      context = key
      untracked(() => {
        // Navigation clears the live lab data. Retain only the short-lived
        // summary when leaving, never the Deploy session or its bearer.
        disconnect(!!data().siteId)
        address.set('')
        warning.set('')
        open.set(false)
      })
    }
  })

  function schedule() {
    clearTimeout(interval)
    if (!active || !open() || !snapshot() || disconnected()) return
    interval = setTimeout(() => {
      if (blocked() || d.loading() || d.decision()) schedule()
      else void load()
    }, 6000)
  }

  async function load(connect = false) {
    if (!active || blocked() || !open() || (connect ? !canConnect() : !snapshot())) return
    const previous = snapshot()?.session || ''
    const path = d.owner(), site = data().siteId!, base = d.base(), key = scope()
    const current = ++request
    const origin = address().trim().replace(/\/$/, '')
    const body = connect ? {
      origin, token: token().trim(), allowLAN: allowLAN(), operator: data().operator, siteRevision: data().siteRevision,
    } : { session: previous }
    token.set('')
    busy.set(true)
    warning.set('')
    clearTimeout(interval)
    let returned = ''
    try {
      const response = await d.rpc(connect ? 'labDeployConnect' : 'labDeployList', { path, body })
      returned = response.session
      if (!active || current !== request || scope() !== key) {
        if (connect) forget(response.session)
        return
      }
      const value = deployment(response, base, path, site, previous)
      if (value.origin !== origin) throw Error('返回的 Deploy 地址与连接地址不符')
      snapshot.set(value)
      address.set(value.origin)
      disconnected.set(false)
      updated.set(Date.now())
      rememberDeployOverview(d, data(), value, updated())
    } catch (error) {
      if (connect && returned) forget(returned)
      if (!active || current !== request || scope() !== key) return
      const status = (error as { status?: number }).status
      if (!connect && (status === 502 || status === 0)) {
        clearDeployOverview(d.owner)
        disconnected.set(true)
      } else disconnect()
      warning.set((error as Error).message + '。普通配机与放行可继续使用。')
    } finally {
      if (current === request) {
        busy.set(false)
        schedule()
      }
    }
  }

  function toggle() {
    open.set(!open())
    if (!open()) {
      token.set('')
      clearTimeout(interval)
    } else if (snapshot()) void load()
  }

  function showConsole() {
    const url = controllerURL(snapshot()?.origin || '')
    if (url) void openUrl(url).catch(() => warning.set('无法打开 Deploy，请检查系统默认浏览器。'))
  }
  function inspect(device: LabDevice) {
    p.inspect(device)
    toggle()
  }
  function revoke(b: LabDeployBatch) {
    const revision = data().revision
    const session = disconnected() ? '' : snapshot()?.session || ''
    if (blocked() || revision === undefined || !data().permissions?.pair) return
    const message = '撤销「' + data().siteName + '」' + b.pairArea + ' 区批次 ' + b.batchId + ' 剩余的 ' + b.remaining
      + ' 份授权。已核验的 Agent 继续有效。' + (session ? '随后同步清除 Deploy 的待领取凭据。' : '未连接 Deploy，需在控制台移出并重新加入待装设备。')
    confirmLab(d, revision, '撤销剩余装机授权', message, async () => {
      if (blocked() || !active || !data().permissions?.pair || session !== (disconnected() ? '' : snapshot()?.session || '')
        || !grants().some(value => value.batchId === b.batchId && value.remaining === b.remaining)) {
        d.error.set('装机授权已变化，请刷新后核对。')
        return
      }
      let cleared = false
      const ok = await d.perform(async () => {
        const body = { revision, batchId: b.batchId }
        if (!session) await d.post(labPath, { ...body, action: 'deploy-revoke' })
        else cleared = (await d.rpc('labDeployRevoke', { path: d.owner(), body: { ...body, session } })).cleared === true
      }, '已在 Hydro 撤销剩余装机授权')
      if (!active) return
      if (ok && !cleared) {
        warning.set('Hydro 已撤销剩余授权。请在 Deploy 将对应的待装设备移出批次后重新加入，清除失效凭据。')
      } else if (session) void load()
    })
  }

  return (
    <Panel>
      <View style={{ padding: 14, gap: 10 }}>
        <View style={wrapped}>
          <H2>批量装机</H2>
          <Chip label={disconnected() ? 'Deploy 连接中断' : snapshot() ? 'Deploy · ' + snapshot()!.machines.length + ' 台' : 'Deploy 未连接'}
            ok={!!snapshot()} amber={disconnected()} />
          <If when={outstanding() > 0}><Small>{'待核验 ' + outstanding() + ' 台'}</Small></If>
          <View style={fill} />
          <Btn id="deploy-toggle" label={open() ? '收起' : snapshot() ? '返回装机清单' : '装机与授权'} disabled={busy()} press={toggle} />
        </View>
        <If when={open()}>
          <Text class="text-secondary-foreground" style={{ fontSize: 12, lineHeight: 18 }}>
            {[d.base(), '比赛 ' + d.owner(), (data().siteName || '考点') + ' (' + data().siteId + ')'].join(' · ')}
          </Text>
          <If when={!snapshot()}>
            <Text class="text-foreground" style={{ fontSize: 13, lineHeight: 19 }}>
              在 Deploy 为上面的比赛与考点创建桌面授权。请使用该授权码，管理员密钥仅供 Deploy 控制台使用。
            </Text>
            <View style={wrapped}>
              <View style={{ ...fill, flexBasis: 210 }}>
                <Field id="deploy-origin" hint="Deploy 服务地址（协议、主机、端口）" value={address()}
                  set={value => { if (!busy()) { address.set(value); allowLAN.set(false) } }} />
              </View>
              <View class="border border-border focus-within:border-primary"
                style={{ ...row, ...fill, flexBasis: 190, height: 36, borderRadius: 7, paddingHorizontal: 10 }}>
                <Input testID="deploy-token" accessibilityLabel="Deploy 桌面授权码" masked autoCorrect={false} autoCapitalize="none"
                  autoComplete="off" maxLength={65} value={token()} readonly={busy()} class="text-foreground" placeholder="64 位桌面授权码"
                  style={{ ...fill, height: 32, fontSize: 13 }} onChange={e => token.set(e.value)} onSubmit={() => void load(true)} />
              </View>
              <Btn id="deploy-connect" primary label={busy() ? '连接中…' : '连接 Deploy'} disabled={!canConnect()}
                press={() => void load(true)} />
            </View>
            <If when={plain()}>
              <DeviceCheck id="deploy-lan" label="仅在隔离的装机网络中允许 HTTP" checked={allowLAN()} disabled={busy()} set={allowLAN.set}>
                <Small>确认当前为隔离装机内网，允许明文 HTTP 传输凭据</Small>
              </DeviceCheck>
            </If>
            <Text class="text-muted-foreground" style={{ fontSize: 12, lineHeight: 18 }}>
              授权码仅用于本次连接。可随时断开，或继续使用上方的单机安装和下方的手动批准。
            </Text>
          </If>
          <If when={!!snapshot()}>
            <View style={wrapped}>
              <View style={{ ...fill, flexBasis: 165, gap: 2 }}>
                <Small>{snapshot()?.origin || ''}</Small>
                <Small>{'最近同步 ' + clock(updated())}</Small>
              </View>
              <View style={wrapped}>
                <Btn id="deploy-console" label="打开控制台" ghost press={showConsole} />
                <Btn id="deploy-refresh" label={busy() ? '同步中…' : disconnected() ? '重试' : '同步'} disabled={blocked()}
                  press={() => { void d.refresh(); void load() }} />
                <Btn id="deploy-disconnect" label="断开" disabled={busy() || d.busy()} press={() => { disconnect(); warning.set('') }} />
              </View>
            </View>
          </If>
          <If when={!!warning()}><Note warn text={warning()} /></If>
          <Each of={grants()} key={g => g.batchId}>
            {g => (
              <View class="border-t border-border" style={{ ...wrapped, paddingTop: 9 }}>
                <View style={{ ...fill, flexBasis: 180, gap: 3 }}>
                  <Text class="text-foreground" style={{ fontSize: 13 }}>{g().pairArea + ' 区 · 待核验 ' + g().remaining + ' / ' + g().issued + ' · ' + clock(g().expiresAt) + ' 到期'}</Text>
                  <Text class="text-muted-foreground" style={{ fontSize: 12 }}>{g().batchId + ' · 签发人 ' + g().operator}</Text>
                </View>
                <Btn id={'deploy-revoke-' + g().batchId} label="撤销剩余授权" danger disabled={blocked()} press={() => revoke(g())} />
              </View>
            )}
          </Each>
          <If when={!!snapshot() && !disconnected()}>
            <DeployInventory s={p.s} snapshot={snapshot()!} pending={busy()} inspect={inspect} reload={() => void load()} />
          </If>
        </If>
      </View>
    </Panel>
  )
}
