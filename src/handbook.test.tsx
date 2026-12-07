// `orca plugin test orca-plugin` 跑。「手册」页 → 真 worker → 仓库的 policy-cli.ts handbook-get → 临时 HOME 里的知识库，不碰真实手册。
// worker 以子进程读手册，HOME 取自当时的进程环境，所以每个测试把 HOME 指向临时目录。
import { assert, mockHost, mount, mountWorker, test } from 'orca/testing'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import * as panel from './panel'
import { tempRepo } from './test-repo'
import { createActivate } from './worker'

const HANDBOOK = `---
title: "决策手册"
---

# 决策手册

说明段落。

## 量化

- 〔拍板〕〔原话 1 次〕当纸面跑满两周且胜率达标时，可以直接转模拟盘。 ^d-11111111
  - 原话：「纸面两周达标就转模拟盘」
  - 日期：2026-11-20 · 来源：\`~/.claude/projects/a/x.jsonl\`
- 〔纠正〕〔推测 3 次〕当回测样本不足一年时，先补数据再下结论。 ^d-22222222
  - 行为：「先补数据」
  - 日期：2026-11-21 · 来源：\`y1.jsonl\`
  - 行为：「数据不够」
  - 日期：2026-11-25 · 来源：\`y2.jsonl\`
  - 行为：「再补半年」
  - 日期：2026-11-23 · 来源：\`y3.jsonl\`
- 〔拍板〕〔原话 1 次〕当 xsmom 换手过高时，降低调仓频率。 ^d-33333333
  - 原话：「降频」
  - 日期：2026-11-01 · 来源：\`z.jsonl\`
  - ⚠ 已推翻，以 [[decision-handbook#^d-44444444|d-44444444]]（2026-11-25）为准

## 副业

## 运维

## 通用

- 〔纠正〕〔原话 1 次〕当要删用户文件时，先列出来给用户看。 ^d-66666666
  - 原话：「先列出来」
  - 日期：2026-11-02 · 来源：\`w.jsonl\`
  - ⚠ 在「量化」「运维」都出现过，提升为通用
`
const VETO = `# 否决清单

## 量化

- 〔否决〕〔原话 1 次〕当候选方向是低频、稳定收益类时，不立项。 ^d-aaaaaaaa
  - 原话：「低频的不适合我」
  - 日期：2026-12-05 · 来源：\`秘书对话（Orca）\`
  - ⚠ 回写自用户否决：量化 12-05 09:12 的自主决定「立项 R001「低频资金费套利」（在研）」（agent-office 决策日志第 1 行）

## 副业

- 〔否决〕〔原话 1 次〕当选题涉及医疗建议时，不做。 ^d-bbbbbbbb
  - 原话：「医疗的不碰」
  - 日期：2026-11-12 · 来源：\`v.jsonl\`
`

/** 编辑类控件：手册页上一个都不能有 */
const EDITORS = ['Input', 'Textarea', 'Select', 'Switch', 'Checkbox', 'RadioGroup', 'Slider']

async function withKb(files: Record<string, string>, run: (home: string) => Promise<void>): Promise<void> {
  const repo = tempRepo()
  const home = mkdtempSync(path.join(tmpdir(), 'ao-kb-'))
  const kb = path.join(home, 'workspace', 'ai-knowledge', '10-User')
  mkdirSync(kb, { recursive: true })
  for (const [f, text] of Object.entries(files)) writeFileSync(path.join(kb, f), text)
  const saved = process.env.HOME
  process.env.HOME = home
  try {
    await run(repo.root)
  } finally {
    process.env.HOME = saved
    rmSync(home, { recursive: true, force: true })
    repo.cleanup()
  }
}

async function open(root: string) {
  const worker = await mountWorker({ default: createActivate(root) })
  const host = mockHost({
    requests: {
      'policy.get': () => worker.request('policy.get'),
      'limits.get': () => worker.request('limits.get'),
      'handbook.get': () => worker.request('handbook.get'),
    },
  })
  const view = await mount(panel, { host })
  await view.select({ type: 'Tabs', label: '决策台' }, 'handbook')
  return view
}

