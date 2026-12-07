// worker 的请求接口：面板以外也只能通过它保存，它同样只认校验过的配置。
import { createServer, type AddressInfo } from 'node:net'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { LIMITS_TEXT, POLICY_TEXT, panelServer, tempRepo } from './test-repo'
import { createActivate, TOKEN_KEY } from './worker'

test('请求里带未知类别：整份拒绝，指出位置，文件与提交不变', async () => {
  const repo = tempRepo()
  try {
    const worker = await mountWorker({ default: createActivate(repo.root) })
    const got = await worker.request('policy.get')
    assert.ok(got.ok)
    if (!got.ok) return
    const r = await worker.request('policy.save', { revision: got.view.revision, categories: { shopping: { tier: 'auto', fields: {}, note: '' } } })
    assert.equal(r.ok, false)
    if (!r.ok) assert.deepEqual(r.issues, [{ at: 'categories.shopping', category: 'shopping', message: '未知的动作类别' }])
    assert.equal(repo.policyText(), POLICY_TEXT)
    assert.equal(repo.commits(), 1)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    repo.cleanup()
  }
})

test('运行参数：请求里带配置里没有的部门，整份拒绝，文件与提交不变', async () => {
  const repo = tempRepo()
  try {
    const worker = await mountWorker({ default: createActivate(repo.root) })
    const got = await worker.request('limits.get')
    assert.ok(got.ok)
    if (!got.ok) return
    const r = await worker.request('limits.save', { revision: got.view.revision, maxWorkers: '4', departments: { ops: { wakeEveryMinutes: '10' } } })
    assert.equal(r.ok, false)
    if (!r.ok) assert.deepEqual(r.issues, [{ at: 'departments.ops', message: '未知的部门（新部门请在 config/limits.yaml 里添加）' }])
    assert.equal(repo.limitsText(), LIMITS_TEXT)
    assert.equal(repo.commits(), 1)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    repo.cleanup()
  }
})

test('面板自己的保存不经过 bot 会话的拦截器：进程环境带 bot 标记也照常保存并提交', async () => {
  // bot / worker 会话里直接运行 policy-cli.ts save / limits-save 会被判定核心按 builtin.config-protect 拒绝；
  // 面板 worker 以子进程调 policy-cli.ts，不是 agent 的工具调用，不经过拦截器，也不看调用方标记。
  const repo = tempRepo()
  const token = process.env.ORCA_BOT_TOOLS_TOKEN
  process.env.ORCA_BOT_TOOLS_TOKEN = 'test-token'
  try {
    const worker = await mountWorker({ default: createActivate(repo.root) })
    const got = await worker.request('policy.get')
    assert.ok(got.ok)
    if (!got.ok) return
    const categories = Object.fromEntries(
      got.view.categories.map((c) => [c.id, { tier: c.tier as string, note: c.note, fields: Object.fromEntries(c.fields.map((f) => [f.key, f.text])) }]),
    )
    categories.sudo.tier = 'scoped'
    const policy = await worker.request('policy.save', { revision: got.view.revision, categories })
    assert.ok(policy.ok)
    if (policy.ok) assert.equal(policy.view.categories.find((c) => c.id === 'sudo')!.tier, 'scoped')

    const limits = await worker.request('limits.get')
    assert.ok(limits.ok)
    if (!limits.ok) return
    const quant = limits.view.departments.find((d) => d.id === 'quant')!
    const saved = await worker.request('limits.save', {
      revision: limits.view.revision,
      maxWorkers: '9',
      departments: { quant: { wakeEveryMinutes: quant.wakeEveryMinutes, maxResearch: quant.maxResearch! } },
    })
    assert.ok(saved.ok)
    assert.match(repo.limitsText(), /maxWorkers: 9/)
    assert.equal(repo.commits(), 3)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    if (token === undefined) delete process.env.ORCA_BOT_TOOLS_TOKEN
    else process.env.ORCA_BOT_TOOLS_TOKEN = token
    repo.cleanup()
  }
})

// 远程模式：worker 经 HTTP 调真实的面板后端（仓库的 panel-server.ts 子进程，只听 127.0.0.1），令牌在插件的加密存储里。

async function remoteWorker(settings: Record<string, string>, secrets: Record<string, string> = {}) {
  return mountWorker({ default: createActivate('/nonexistent-local-repo') }, { host: mockHost({ settings, secrets }) })
}

function allFields(view: { revision: string; categories: { id: string; tier: string; note: string; fields: { key: string; text: string }[] }[] }) {
  return Object.fromEntries(view.categories.map((c) => [c.id, { tier: c.tier, note: c.note, fields: Object.fromEntries(c.fields.map((f) => [f.key, f.text])) }]))
}

