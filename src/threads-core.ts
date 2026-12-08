// 「支线」标签页的纯逻辑：过滤、排序、分组与 HTML 生成。不碰 DOM 和 Orca，所以能在 Node 里测；DOM 接线在 threads-editor.ts。
// 数据来自 dev 上的 src/threads.ts（经 worker 的 threads.get）：支线由 Hermes 维护，这个页面只看，不改。
import type { ThreadStatus, ThreadView, ThreadsView } from '../../src/panel/threads-view.ts'

/** 状态：中文名、颜色、「要我管的在前」的顺序（等你、卡住在最前）。 */
export const ST: Record<ThreadStatus, { name: string; color: string; rank: number }> = {
  user: { name: '等你', color: '#d97706', rank: 0 },
  stuck: { name: '卡住', color: '#dc2626', rank: 1 },
  dept: { name: '部门在做', color: '#2563eb', rank: 2 },
  watch: { name: '观察中', color: '#7c3aed', rank: 3 },
  routine: { name: '例行', color: '#64748b', rank: 4 },
  done: { name: '完成', color: '#16a34a', rank: 5 },
}
export const STATUS_ORDER = Object.keys(ST) as ThreadStatus[]

export type SortKey = 'attn' | 'last' | 'start' | 'idle'
export type GroupKey = 'dept' | 'bot' | 'none'

export interface UiState {
  q: string
  /** 点选的状态 chip；为空时按「隐藏已完成」 */
  statuses: ThreadStatus[]
  dept: string
  bot: string
  /** 最近活动：0 全部，1 今天，3 近 3 天，7 近 7 天 */
  days: 0 | 1 | 3 | 7
  sort: SortKey
  group: GroupKey
  hideDone: boolean
  /** 展开的行（支线 id + 分组键，同一条支线在不同分组下各自展开） */
  open: string[]
}

export const initialUi = (): UiState => ({ q: '', statuses: [], dept: '', bot: '', days: 0, sort: 'attn', group: 'dept', hideDone: true, open: [] })

