// 「决策台」侧栏面板，四页：「权限」每类动作一行，三档切换，字段带硬 / 软标签（布局参照用户截图）；「运行参数」见 limits-page.tsx；
// 「手册」只读浏览决策手册与否决清单，见 handbook-page.tsx（每次切到这一页都重新读）；
// 「支线」是概览加「在浏览器打开」web 页的链接，见 threads-page.tsx。
// 面板只管展示与编辑；文本解析、判定核心校验、写文件与 git 提交都在 worker。
import { atom, Badge, Box, Button, Callout, Heading, Input, plugin, read, set, Spinner, Stack, Tab, Tabs, Text, Toolbar, update } from 'orca'
import type { OrcaNode, Tone } from 'orca'
import type { CategoryView, FieldView, LoadResult, PolicyIssue, PolicyView, TierId } from '../../src/panel/policy-view.ts'
import { connectionBox, loadConnection } from './connection'
import { HandbookPage, loadHandbook } from './handbook-page'
import { LimitsPage, loadLimits } from './limits-page'
import { ThreadsPage, loadThreads } from './threads-page'

type DraftCategory = { tier: TierId; fields: Record<string, string>; note: string }
type Draft = Record<string, DraftCategory>

const TIERS: TierId[] = ['ask', 'scoped', 'auto']
const TIER_LABELS: Record<TierId, string> = { ask: '问我', scoped: '限范围', auto: '自动' }
const TIER_TONES: Record<TierId, Tone> = { ask: 'accent', scoped: 'warning', auto: 'danger' }
const TIER_HINTS: Partial<Record<TierId, string>> = { ask: '问我：识别到就拦，字段不生效', auto: '自动：只拦禁止类字段' }
const NOTE_PLACEHOLDER = '例：只在工作日；先在 Demo 跑三天'

const loaded = atom<LoadResult | null>(null)
const draft = atom<Draft>({})
/** 最近一次保存（或载入）被拒的问题与出错位置 */
const problem = atom<string | null>(null)
const issues = atom<PolicyIssue[]>([])
const status = atom<string | null>(null)
const busy = atom(false)