test('远程模式：经 HTTP 读写，保存只在 dev 的仓库里提交 config/policy.yaml', async () => {
  const repo = tempRepo()
  const server = await panelServer(repo.root)
  try {
    const worker = await remoteWorker({ remoteUrl: `${server.url}/` }, { [TOKEN_KEY]: server.token })
    const got = await worker.request('policy.get')
    assert.ok(got.ok)
    if (!got.ok) return
    const categories = allFields(got.view)
    categories.sudo.tier = 'scoped'
    const saved = await worker.request('policy.save', { revision: got.view.revision, categories })
    assert.ok(saved.ok)
    if (saved.ok) assert.equal(saved.view.categories.find((c) => c.id === 'sudo')!.tier, 'scoped')
    assert.equal(repo.commits(), 2)
    assert.equal(repo.git('show', '--name-only', '--format=', 'HEAD').trim(), 'config/policy.yaml')

    const bad = await worker.request('policy.save', { revision: saved.ok ? saved.view.revision : '', categories: { shopping: { tier: 'auto', fields: {}, note: '' } } })
    assert.equal(bad.ok, false)
    assert.equal(repo.commits(), 2)

    const limits = await worker.request('limits.get')
    assert.ok(limits.ok)
    const handbook = await worker.request('handbook.get')
    assert.ok(Array.isArray(handbook.books))
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    server.stop()
    repo.cleanup()
  }
})

test('远程模式：没存令牌、令牌不对、连不上、地址格式不对，各报明确原因', async () => {
  const repo = tempRepo()
  const server = await panelServer(repo.root)
  // 一个刚释放、没人监听的端口
  const probe = createServer()
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r))
  const closed = `http://127.0.0.1:${(probe.address() as AddressInfo).port}`
  await new Promise<void>((r) => probe.close(() => r()))
  try {
    const cases: [Record<string, string>, Record<string, string>, RegExp][] = [
      [{ remoteUrl: server.url }, {}, /还没设置连接令牌：在 dev 的终端运行 node ~\/workspace\/agent-office\/src\/panel\/panel-token\.ts new/],
      [{ remoteUrl: server.url }, { [TOKEN_KEY]: `${server.token.slice(1)}x` }, /返回 HTTP 401：连接令牌不对：在 dev 上运行 node src\/panel\/panel-token\.ts new/],
      [{ remoteUrl: closed }, { [TOKEN_KEY]: server.token }, new RegExp(`连不上 dev（${closed.replace(/[.]/g, '\\.')}）：ECONNREFUSED$`)],
      [{ remoteUrl: 'ftp://100.64.0.4:8792' }, { [TOKEN_KEY]: server.token }, /插件设置不对，没有连接：「dev 的地址」要写成 http:\/\/主机:端口/],
      [{ remoteUrl: 'http://100.64.0.4:8792/api' }, { [TOKEN_KEY]: server.token }, /插件设置不对/],
      [{ remoteUrl: 'http://dev host:8792' }, { [TOKEN_KEY]: server.token }, /插件设置不对/],
    ]
    for (const [settings, secrets, expected] of cases) {
      const worker = await remoteWorker(settings, secrets)
      await assert.rejects(worker.request('policy.get'), expected)
      await worker.deactivate()
    }
    assert.equal(repo.commits(), 1)
  } finally {
    server.stop()
    repo.cleanup()
  }
})

test('连接令牌：本机模式不需要；远程模式在面板粘贴后存进加密存储，格式不对拒收', async () => {
  const local = await mountWorker({ default: createActivate('/x') }, { host: mockHost({ settings: { remoteUrl: '  ' } }) })
  assert.deepEqual(await local.request('connection.get'), { mode: 'local' })
  await local.deactivate()

  const host = mockHost({ settings: { remoteUrl: 'http://100.64.0.4:8792' } })
  const worker = await mountWorker({ default: createActivate('/x') }, { host })
  assert.deepEqual(await worker.request('connection.get'), { mode: 'remote', url: 'http://100.64.0.4:8792', hasToken: false })
  for (const bad of ['', 'short', 'has space in the middle of token 1234567890', 'x'.repeat(201)]) {
    const r = await worker.request('connection.setToken', { token: bad })
    assert.equal(r.ok, false, bad)
  }
  assert.deepEqual(await worker.request('connection.get'), { mode: 'remote', url: 'http://100.64.0.4:8792', hasToken: false })
  const token = 'Ab3_-'.repeat(8) + 'xyz'
  assert.deepEqual(await worker.request('connection.setToken', { token: `  ${token}\n` }), { ok: true })
  assert.deepEqual(await worker.request('connection.get'), { mode: 'remote', url: 'http://100.64.0.4:8792', hasToken: true })
  assert.equal(host.data().secrets[TOKEN_KEY], token)
  await worker.deactivate()
})

test('地址留空：本机模式，起子进程读本机仓库', async () => {
  const repo = tempRepo()
  try {
    const worker = await mountWorker({ default: createActivate(repo.root) }, { host: mockHost({ settings: { remoteUrl: '' } }) })
    const got = await worker.request('policy.get')
    assert.ok(got.ok)
    await worker.deactivate()
  } finally {
    repo.cleanup()
  }
})
