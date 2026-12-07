// `orca plugin test orca-plugin` 跑。面板 → 真 worker → 临时 agent-office 仓库（配置文件 + git），不碰真实配置。
import { assert, mockHost, mount, mountWorker, test } from 'orca/testing'
import * as panel from './panel'
import { panelServer, POLICY_TEXT, tempRepo } from './test-repo'
import { createActivate } from './worker'

let worker: Awaited<ReturnType<typeof mountWorker>>

async function open(root: string) {
  worker = await mountWorker({ default: createActivate(root) })
  const host = mockHost({
    requests: {
      'policy.get': () => worker.request('policy.get'),
      'policy.save': (input) => worker.request('policy.save', input),
      'limits.get': () => worker.request('limits.get'),
      'limits.save': (input) => worker.request('limits.save', input),
    },
  })
  return mount(panel, { host })
}

/** 经判定核心重新读出的配置（worker 的 policy.get） */
async function reread() {
  const r = await worker.request('policy.get')
  assert.ok(r.ok)
  const cat = (id: string) => r.view.categories.find((c) => c.id === id)!
  const text = (id: string, key: string) => cat(id).fields.find((f) => f.key === key)!.text
  return { cat, text }
}

const CATEGORY_LABELS = ['删数据 / 远端删除', '动实盘资金', '对外发布', '密钥 / 权限', '推送远端 / 部署', 'sudo / 系统级', '停止 / 重启服务', '花钱', '改评估规程', '改全局规则']

test('布局同用户截图：每类一行、三档切换、字段带硬 / 软标签', async () => {
  const repo = tempRepo()
  try {
    const view = await open(repo.root)
    assert.ok(view.find({ type: 'Heading', text: '决策台 · 权限' }))
    for (const label of CATEGORY_LABELS) assert.ok(view.find({ text: label }), label)
    for (const tier of ['问我', '限范围', '自动']) assert.equal(view.findAll({ type: 'Button', text: tier }).length, 10, tier)
    assert.equal(view.find({ testId: 'live-funds.tier.ask' })?.props.variant, 'solid')
    assert.equal(view.find({ testId: 'delete.tier.scoped' })?.props.variant, 'solid')
    assert.equal(view.find({ testId: 'delete.tier.auto' })?.props.variant, 'outline')
    assert.equal(view.valueOf({ testId: 'delete.allow' }), '$TMPDIR/** ; ~/workspace/*/logs/**（超过 7 天）')
    assert.equal(view.valueOf({ testId: 'service.units' }), 'spider-*.service ; alpha-miner-corpus.service')
    assert.equal(view.valueOf({ testId: 'live-funds.note' }), 'Demo 账号可以自动；实盘先只读')
    // 9 个硬字段（删数据 2、对外发布 2、推送 / 部署 3、服务 2），每类一条软的备注
    assert.equal(view.findAll({ type: 'Badge', text: '硬' }).length, 9)
    assert.equal(view.findAll({ type: 'Badge', text: '软' }).length, 10)
    assert.ok(view.find({ text: /拦截器：cc 硬拦截 · omp 硬拦截。.*拦截不是隔离/ }))
    assert.equal(view.find({ text: 'omp 侧为软拦截' }), null)
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
    await view.unmount()
  } finally {
    repo.cleanup()
  }
})

test('字段只在生效的档位下可编辑，备注随时可写', async () => {
  const repo = tempRepo()
  try {
    const view = await open(repo.root)
    const disabled = (id: string) => view.find({ testId: id })?.disabled
    assert.deepEqual([disabled('delete.allow'), disabled('delete.forbid'), disabled('delete.note')], [false, false, false])
    await view.press({ testId: 'delete.tier.ask' })
    assert.deepEqual([disabled('delete.allow'), disabled('delete.forbid'), disabled('delete.note')], [true, true, false])
    assert.ok(view.find({ text: '问我：识别到就拦，字段不生效' }))
    await view.press({ testId: 'delete.tier.auto' })
    assert.deepEqual([disabled('delete.allow'), disabled('delete.forbid')], [true, false])
    await view.press({ testId: 'service.tier.auto' })
    assert.deepEqual([disabled('service.units'), disabled('service.alwaysAsk')], [true, false])
    await view.unmount()
  } finally {
    repo.cleanup()
  }
})