function draftOf(view: PolicyView): Draft {
  return Object.fromEntries(
    view.categories.map((c) => [c.id, { tier: c.tier, note: c.note, fields: Object.fromEntries(c.fields.map((f) => [f.key, f.text])) }]),
  )
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function load(): Promise<void> {
  set(busy, true)
  try {
    const result = await plugin.request('policy.get')
    set(loaded, result)
    if (result.ok) set(draft, draftOf(result.view))
    set(problem, null)
    set(issues, [])
    set(status, null)
  } catch (err) {
    set(problem, `读取失败：${errorText(err)}`)
  } finally {
    set(busy, false)
  }
}

async function save(): Promise<void> {
  const current = read(loaded)
  if (!current?.ok) return
  set(busy, true)
  set(status, null)
  try {
    const result = await plugin.request('policy.save', { revision: current.view.revision, categories: read(draft) })
    if (result.ok) {
      set(loaded, { ok: true, view: result.view })
      set(draft, draftOf(result.view))
      set(problem, null)
      set(issues, [])
      set(status, result.commit ? `已保存并提交 ${result.commit.slice(0, 7)}：${result.changes.join('；')}` : '没有改动，未提交')
    } else {
      set(problem, result.problem)
      set(issues, result.issues)
    }
  } catch (err) {
    set(problem, `保存失败：${errorText(err)}`)
  } finally {
    set(busy, false)
  }
}

function revert(): void {
  const current = read(loaded)
  if (current?.ok) set(draft, draftOf(current.view))
  set(problem, null)
  set(issues, [])
  set(status, null)
}

function edit(id: string, change: (c: DraftCategory) => DraftCategory, key: string): void {
  update(draft, (d) => ({ ...d, [id]: change(d[id]) }))
  update(issues, (xs) => xs.filter((e) => !(e.category === id && e.key === key)))
}

export function setup(): void {
  void load()
  void loadLimits()
  void loadConnection()
}

function header(): OrcaNode {
  return (
    <Box direction="row" wrap justify="between" align="center" gap="sm">
      <Box direction="row" wrap align="center" gap="sm">
        <Heading level={2}>决策台 · 权限</Heading>
        <Text muted size="sm">
          每类动作选一档；「限范围」时填字段
        </Text>
      </Box>
      <Box direction="row" gap="xs">
        <Badge tone="success">硬 = 调用前拦截</Badge>
        <Badge tone="warning">软 = 只进提示词</Badge>
      </Box>
    </Box>
  )
}

function line(
  id: string,
  label: string,
  inputLabel: string,
  enforce: 'hard' | 'soft',
  value: string,
  placeholder: string,
  disabled: boolean,
  error: string | undefined,
  onChange: (v: string) => void,
): OrcaNode {
  return (
    <Box key={`${id}.line`} gap="none">
      <Box direction="row" gap="sm" align="center">
        <Box width={84} shrink={false}>
          <Text size="sm" muted>
            {label}
          </Text>
        </Box>
        <Box grow>
          <Input key={id} label={inputLabel} labelHidden value={value} placeholder={placeholder} disabled={disabled} invalid={Boolean(error)} onChange={onChange} />
        </Box>
        <Badge tone={enforce === 'hard' ? 'success' : 'warning'}>{enforce === 'hard' ? '硬' : '软'}</Badge>
      </Box>
      {error ? (
        <Text key={`${id}.error`} tone="danger" size="xs">
          {`${label}：${error}`}
        </Text>
      ) : null}
    </Box>
  )
}

function row(c: CategoryView, d: DraftCategory, errors: Map<string, string>, isBusy: boolean): OrcaNode {
  const field = (f: FieldView): OrcaNode =>
    line(`${c.id}.${f.key}`, f.label, `${c.label} · ${f.label}`, f.enforce, d.fields[f.key] ?? '', f.placeholder, !f.activeIn.includes(d.tier), errors.get(`${c.id}.${f.key}`), (v) =>
      edit(c.id, (x) => ({ ...x, fields: { ...x.fields, [f.key]: v } }), f.key),
    )
  const hint = c.fields.length ? TIER_HINTS[d.tier] : undefined
  return (
    <Box key={c.id} direction="row" wrap gap="md" padding="sm" border radius="md">
      <Box width={168} shrink={false} gap="xs">
        <Text weight="semibold">{c.label}</Text>
        <Text muted size="xs">
          {c.description}
        </Text>
      </Box>
      <Box shrink={false} gap="xs">
        <Toolbar label={`${c.label} 档位`} gap="none">
          {TIERS.map((t) => (
            <Button
              key={`${c.id}.tier.${t}`}
              size="sm"
              variant={d.tier === t ? 'solid' : 'outline'}
              tone={d.tier === t ? TIER_TONES[t] : 'neutral'}
              disabled={isBusy}
              onPress={() => edit(c.id, (x) => ({ ...x, tier: t }), 'tier')}
            >
              {TIER_LABELS[t]}
            </Button>
          ))}
        </Toolbar>
        {hint ? (
          <Text muted size="xs">
            {hint}
          </Text>
        ) : null}
        {errors.get(`${c.id}.tier`) ? (
          <Text tone="danger" size="xs">
            {`档位：${errors.get(`${c.id}.tier`)}`}
          </Text>
        ) : null}
      </Box>
      <Box grow minWidth={240} gap="xs">
        {c.fields.map(field)}
        {line(`${c.id}.note`, '备注', `${c.label} · 备注`, 'soft', d.note, NOTE_PLACEHOLDER, false, errors.get(`${c.id}.note`), (v) =>
          edit(c.id, (x) => ({ ...x, note: v }), 'note'),
        )}
      </Box>
    </Box>
  )
}

function issueList(list: PolicyIssue[]): OrcaNode {
  return list.map((e) => (
    <Text key={e.at} size="xs">
      {`${e.at}：${e.message}`}
    </Text>
  ))
}

function PolicyPage(): OrcaNode {
  const result = read(loaded)
  const isBusy = read(busy)
  const saveProblem = read(problem)
  if (!result) {
    return (
      <Stack gap="md">
        {header()}
        {saveProblem ? <Callout tone="danger" title={saveProblem} /> : <Spinner label="正在读取权限配置" />}
        {saveProblem ? (
          <Button icon="refresh" disabled={isBusy} onPress={load}>
            重新载入
          </Button>
        ) : null}
        {saveProblem ? connectionBox(load) : null}
      </Stack>
    )
  }
  if (!result.ok) {
    return (
      <Stack gap="md">
        {header()}
        <Callout tone="danger" title={`权限配置读不出来：${result.problem}`}>
          {issueList(result.issues)}
          <Text size="xs">拦截器此时按「问我」收紧。请手动修好 config/policy.yaml 后重新载入。</Text>
        </Callout>
        <Button icon="refresh" disabled={isBusy} onPress={load}>
          重新载入
        </Button>
      </Stack>
    )
  }

  const view = result.view
  const d = read(draft)
  const list = read(issues)
  const errors = new Map<string, string>()
  const known = new Set(view.categories.flatMap((c) => [`${c.id}.tier`, `${c.id}.note`, ...c.fields.map((f) => `${c.id}.${f.key}`)]))
  const unplaced: PolicyIssue[] = []
  for (const e of list) {
    const k = `${e.category}.${e.key}`
    if (e.category && e.key && known.has(k)) errors.set(k, errors.has(k) ? `${errors.get(k)}；${e.message}` : e.message)
    else unplaced.push(e)
  }
  const dirty = JSON.stringify(d) !== JSON.stringify(draftOf(view))
  const done = read(status)
  const mode = (m: 'hard' | 'soft'): string => (m === 'hard' ? '硬拦截' : '软拦截')

  return (
    <Stack gap="md">
      {header()}
      <Box direction="row" wrap align="center" gap="sm">
        <Button tone="accent" variant="solid" disabled={isBusy || !dirty} onPress={save}>
          保存并提交
        </Button>
        <Button variant="ghost" disabled={isBusy || !dirty} onPress={revert}>
          放弃修改
        </Button>
        <Button variant="ghost" icon="refresh" disabled={isBusy} onPress={load}>
          重新载入
        </Button>
        {dirty ? (
          <Text tone="warning" size="xs">
            有未保存的修改
          </Text>
        ) : null}
      </Box>
      {done ? (
        <Text tone="success" size="xs">
          {done}
        </Text>
      ) : null}
      {view.interceptors.omp === 'soft' ? (
        <Callout tone="warning" title="omp 侧为软拦截">
          <Text size="xs">omp 会话命中硬约束时只记录、不阻止：下面标「硬」的字段对 omp 的 bot 与 worker 实际只起提示作用。</Text>
        </Callout>
      ) : null}
      {saveProblem ? (
        <Callout tone="danger" title={saveProblem}>
          {unplaced.length ? issueList(unplaced) : <Text size="xs">出错的位置已在对应行标出。</Text>}
        </Callout>
      ) : null}
      {view.categories.map((c) => row(c, d[c.id], errors, isBusy))}
      <Text muted size="xs">
        {`拦截器：cc ${mode(view.interceptors.cc)} · omp ${mode(view.interceptors.omp)}。硬约束按命令文本识别，同一系统用户下 bot 写脚本仍能绕过，拦截不是隔离。`}
      </Text>
    </Stack>
  )
}

export default function Panel(): OrcaNode {
  return (
    <Tabs
      label="决策台"
      defaultValue="policy"
      onChange={(v) => {
        if (v === 'handbook') void loadHandbook()
        if (v === 'threads') void loadThreads()
      }}
    >
      <Tab value="policy" label="权限">
        {PolicyPage()}
      </Tab>
      <Tab value="limits" label="运行参数">
        {LimitsPage()}
      </Tab>
      <Tab value="handbook" label="手册">
        {HandbookPage()}
      </Tab>
      <Tab value="threads" label="支线">
        {ThreadsPage()}
      </Tab>
    </Tabs>
  )
}
