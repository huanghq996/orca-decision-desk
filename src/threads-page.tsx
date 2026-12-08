// 决策台的「支线」页：右侧窄栏里只放概览（各状态条数、要你管的几条）和打开宽标签页的入口。
// 完整的支线视图（搜索、过滤、排序、分组、展开对话与 item）在主区域的标签页里，见 threads-editor.ts：这一栏放不下。
import { atom, Badge, Box, Button, Callout, Heading, plugin, read, set, Spinner, Stack, Text } from 'orca'
import type { OrcaNode } from 'orca'
import type { ThreadsView } from '../../src/panel/threads-view.ts'
import { connectionBox } from './connection'

const loaded = atom<ThreadsView | null>(null)
const problem = atom<string | null>(null)
/** 最近一次「打开宽页」的结果：ok 时是成功说明，否则是报错（可能多行：插件看到了哪些工作区） */
const status = atom<{ ok: boolean; text: string } | null>(null)
const busy = atom(false)
const opening = atom(false)
/** 最近一次读取完成的时间：每次按「重新载入」都会变，让用户看得出按钮起了作用 */
const loadedAt = atom<string | null>(null)

const clock = (): string => new Date().toLocaleTimeString('zh-CN', { hour12: false })

const NAMES = { user: '等你', stuck: '卡住', dept: '部门在做', watch: '观察中', routine: '例行', done: '完成' } as const
const TONES = { user: 'warning', stuck: 'danger', dept: 'accent', watch: 'neutral', routine: 'neutral', done: 'success' } as const
const SHOWN = 6

export async function loadThreads(): Promise<void> {
  set(busy, true)
  try {
    set(loaded, await plugin.request('threads.get'))
    set(problem, null)
    set(loadedAt, clock())
  } catch (err) {
    set(problem, `读取失败：${err instanceof Error ? err.message : String(err)}`)
  } finally {
    set(busy, false)
  }
}

async function openTab(): Promise<void> {
  set(opening, true)
  set(status, null)
  try {
    const r = await plugin.request('threads.openTab')
    set(status, r.ok ? { ok: true, text: `${clock()} 已在「${r.workspace}」工作区的主区域打开支线页` } : { ok: false, text: `${clock()} ${r.error}` })
  } catch (err) {
    set(status, { ok: false, text: `${clock()} 打开失败：${err instanceof Error ? err.message : String(err)}` })
  } finally {
    set(opening, false)
  }
}

export function ThreadsPage(): OrcaNode {
  const view = read(loaded)
  const failed = read(problem)
  const note = read(status)
  const head = (
    <Stack gap="xs">
      <Box direction="row" wrap justify="between" align="center" gap="sm">
        <Heading level={2}>决策台 · 支线</Heading>
        <Button variant="ghost" icon="refresh" disabled={read(busy)} onPress={loadThreads}>
          重新载入
        </Button>
      </Box>
      <Text muted size="sm">
        把对话里的话题归并成支线（一条支线可跨多个 bot、多个对话）：一句话主题、状态、最近活动。由 Hermes 维护，这里只看。
      </Text>
      <Button icon="open-external" disabled={read(opening)} onPress={openTab}>
        {read(opening) ? '正在打开…' : '在主区域打开支线页（宽）'}
      </Button>
      {note ? (
        <Box gap="xs" padding="sm" border radius="md">
          {note.text.split('\n').map((line, i) => (
            <Text key={`status.${i}`} size="xs" tone={note.ok ? undefined : 'danger'}>
              {line}
            </Text>
          ))}
        </Box>
      ) : null}
      {read(loadedAt) ? <Text muted size="xs">{`${read(busy) ? '正在读取…（上次' : '已读取'} ${read(loadedAt)}${read(busy) ? '）' : ''}`}</Text> : null}
    </Stack>
  )
  if (!view) {
    return (
      <Stack gap="md">
        {head}
        {failed ? <Callout tone="danger" title={failed} /> : <Spinner label="正在读取支线" />}
        {failed ? connectionBox(loadThreads) : null}
      </Stack>
    )
  }
  const count = (s: keyof typeof NAMES): number => view.threads.filter((t) => t.status === s).length
  const attention = view.threads.filter((t) => t.status === 'user' || t.status === 'stuck').sort((a, b) => a.lastActivityAt - b.lastActivityAt)
  return (
    <Stack gap="md">
      {head}
      {failed ? <Callout tone="danger" title={failed} /> : null}
      {view.problems.length ? <Callout tone="warning" title={view.problems.join('；')} /> : null}
      <Box direction="row" wrap gap="xs">
        {(Object.keys(NAMES) as (keyof typeof NAMES)[]).map((s) => (
          <Badge key={`count.${s}`} tone={TONES[s]}>{`${NAMES[s]} ${count(s)}`}</Badge>
        ))}
      </Box>
      {attention.length ? (
        <Stack gap="xs">
          <Text weight="semibold" size="sm">{`要你管的（${attention.length}）`}</Text>
          {attention.slice(0, SHOWN).map((t) => (
            <Box key={`attn.${t.id}`} padding="sm" border radius="md" gap="xs">
              <Box direction="row" wrap gap="xs" align="center">
                <Badge tone={TONES[t.status]}>{NAMES[t.status]}</Badge>
                <Text muted size="xs">{t.dept}</Text>
              </Box>
              <Text size="sm" weight="semibold">{t.title}</Text>
              {t.next ? <Text muted size="xs">{t.next}</Text> : null}
              {t.warns.map((w, i) => (
                <Text key={`attn.${t.id}.w${i}`} tone="warning" size="xs">{`⚠ ${w}`}</Text>
              ))}
            </Box>
          ))}
          {attention.length > SHOWN ? <Text muted size="xs">{`还有 ${attention.length - SHOWN} 条，在宽页里看`}</Text> : null}
        </Stack>
      ) : (
        <Text muted size="sm">现在没有要你管的支线。</Text>
      )}
      <Text muted size="xs">{`共 ${view.threads.length} 条支线。`}</Text>
    </Stack>
  )
}
