// 「支线」标签页：自定义编辑器，接管 docs/threads.threads（占位文件，内容不用）；决策台面板里的「在主区域打开」按钮经 worker 打开它。
// 在主区域占一整个标签页，比右侧窄栏宽得多。数据经 worker 的 threads.get 来自 dev；页面只看，不改任何东西。
// 纯逻辑与 HTML 生成在 threads-core.ts；这里只管 DOM 接线、取数与刷新。
import type { ThreadsView } from '../../src/panel/threads-view.ts'
import { STYLE, attentionCount, filterOptions, fmt, initialUi, renderList, renderSummary } from './threads-core'
import type { GroupKey, SortKey, UiState } from './threads-core'

const REFRESH_MS = 60_000
const ui: UiState = initialUi()
let view: ThreadsView | null = null
/** 服务端时间与本机时钟的差：「几小时前」按服务端的现在算 */
let skew = 0
let loading = false
let problem: string | null = null

const $ = <T extends HTMLElement>(s: string): T => document.querySelector(s) as T
const nowMs = (): number => Date.now() + skew

document.title = '支线'
document.head.insertAdjacentHTML('beforeend', `<style>${STYLE}</style>`)
document.body.innerHTML = `<div class="wrap">
  <div class="top"><h1>支线</h1><span class="n" id="n" title="等你 + 卡住"></span><span class="stamp" id="stamp"></span><button class="refresh" id="reload">重新读取</button></div>
  <div class="problems" id="problems" hidden></div>
  <div class="sum" id="sum"></div>
  <div class="bar">
    <input id="q" type="search" placeholder="搜主题、卡点、bot、item 号…">
    <label>部门<select id="fDept"><option value="">全部</option></select></label>
    <label>bot<select id="fBot"><option value="">全部</option></select></label>
    <label>最近活动<select id="fDate"><option value="0">全部</option><option value="1">今天</option><option value="3">近 3 天</option><option value="7">近 7 天</option></select></label>
    <label>排序<select id="sort">
      <option value="attn">先看要我管的</option><option value="last">最近活动</option><option value="start">开始时间</option><option value="idle">闲置最久</option>
    </select></label>
    <div class="seg" id="grp"><button data-g="dept" class="on">按部门</button><button data-g="bot">按 bot</button><button data-g="none">不分组</button></div>
    <label><input type="checkbox" id="hideDone" checked> 隐藏已完成</label>
  </div>
  <div id="list"></div>
</div>
<div class="toast" id="toast"></div>`

function fillSelect(sel: HTMLSelectElement, values: string[]): void {
  const keep = sel.value
  sel.length = 1
  for (const v of values) sel.add(new Option(v, v))
  sel.value = values.includes(keep) ? keep : ''
}

function paintList(): void {
  if (!view) return
  $('#sum').innerHTML = renderSummary(view.threads, ui)
  $('#list').innerHTML = renderList(view.threads, ui, nowMs())
}

function paint(): void {
  const p = $('#problems')
  const lines = [...(problem ? [problem] : []), ...(view?.problems ?? [])]
  p.hidden = !lines.length
  p.textContent = lines.join('；')
  if (view) {
    const n = attentionCount(view)
    $('#n').textContent = String(n)
    $('#n').hidden = n === 0
    $('#stamp').textContent = `更新于 ${fmt(nowMs())}`
    const opts = filterOptions(view.threads)
    fillSelect($<HTMLSelectElement>('#fDept'), opts.depts)
    fillSelect($<HTMLSelectElement>('#fBot'), opts.bots)
    if (!$<HTMLSelectElement>('#fDept').value) ui.dept = ''
    if (!$<HTMLSelectElement>('#fBot').value) ui.bot = ''
  }
  $('#reload').textContent = loading ? '读取中…' : '重新读取'
  ;($('#reload') as HTMLButtonElement).disabled = loading
  paintList()
}

async function load(): Promise<void> {
  if (loading) return
  loading = true
  paint()
  try {
    view = await orca.plugin.request('threads.get')
    skew = view.now - Date.now()
    problem = null
  } catch (err) {
    problem = `读取失败：${err instanceof Error ? err.message : String(err)}（连接设置：右侧「决策台」面板与本插件的设置里）`
  } finally {
    loading = false
    paint()
  }
}

let toastTimer: ReturnType<typeof setTimeout> | undefined
function toast(text: string): void {
  const el = $('#toast')
  el.textContent = text
  el.classList.add('on')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.remove('on'), 2600)
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.cssText = 'position:fixed;opacity:0'
    document.body.append(ta)
    ta.select()
    try {
      return document.execCommand('copy')
    } catch {
      return false
    } finally {
      ta.remove()
    }
  }
}

document.addEventListener('click', (e) => {
  const target = e.target as HTMLElement
  const j = target.closest<HTMLElement>('.jump[data-copy]')
  if (j) {
    const id = j.dataset.copy!
    void copy(id).then((ok) => toast(ok ? `已复制对话 id：${j.dataset.label}` : `没能写入剪贴板，对话 id：${id}（${j.dataset.label}）`))
    return
  }
  if (target.closest('#reload')) {
    void load()
    return
  }
  const chip = target.closest<HTMLElement>('.chip')
  if (chip) {
    const s = chip.dataset.s as UiState['statuses'][number] | ''
    if (!s) ui.statuses = []
    else ui.statuses = ui.statuses.includes(s) ? ui.statuses.filter((x) => x !== s) : [...ui.statuses, s]
    paintList()
    return
  }
  const g = target.closest<HTMLElement>('.seg button')
  if (g) {
    ui.group = g.dataset.g as GroupKey
    document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b === g))
    paintList()
    return
  }
  const head = target.closest('.head')
  if (head) {
    const row = head.parentElement!
    const id = row.dataset.id!
    ui.open = ui.open.includes(id) ? ui.open.filter((x) => x !== id) : [...ui.open, id]
    row.classList.toggle('open')
  }
})

const bind = (sel: string, apply: (el: HTMLInputElement) => void): void => {
  $(sel).addEventListener('input', (e) => {
    apply(e.target as HTMLInputElement)
    paintList()
  })
}
bind('#q', (el) => (ui.q = el.value))
bind('#fDept', (el) => (ui.dept = el.value))
bind('#fBot', (el) => (ui.bot = el.value))
bind('#fDate', (el) => (ui.days = Number(el.value) as UiState['days']))
bind('#sort', (el) => (ui.sort = el.value as SortKey))
bind('#hideDone', (el) => (ui.hideDone = el.checked))

// 回到这个标签页、以及每分钟，都重新读一次：支线随 Hermes 的整理和 Orca 里的动静变
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void load()
})
setInterval(() => {
  if (document.visibilityState === 'visible') void load()
}, REFRESH_MS)
void load()