export const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const pad = (n: number): string => String(n).padStart(2, '0')
export const fmt = (ms: number): string => {
  const d = new Date(ms)
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
export const ago = (ms: number, now: number): string => {
  const m = (now - ms) / 60_000
  if (m < 1) return '刚刚'
  if (m < 60) return `${Math.round(m)} 分钟前`
  const h = m / 60
  if (h < 24) return `${Math.round(h)} 小时前`
  return `${Math.round(h / 24)} 天前`
}

const ITEM_MARK: Record<string, string> = { done: '✓', canceled: '已取消', needs_you: '等你' }

const attention = (t: ThreadView): boolean => t.status === 'user' || t.status === 'stuck'

function haystack(t: ThreadView): string {
  return [t.title, t.next, ...t.warns, t.dept, ...t.bots, ...t.chats.map((c) => c.title), ...t.items.flatMap((i) => [`#${i.number}`, `${i.bot} #${i.number}`, i.title])].join(' ').toLowerCase()
}

/** 过滤并排序。 */
export function visible(threads: ThreadView[], ui: UiState, now: number): ThreadView[] {
  const q = ui.q.trim().toLowerCase()
  let cut = 0
  if (ui.days) {
    const d = new Date(now)
    d.setHours(0, 0, 0, 0)
    d.setDate(d.getDate() - (ui.days - 1))
    cut = d.getTime()
  }
  const rows = threads.filter((t) => {
    if (ui.statuses.length ? !ui.statuses.includes(t.status) : ui.hideDone && t.status === 'done') return false
    if (ui.dept && t.dept !== ui.dept) return false
    if (ui.bot && !t.bots.includes(ui.bot)) return false
    if (cut && t.lastActivityAt < cut) return false
    return !q || haystack(t).includes(q)
  })
  rows.sort((a, b) =>
    ui.sort === 'last' ? b.lastActivityAt - a.lastActivityAt
    : ui.sort === 'start' ? b.startedAt - a.startedAt
    : ui.sort === 'idle' ? a.lastActivityAt - b.lastActivityAt
    : ST[a.status].rank - ST[b.status].rank || a.lastActivityAt - b.lastActivityAt,
  )
  return rows
}

/** 分组：组按各自第一行在排序里出现的先后；按 bot 分时，跨 bot 的支线在每个 bot 下都出现。 */
export function groupRows(rows: ThreadView[], group: GroupKey): { key: string; rows: ThreadView[] }[] {
  if (group === 'none') return [{ key: '', rows }]
  const out = new Map<string, ThreadView[]>()
  for (const t of rows) for (const k of group === 'dept' ? [t.dept] : t.bots.length ? t.bots : ['（无 bot）']) out.set(k, [...(out.get(k) ?? []), t])
  return [...out].map(([key, r]) => ({ key, rows: r }))
}

export function renderSummary(threads: ThreadView[], ui: UiState): string {
  const chips = STATUS_ORDER.map((k) => {
    const n = threads.filter((t) => t.status === k).length
    return `<span class="chip${ui.statuses.includes(k) ? ' on' : ''}" data-s="${k}"><span class="dot" style="background:${ST[k].color}"></span>${ST[k].name}<b>${n}</b></span>`
  })
  const chatCount = new Set(threads.flatMap((t) => t.chats.map((c) => c.chatId ?? `${c.bot}\u0000${c.title}`))).size
  return `${chips.join('')}<span class="chip total" data-s="">共 ${threads.length} 条支线 · ${chatCount} 个对话</span>`
}

function pill(t: ThreadView): string {
  const c = ST[t.status].color
  const hint = t.statusSource === 'auto' ? ' title="由挂着的 item / 活动时间自动推算"' : ''
  return `<span class="pill"${hint} style="color:${c};background:color-mix(in srgb,${c} 13%,transparent)"><span class="dot" style="background:${c}"></span>${ST[t.status].name}${t.statusSource === 'auto' ? '<i>自动</i>' : ''}</span>`
}

function renderRow(t: ThreadView, key: string, ui: UiState, now: number): string {
  const id = `${key}|${t.id}`
  const open = ui.open.includes(id)
  const chats = t.chats
    .map((c) => {
      const title = c.title || '（没起标题的对话）'
      const btn = c.chatId
        ? `<button class="jump" data-copy="${esc(c.chatId)}" data-label="${esc(`${c.bot} · ${title}`)}">复制对话 id</button>`
        : '<button class="jump" disabled title="导入时没找到这个对话">没对上对话</button>'
      return `<div class="ln"><span class="bot">${esc(c.bot)}</span><span>${esc(title)}${c.chatId ? ` <code>${esc(c.chatId.slice(0, 8))}</code>` : ''}</span><span class="tm">${c.lastActivityAt === null ? '—' : fmt(c.lastActivityAt)}</span>${btn}</div>`
    })
    .join('')
  const items = t.items
    .map((i) => {
      const mark = i.status ? ITEM_MARK[i.status] : undefined
      const text = `${esc(i.bot)} #${i.number}${mark ? ` ${mark}` : ''}`
      return `<span title="${esc(i.title)}">${i.status === 'canceled' ? `<s>${text}</s>` : text}</span>`
    })
    .join('')
  return `<div class="row${open ? ' open' : ''}" data-id="${esc(id)}">
   <div class="head">${pill(t)}
    <div><div class="title">${esc(t.title)}</div>${t.next ? `<div class="next">${esc(t.next)}</div>` : ''}${t.warns.map((w) => `<div class="warn">⚠ ${esc(w)}</div>`).join('')}
     <div class="bots">${t.bots.map((b) => `<span class="bot">${esc(b)}</span>`).join('')}${t.bots.length > 1 ? '<span class="bot cross">跨 bot</span>' : ''}</div></div>
    <div class="meta"><div class="t">${ago(t.lastActivityAt, now)}</div><div>${fmt(t.lastActivityAt)}</div><div>始于 ${fmt(t.startedAt).slice(0, 5)}</div><div>${t.chats.length} 对话 · ${t.items.length} item</div></div>
   </div>
   <div class="body"><h4>相关对话</h4>${chats || '<div class="none">没有挂对话</div>'}
    <div class="hint">Orca 的插件接口打不开 bot 的对话：点「复制对话 id」，到 Orca 的 bot 页按标题或 id 找。</div>
    ${t.items.length ? `<h4>相关 item</h4><div class="items">${items}</div>` : ''}
   </div></div>`
}

export function renderList(threads: ThreadView[], ui: UiState, now: number): string {
  const rows = visible(threads, ui, now)
  if (!rows.length) return `<div class="empty">${threads.length ? '没有符合条件的支线' : '还没有支线。Hermes 用 <code>node src/threads.ts new</code> 建，处理用户消息和部门回信时把对话、item 挂上来。'}</div>`
  return groupRows(rows, ui.group)
    .map((g) => {
      const attn = g.rows.filter(attention).length
      const head = g.key ? `<div class="grp">${esc(g.key)}<span>${g.rows.length} 条${attn ? ` · ${attn} 条要你管` : ''}</span></div>` : ''
      return head + g.rows.map((t) => renderRow(t, g.key || 'n', ui, now)).join('')
    })
    .join('')
}

/** 部门、bot 下拉框的选项（全部出现过的，按出现先后）。 */
export function filterOptions(threads: ThreadView[]): { depts: string[]; bots: string[] } {
  return { depts: [...new Set(threads.map((t) => t.dept))], bots: [...new Set(threads.flatMap((t) => t.bots))] }
}

/** 顶部「要你管」条数（等你 + 卡住）。 */
export const attentionCount = (view: ThreadsView): number => view.threads.filter(attention).length

export const STYLE = `
:root{color-scheme:light dark}
*{box-sizing:border-box}
body{margin:0;background:var(--orca-background,#fff);color:var(--orca-foreground,#171717);font-family:var(--orca-font-sans,system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif);font-size:13px;line-height:1.5}
.wrap{max-width:1180px;margin:0 auto;padding:16px 20px 28px}
.top{display:flex;flex-wrap:wrap;gap:10px;align-items:baseline;margin-bottom:12px}
.top h1{margin:0;font-size:16px}
.top .n{font-size:11px;padding:0 7px;border-radius:9px;background:var(--orca-muted,#f3f4f6)}
.top .stamp{color:var(--orca-muted-foreground,#6b7280);font-size:12px}
.top button{margin-left:auto}
.problems{margin:0 0 10px;padding:6px 10px;border-radius:6px;font-size:12px;color:#b45309;background:color-mix(in srgb,#f59e0b 14%,transparent)}
.sum{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px}
.chip{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid var(--orca-border,#e5e7eb);border-radius:999px;background:var(--orca-card,#fff);color:var(--orca-card-foreground,#171717);cursor:pointer;font-size:12px;user-select:none}
.chip b{font-weight:600}
.chip.on{border-color:var(--orca-ring,#9ca3af);background:var(--orca-secondary,#f3f4f6)}
.chip:hover{background:var(--orca-accent,#f3f4f6);color:var(--orca-accent-foreground,#171717)}
.chip.total{border-style:dashed}
.dot{width:8px;height:8px;border-radius:50%;flex:none}
.bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px}
.bar input,.bar select{font:inherit;font-size:12px;padding:5px 8px;border:1px solid var(--orca-input,#e5e7eb);border-radius:calc(var(--orca-radius,8px) - 2px);background:var(--orca-background,#fff);color:var(--orca-foreground,#171717)}
.bar input[type=search]{flex:1 1 180px;min-width:140px}
.bar label{font-size:12px;color:var(--orca-muted-foreground,#6b7280);display:flex;align-items:center;gap:4px}
.seg{display:inline-flex;border:1px solid var(--orca-input,#e5e7eb);border-radius:calc(var(--orca-radius,8px) - 2px);overflow:hidden}
.seg button{font:inherit;font-size:12px;padding:5px 10px;border:0;background:var(--orca-background,#fff);color:var(--orca-muted-foreground,#6b7280);cursor:pointer}
.seg button.on{background:var(--orca-secondary,#f3f4f6);color:var(--orca-foreground,#171717);font-weight:600}
.grp{margin:14px 0 6px;font-size:12px;font-weight:600;color:var(--orca-muted-foreground,#6b7280);display:flex;gap:8px;align-items:baseline}
.grp span{font-weight:400}
.row{border:1px solid var(--orca-border,#e5e7eb);border-radius:var(--orca-radius,8px);background:var(--orca-card,#fff);color:var(--orca-card-foreground,#171717);margin-bottom:6px}
.head{display:grid;grid-template-columns:96px 1fr auto;gap:10px;padding:9px 12px;cursor:pointer;align-items:start}
.head:hover{background:var(--orca-accent,#f9fafb);border-radius:var(--orca-radius,8px)}
.pill{display:inline-flex;align-items:center;gap:5px;font-size:11px;padding:1px 8px;border-radius:999px;white-space:nowrap;justify-self:start;margin-top:1px}
.pill i{font-style:normal;opacity:.7;font-size:10px}
.title{font-weight:600}
.next{color:var(--orca-muted-foreground,#6b7280);font-size:12px;margin-top:2px}
.warn{display:table;font-size:11px;margin-top:4px;padding:0 6px;border-radius:4px;color:#b45309;background:color-mix(in srgb,#f59e0b 14%,transparent)}
.bots{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px}
.bot{font-size:11px;padding:0 6px;border-radius:4px;background:var(--orca-muted,#f3f4f6);color:var(--orca-muted-foreground,#4b5563)}
.bot.cross{background:transparent}
.meta{text-align:right;font-size:11px;color:var(--orca-muted-foreground,#6b7280);white-space:nowrap}
.meta .t{color:var(--orca-foreground,#171717);font-size:12px}
.body{display:none;border-top:1px dashed var(--orca-border,#e5e7eb);padding:8px 12px 10px 118px}
.row.open .body{display:block}
.body h4{margin:6px 0 4px;font-size:11px;font-weight:600;color:var(--orca-muted-foreground,#6b7280)}
.ln{display:grid;grid-template-columns:auto 1fr auto auto;gap:8px;align-items:center;padding:3px 0;font-size:12px}
.ln .tm{color:var(--orca-muted-foreground,#6b7280);font-family:var(--orca-font-mono,ui-monospace,monospace);font-size:11px}
.ln code,.hint code,.empty code{font-family:var(--orca-font-mono,ui-monospace,monospace);font-size:11px;color:var(--orca-muted-foreground,#6b7280)}
.none,.hint{font-size:11px;color:var(--orca-muted-foreground,#6b7280);margin:2px 0}
.jump,.refresh{font:inherit;font-size:11px;padding:2px 8px;border-radius:5px;border:1px solid var(--orca-border,#e5e7eb);background:var(--orca-background,#fff);color:var(--orca-foreground,#171717);cursor:pointer}
.jump:hover,.refresh:hover{background:var(--orca-accent,#f3f4f6);color:var(--orca-accent-foreground,#171717)}
.jump:disabled{opacity:.5;cursor:default}
.items{display:flex;flex-wrap:wrap;gap:6px;font-size:12px}
.items span{padding:1px 7px;border:1px solid var(--orca-border,#e5e7eb);border-radius:5px}
.items s{color:var(--orca-muted-foreground,#9ca3af)}
.empty{padding:24px;text-align:center;color:var(--orca-muted-foreground,#6b7280)}
.toast{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);max-width:90vw;background:var(--orca-popover,#111);color:var(--orca-popover-foreground,#fff);border:1px solid var(--orca-border,#333);padding:7px 14px;border-radius:8px;font-size:12px;opacity:0;transition:opacity .2s;pointer-events:none}
.toast.on{opacity:1}
@media (max-width:640px){.head{grid-template-columns:1fr}.meta{text-align:left}.body{padding-left:12px}}
`
