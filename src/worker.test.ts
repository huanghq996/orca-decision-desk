// worker 的请求接口：面板以外也只能通过它保存，它同样只认校验过的配置。
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { LIMITS_TEXT, POLICY_TEXT, tempRepo } from './test-repo'
import { REPO, createActivate, sshOnPath, sshProgram } from './worker'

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

// 远程模式：PATH 前面放一个假 ssh，记下参数与 stdin，再在本机执行远端命令（相当于 dev 就是本机）。
// 它先读完 stdin 才执行：worker 若不关 stdin（Windows 版 ssh 会因此不退出），这里会一直等到超时。
const FAKE_SSH = `#!/bin/bash
printf '%s\\n' "$@" > "$FAKE_SSH_LOG.args"
cat > "$FAKE_SSH_LOG.stdin"
if [ -n "$FAKE_SSH_FAIL" ]; then echo "ssh: connect to host dev port 22: Connection timed out" >&2; exit 255; fi
if [ -n "$FAKE_SSH_SILENT" ]; then
  [ "$1" = "-V" ] && { echo "OpenSSH_for_Windows_9.5p1, LibreSSL 3.8.2" >&2; exit 0; }
  [ "$1" = "-v" ] && [ "$2" = "-E" ] && printf 'debug1: Reading configuration data\\ndebug1: socket: Invalid argument\\n' > "$3"
  exit 255
fi
exec bash -c "\${@: -1}" < "$FAKE_SSH_LOG.stdin"
`

function fakeSsh(env: Record<string, string> = {}) {
  const bin = mkdtempSync(path.join(tmpdir(), 'ao-fake-ssh-'))
  writeFileSync(path.join(bin, 'ssh'), FAKE_SSH, { mode: 0o755 })
  const log = path.join(bin, 'log')
  const saved = { PATH: process.env.PATH, FAKE_SSH_LOG: process.env.FAKE_SSH_LOG, FAKE_SSH_FAIL: process.env.FAKE_SSH_FAIL, FAKE_SSH_SILENT: process.env.FAKE_SSH_SILENT }
  Object.assign(process.env, { PATH: `${bin}:${process.env.PATH}`, FAKE_SSH_LOG: log, ...env })
  return {
    called: () => existsSync(`${log}.args`),
    args: () => readFileSync(`${log}.args`, 'utf8').split('\n').slice(0, -1),
    stdin: () => readFileSync(`${log}.stdin`, 'utf8'),
    cleanup() {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      rmSync(bin, { recursive: true, force: true })
    },
  }
}

/** 远程模式下远端用同一个路径找 policy-cli 与配置：临时仓库里链一个 src 到本仓库。 */
function remoteRepo() {
  const repo = tempRepo()
  symlinkSync(path.join(REPO, 'src'), path.join(repo.root, 'src'))
  return repo
}

const NODE = execFileSync('which', ['node'], { encoding: 'utf8' }).trim()

async function remoteWorker(settings: Record<string, string>) {
  return mountWorker({ default: createActivate('/nonexistent-local-repo') }, { host: mockHost({ settings }) })
}

