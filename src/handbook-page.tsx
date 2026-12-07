// 决策台的「手册」页：只读浏览知识库里的决策手册与否决清单（bot 判断「如果是用户会怎么做」的依据）。
// 两份手册各一个标签，每份按领域分节，条目列成表；选一行看规则全文、每次出现的原话 / 行为、日期与来源，以及「⚠」标注。
// 没有任何修改入口：手册由偏好蒸馏每周写入、秘书在用户否决时追加，要改请直接改知识库里的文件。每次打开这一页都重新读。
import { atom, Badge, Box, Button, Callout, Code, Heading, plugin, read, set, Spinner, Stack, Tab, Table, Tabs, Text } from 'orca'
import type { OrcaNode } from 'orca'
import { connectionBox } from './connection'
import type { BookView, EntryView, HandbookView, SectionView } from '../../src/panel/handbook-view.ts'

const loaded = atom<HandbookView | null>(null)
const problem = atom<string | null>(null)
const busy = atom(false)
const bookSel = atom<string>('决策手册')
/** 选中的领域；null 表示取这份手册第一个有条目的领域 */
const domainSel = atom<string | null>(null)
/** 选中的条目 id */
const picked = atom<string | null>(null)

const COLUMNS = [
  { key: 'kind', label: '类别', width: 'xs' },
  { key: 'tier', label: '档位', width: 'sm' },
  { key: 'rule', label: '规则', minWidth: 'md' },
  { key: 'latest', label: '最近', width: 'sm', hideBelow: 'md' },
  { key: 'status', label: '状态', width: 'xs' },
] as const

export async function loadHandbook(): Promise<void> {
  set(busy, true)
  try {
    set(loaded, await plugin.request('handbook.get'))
    set(problem, null)
  } catch (err) {
    set(problem, `读取失败：${err instanceof Error ? err.message : String(err)}`)
  } finally {
    set(busy, false)
  }
}

const count = (b: BookView): number => b.sections.reduce((n, s) => n + s.entries.length, 0)

function header(): OrcaNode {
  return (
    <Stack gap="xs">
      <Box direction="row" wrap justify="between" align="center" gap="sm">
        <Heading level={2}>决策台 · 手册</Heading>
        <Button variant="ghost" icon="refresh" disabled={read(busy)} onPress={loadHandbook}>
          重新载入
        </Button>
      </Box>
      <Text muted size="sm">
        只读。bot 拿不准时照这里办：「原话」档直接照办（否决清单里的直接归档），「推测」档仍要问你。偏好蒸馏每周写入，你在秘书对话里否决自主决定时由秘书追加；要改请直接改知识库里的文件。
      </Text>
    </Stack>
  )
}

function detail(e: EntryView): OrcaNode {
  return (
    <Box key={`entry.${e.id}`} padding="sm" border radius="md" gap="xs">
      <Box direction="row" wrap gap="xs" align="center">
        <Badge tone={e.kind === '否决' ? 'danger' : 'accent'}>{e.kind}</Badge>
        <Badge tone={e.tier.startsWith('原话') ? 'success' : 'warning'}>{e.tier}</Badge>
        {e.overturned ? <Badge tone="danger">已推翻</Badge> : null}
        <Code>{`^${e.id}`}</Code>
      </Box>
      <Text weight="semibold">{e.rule}</Text>
      {e.evidence.map((x, i) => (
        <Box key={`entry.${e.id}.ev${i}`} gap="none">
          <Text size="sm">{`${x.label}：「${x.quote}」`}</Text>
          <Text muted size="xs">{`日期：${x.date} · 来源：${x.source}`}</Text>
        </Box>
      ))}
      {e.notes.map((n, i) => (
        <Text key={`entry.${e.id}.note${i}`} tone={n.startsWith('已推翻') ? 'danger' : 'warning'} size="xs">
          {`⚠ ${n}`}
        </Text>
      ))}
    </Box>
  )
}

function section(book: BookView, s: SectionView): OrcaNode {
  const id = read(picked)
  const chosen = s.entries.find((e) => e.id === id)
  return (
    <Stack gap="sm">
      <Table
        key={`${book.name}.${s.domain}`}
        label={`${book.name} · ${s.domain}`}
        columns={COLUMNS}
        rows={s.entries.map((e) => ({
          key: e.id,
          cells: { kind: e.kind, tier: e.tier, rule: e.rule, latest: e.latest, status: e.overturned ? '已推翻' : '' },
        }))}
        selectionMode="single"
        selected={chosen ? [chosen.id] : []}
        onSelectionChange={({ keys }) => set(picked, keys[0] ?? null)}
        maxHeight="md"
        emptyText="这一节还没有条目"
      />
      {chosen ? (
        detail(chosen)
      ) : s.entries.length ? (
        <Text muted size="xs">
          选一行看规则全文、原话、日期与来源
        </Text>
      ) : null}
    </Stack>
  )
}

function bookBody(dir: string, book: BookView): OrcaNode {
  if (book.problem) return <Callout tone="danger" title={`${book.problem}：${dir}/${book.file}`} />
  const domain = read(domainSel) ?? book.sections.find((s) => s.entries.length)?.domain ?? book.sections[0]?.domain
  const overturned = book.sections.reduce((n, s) => n + s.entries.filter((e) => e.overturned).length, 0)
  return (
    <Stack gap="sm">
      <Text muted size="xs">{`${dir}/${book.file} · ${count(book)} 条，其中已推翻 ${overturned} 条`}</Text>
      <Tabs
        label={`${book.name} · 领域`}
        value={domain}
        onChange={(v) => {
          set(domainSel, v)
          set(picked, null)
        }}
      >
        {book.sections.map((s) => (
          <Tab key={s.domain} value={s.domain} label={`${s.domain}（${s.entries.length}）`}>
            {s.domain === domain ? section(book, s) : null}
          </Tab>
        ))}
      </Tabs>
    </Stack>
  )
}

export function HandbookPage(): OrcaNode {
  const view = read(loaded)
  const failed = read(problem)
  if (!view) {
    return (
      <Stack gap="md">
        {header()}
        {failed ? <Callout tone="danger" title={failed} /> : <Spinner label="正在读取决策手册与否决清单" />}
        {failed ? connectionBox(loadHandbook) : null}
      </Stack>
    )
  }
  const selected = read(bookSel)
  return (
    <Stack gap="md">
      {header()}
      {failed ? <Callout tone="danger" title={failed} /> : null}
      <Tabs
        label="手册"
        value={selected}
        onChange={(v) => {
          set(bookSel, v)
          set(domainSel, null)
          set(picked, null)
        }}
      >
        {view.books.map((b) => (
          <Tab key={b.name} value={b.name} label={b.problem ? `${b.name}（读不到）` : `${b.name}（${count(b)}）`}>
            {b.name === selected ? bookBody(view.dir, b) : null}
          </Tab>
        ))}
      </Tabs>
    </Stack>
  )
}
