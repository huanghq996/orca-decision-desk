// 测试夹具：临时的 agent-office 仓库，只有 config/policy.yaml 与 config/limits.yaml（取自本仓库），已提交一次。
// 插件测试只能 import 插件目录里的文件，所以不复用仓库 test/helpers.ts 的同名夹具。
import { execFileSync } from 'node:child_process'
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
