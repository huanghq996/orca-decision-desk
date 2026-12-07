// 插件 worker：Orca 在面板第一次 plugin.request 时启动它（独立 Node 进程，带用户账号的权限）。
// 插件只能 import 自己目录里的文件，所以读写权限配置 / 运行参数、判定核心校验、git 提交、读决策手册都交给仓库的
// src/panel/policy-cli.ts，以子进程调用；判定逻辑只有仓库里那一份。
// 设置「dev 的 SSH 目标」留空时在本机起子进程；填了就经 ssh 到那台机器上执行（插件装在另一台电脑的 Orca 里时用）。
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { HandbookView } from '../../src/panel/handbook-view.ts'
import type { LimitsLoadResult, LimitsSaveResult } from '../../src/panel/limits-view.ts'
import type { LoadResult, SaveResult } from '../../src/panel/policy-view.ts'

/** 本插件在 agent-office 仓库的 orca-plugin/ 下，以开发文件夹加载。 */
export const REPO = path.resolve(import.meta.dirname, '..', '..')
const CLI = path.join(REPO, 'src', 'panel', 'policy-cli.ts')

type Command = 'get' | 'save' | 'limits-get' | 'limits-save' | 'handbook-get'

export interface Remote {
  ssh: string
  node: string
  repo: string
}

const SSH_TARGET = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$/
// 远端命令经对方的登录 shell 解释，路径只放行不需要转义的字符
const ABS_PATH = /^\/[A-Za-z0-9._/+-]+$/

/** 读插件设置：remoteSsh 为空返回 null（本机模式）；填了但三项有不合格的，抛错，不连。 */
export async function readRemote(orca: OrcaWorkerApi): Promise<Remote | null> {
  const s = await orca.settings.get()
  const ssh = typeof s.remoteSsh === 'string' ? s.remoteSsh.trim() : ''
  if (!ssh) return null
  const node = typeof s.remoteNode === 'string' ? s.remoteNode.trim() : ''
  const repo = typeof s.remoteRepo === 'string' ? s.remoteRepo.trim().replace(/\/+$/, '') : ''
  const bad: string[] = []
  if (!SSH_TARGET.test(ssh)) bad.push(`「dev 的 SSH 目标」要写成 user@host：${JSON.stringify(ssh)}`)
  if (!ABS_PATH.test(node)) bad.push(`「node 的绝对路径」要以 / 开头，且不含空格与特殊字符：${JSON.stringify(node)}`)
  if (!ABS_PATH.test(repo)) bad.push(`「仓库的绝对路径」要以 / 开头，且不含空格与特殊字符：${JSON.stringify(repo)}`)
  if (bad.length) throw new Error(`插件设置不对，没有连接：${bad.join('；')}`)
  return { ssh, node, repo }
}

const SSH_OPTS = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5']

function envGet(env: NodeJS.ProcessEnv, key: string): string {
  return Object.entries(env).find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1] ?? ''
}

/**
 * 要调用的 ssh。Windows 上固定用系统自带的 OpenSSH，不按 PATH 找：GS-PC 上 Orca worker 按名字 ssh 起的程序连 `ssh -V`
 * 都静默以 255 退出（2026-12-07），而 PowerShell 里的是 System32\OpenSSH\ssh.exe。32 位进程看 System32 会被重定向，先试 Sysnative。
 */
export function sshProgram(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, exists: (p: string) => boolean = existsSync): string {
  if (platform !== 'win32') return 'ssh'
  const root = envGet(env, 'SystemRoot') || 'C:\\Windows'
  const hit = ['Sysnative', 'System32'].map((d) => path.win32.join(root, d, 'OpenSSH', 'ssh.exe')).find((p) => exists(p))
  return hit ?? 'ssh'
}

/** PATH 里所有叫 ssh 的可执行文件，按查找顺序（诊断用）。 */
export function sshOnPath(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, exists: (p: string) => boolean = existsSync): string[] {
  const win = platform === 'win32'
  const names = win ? ['ssh.com', 'ssh.exe', 'ssh.bat', 'ssh.cmd'] : ['ssh']
  const join = win ? path.win32.join : path.posix.join
  return envGet(env, 'PATH')
    .split(win ? ';' : ':')
    .filter(Boolean)
    .flatMap((dir) => names.map((n) => join(dir, n)))
    .filter((p) => exists(p))
}

/** 跑一次 ssh，收回退出码、stdout、stderr（stdin 写空后立即关闭）。 */
function runSsh(args: string[], env: NodeJS.ProcessEnv): Promise<{ code: string; out: string }> {
  return new Promise((resolve) => {
    const child = execFile(sshProgram(process.platform, env), args, { env, encoding: 'utf8', timeout: 15_000 }, (err, stdout, stderr) => {
      resolve({ code: String(err ? (err.code ?? err.signal) : 0), out: `${stdout}${stderr}`.trim() })
    })
    child.stdin?.end('')
  })
}

