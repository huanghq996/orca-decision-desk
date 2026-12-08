// 支线页的纯逻辑：过滤、排序、分组、HTML 生成与转义。`orca plugin test orca-plugin` 跑。
import { assert, test } from 'orca/testing'
import type { ThreadView } from '../../src/panel/threads-view.ts'
import { ST, attentionCount, ago, esc, filterOptions, fmt, groupRows, initialUi, renderList, renderSummary, visible } from './threads-core'

const NOW = new Date(2026, 11, 8, 16, 45).getTime()
const H = 3_600_000
const at = (hoursAgo: number): number => NOW - hoursAgo * H

function t(over: Partial<ThreadView> & Pick<ThreadView, 'id' | 'title'>): ThreadView {
  return { dept: '量化', status: 'dept', statusSource: 'manual', next: '', warns: [], startedAt: at(48), lastActivityAt: at(1), bots: ['Quant'], chats: [], items: [], ...over }
}

const THREADS: ThreadView[] = [
  t({ id: 't001', title: 'AI 用惯性 v3', status: 'dept', lastActivityAt: at(0.2), bots: ['Hermes', 'Quant'], next: '修指标接入', items: [{ bot: 'Quant', number: 93, title: '修指标接入', status: 'in_progress' }] }),
  t({ id: 't002', title: '数据目录盘点', status: 'stuck', lastActivityAt: at(30), startedAt: at(100) }),
  t({ id: 't003', title: '萌宠试片', dept: '自媒体', status: 'user', statusSource: 'auto', lastActivityAt: at(2), startedAt: at(5), bots: ['Media', 'Hermes'], warns: ['item #96 已被标完成，但问题没答'], items: [{ bot: 'Media', number: 96, title: '试片', status: 'done' }] }),
  t({ id: 't004', title: '已完成的旧事', status: 'done', lastActivityAt: at(100), startedAt: at(120), dept: '工作台', bots: ['Hermes'] }),
  t({ id: 't005', title: '日报', status: 'routine', dept: '工作台', lastActivityAt: at(8), startedAt: at(20), bots: ['Hermes'] }),
]

test('默认隐藏已完成；点选状态 chip 时只看选中的（含已完成）；取消隐藏则全列', () => {
  const ui = initialUi()
  assert.deepEqual(visible(THREADS, ui, NOW).map((x) => x.id), ['t003', 't002', 't001', 't005'])
  assert.deepEqual(visible(THREADS, { ...ui, statuses: ['done'] }, NOW).map((x) => x.id), ['t004'])
  assert.deepEqual(visible(THREADS, { ...ui, statuses: ['user', 'stuck'] }, NOW).map((x) => x.id), ['t003', 't002'])
  assert.equal(visible(THREADS, { ...ui, hideDone: false }, NOW).length, 5)
})

test('过滤：部门、bot、最近活动（今天 / 近 3 天 / 近 7 天按自然日算）、搜索（主题、卡点、bot、item 号、警示）', () => {
  const ui = { ...initialUi(), hideDone: false }
  assert.deepEqual(visible(THREADS, { ...ui, dept: '自媒体' }, NOW).map((x) => x.id), ['t003'])
  assert.deepEqual(visible(THREADS, { ...ui, bot: 'Hermes' }, NOW).map((x) => x.id), ['t003', 't001', 't005', 't004'])
  // 今天 = 12-08 00:00 起：t002（30 小时前）、t004 不在
  assert.deepEqual(visible(THREADS, { ...ui, days: 1 }, NOW).map((x) => x.id), ['t003', 't001', 't005'])
  assert.deepEqual(visible(THREADS, { ...ui, days: 3 }, NOW).map((x) => x.id), ['t003', 't002', 't001', 't005'])
  assert.deepEqual(visible(THREADS, { ...ui, days: 7 }, NOW).length, 5)
  for (const [q, ids] of [['惯性', ['t001']], ['修指标', ['t001']], ['media', ['t003']], ['#96', ['t003']], ['media #96', ['t003']], ['问题没答', ['t003']], ['不存在', []]] as const) {
    assert.deepEqual(visible(THREADS, { ...ui, q }, NOW).map((x) => x.id), [...ids], q)
  }
})

test('排序：先看要我管的（等你、卡住在前，同档里闲置久的在前）/ 最近活动 / 开始时间 / 闲置最久', () => {
  const ui = { ...initialUi(), hideDone: false }
  assert.deepEqual(visible(THREADS, ui, NOW).map((x) => x.id), ['t003', 't002', 't001', 't005', 't004'])
  assert.deepEqual(visible(THREADS, { ...ui, sort: 'last' }, NOW).map((x) => x.id), ['t001', 't003', 't005', 't002', 't004'])
  assert.deepEqual(visible(THREADS, { ...ui, sort: 'start' }, NOW).map((x) => x.id), ['t003', 't005', 't001', 't002', 't004'])
  assert.deepEqual(visible(THREADS, { ...ui, sort: 'idle' }, NOW).map((x) => x.id), ['t004', 't002', 't005', 't003', 't001'])
})

test('分组：按部门 / 按 bot（跨 bot 的在每个 bot 下都出现）/ 不分组；组按第一行出现的先后', () => {
  const rows = visible(THREADS, initialUi(), NOW)
  assert.deepEqual(groupRows(rows, 'dept').map((g) => [g.key, g.rows.map((x) => x.id)]), [['自媒体', ['t003']], ['量化', ['t002', 't001']], ['工作台', ['t005']]])
  assert.deepEqual(groupRows(rows, 'bot').map((g) => [g.key, g.rows.map((x) => x.id)]), [['Media', ['t003']], ['Hermes', ['t003', 't001', 't005']], ['Quant', ['t002', 't001']]])
  assert.deepEqual(groupRows(rows, 'none').map((g) => g.rows.length), [4])
})