test('远程模式：经 ssh 读写，参数与 stdin 正确，提交落在远端仓库', async () => {
  const repo = remoteRepo()
  const ssh = fakeSsh()
  try {
    const worker = await remoteWorker({ remoteSsh: 'huanghq@dev.example', remoteNode: NODE, remoteRepo: `${repo.root}/` })
    const got = await worker.request('policy.get')
    assert.ok(got.ok)
    if (!got.ok) return
    assert.deepEqual(ssh.args(), ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', 'huanghq@dev.example', `${NODE} ${repo.root}/src/panel/policy-cli.ts get ${repo.root}`])
    assert.equal(ssh.stdin(), '')

    const categories = Object.fromEntries(
      got.view.categories.map((c) => [c.id, { tier: c.tier as string, note: c.note, fields: Object.fromEntries(c.fields.map((f) => [f.key, f.text])) }]),
    )
    categories.sudo.tier = 'scoped'
    const input = { revision: got.view.revision, categories }
    const saved = await worker.request('policy.save', input)
    assert.ok(saved.ok)
    assert.equal(ssh.args().at(-1), `${NODE} ${repo.root}/src/panel/policy-cli.ts save ${repo.root}`)
    assert.deepEqual(JSON.parse(ssh.stdin()), input)
    assert.equal(repo.commits(), 2)
    assert.equal(repo.git('show', '--name-only', '--format=', 'HEAD').trim(), 'config/policy.yaml')

    const limits = await worker.request('limits.get')
    assert.ok(limits.ok)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    ssh.cleanup()
    repo.cleanup()
  }
})

test('远程模式：设置不合格时报错，不连接', async () => {
  const ssh = fakeSsh()
  try {
    for (const settings of [
      { remoteSsh: 'dev; rm -rf ~', remoteNode: NODE, remoteRepo: '/home/x/agent-office' },
      { remoteSsh: 'huanghq@dev', remoteNode: 'node', remoteRepo: '/home/x/agent-office' },
      { remoteSsh: 'huanghq@dev', remoteNode: NODE, remoteRepo: '/home/x/agent office' },
      { remoteSsh: 'huanghq@dev', remoteNode: NODE, remoteRepo: '/home/x/$(id)' },
    ]) {
      const worker = await remoteWorker(settings)
      await assert.rejects(worker.request('policy.get'), /插件设置不对，没有连接/)
      await worker.deactivate()
    }
    assert.equal(ssh.called(), false)
  } finally {
    ssh.cleanup()
  }
})

test('远程模式：ssh 连不上时报「连不上 dev」与 ssh 的原话', async () => {
  const ssh = fakeSsh({ FAKE_SSH_FAIL: '1' })
  try {
    const worker = await remoteWorker({ remoteSsh: 'huanghq@dev.example', remoteNode: NODE, remoteRepo: '/home/x/agent-office' })
    await assert.rejects(worker.request('policy.get'), /连不上 dev（huanghq@dev\.example）：ssh: connect to host dev port 22: Connection timed out/)
    await worker.deactivate()
  } finally {
    ssh.cleanup()
  }
})

test('SSH 目标留空：本机模式，不调 ssh', async () => {
  const repo = tempRepo()
  const ssh = fakeSsh()
  try {
    const worker = await mountWorker({ default: createActivate(repo.root) }, { host: mockHost({ settings: { remoteSsh: '  ' } }) })
    const got = await worker.request('policy.get')
    assert.ok(got.ok)
    assert.equal(ssh.called(), false)
    await worker.deactivate()
  } finally {
    ssh.cleanup()
    repo.cleanup()
  }
})

test('远程模式：ssh 以 255 退出却不说原因时，收集 ssh -V、-v -E 日志文件与环境变量带回报错', async () => {
  const ssh = fakeSsh({ FAKE_SSH_SILENT: '1' })
  try {
    const worker = await remoteWorker({ remoteSsh: 'huanghq@dev.example', remoteNode: NODE, remoteRepo: '/home/x/agent-office' })
    await assert.rejects(worker.request('policy.get'), (err: unknown) => {
      const m = err instanceof Error ? err.message : String(err)
      assert.match(m, /连不上 dev（huanghq@dev\.example）：ssh 没有输出任何错误。\n环境：SystemRoot.*TEMP.*PATH /)
      assert.match(m, /\nworker 进程：linux \S+；实际调用：ssh；PATH 里的 ssh：\/tmp\/ao-fake-ssh-\w+\/ssh/)
      assert.match(m, /\nssh -V（退出码 0）：OpenSSH_for_Windows_9\.5p1, LibreSSL 3\.8\.2\n/)
      assert.match(m, /\nssh -v -E（退出码 255）管道输出：（没有输出）\n日志文件末尾：\ndebug1: Reading configuration data\ndebug1: socket: Invalid argument$/)
      return true
    })
    const args = ssh.args()
    assert.deepEqual([args[0], args[1], ...args.slice(3)], ['-v', '-E', '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', 'huanghq@dev.example', 'true'])
    assert.equal(existsSync(args[2]), false, '诊断日志读完即删')
    await worker.deactivate()
  } finally {
    ssh.cleanup()
  }
})

test('Windows 上固定用系统自带的 OpenSSH，不按 PATH 找同名程序', () => {
  const env = { SystemRoot: 'C:\\Windows', Path: 'C:\\Program Files\\Git\\usr\\bin;C:\\Windows\\System32\\OpenSSH' }
  const files = new Set(['C:\\Windows\\System32\\OpenSSH\\ssh.exe', 'C:\\Program Files\\Git\\usr\\bin\\ssh.exe'])
  const exists = (p: string) => files.has(p)
  assert.equal(sshProgram('win32', env, exists), 'C:\\Windows\\System32\\OpenSSH\\ssh.exe')
  // 32 位进程里 System32 被重定向，Sysnative 才是真的 System32
  files.add('C:\\Windows\\Sysnative\\OpenSSH\\ssh.exe')
  assert.equal(sshProgram('win32', env, exists), 'C:\\Windows\\Sysnative\\OpenSSH\\ssh.exe')
  // 环境变量名大小写不敏感；系统里没装 OpenSSH 时退回按 PATH 找
  assert.equal(sshProgram('win32', { SYSTEMROOT: 'D:\\Win' }, () => false), 'ssh')
  assert.equal(sshProgram('linux', env, exists), 'ssh')
  assert.deepEqual(sshOnPath('win32', env, exists), ['C:\\Program Files\\Git\\usr\\bin\\ssh.exe', 'C:\\Windows\\System32\\OpenSSH\\ssh.exe'])
})