test('切换档位、改字段、保存：配置文件内容正确，多一次 git 提交', async () => {
  const repo = tempRepo()
  try {
    const view = await open(repo.root)
    assert.equal(view.find({ text: '保存并提交' })?.disabled, true)
    await view.press({ testId: 'delete.tier.auto' })
    await view.type({ testId: 'service.units' }, ' ; backup-*.service')
    await view.type({ testId: 'spend.note' }, '单笔 50 元以内先问我', { replace: true })
    assert.ok(view.find({ text: '有未保存的修改' }))
    await view.press({ text: '保存并提交' })

    const saved = await reread()
    assert.equal(saved.cat('delete').tier, 'auto')
    assert.equal(saved.text('service', 'units'), 'spider-*.service ; alpha-miner-corpus.service ; backup-*.service')
    assert.equal(saved.cat('spend').note, '单笔 50 元以内先问我')
    const yaml = repo.policyText()
    assert.match(yaml, /\n  delete:\n    tier: auto\n/)
    assert.match(yaml, /          - alpha-miner-corpus.service\n          - backup-\*.service\n/)
    assert.match(yaml, /\n  spend:\n    tier: ask\n    note: 单笔 50 元以内先问我\n/)
    assert.equal(repo.commits(), 2)
    assert.equal(repo.git('show', '--name-only', '--format=', 'HEAD').trim(), 'config/policy.yaml')
    const sha = repo.git('rev-parse', '--short=7', 'HEAD').trim()
    assert.ok(view.find({ text: new RegExp(`^已保存并提交 ${sha}：删数据 / 远端删除：档位 限范围 → 自动；`) }))
    assert.equal(view.find({ text: '有未保存的修改' }), null)
    assert.equal(view.find({ text: '保存并提交' })?.disabled, true)
    assert.deepEqual(view.errors, [])
    await view.unmount()
  } finally {
    repo.cleanup()
  }
})

test('非法输入被拒：出错的行与字段标出具体位置，文件与提交都不变', async () => {
  const repo = tempRepo()
  try {
    const view = await open(repo.root)
    await view.type({ testId: 'delete.allow' }, ' ; tmp/**')
    await view.type({ testId: 'delete.forbid' }, ' ; ~/../etc/**')
    await view.press({ text: '保存并提交' })
    assert.ok(view.find({ type: 'Callout', label: '配置不合法，未保存（2 处）' }))
    assert.equal(view.find({ testId: 'delete.allow' })?.props.invalid, true)
    assert.ok(view.find({ testId: 'delete.allow.error', text: /^允许路径：第 3 项：路径格式错误："tmp\/\*\*"/ }))
    assert.ok(view.find({ testId: 'delete.forbid.error', text: /^禁止：第 4 项：应为路径模式或关键字/ }))
    assert.equal(view.find({ testId: 'service.units' })?.props.invalid, false)
    assert.equal(repo.policyText(), POLICY_TEXT)
    assert.equal(repo.commits(), 1)

    // 改正后错误消失，能保存
    await view.type({ testId: 'delete.allow' }, '$TMPDIR/** ; ~/workspace/*/logs/**（超过 7 天）', { replace: true })
    assert.equal(view.find({ testId: 'delete.allow.error' }), null)
    await view.type({ testId: 'delete.forbid' }, '~/.config/** ; 数据库表 ; git 历史 ; ~/.ssh/**', { replace: true })
    await view.press({ text: '保存并提交' })
    assert.equal((await reread()).text('delete', 'forbid'), '~/.config/** ; 数据库表 ; git 历史 ; ~/.ssh/**')
    assert.match(repo.policyText(), /          - database\n          - git-history\n          - ~\/.ssh\/\*\*\n/)
    assert.equal(repo.commits(), 2)
    await view.unmount()
  } finally {
    repo.cleanup()
  }
})

