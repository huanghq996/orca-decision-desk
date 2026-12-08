// `orca plugin test orca-plugin` 跑。「支线」：面板页 → 真 worker → 仓库的 policy-cli.ts threads-get / 真实的 panel-server.ts → 临时仓库里的支线数据；
// 打开宽标签页（threads.openTab）走 mockHost 的工作区与编辑器接口。Orca 用 ORCA_USER_DATA_PATH 指到临时目录里的假 orca 脚本，不碰真实 Orca。
import { assert, hostError, mockHost, mount, mountWorker, test } from 'orca/testing'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import * as panel from './panel'
import { panelServer, tempRepo } from './test-repo'
import { THREADS_FILE, candidateWorkspaces, createActivate } from './worker'

const NOW = Date.now()
const CHAT = '58937f4e-597e-421e-abc3-c8e047d8ea89'

const record = (id: string, over: Record<string, unknown>) => ({
  id,
  title: id,
  dept: '量化',
  status: 'dept',
  next: '',
  warn: null,
  startedAt: new Date(NOW - 48 * 3_600_000).toISOString(),
  lastActivityAt: new Date(NOW - 48 * 3_600_000).toISOString(),
  bots: [],
  chats: [],
  items: [],
  seenStatus: 'dept',
  closeChecks: {},
  ...over,
})

/** 假 orca：Hermes 有一个对话（10 分钟前有活动）、一个 needs-you 的 item #7；别的 bot 什么都没有。 */
function fakeOrcaHome(): string {
  const home = mkdtempSync(path.join(tmpdir(), 'ao-orca-'))
  mkdirSync(path.join(home, 'cli', 'bin'), { recursive: true })
  const chats = JSON.stringify({ ok: true, result: { chats: [{ id: CHAT, title: 'Home', lastActivityAt: NOW - 10 * 60_000 }] } })
  const items = JSON.stringify({
    ok: true,
    result: { items: [{ number: 7, title: '要用户拍板', status: 'needs_you', lastActivityAt: NOW - 3_600_000, lastEventId: 'e7', owner: { name: 'Hermes' }, question: null, links: [] }] },
  })
  const none = JSON.stringify({ ok: true, result: { chats: [], items: [] } })
  const script = `#!/bin/sh
case "$*" in
  *--bot=Hermes*"bot chats"*|"bot chats --bot=Hermes"*) echo '${chats}' ;;
  "bot item list"*--bot=Hermes*) echo '${items}' ;;
  *) echo '${none}' ;;
esac
`
  const file = path.join(home, 'cli', 'bin', 'orca')
  writeFileSync(file, script)
  chmodSync(file, 0o755)
  return home
}

async function withThreads<T>(fn: (root: string) => Promise<T>): Promise<T> {
  const repo = tempRepo()
  const orcaHome = fakeOrcaHome()
  const saved = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = orcaHome
  try {
    const dir = path.join(repo.root, 'logs', 'threads')
    mkdirSync(dir, { recursive: true })
    const write = (r: ReturnType<typeof record>): void => writeFileSync(path.join(dir, `${r.id}.json`), JSON.stringify(r))
    write(record('t001', { title: '惯性 v3 训练', bots: ['Hermes'], chats: [{ bot: 'Hermes', chatId: CHAT, title: 'Home' }], items: [{ bot: 'Hermes', number: 7, title: '要用户拍板' }], next: '等你定上限' }))
    write(record('t002', { title: '没动静的', status: 'dept' }))
    write(record('t003', { title: '例行日报', status: 'routine', seenStatus: 'routine' }))
    write(record('t004', { title: '做完的', status: 'done', seenStatus: 'done' }))
    return await fn(repo.root)
  } finally {
    if (saved === undefined) delete process.env.ORCA_USER_DATA_PATH
    else process.env.ORCA_USER_DATA_PATH = saved
    rmSync(orcaHome, { recursive: true, force: true })
    repo.cleanup()
  }
}

test('threads.get（本机模式，经 policy-cli.ts）：按 Orca 现状推算——needs-you 的 item -> 等你，没动静的部门在做 -> 卡住；最近活动取对话的', async () => {
  await withThreads(async (root) => {
    const worker = await mountWorker({ default: createActivate(root) })
    const view = await worker.request('threads.get')
    assert.deepEqual(view.problems, [])
    const by = Object.fromEntries(view.threads.map((t) => [t.id, t]))
    assert.equal(by.t001.status, 'user')
    assert.equal(by.t001.statusSource, 'auto')
    assert.equal(by.t001.chats[0].lastActivityAt, NOW - 10 * 60_000)
    assert.equal(by.t001.lastActivityAt, NOW - 10 * 60_000)
    assert.equal(by.t001.items[0].status, 'needs_you')
    assert.equal(by.t002.status, 'stuck')
    assert.equal(by.t003.status, 'routine')
    assert.equal(by.t004.status, 'done')
    assert.ok(Math.abs(view.now - Date.now()) < 10_000)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })
})

