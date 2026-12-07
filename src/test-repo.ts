// 测试夹具：临时的 agent-office 仓库，只有 config/policy.yaml 与 config/limits.yaml（取自本仓库），已提交一次。
// 插件测试只能 import 插件目录里的文件，所以不复用仓库 test/helpers.ts 的同名夹具。
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { REPO } from './worker'

export const POLICY_TEXT = readFileSync(path.join(REPO, 'config', 'policy.yaml'), 'utf8')
export const LIMITS_TEXT = readFileSync(path.join(REPO, 'config', 'limits.yaml'), 'utf8')

export function tempRepo(policyText: string = POLICY_TEXT, limitsText: string = LIMITS_TEXT) {
  const root = mkdtempSync(path.join(tmpdir(), 'ao-panel-'))
  const file = path.join(root, 'config', 'policy.yaml')
  mkdirSync(path.dirname(file))
  writeFileSync(file, policyText)
  const limitsFile = path.join(root, 'config', 'limits.yaml')
  writeFileSync(limitsFile, limitsText)
  const git = (...args: string[]): string => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  git('init', '-q')
  git('config', 'user.name', 'agent-office-test')
  git('config', 'user.email', 'agent-office-test@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  git('add', '-A')
  git('commit', '-q', '-m', 'init')
  return {
    root,
    git,
    policyText: () => readFileSync(file, 'utf8'),
    limitsText: () => readFileSync(limitsFile, 'utf8'),
    commits: () => Number(git('rev-list', '--count', 'HEAD').trim()),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

/**
 * 起一个真实的面板后端（仓库的 src/panel/panel-server.ts）：只听 127.0.0.1 的随机端口，配置读写落在 repoRoot，
 * HOME 指向临时目录（令牌哈希写在那里，不碰真实的 ~/.config/agent-office），并用 panel-token.ts 生成一枚令牌。
 */
export async function panelServer(repoRoot: string) {
  const home = mkdtempSync(path.join(tmpdir(), 'ao-panel-home-'))
  const { NODE_OPTIONS: _, ...env } = process.env
  const childEnv = { ...env, ELECTRON_RUN_AS_NODE: '1', HOME: home, PANEL_BIND: '127.0.0.1', PANEL_PORT: '0', PANEL_REPO: repoRoot }
  const printed = execFileSync(process.execPath, [path.join(REPO, 'src', 'panel', 'panel-token.ts'), 'new'], { env: childEnv, encoding: 'utf8' })
  const token = printed.split('\n').find((l) => /^[A-Za-z0-9_-]{43}$/.test(l))
  if (!token) throw new Error(`panel-token.ts 没打印令牌：${printed}`)
  const child = spawn(process.execPath, [path.join(REPO, 'src', 'panel', 'panel-server.ts')], { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] })
  const url = await new Promise<string>((resolve, reject) => {
    let buf = ''
    child.stdout.on('data', (d: Buffer) => {
      buf += d.toString()
      const m = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(buf)
      if (m) resolve(m[1])
    })
    child.on('exit', (code) => reject(new Error(`panel-server.ts 退出（${code}）`)))
  })
  return {
    url,
    token,
    home,
    stop() {
      child.kill()
      rmSync(home, { recursive: true, force: true })
    },
  }
}
