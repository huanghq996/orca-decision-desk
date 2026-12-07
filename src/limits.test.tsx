// `orca plugin test orca-plugin` 跑。「运行参数」页 → 真 worker → 临时 agent-office 仓库（配置文件 + git），不碰真实配置。
import { assert, mockHost, mount, mountWorker, test } from 'orca/testing'
import * as panel from './panel'
import { LIMITS_TEXT, tempRepo } from './test-repo'
import { createActivate } from './worker'

async function open(root: string) {
  const worker = await mountWorker({ default: createActivate(root) })
  const host = mockHost({
    requests: {
      'policy.get': () => worker.request('policy.get'),
      'policy.save': (input) => worker.request('policy.save', input),
      'limits.get': () => worker.request('limits.get'),
      'limits.save': (input) => worker.request('limits.save', input),
    },
  })
  const view = await mount(panel, { host })
  await view.select({ type: 'Tabs' }, 'limits')
  return view
}

test('第二页：全局 worker 上限、各部门唤醒间隔与在研上限，值取自配置', async () => {
  const repo = tempRepo()
  try {
    const view = await open(repo.root)
    assert.equal(view.valueOf({ type: 'Tabs' }), 'limits')
    assert.ok(view.find({ type: 'Heading', text: '决策台 · 运行参数' }))
    assert.equal(view.valueOf({ testId: 'maxWorkers' }), '4')
    assert.equal(view.valueOf({ testId: 'departments.quant.wakeEveryMinutes' }), '30')
    assert.equal(view.valueOf({ testId: 'departments.quant.maxResearch' }), '5')
    assert.ok(view.find({ text: '量化' }))
    assert.ok(view.find({ text: 'backlog：~/.orca/bots/quant/backlog.md' }))
    assert.equal(view.find({ text: '保存并提交' })?.disabled, true)
    // 第一页的内容这时不画
    assert.equal(view.find({ type: 'Heading', text: '决策台 · 权限' }), null)
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
    await view.unmount()
  } finally {
    repo.cleanup()
  }
})

test('改参数后保存：配置文件更新，多一次只含 limits.yaml 的提交', async () => {
  const repo = tempRepo()
  try {
    const view = await open(repo.root)
    await view.type({ testId: 'maxWorkers' }, '3', { replace: true })
    await view.type({ testId: 'departments.quant.wakeEveryMinutes' }, '60', { replace: true })
    await view.type({ testId: 'departments.quant.maxResearch' }, '4', { replace: true })
    assert.ok(view.find({ text: '有未保存的修改' }))
    await view.press({ text: '保存并提交' })

    const yaml = repo.limitsText()
    assert.match(yaml, /\nmaxWorkers: 3\n/)
    assert.match(yaml, /\n {4}wakeEveryMinutes: 60\n/)
    assert.match(yaml, /\n {4}maxResearch: 4\n/)
    const comments = (t: string) => t.split('\n').filter((l) => l.trim().startsWith('#'))
    assert.deepEqual(comments(yaml), comments(LIMITS_TEXT))
    assert.equal(repo.commits(), 2)
    assert.equal(repo.git('show', '--name-only', '--format=', 'HEAD').trim(), 'config/limits.yaml')
    const sha = repo.git('rev-parse', '--short=7', 'HEAD').trim()
    assert.ok(view.find({ text: `已保存并提交 ${sha}：全局 worker 并发上限：4 → 3；量化 · 唤醒间隔（分钟）：30 → 60；量化 · 在研方向上限：5 → 4` }))
    assert.equal(view.find({ text: '有未保存的修改' }), null)
    assert.equal(view.valueOf({ testId: 'maxWorkers' }), '3')
    assert.deepEqual(view.errors, [])
    await view.unmount()
  } finally {
    repo.cleanup()
  }
})

test('非法输入被拒：错误标在对应输入框下，文件与提交都不变；改正后能保存', async () => {
  const repo = tempRepo()
  try {
    const view = await open(repo.root)
    await view.type({ testId: 'maxWorkers' }, '0', { replace: true })
    await view.type({ testId: 'departments.quant.wakeEveryMinutes' }, '半小时', { replace: true })
    await view.press({ text: '保存并提交' })
    assert.ok(view.find({ type: 'Callout', label: '运行参数不合法，未保存（2 处）' }))
    assert.equal(view.find({ testId: 'maxWorkers' })?.props.invalid, true)
    assert.ok(view.find({ testId: 'maxWorkers.error', text: 'worker 并发上限：应为正整数：0' }))
    assert.ok(view.find({ testId: 'departments.quant.wakeEveryMinutes.error', text: '唤醒间隔：应为正整数（分钟）："半小时"' }))
    assert.equal(view.find({ testId: 'departments.quant.maxResearch' })?.props.invalid, false)
    assert.equal(repo.limitsText(), LIMITS_TEXT)
    assert.equal(repo.commits(), 1)

    await view.type({ testId: 'maxWorkers' }, '2', { replace: true })
    assert.equal(view.find({ testId: 'maxWorkers.error' }), null)
    await view.type({ testId: 'departments.quant.wakeEveryMinutes' }, '30', { replace: true })
    await view.press({ text: '保存并提交' })
    assert.match(repo.limitsText(), /\nmaxWorkers: 2\n/)
    assert.equal(repo.commits(), 2)
    await view.unmount()
  } finally {
    repo.cleanup()
  }
})

test('手改坏了运行参数：第二页不给编辑，指出出错位置', async () => {
  const repo = tempRepo(undefined, LIMITS_TEXT.replace('maxWorkers: 4', 'maxWorkers: many'))
  try {
    const view = await open(repo.root)
    assert.ok(view.find({ type: 'Callout', label: /^运行参数读不出来：校验失败/ }))
    assert.ok(view.find({ text: 'maxWorkers：应为正整数："many"' }))
    assert.equal(view.find({ text: '保存并提交' }), null)
    await view.unmount()
  } finally {
    repo.cleanup()
  }
})
