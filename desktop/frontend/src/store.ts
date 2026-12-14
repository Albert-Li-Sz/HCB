import { defineStore } from 'pinia'
import { ref } from 'vue'

export type Job = {
  id: string
  title: string
  kind: 'document' | 'receipt'
  printer: string
  state: 'done' | 'dispatching' | 'report' | 'review' | 'released' | 'settled'
  at: number
  detail: string
}
export type Device = {
  name: string, status: string, enabled: boolean, receipt: boolean,
  width: number, mode: string, queue: number, virtual: boolean
}
interface View {
  name: string, host: string, connected: boolean, online: boolean, enabled: boolean,
  paused: boolean, demo: boolean, notice: string, lastBeat: number,
  prefixes: string[], contests: number, devices: Device[], jobs: Job[]
}
interface Bridge {
  Snapshot(): Promise<View>
  Command(action: string, argument: string): Promise<View>
}
declare global {
  interface Window { go?: { main?: { App: Bridge } } }
}

export const useStation = defineStore('station', () => {
  const view = ref<View>({
    name: '', host: '', connected: false, online: false, enabled: false, paused: true,
    demo: false, notice: '', lastBeat: 0, prefixes: [], contests: 0, devices: [], jobs: []
  })
  const ready = ref(false)
  const busy = ref('')
  const failure = ref('')
  const offline = ref(false)
  let reading = false
  let revision = 0

  async function call(action = '', arg = '') {
    if (busy.value || (!action && reading)) return false
    const current = ++revision
    if (action) {
      busy.value = action
      failure.value = ''
    } else reading = true
    try {
      const app = window.go?.main?.App
      if (!app) throw new Error('请从 HCB Desktop 打开工作台')
      const next = await (action ? app.Command(action, arg) : app.Snapshot())
      if (current !== revision) return false
      view.value = next
      offline.value = false
      return true
    } catch (e) {
      if (current !== revision) return false
      if (action && action !== 'restart') failure.value = e instanceof Error ? e.message : String(e)
      else offline.value = true
      return false
    } finally {
      ready.value = true
      if (action) busy.value = ''
      else reading = false
    }
  }
  return { view, busy, ready, failure, offline, call }
})