test('第三页「手册」：两份手册各一个标签、按领域分节，条目列成表；选一行看原话、日期、来源与标注', async () => {
  await withKb({ 'decision-handbook.md': HANDBOOK, 'veto-list.md': VETO }, async (root) => {
    const view = await open(root)
    assert.ok(view.find({ type: 'Heading', text: '决策台 · 手册' }))
    assert.ok(view.find({ type: 'Tab', label: '决策手册（4）' }))
    assert.ok(view.find({ type: 'Tab', label: '否决清单（2）' }))
    assert.equal(view.valueOf({ type: 'Tabs', label: '手册' }), '决策手册')
    assert.ok(view.find({ text: '~/workspace/ai-knowledge/10-User/decision-handbook.md · 4 条，其中已推翻 1 条' }))
    // 领域：四个都在，默认第一个有条目的
    for (const label of ['量化（3）', '副业（0）', '运维（0）', '通用（1）']) assert.ok(view.find({ type: 'Tab', label }), label)
    assert.equal(view.valueOf({ type: 'Tabs', label: '决策手册 · 领域' }), '量化')
    const table = { type: 'Table', label: '决策手册 · 量化' }
    assert.deepEqual(view.rowsOf(table), ['d-11111111', 'd-22222222', 'd-33333333'])
    const rows = view.find(table)!.props.rows as { key: string; cells: Record<string, string> }[]
    assert.deepEqual(rows[1].cells, { kind: '纠正', tier: '推测 3 次', rule: '当回测样本不足一年时，先补数据再下结论。', latest: '2026-11-25', status: '' })
    assert.equal(rows[2].cells.status, '已推翻')
    assert.ok(view.find({ text: '选一行看规则全文、原话、日期与来源' }))

    await view.selectRows(table, ['d-22222222'])
    for (const s of ['行为：「先补数据」', '日期：2026-11-21 · 来源：y1.jsonl', '行为：「再补半年」', '日期：2026-11-23 · 来源：y3.jsonl', '^d-22222222']) {
      assert.ok(view.find({ text: s }), s)
    }
    assert.ok(view.find({ type: 'Badge', text: '推测 3 次' }))
    await view.selectRows(table, ['d-33333333'])
    assert.ok(view.find({ type: 'Badge', text: '已推翻' }))
    assert.ok(view.find({ text: '⚠ 已推翻，以 [[decision-handbook#^d-44444444|d-44444444]]（2026-11-25）为准' }))

    // 换到「通用」，再换到否决清单：选中状态不带过去
    await view.select({ type: 'Tabs', label: '决策手册 · 领域' }, '通用')
    assert.deepEqual(view.rowsOf({ type: 'Table', label: '决策手册 · 通用' }), ['d-66666666'])
    assert.equal(view.find({ text: '^d-33333333' }), null)
    await view.select({ type: 'Tabs', label: '手册' }, '否决清单')
    assert.equal(view.valueOf({ type: 'Tabs', label: '否决清单 · 领域' }), '量化')
    await view.selectRows({ type: 'Table', label: '否决清单 · 量化' }, ['d-aaaaaaaa'])
    assert.ok(view.find({ type: 'Badge', text: '否决' }))
    assert.ok(view.find({ text: '原话：「低频的不适合我」' }))
    assert.ok(view.find({ text: '日期：2026-12-05 · 来源：秘书对话（Orca）' }))
    assert.ok(view.find({ text: /^⚠ 回写自用户否决：量化 12-05 09:12 的自主决定/ }))
    await view.select({ type: 'Tabs', label: '否决清单 · 领域' }, '副业')
    assert.deepEqual(view.rowsOf({ type: 'Table', label: '否决清单 · 副业' }), ['d-bbbbbbbb'])

    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
    await view.unmount()
  })
})

test('只读：手册页没有任何编辑控件，唯一的按钮是「重新载入」；重新载入或重新打开这一页都会读到手册的新内容', async () => {
  await withKb({ 'decision-handbook.md': HANDBOOK, 'veto-list.md': VETO }, async (root) => {
    const view = await open(root)
    await view.selectRows({ type: 'Table', label: '决策手册 · 量化' }, ['d-11111111'])
    for (const type of EDITORS) assert.deepEqual(view.findAll({ type }), [], type)
    assert.deepEqual(view.findAll({ type: 'Button' }).map((b) => b.text), ['重新载入'])
    assert.equal(view.find({ text: '保存并提交' }), null)

    // 秘书回写了一条否决：重新载入后出现
    const kb = path.join(process.env.HOME!, 'workspace', 'ai-knowledge', '10-User')
    writeFileSync(path.join(kb, 'veto-list.md'), VETO.replace('## 副业', '- 〔否决〕〔原话 1 次〕当要做高频做市时，不做。 ^d-cccccccc\n  - 原话：「高频不做」\n  - 日期：2026-12-06 · 来源：`s.jsonl`\n\n## 副业'))
    await view.select({ type: 'Tabs', label: '手册' }, '否决清单')
    assert.ok(view.find({ type: 'Tab', label: '否决清单（2）' }))
    await view.press({ type: 'Button', text: '重新载入' })
    assert.ok(view.find({ type: 'Tab', label: '否决清单（3）' }))
    assert.deepEqual(view.rowsOf({ type: 'Table', label: '否决清单 · 量化' }), ['d-aaaaaaaa', 'd-cccccccc'])

    writeFileSync(path.join(kb, 'decision-handbook.md'), HANDBOOK.replace('## 副业\n', '## 副业\n\n- 〔拍板〕〔原话 1 次〕当选题撞车时，换角度。 ^d-dddddddd\n  - 原话：「换个角度」\n  - 日期：2026-12-06 · 来源：`t.jsonl`\n'))
    await view.select({ type: 'Tabs', label: '决策台' }, 'policy')
    await view.select({ type: 'Tabs', label: '决策台' }, 'handbook')
    assert.ok(view.find({ type: 'Tab', label: '决策手册（5）' }))
    assert.deepEqual(view.errors, [])
    await view.unmount()
  })
})

test('一份手册读不到：那一份标出原因，另一份照常浏览', async () => {
  await withKb({ 'decision-handbook.md': HANDBOOK }, async (root) => {
    const view = await open(root)
    assert.ok(view.find({ type: 'Tab', label: '否决清单（读不到）' }))
    await view.select({ type: 'Tabs', label: '手册' }, '否决清单')
    assert.ok(view.find({ type: 'Callout', label: '读不到否决清单（ENOENT）：~/workspace/ai-knowledge/10-User/veto-list.md' }))
    await view.select({ type: 'Tabs', label: '手册' }, '决策手册')
    assert.deepEqual(view.rowsOf({ type: 'Table', label: '决策手册 · 量化' }), ['d-11111111', 'd-22222222', 'd-33333333'])
    await view.unmount()
  })
})
