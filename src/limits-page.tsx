// 决策台的「运行参数」页：全局 worker 并发上限、各部门的唤醒间隔与在研方向上限。
// 面板只管展示与编辑；转数字、校验、写文件与 git 提交都在 worker。
import { atom, Badge, Box, Button, Callout, Heading, Input, plugin, read, set, Spinner, Stack, Text, update } from 'orca'
import type { OrcaNode } from 'orca'
import { connectionBox } from './connection'
import type { DepartmentEdit, LimitsIssue, LimitsLoadResult, LimitsView } from '../../src/panel/limits-view.ts'

type Draft = { maxWorkers: string; departments: Record<string, DepartmentEdit> }

const loaded = atom<LimitsLoadResult | null>(null)
const draft = atom<Draft>({ maxWorkers: '', departments: {} })
/** 最近一次保存（或载入）被拒的问题与出错位置 */
const problem = atom<string | null>(null)
const issues = atom<LimitsIssue[]>([])
const status = atom<string | null>(null)
const busy = atom(false)

function draftOf(view: LimitsView): Draft {
  return {
    maxWorkers: view.maxWorkers,
    departments: Object.fromEntries(
      view.departments.map((d) => [d.id, d.maxResearch === null ? { wakeEveryMinutes: d.wakeEveryMinutes } : { wakeEveryMinutes: d.wakeEveryMinutes, maxResearch: d.maxResearch }]),
    ),
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export async function loadLimits(): Promise<void> {
  set(busy, true)
  try {
    const result = await plugin.request('limits.get')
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
    const result = await plugin.request('limits.save', { revision: current.view.revision, ...read(draft) })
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

function edit(at: string, change: (d: Draft) => Draft): void {
  update(draft, change)
  update(issues, (xs) => xs.filter((e) => e.at !== at))
}

function editDepartment(id: string, key: keyof DepartmentEdit, value: string): void {
  edit(`departments.${id}.${key}`, (d) => ({ ...d, departments: { ...d.departments, [id]: { ...d.departments[id], [key]: value } } }))
}

/** 一个数字参数：输入框的 key（即 testId）是它在配置里的位置 */
function numberLine(at: string, label: string, inputLabel: string, unit: string, hint: string, value: string, error: string | undefined, onChange: (v: string) => void): OrcaNode {
  return (
    <Box key={`${at}.line`} gap="none">
      <Box direction="row" wrap gap="sm" align="center">
        <Box width={120} shrink={false}>
          <Text size="sm">{label}</Text>
        </Box>
        <Box width={88} shrink={false}>
          <Input key={at} label={inputLabel} labelHidden value={value} invalid={Boolean(error)} onChange={onChange} />
        </Box>
        <Text muted size="sm">
          {unit}
        </Text>
      </Box>
      <Text muted size="xs">
        {hint}
      </Text>
      {error ? (
        <Text key={`${at}.error`} tone="danger" size="xs">
          {`${label}：${error}`}
        </Text>
      ) : null}
    </Box>
  )
}

function header(): OrcaNode {
  return (
    <Box direction="row" wrap align="center" gap="sm">
      <Heading level={2}>决策台 · 运行参数</Heading>
      <Text muted size="sm">
        保存即写入 config/limits.yaml 并提交；部门 precheck 每次唤醒都重新读，不需要重启
      </Text>
    </Box>
  )
}

export function LimitsPage(): OrcaNode {
  const result = read(loaded)
  const isBusy = read(busy)
  const saveProblem = read(problem)
  if (!result) {
    return (
      <Stack gap="md">
        {header()}
        {saveProblem ? <Callout tone="danger" title={saveProblem} /> : <Spinner label="正在读取运行参数" />}
        {saveProblem ? (
          <Button icon="refresh" disabled={isBusy} onPress={loadLimits}>
            重新载入
          </Button>
        ) : null}
        {saveProblem ? connectionBox(loadLimits) : null}
      </Stack>
    )
  }
  if (!result.ok) {
    return (
      <Stack gap="md">
        {header()}
        <Callout tone="danger" title={`运行参数读不出来：${result.problem}`}>
          {result.issues.map((e) => (
            <Text key={e.at} size="xs">
              {`${e.at}：${e.message}`}
            </Text>
          ))}
          <Text size="xs">部门 precheck 此时一律跳过唤醒。请手动修好 config/limits.yaml 后重新载入。</Text>
        </Callout>
        <Button icon="refresh" disabled={isBusy} onPress={loadLimits}>
          重新载入
        </Button>
      </Stack>
    )
  }

  const view = result.view
  const d = read(draft)
  const known = new Set(['maxWorkers', ...view.departments.flatMap((x) => [`departments.${x.id}.wakeEveryMinutes`, `departments.${x.id}.maxResearch`])])
  const errors = new Map<string, string>()
  const unplaced: LimitsIssue[] = []
  for (const e of read(issues)) {
    if (known.has(e.at)) errors.set(e.at, errors.has(e.at) ? `${errors.get(e.at)}；${e.message}` : e.message)
    else unplaced.push(e)
  }
  const dirty = JSON.stringify(d) !== JSON.stringify(draftOf(view))
  const done = read(status)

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
        <Button variant="ghost" icon="refresh" disabled={isBusy} onPress={loadLimits}>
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
      {saveProblem ? (
        <Callout tone="danger" title={saveProblem}>
          {unplaced.length ? (
            unplaced.map((e) => (
              <Text key={e.at} size="xs">
                {`${e.at}：${e.message}`}
              </Text>
            ))
          ) : (
            <Text size="xs">出错的位置已在对应输入框下标出。</Text>
          )}
        </Callout>
      ) : null}
      <Box padding="sm" border radius="md" gap="xs">
        <Text weight="semibold">全局</Text>
        {numberLine('maxWorkers', 'worker 并发上限', '全局 worker 并发上限', '个', '全体系在跑的 Orca worker（以 worker-list 为准）达到上限时，各部门的唤醒一律跳过', d.maxWorkers, errors.get('maxWorkers'), (v) =>
          edit('maxWorkers', (x) => ({ ...x, maxWorkers: v })),
        )}
      </Box>
      {view.departments.map((dep) => {
        const mine = d.departments[dep.id]
        const at = (k: string): string => `departments.${dep.id}.${k}`
        return (
          <Box key={dep.id} padding="sm" border radius="md" gap="xs">
            <Box direction="row" wrap align="center" gap="sm">
              <Text weight="semibold">{dep.label}</Text>
              <Badge tone="neutral">{dep.id}</Badge>
              <Text muted size="xs">
                {`backlog：${dep.backlog}`}
              </Text>
            </Box>
            {numberLine(at('wakeEveryMinutes'), '唤醒间隔', `${dep.label} · 唤醒间隔（分钟）`, '分钟', '该部门 Orca automation 的定时间隔', mine.wakeEveryMinutes, errors.get(at('wakeEveryMinutes')), (v) =>
              editDepartment(dep.id, 'wakeEveryMinutes', v),
            )}
            {mine.maxResearch !== undefined
              ? numberLine(at('maxResearch'), '在研方向上限', `${dep.label} · 在研方向上限`, '个', '同时在研的方向不超过这个数，超出的排队', mine.maxResearch, errors.get(at('maxResearch')), (v) =>
                  editDepartment(dep.id, 'maxResearch', v),
                )
              : null}
          </Box>
        )
      })}
      <Text muted size="xs">
        唤醒前置检查：backlog 有就绪项、本部门没有在跑的 worker、全局在跑 worker 低于上限，三者都满足才唤醒部门 bot，任一不满足就跳过，不耗 token。
      </Text>
    </Stack>
  )
}
