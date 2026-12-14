<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { storeToRefs } from 'pinia'
import {
  Activity, ArrowRight, Check, ChevronRight, CircleAlert, CircleCheck, CirclePause, Clock3,
  FileText, History, KeyRound, LayoutDashboard, Link2, Monitor, Pause, Play, Power, Printer,
  ReceiptText, RefreshCw, Search, Settings2, ShieldCheck, Unplug, X
} from 'lucide-vue-next'
import PrinterArt from './PrinterArt.vue'
import { type Device, type Job, useStation } from './store'

const store = useStation()
const { view: v, ready, busy, offline, failure } = storeToRefs(store)
const pages = [
  { title: '工作台', icon: LayoutDashboard },
  { title: '打印机', icon: Printer },
  { title: '任务记录', icon: History },
  { title: '连接设置', icon: Settings2 }
]
const steps = [
  ['生成配对码', '在 Hydro 的「打印服务器管理」中添加服务器，选择「配对桌面端」。'],
  ['分配打印机', '连接后在 Hydro 选择 A4 文档机和气球小票机，设置座位范围。'],
  ['试打并接单', '在这台电脑上试打，核对纸张和设备后，点击「开始接单」。']
]
const labels = { done: '已回报', report: '待回报', review: '待核对', settled: '已结案', released: '已退回', dispatching: '提交中' }
const states: Record<string, string> = { idle: '空闲', printing: '打印中', error: '异常', paused: '已暂停', offline: '离线' }
const page = ref(0)
const pairCode = ref('')
const query = ref('')
const filter = ref('全部')
const toast = ref('')
const dialog = ref<HTMLDialogElement>()
const modal = ref({ title: '', prompt: '', action: '', arg: '', button: '' })
const selected = ref<Job>()
const content = ref<HTMLElement>()
const waiting = (j: Job) => j.state === 'review' || j.state === 'report'
const outstanding = computed(() => v.value.jobs.filter(waiting).length)
const devices = (ticket: boolean) => v.value.devices.filter(d => d.receipt === ticket && d.enabled)
const canPrint = (d: Device) => v.value.enabled && v.value.online && d.enabled && ['idle', 'printing'].includes(d.status)
const status = computed(() => {
  if (offline.value) return '后台未连接'
  if (!v.value.connected) return '尚未配对'
  if (!v.value.online) return '等待重连'
  if (!v.value.enabled) return '站点未启用'
  return v.value.paused ? '已暂停接单' : '正在接单'
})
const jobs = computed(() => {
  if (page.value === 0) return v.value.jobs.slice(0, 5)
  const q = query.value.trim().toLowerCase()
  return v.value.jobs.filter(j => {
    if (filter.value === '待处理' && !waiting(j)) return false
    if (filter.value === 'A4 文档' && j.kind !== 'document') return false
    if (filter.value === '气球小票' && j.kind !== 'receipt') return false
    return [j.title, j.printer, j.id].some(s => s.toLowerCase().includes(q))
  })
})
function time(at: number, date = false) {
  if (!at) return '暂无'
  return new Date(at).toLocaleString('zh-CN', {
    ...(date ? { month: '2-digit', day: '2-digit' } : {}),
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  })
}

let timer: number, hide: number
function go(index: number, by = '全部') {
  page.value = index
  filter.value = by
  query.value = ''
  pairCode.value = ''
  failure.value = ''
  content.value?.scrollTo(0, 0)
}
async function send(action: string, arg = '') {
  if (action === 'pair') pairCode.value = ''
  const demo = v.value.demo
  if (!await store.call(action, arg)) return
  if (['demo', 'pair', 'disconnect'].includes(action)) go(0)
  const messages: Record<string, string> = {
    pair: '已完成配对，请先试打再接单', pause: '已暂停领取新任务', resume: '已允许领取新任务',
    sample: demo ? '已模拟打印，可在任务记录中查看' : '测试页已提交给系统打印队列',
    refresh: '已刷新', restart: '已连接后台', disconnect: demo ? '已退出演练' : '已解除本机连接'
  }
  clearTimeout(hide)
  toast.value = messages[action] || ''
  hide = window.setTimeout(() => { toast.value = '' }, 2800)
}
function confirm(action: 'sample' | 'stop' | 'disconnect', arg = '') {
  if (action !== 'stop' && v.value.demo) return send(action, arg)
  const [title, prompt, button] = {
    sample: ['打印一张测试页？', '将向「' + arg + '」发送真实测试页。即使暂停接单，也会出纸。', '确认试打'],
    stop: ['停止后台并退出？', '本机将停止接单和回报。只想关掉窗口时，直接关闭窗口即可让后台继续值守。', '停止并退出'],
    disconnect: ['解除本机连接？', '将删除本机凭据，重新连接需要新配对码。请先处理待回报和待核对任务。要撤销设备权限，请在 Hydro 操作。', '解除连接']
  }[action]
  selected.value = undefined
  modal.value = { title, prompt, button, action, arg }
  dialog.value?.showModal()
}
function details(j: Job) {
  selected.value = j
  dialog.value?.showModal()
}
function approve() {
  dialog.value?.close()
  void send(modal.value.action, modal.value.arg)
}
onMounted(() => {
  void store.call()
  timer = window.setInterval(() => { void store.call() }, 2500)
})
onUnmounted(() => { clearInterval(timer); clearTimeout(hide) })
</script>