test('threads.get（远程模式，经真实的 panel-server.ts）：与本机模式读到同样的结果', async () => {
  await withThreads(async (root) => {
    const server = await panelServer(root)
    try {
      const host = mockHost({ settings: { remoteUrl: server.url }, secrets: { panelToken: server.token } })
      const worker = await mountWorker({ default: createActivate('/不存在的仓库') }, { host })
      const view = await worker.request('threads.get')
      assert.deepEqual(view.threads.map((t) => [t.id, t.status]), [['t001', 'user'], ['t002', 'stuck'], ['t003', 'routine'], ['t004', 'done']])
      await worker.deactivate()
    } finally {
      server.stop()
    }
  })
})

test('Orca 取不到：照常返回已存的支线，原因写进 problems', async () => {
  await withThreads(async (root) => {
    process.env.ORCA_USER_DATA_PATH = '/不存在的 orca 目录'
    const worker = await mountWorker({ default: createActivate(root) })
    const view = await worker.request('threads.get')
    assert.equal(view.threads.length, 4)
    assert.ok(view.problems.length > 0)
    await worker.deactivate()
  })
})

const WORKSPACES = [
  { kind: 'worktree', id: 'w-other', name: 'other', project: 'other', path: '/home/u/other', branch: 'main', hostId: null },
  { kind: 'worktree', id: 'w-ao-old', name: 'wb-hermes-x', project: 'agent-office', path: '/home/u/orca/workspaces/agent-office/wb-hermes-x', branch: 'huanghq/wb-hermes-x', hostId: null },
  { kind: 'worktree', id: 'w-ao-main', name: 'agent-office', project: 'agent-office', path: '/home/u/workspace/agent-office', branch: 'main', hostId: null },
  { kind: 'worktree', id: 'w-win', name: 'ao-win', project: null, path: 'C:\\Users\\u\\agent-office', branch: 'dev', hostId: null },
]

test('找工作区：只要 agent-office 的；main 分支在前，其次当前聚焦的，最后其余（Windows 路径也认）', () => {
  assert.deepEqual(candidateWorkspaces(WORKSPACES, undefined).map((w) => w.id), ['w-ao-main', 'w-ao-old', 'w-win'])
  assert.deepEqual(candidateWorkspaces(WORKSPACES, 'w-win').map((w) => w.id), ['w-ao-main', 'w-win', 'w-ao-old'])
  assert.deepEqual(candidateWorkspaces(WORKSPACES.slice(0, 1), undefined), [])
})

test('threads.openTab：先显示 agent-office 的 main 工作区，再在其中打开 docs/threads.threads', async () => {
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: WORKSPACES, truncated: false },
      'project.list': { projects: [], truncated: false },
      'workspace.readContext': { workspaceId: 'w-ao-old', branch: 'x', displayName: 'x', terminals: [] },
      'workspace.open': { opened: true },
      'editor.open': { opened: true },
    },
  })
  const worker = await mountWorker({ default: createActivate('/不存在的仓库') }, { host })
  const r = await worker.request('threads.openTab')
  assert.deepEqual(r, { ok: true, workspace: 'agent-office' })
  assert.equal(THREADS_FILE, 'docs/threads.threads')
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'w-ao-main' }])
  assert.deepEqual(host.callsOf('editor.open'), [{ workspaceId: 'w-ao-main', path: 'docs/threads.threads' }])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('threads.openTab：main 里打不开就试下一个工作区；全不行则带上原因；没有 agent-office 工作区时说明去哪开', async () => {
  const tried: string[] = []
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: WORKSPACES, truncated: false },
      'project.list': { projects: [], truncated: false },
      'workspace.readContext': null,
      'workspace.open': { opened: true },
      'editor.open': (p: { workspaceId: string }) => {
        tried.push(p.workspaceId)
        if (p.workspaceId !== 'w-ao-old') throw hostError('action_failed', '文件不存在')
        return { opened: true }
      },
    },
  })
  const worker = await mountWorker({ default: createActivate('/不存在的仓库') }, { host })
  assert.deepEqual(await worker.request('threads.openTab'), { ok: true, workspace: 'wb-hermes-x' })
  assert.deepEqual(tried, ['w-ao-main', 'w-ao-old'])
  await worker.deactivate()

  const failing = mockHost({
    results: { 'workspace.list': { workspaces: WORKSPACES, truncated: false }, 'project.list': { projects: [], truncated: false }, 'workspace.readContext': null, 'workspace.open': { opened: true }, 'editor.open': () => { throw hostError('action_failed', '文件不存在') } },
  })
  const w2 = await mountWorker({ default: createActivate('/不存在的仓库') }, { host: failing })
  const bad = await w2.request('threads.openTab')
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.match(bad.error, /没能打开 docs\/threads\.threads.*agent-office：文件不存在/)
  await w2.deactivate()

  const empty = mockHost({ results: { 'workspace.list': { workspaces: WORKSPACES.slice(0, 1), truncated: false }, 'project.list': { projects: [{ id: 'p1', name: 'other', kind: 'git', hostId: null, path: '/home/u/other' }], truncated: false }, 'workspace.readContext': null } })
  const w3 = await mountWorker({ default: createActivate('/不存在的仓库') }, { host: empty })
  const none = await w3.request('threads.openTab')
  assert.equal(none.ok, false)
  if (!none.ok) {
    assert.match(none.error, /找不到 agent-office 的工作区/)
    assert.match(none.error, /插件看到 1 个工作区/)
    assert.match(none.error, /other｜\/home\/u\/other｜无主机｜项目 other｜main/)
    assert.match(none.error, /项目 1 个/)
  }
  await w3.deactivate()
})