test('顶部 chip 每种状态一个并带条数，点选的高亮；统计共几条支线、几个对话；要你管 = 等你 + 卡住', () => {
  const html = renderSummary(THREADS, { ...initialUi(), statuses: ['stuck'] })
  for (const k of Object.keys(ST) as (keyof typeof ST)[]) assert.match(html, new RegExp(`data-s="${k}"`))
  assert.match(html, /class="chip on" data-s="stuck"[^>]*>.*卡住<b>1<\/b>/)
  assert.match(html, /class="chip" data-s="dept"[^>]*>.*部门在做<b>1<\/b>/)
  assert.match(html, /共 5 条支线 · 0 个对话/)
  assert.equal(attentionCount({ now: NOW, problems: [], threads: THREADS }), 2)
  assert.deepEqual(filterOptions(THREADS), { depts: ['量化', '自媒体', '工作台'], bots: ['Hermes', 'Quant', 'Media'] })
})

test('每行：状态、主题、下一步、警示、涉及的 bot、最近活动（相对 + 绝对）、开始日期、对话数 / item 数；自动推算的状态有标记', () => {
  const html = renderList(THREADS, initialUi(), NOW)
  assert.match(html, /<div class="title">萌宠试片<\/div>/)
  assert.match(html, /⚠ item #96 已被标完成，但问题没答/)
  assert.match(html, /<i>自动<\/i>/)
  assert.match(html, /<div class="t">2 小时前<\/div><div>12-08 14:45<\/div><div>始于 12-08<\/div><div>0 对话 · 1 item<\/div>/)
  assert.match(html, /<span class="bot cross">跨 bot<\/span>/)
  assert.match(html, /<div class="grp">量化<span>2 条 · 1 条要你管<\/span><\/div>/)
  assert.match(html, /<div class="next">修指标接入<\/div>/)
})

test('展开：对话（bot、标题、时间、复制 id 按钮）与 item；没对上 chat id 的按钮禁用；展开状态按分组各自记', () => {
  const th = t({
    id: 't010',
    title: '甲',
    bots: ['Hermes', 'Quant'],
    chats: [
      { bot: 'Hermes', chatId: '58937f4e-597e-421e-abc3-c8e047d8ea89', title: 'Home', lastActivityAt: at(1) },
      { bot: 'Quant', chatId: null, title: '找不到的', lastActivityAt: null },
      { bot: 'Quant', chatId: '829f0ad8-1c95-4ca3-8641-9d8ab30c35ca', title: '', lastActivityAt: at(3) },
    ],
    items: [
      { bot: 'Quant', number: 93, title: 'x', status: 'done' },
      { bot: 'Quant', number: 97, title: 'y', status: 'canceled' },
      { bot: 'Hermes', number: 89, title: 'z', status: null },
    ],
  })
  const html = renderList([th], { ...initialUi(), group: 'bot', open: ['Quant|t010'] }, NOW)
  assert.equal((html.match(/class="row open"/g) ?? []).length, 1, '只有 Quant 组下那一份展开')
  assert.equal((html.match(/class="row"/g) ?? []).length, 1)
  assert.match(html, /data-copy="58937f4e-597e-421e-abc3-c8e047d8ea89" data-label="Hermes · Home">复制对话 id<\/button>/)
  assert.match(html, /<code>58937f4e<\/code>/)
  assert.match(html, /<button class="jump" disabled title="导入时没找到这个对话">没对上对话<\/button>/)
  assert.match(html, /没起标题的对话/)
  assert.match(html, />Quant #93 ✓<\/span>/)
  assert.match(html, /<s>Quant #97 已取消<\/s>/)
  assert.match(html, />Hermes #89<\/span>/)
  assert.match(html, /打不开 bot 的对话/)
})

test('空状态：没有支线时说明怎么来；过滤后为空时提示没有符合条件的', () => {
  assert.match(renderList([], initialUi(), NOW), /还没有支线.*threads\.ts new/)
  assert.match(renderList(THREADS, { ...initialUi(), q: '没有这个' }, NOW), /没有符合条件的支线/)
})

test('支线里的文字一律转义：主题、下一步、对话标题里的 HTML 不会被当成标记', () => {
  const evil = t({ id: 't011', title: '<img src=x onerror=alert(1)>', next: '"><script>x</script>', chats: [{ bot: 'Q<b>', chatId: 'a"b', title: '<i>标题</i>', lastActivityAt: at(1) }] })
  const html = renderList([evil], { ...initialUi(), open: ['量化|t011'] }, NOW)
  assert.ok(!/<img|<script|<i>标题/.test(html))
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.equal(esc(`<>&"'`), '&lt;&gt;&amp;&quot;&#39;')
})

test('时间：绝对时间 MM-DD HH:mm，相对时间按小时与天', () => {
  assert.equal(fmt(NOW), '12-08 16:45')
  assert.equal(ago(NOW - 30_000, NOW), '刚刚')
  assert.equal(ago(NOW - 12 * 60_000, NOW), '12 分钟前')
  assert.equal(ago(NOW - 5 * H, NOW), '5 小时前')
  assert.equal(ago(NOW - 50 * H, NOW), '2 天前')
})