<template>
  <aside>
    <div class="brand">
      <svg class="mark" viewBox="0 0 40 40" aria-hidden="true">
        <rect width="40" height="40" rx="12" fill="#067860"/>
        <path d="M10 11h6v7h8v-7h6v18h-6v-6h-8v6h-6Z" fill="#fff"/>
        <path d="M24 11h6v7h-6z" fill="#77efbd"/>
      </svg>
      <strong>HCB <small>Desktop</small></strong>
    </div>
    <div class="side-label">现场工作站</div>
    <nav aria-label="主导航">
      <button v-for="(p, i) in pages" :key="p.title" :class="{active: page === i}"
        :aria-current="page === i ? 'page' : undefined" @click="go(i)">
        <component :is="p.icon" />{{ p.title }}
        <span v-if="i === 1 && v.devices.length" class="counter">{{ v.devices.length }}</span>
        <span v-if="i === 2 && outstanding" class="counter amber">{{ outstanding }}</span>
      </button>
    </nav>
    <footer>
      <div class="row"><div class="indicator" :class="{muted: !ready || offline}"></div>
        <strong>{{ offline ? '后台未连接' : ready ? '后台运行中' : '启动中' }}</strong>
      </div>
      <p>{{ v.demo ? '本机演练 · 不会出纸' : '关闭窗口后继续值守' }}</p>
      <button class="text" :disabled="offline || !!busy || !ready" @click="confirm('stop')"><Power />停止后台并退出</button>
    </footer>
  </aside>
  <main ref="content">
    <header>
      <h1>{{ pages[page].title }}</h1>
      <span class="space"/>
      <template v-if="v.demo">
        <span class="pill">本机演练</span>
        <button :disabled="!!busy" @click="send('disconnect')">退出演练</button>
      </template>
      <template v-else>
        <span class="muted ellipsis">{{ v.host || '本机' }}</span>
        <span class="pill" :class="{neutral: v.paused || !v.online || offline}">{{ status }}</span>
      </template>
      <button class="icon" aria-label="刷新" title="刷新设备与连接" :disabled="offline || !!busy || !ready" @click="send('refresh')"><RefreshCw :class="{spin:busy === 'refresh'}"/></button>
    </header>
    <section>
      <div v-if="!ready" class="empty"><RefreshCw class="spin"/>正在启动打印后台…</div>
      <div v-else-if="offline" class="notice"><CircleAlert/>无法连接本机后台。请检查是否已启动 HCB Desktop。
        <button :disabled="!!busy" @click="send('restart')">重新连接</button>
      </div>
      <template v-else>
        <div v-if="failure || v.notice" class="notice" role="alert">
          <CircleAlert/><span>{{ failure || v.notice }}</span>
          <button v-if="failure" class="icon" aria-label="关闭错误" @click="failure = ''"><X/></button>
        </div>
        <template v-if="!v.connected && (page === 0 || page === 3)">
          <div class="hero">
            <div class="copy">
              <div class="overline"><Monitor/> HCB · 打印服务</div>
              <h2>连接打印工作站</h2>
              <p>用这台电脑接收比赛的 A4 打印请求和气球小票。<br>首次连接后默认暂停接单。</p>
              <form @submit.prevent="send('pair',pairCode.trim())">
                <label for="pair">一次性配对码</label>
                <div class="field"><KeyRound/>
                  <input id="pair" v-model="pairCode" maxlength="8192" spellcheck="false" autocomplete="off" type="password" placeholder="粘贴 hcb-pair: 开头的配对码">
                </div>
                <div class="row">
                  <button class="primary" type="submit" :disabled="!!busy || !pairCode.trim()">{{ busy === 'pair' ? '配对中…' : '连接工作站' }}<ArrowRight/></button>
                  <button type="button" :disabled="!!busy" @click="send('demo')"><Play/>进入演练</button>
                </div>
              </form>
            </div>
            <PrinterArt class="art"/>
          </div>
          <div class="section-title"><h3>首次使用</h3><span class="sub"><ShieldCheck/>配对码 5 分钟内有效，仅可使用一次</span></div>
          <div class="steps">
            <article v-for="([title, desc], i) in steps" :key="title"><strong><b>0{{ i+1 }}</b>{{ title }}</strong><p>{{ desc }}</p></article>
          </div>
          <p class="hint">演练使用虚拟设备，不连接 Hydro，也不会向打印机发送任务。</p>
        </template>
        <template v-if="v.connected && (page === 0 || page === 3)">
          <article class="overview">
            <div class="row line">
              <div class="grow">
                <span class="overline">{{ v.demo ? '演练 · 不会实际出纸' : '当前工作站' }}</span>
                <div class="row"><h2 class="ellipsis">{{ v.name || v.host }}</h2><span class="pill" :class="{neutral: v.paused || !v.online || !v.enabled}">{{ status }}</span></div>
              </div>
              <button class="primary" :disabled="!!busy || (v.paused && (!v.enabled || !v.online || !v.devices.some(canPrint)))" @click="send(v.paused ? 'resume' : 'pause')">
                <component :is="v.paused ? Play : Pause" />{{ v.paused ? '开始接单' : '暂停接单' }}
              </button>
            </div>
            <div class="facts">
              <span><Link2/>{{ v.contests ? v.contests+' 场比赛' : '全部比赛' }}</span>
              <span class="ellipsis">座位前缀　{{ v.prefixes.join('、') || '未认领座位' }}</span>
              <span><Activity/>{{ v.demo ? '模拟时间' : '上次心跳' }}　{{ time(v.lastBeat) }}</span>
            </div>
          </article>
          <p v-if="v.online && v.enabled && !v.devices.some(canPrint)" class="hint"><CircleAlert/>暂无可用设备。请先连接打印机，并在 Hydro 分配用途、勾选「参与打印」。</p>
          <p v-else-if="v.paused" class="hint"><CirclePause/>暂停期间会继续回报已接收的任务。</p>
          <div v-if="page === 0" class="cards">
            <article v-for="ticket in [false,true]" :key="String(ticket)">
              <div class="row"><div class="symbol" :class="{ticket}"><component :is="ticket ? ReceiptText : FileText"/></div>
                <div class="grow"><strong>{{ ticket ? '气球小票' : 'A4 文档' }}</strong>
                  <p>{{ devices(ticket).length }} 台启用 · {{ devices(ticket).filter(canPrint).length }} 台可用</p>
                </div>
                <button class="text" @click="go(1)">查看设备<ChevronRight/></button>
              </div>
            </article>
          </div>
          <article v-else class="settings">
            <h3>设备连接</h3>
            <dl><dt>站点</dt><dd>{{ v.host }}</dd><dt>接单范围</dt><dd>在 Hydro 的「打印服务器管理」中修改打印机用途、比赛和座位前缀。</dd>
              <dt>后台服务</dt><dd>关闭窗口后继续处理任务。点击左下角「停止后台并退出」可结束服务。</dd>
              <dt>本机记录</dt><dd>{{ v.demo ? '本次演练记录在退出演练后消失。' : '已完成记录保留 30 天，凭据保存在系统凭据库。' }}</dd></dl>
            <button :disabled="!!busy" class="danger" @click="confirm('disconnect')"><Unplug/>{{ v.demo ? '结束本机演练' : '解除本机连接' }}</button>
          </article>
        </template>
        <template v-if="page === 1">
          <div class="section-title first"><h3>{{ v.demo ? '虚拟设备' : '本机设备' }} · {{ v.devices.length }}</h3>
            <span v-if="v.connected" class="sub">在 Hydro 设置设备用途与启用状态</span>
            <button v-else @click="go(0)">去连接工作站<ArrowRight/></button>
          </div>
          <div v-if="!v.devices.length" class="empty"><Printer/>尚未检测到打印机，请在系统中安装设备后刷新。</div>
          <article v-for="d in v.devices" :key="d.name" class="device row">
            <div class="symbol" :class="{ticket:d.receipt}"><component :is="d.receipt ? ReceiptText : Printer"/></div>
            <div class="grow">
              <strong class="ellipsis">{{ d.name }}</strong>
              <p>{{ d.virtual ? '虚拟设备 · ' : '' }}{{ !v.connected ? '等待配对' : d.receipt ? '气球小票 · ' + (d.width || 80) + ' mm · ' + (d.mode === 'escpos' ? 'ESC/POS' : '系统驱动') : 'A4 文档' }}</p>
            </div>
            <span class="sub">队列 {{ d.queue }}</span>
            <span class="pill" :class="{neutral: !canPrint(d)}">{{ !d.enabled && v.connected ? '未启用' : states[d.status] || '未知' }}</span>
            <button :disabled="!!busy || !canPrint(d)" @click="confirm('sample',d.name)">{{ v.demo ? '模拟试打' : '试打' }}</button>
          </article>
        </template>
        <template v-if="page === 2 || (v.connected && page === 0)">
          <div v-if="outstanding && page === 0" class="notice"><CircleAlert/>有 {{ outstanding }} 条任务等待回报或核对，请先检查打印队列。
            <button @click="go(2,'待处理')">查看任务</button>
          </div>
          <div v-if="page === 0" class="section-title"><h3>最近任务</h3>
            <button class="text" @click="go(2)">全部记录<ChevronRight/></button>
          </div>
          <div v-else class="bar row">
            <div class="filters"><button v-for="item in ['全部','A4 文档','气球小票','待处理']" :key="item" :class="{active: filter===item}" @click="filter=item">{{ item }}</button></div>
            <div class="field"><Search/><input aria-label="搜索任务" v-model="query" type="search" placeholder="任务、设备或编号"></div>
          </div>
          <article class="table">
            <div class="tr th"><span>任务</span><span>设备</span><span>状态</span><span>领取时间</span></div>
            <button class="tr" v-for="job in jobs" :key="job.id" @click="details(job)">
              <span class="row"><component :class="job.kind" :is="job.kind === 'receipt' ? ReceiptText : FileText"/><span class="ellipsis">{{ job.title || job.id }}</span></span>
              <span class="ellipsis muted">{{ job.printer || '—' }}</span>
              <span class="state" :class="{amber: waiting(job)}"><component :is="waiting(job) ? Clock3 : job.state === 'done' ? CircleCheck : History"/>{{ v.demo ? '演练完成' : labels[job.state] }}</span>
              <span class="muted">{{ time(job.at) }}</span>
            </button>
            <div v-if="!jobs.length" class="empty"><History/>{{ !v.connected ? '连接工作站或进入演练后即可查看任务。' : query || filter!=='全部' ? '没有符合条件的任务' : '暂无打印任务' }}</div>
          </article>
          <p class="hint">{{ v.demo ? '演练记录只在本次演练期间显示。' : '优先展示待处理任务，最多显示 100 条。已回报表示系统接收了任务，出纸情况请现场核实。' }}</p>
        </template>
      </template>
    </section>
  </main>
  <dialog ref="dialog" aria-labelledby="modal-title">
    <template v-if="selected">
      <h3 id="modal-title">任务详情</h3>
      <dl><dt>任务</dt><dd>{{ selected.title }}</dd><dt>领取编号</dt><dd>{{ selected.id }}</dd>
        <dt>领取时间</dt><dd>{{ time(selected.at, true) }}</dd><dt>设备</dt><dd>{{ selected.printer || '未分配' }}</dd>
        <dt>处理结果</dt><dd>{{ selected.detail }}</dd></dl>
      <p v-if="selected.state === 'review'">请先检查现场纸张和系统队列。开印超过两分钟后，在 Hydro「桌面打印待核对」中处理，避免重复出纸。</p>
      <p v-if="selected.state === 'report'">后台会自动补报，请勿重新打印。</p>
      <div class="actions"><button @click="dialog?.close()">关闭</button></div>
    </template>
    <template v-else>
      <h3 id="modal-title">{{ modal.title }}</h3>
      <p>{{ modal.prompt }}</p>
      <div class="actions"><button @click="dialog?.close()">取消</button><button :class="modal.action === 'sample' ? 'primary' : 'danger'" @click="approve">{{ modal.button }}</button></div>
    </template>
  </dialog>
  <div v-if="toast" class="toast" role="status"><Check/>{{ toast }}</div>
</template>