/**
 * ssh 以 255 退出却什么也没说时收集原因：关键环境变量；`ssh -V`（一启动就打印版本，没有输出说明 ssh.exe 在这个进程里没跑起来）；
 * 加 -v 并用 -E 把调试日志写到临时文件（绕过管道），远端只跑 true。
 */
async function sshDiagnose(remote: Remote, env: NodeJS.ProcessEnv): Promise<string> {
  const has = (k: string) => Object.keys(env).some((x) => x.toLowerCase() === k.toLowerCase())
  const pathVal = envGet(env, 'PATH')
  const envLine = `环境：${['SystemRoot', 'USERPROFILE', 'HOME', 'TEMP'].map((k) => `${k}${has(k) ? '有' : '无'}`).join('、')}；PATH ${pathVal ? (/openssh/i.test(pathVal) ? '含 OpenSSH' : '不含 OpenSSH') : '无'}`
  const version = await runSsh(['-V'], env)
  const log = path.join(tmpdir(), `decision-desk-ssh-${process.pid}-${Date.now()}.log`)
  const verbose = await runSsh(['-v', '-E', log, ...SSH_OPTS, remote.ssh, 'true'], env)
  let file: string
  try {
    file = readFileSync(log, 'utf8').trim().split(/\r?\n/).slice(-12).join('\n') || '（日志文件是空的）'
    rmSync(log, { force: true })
  } catch {
    file = `（没有生成日志文件 ${log}）`
  }
  const onPath = sshOnPath(process.platform, env)
  return [
    envLine,
    `worker 进程：${process.platform} ${process.arch}；实际调用：${sshProgram(process.platform, env)}；PATH 里的 ssh：${onPath.length ? onPath.join('；') : '（没有）'}`,
    `ssh -V（退出码 ${version.code}）：${version.out || '（没有输出）'}`,
    `ssh -v -E（退出码 ${verbose.code}）管道输出：${verbose.out || '（没有输出）'}`,
    `日志文件末尾：\n${file}`,
  ].join('\n')
}

function policyCli<T>(command: Command, repoRoot: string, remote: Remote | null, input?: unknown): Promise<T> {
  // Orca 的 worker 可能跑在 Electron 的 Node 模式下；去掉 NODE_OPTIONS，免得把宿主的加载钩子带进子进程
  const { NODE_OPTIONS: _, ...env } = process.env
  const [file, args, childEnv] = remote
    ? [sshProgram(process.platform, env), [...SSH_OPTS, remote.ssh, `${remote.node} ${remote.repo}/src/panel/policy-cli.ts ${command} ${remote.repo}`], env]
    : [process.execPath, [CLI, command, repoRoot], { ...env, ELECTRON_RUN_AS_NODE: '1' }]
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { env: childEnv, encoding: 'utf8', timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const why = (stderr || err.message).trim()
        // ssh 自己出错（连不上、认证失败）退出码是 255；其余是远端 policy-cli 的退出码
        if (remote && err.code === 255) {
          const fail = (detail: string) => reject(new Error(`连不上 dev（${remote.ssh}）：${detail}`))
          if (stderr.trim()) return fail(stderr.trim())
          return void sshDiagnose(remote, childEnv).then((d) => fail(`ssh 没有输出任何错误。\n${d}`))
        }
        if (remote && err.code === 'ENOENT') return reject(new Error('找不到 ssh 命令：Windows 需在「可选功能」里装 OpenSSH 客户端，并确认它在 PATH 里'))
        return reject(new Error(`policy-cli ${command} 失败${remote ? `（${remote.ssh}）` : ''}：${why}`))
      }
      try {
        resolve(JSON.parse(stdout) as T)
      } catch {
        reject(new Error(`policy-cli ${command} 输出不是 JSON：${stdout.slice(0, 200)}`))
      }
    })
    // 写完就关：Windows 版 ssh 在 stdin 不关时，远端命令结束了也不退出
    child.stdin?.end(input === undefined ? '' : JSON.stringify(input))
  })
}

/** 测试传临时仓库；Orca 加载默认导出，指向本插件所在的 agent-office 仓库（只在本机模式下用到）。 */
export function createActivate(repoRoot: string): (orca: OrcaWorkerApi) => void {
  return function activate(orca) {
    // 每次请求现读设置，改了设置不用重启插件
    const run = async <T>(command: Command, input?: unknown) => policyCli<T>(command, repoRoot, await readRemote(orca), input)
    orca.panels.handle('policy.get', () => run<LoadResult>('get'))
    orca.panels.handle('policy.save', (input) => run<SaveResult>('save', input))
    orca.panels.handle('limits.get', () => run<LimitsLoadResult>('limits-get'))
    orca.panels.handle('limits.save', (input) => run<LimitsSaveResult>('limits-save', input))
    orca.panels.handle('handbook.get', () => run<HandbookView>('handbook-get'))
  }
}

export default createActivate(REPO)