test('面板第四页「支线」：各状态条数、要你管的几条（等你 + 卡住），按钮打开宽标签页；只读，没有编辑控件', async () => {
  await withThreads(async (root) => {
    const worker = await mountWorker({ default: createActivate(root) })
    const opened: unknown[] = []
    const host = mockHost({
      requests: {
        'policy.get': () => worker.request('policy.get'),
        'limits.get': () => worker.request('limits.get'),
        'threads.get': () => worker.request('threads.get'),
        'threads.openTab': () => {
          opened.push(1)
          return { ok: true as const, workspace: 'agent-office' }
        },
      },
    })
    const view = await mount(panel, { host })
    await view.select({ type: 'Tabs', label: '决策台' }, 'threads')
    assert.ok(view.find({ type: 'Heading', text: '决策台 · 支线' }))
    for (const text of ['等你 1', '卡住 1', '部门在做 0', '观察中 0', '例行 1', '完成 1']) assert.ok(view.find({ type: 'Badge', text }), text)
    assert.ok(view.find({ text: '要你管的（2）' }))
    assert.ok(view.find({ text: '惯性 v3 训练' }))
    assert.ok(view.find({ text: '等你定上限' }))
    assert.ok(view.find({ text: '共 4 条支线。' }))
    assert.deepEqual(view.findAll({ type: 'Button' }).map((b) => b.text).filter((x) => x.includes('支线') || x === '重新载入'), ['重新载入', '在主区域打开支线页（宽）'])
    assert.deepEqual(view.findAll({ type: 'Input' }), [])
    await view.press({ type: 'Button', text: '在主区域打开支线页（宽）' })
    assert.equal(opened.length, 1)
    assert.ok(view.find({ text: /^\d\d:\d\d:\d\d 已在「agent-office」工作区的主区域打开支线页$/ }))
    assert.ok(view.find({ text: /^已读取 \d\d:\d\d:\d\d$/ }))
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    await view.unmount()
    await worker.deactivate()
  })
})

test('面板「支线」页：打不开时显示原因；读取失败时显示原因', async () => {
  const host = mockHost({
    requests: {
      'policy.get': { ok: false, problem: 'x', issues: [] } as never,
      'limits.get': { ok: false, problem: 'x', issues: [] } as never,
      'threads.get': () => {
        throw hostError('action_failed', 'dev 连不上')
      },
      'threads.openTab': { ok: false as const, error: '在 Orca 里找不到 agent-office 的工作区' },
    },
  })
  const view = await mount(panel, { host })
  await view.select({ type: 'Tabs', label: '决策台' }, 'threads')
  assert.ok(view.find({ type: 'Callout', label: /读取失败：.*dev 连不上/ }))
  await view.press({ type: 'Button', text: '在主区域打开支线页（宽）' })
  assert.ok(view.find({ text: /在 Orca 里找不到 agent-office 的工作区/ }))
  await view.unmount()
})

test('远程工作区：名称、项目名、路径都不带 agent-office 时，凭 project.list 的项目 id、或 id 里的 repo id 也能找到；找不到时退到当前聚焦的工作区', async () => {
  const REPO = 'eb9255bb-71f1-4940-bb17-fd6de472fad2'
  const remote = { kind: 'worktree' as const, id: `${REPO}::/srv/x`, name: 'main', project: null, projectId: 'identity:abc', path: '/srv/x', branch: 'main', hostId: 'runtime:dev' }
  const byProject = { kind: 'worktree' as const, id: 'w-zzz', name: 'main', project: null, projectId: 'p-ao', path: '/srv/y', branch: 'main', hostId: 'runtime:dev' }
  assert.deepEqual(candidateWorkspaces([remote], undefined).map((w) => w.id), [remote.id])
  assert.deepEqual(candidateWorkspaces([byProject], undefined).map((w) => w.id), [])
  assert.deepEqual(candidateWorkspaces([byProject], undefined, [{ id: 'p-ao', name: 'Agent-Office', path: '/srv', hostId: 'runtime:dev' }]).map((w) => w.id), ['w-zzz'])

  // 列表里完全没有：试当前聚焦的工作区
  const calls: string[] = []
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [], truncated: false },
      'project.list': { projects: [], truncated: false },
      'workspace.readContext': { workspaceId: 'w-focused', branch: 'main', displayName: 'main', terminals: [] },
      'workspace.open': { opened: true },
      'editor.open': (p: { workspaceId: string }) => {
        calls.push(p.workspaceId)
        return { opened: true }
      },
    },
  })
  const worker = await mountWorker({ default: createActivate('/不存在的仓库') }, { host })
  assert.deepEqual(await worker.request('threads.openTab'), { ok: true, workspace: 'main' })
  assert.deepEqual(calls, ['w-focused'])
  await worker.deactivate()
})