test('手改出未知类别的配置：面板不给编辑，指出出错位置', async () => {
  const repo = tempRepo(POLICY_TEXT.replace('  spend:\n', '  shopping:\n'))
  try {
    const view = await open(repo.root)
    assert.ok(view.find({ type: 'Callout', label: /^权限配置读不出来：校验失败/ }))
    assert.ok(view.find({ text: 'categories.shopping：未知的动作类别' }))
    assert.ok(view.find({ text: 'categories.spend：缺少该类别' }))
    assert.equal(view.find({ text: '保存并提交' }), null)
    await view.unmount()
  } finally {
    repo.cleanup()
  }
})

test('omp 侧为软拦截时，面板明确标注', async () => {
  const repo = tempRepo(POLICY_TEXT.replace('  omp: hard', '  omp: soft'))
  try {
    const view = await open(repo.root)
    assert.ok(view.find({ type: 'Callout', label: 'omp 侧为软拦截' }))
    assert.ok(view.find({ text: /只记录、不阻止/ }))
    assert.ok(view.find({ text: /拦截器：cc 硬拦截 · omp 软拦截。/ }))
    await view.unmount()
  } finally {
    repo.cleanup()
  }
})

test('读取失败（如连不上 dev）：权限页与运行参数页都给「重新载入」，按下后重新读取', async () => {
  const repo = tempRepo()
  try {
    worker = await mountWorker({ default: createActivate(repo.root) })
    let down = true
    const check = () => {
      if (down) throw new Error('连不上 dev（huanghq@dev.example）：Connection timed out')
    }
    const host = mockHost({
      requests: {
        'policy.get': () => (check(), worker.request('policy.get')),
        'limits.get': () => (check(), worker.request('limits.get')),
      },
    })
    const view = await mount(panel, { host })
    assert.ok(view.find({ text: /读取失败：.*连不上 dev/ }))
    down = false
    await view.press({ type: 'Button', text: '重新载入' })
    assert.ok(view.find({ type: 'Heading', text: '决策台 · 权限' }))
    assert.equal(view.find({ text: /读取失败/ }), null)
    assert.ok(view.find({ testId: 'delete.tier.scoped' }))

    down = true
    await view.select({ type: 'Tabs' }, 'limits')
    assert.ok(view.find({ text: /读取失败：.*连不上 dev/ }))
    down = false
    await view.press({ type: 'Button', text: '重新载入' })
    assert.equal(view.find({ text: /读取失败/ }), null)
    await view.unmount()
  } finally {
    repo.cleanup()
  }
})

test('远程模式还没令牌：读取失败处出现「连接令牌」输入，粘贴保存后重新读取成功', async () => {
  const repo = tempRepo()
  const server = await panelServer(repo.root)
  try {
    worker = await mountWorker({ default: createActivate('/nonexistent') }, { host: mockHost({ settings: { remoteUrl: server.url } }) })
    const host = mockHost({
      requests: {
        'policy.get': () => worker.request('policy.get'),
        'limits.get': () => worker.request('limits.get'),
        'connection.get': () => worker.request('connection.get'),
        'connection.setToken': (input) => worker.request('connection.setToken', input),
      },
    })
    const view = await mount(panel, { host })
    assert.ok(view.find({ text: /读取失败：还没设置连接令牌/ }))
    assert.ok(view.find({ text: `连接 ${server.url}，令牌还没设置` }))
    assert.equal(view.find({ type: 'Button', text: '保存令牌' })?.disabled, true)

    await view.type({ type: 'Input', label: '连接令牌' }, 'short')
    await view.press({ type: 'Button', text: '保存令牌' })
    assert.ok(view.find({ text: /令牌格式不对/ }))
    assert.ok(view.find({ text: /读取失败/ }))

    await view.type({ type: 'Input', label: '连接令牌' }, server.token, { replace: true })
    await view.press({ type: 'Button', text: '保存令牌' })
    assert.equal(view.find({ text: /读取失败/ }), null)
    assert.ok(view.find({ type: 'Heading', text: '决策台 · 权限' }))
    assert.ok(view.find({ testId: 'delete.tier.scoped' }))
    await view.unmount()
  } finally {
    server.stop()
    repo.cleanup()
  }
})
