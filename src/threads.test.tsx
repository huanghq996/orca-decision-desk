// `orca plugin test orca-plugin` 跑。「支线」：面板页 → 真 worker → 仓库的 policy-cli.ts threads-get / 真实的 panel-server.ts → 临时仓库里的支线数据；
// web 页地址（threads.webUrl）看 worker 的设置与令牌。Orca 用 ORCA_USER_DATA_PATH 指到临时目录里的假 orca 脚本，不碰真实 Orca。
import { assert, hostError, mockHost, mount, mountWorker, test } from 'orca/testing'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import * as panel from './panel'
import { panelServer, tempRepo } from './test-repo'
import { createActivate } from './worker'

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

test('threads.webUrl：远程模式给 dev 面板服务的 /threads 地址，令牌放在 #token= 片段里（不发给服务器）；没存令牌就不带；本机模式没有 web 页', async () => {
  const TOKEN = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'
  const host = mockHost({ settings: { remoteUrl: 'http://100.64.0.4:8792' }, secrets: { panelToken: TOKEN } })
  const worker = await mountWorker({ default: createActivate('/不存在的仓库') }, { host })
  assert.deepEqual(await worker.request('threads.webUrl'), { ok: true, url: `http://100.64.0.4:8792/threads#token=${TOKEN}`, shown: 'http://100.64.0.4:8792/threads' })
  await worker.deactivate()

  const noToken = await mountWorker({ default: createActivate('/不存在的仓库') }, { host: mockHost({ settings: { remoteUrl: 'http://100.64.0.4:8792/' } }) })
  assert.deepEqual(await noToken.request('threads.webUrl'), { ok: true, url: 'http://100.64.0.4:8792/threads', shown: 'http://100.64.0.4:8792/threads' })
  await noToken.deactivate()

  const local = await mountWorker({ default: createActivate('/不存在的仓库') }, { host: mockHost() })
  const r = await local.request('threads.webUrl')
  assert.equal(r.ok, false)
  if (!r.ok) assert.match(r.error, /本机模式没有支线 web 页/)
  await local.deactivate()
})

test('面板第四页「支线」：各状态条数、要你管的几条（等你 + 卡住）、「在浏览器打开」链接；只读，没有编辑控件，没有主区域标签页的入口', async () => {
  await withThreads(async (root) => {
    const worker = await mountWorker({ default: createActivate(root) })
    const host = mockHost({
      requests: {
        'policy.get': () => worker.request('policy.get'),
        'limits.get': () => worker.request('limits.get'),
        'threads.get': () => worker.request('threads.get'),
        'threads.webUrl': { ok: true as const, url: 'http://100.64.0.4:8792/threads#token=SECRET', shown: 'http://100.64.0.4:8792/threads' },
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
    assert.ok(view.find({ text: /^已读取 \d\d:\d\d:\d\d$/ }))
    const link = view.find({ type: 'Link' })!
    assert.equal(link.props.href, 'http://100.64.0.4:8792/threads#token=SECRET')
    assert.match(link.text, /在浏览器打开支线页/)
    assert.ok(view.find({ text: /^http:\/\/100\.64\.0\.4:8792\/threads · / }), '给人看的地址不带令牌')
    assert.equal(view.find({ text: /SECRET/ }), null)
    assert.deepEqual(view.findAll({ type: 'Button' }).map((b) => b.text).filter((x) => x.includes('支线') || x === '重新载入'), ['重新载入'])
    assert.deepEqual(view.findAll({ type: 'Input' }), [])
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    await view.unmount()
    await worker.deactivate()
  })
})

test('面板「支线」页：本机模式说明为什么没有链接；读取失败时显示原因', async () => {
  const host = mockHost({
    requests: {
      'policy.get': { ok: false, problem: 'x', issues: [] } as never,
      'limits.get': { ok: false, problem: 'x', issues: [] } as never,
      'threads.webUrl': { ok: false as const, error: '本机模式没有支线 web 页：它由 dev 上的面板服务提供，先在插件设置里填「dev 的地址」' },
      'threads.get': () => {
        throw hostError('action_failed', 'dev 连不上')
      },
    },
  })
  const view = await mount(panel, { host })
  await view.select({ type: 'Tabs', label: '决策台' }, 'threads')
  assert.ok(view.find({ type: 'Callout', label: /读取失败：.*dev 连不上/ }))
  assert.ok(view.find({ text: /本机模式没有支线 web 页/ }))
  assert.equal(view.find({ type: 'Link' }), null)
  await view.unmount()
})
