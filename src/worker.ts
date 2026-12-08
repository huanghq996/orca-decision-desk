// 插件 worker：Orca 在面板第一次 plugin.request 时启动它（独立 Node 进程，带用户账号的权限）。
// 插件只能 import 自己目录里的文件，所以读写权限配置 / 运行参数、判定核心校验、git 提交、读决策手册都交给仓库代码；判定逻辑只有仓库里那一份。
// 两种方式，由插件设置「dev 的地址」（remoteUrl）决定：
//   - 留空：本机模式，起子进程跑仓库的 src/panel/policy-cli.ts（插件须在 agent-office 仓库里以开发文件夹加载）。
//   - 填 http://主机:端口：远程模式，经 HTTP 调 dev 上的 src/panel/panel-server.ts。插件装在 GS-PC 的 Orca 桌面版里时用：
//     dev 上的 orca serve 没有插件服务，而 Orca 的插件 worker 起不了 Windows 版 ssh.exe（issue 13）。
//     连接令牌存在本插件的加密存储（secrets:own），由用户在面板里粘贴；dev 上只存它的 sha256。
import { execFile } from 'node:child_process'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { HandbookView } from '../../src/panel/handbook-view.ts'
import type { LimitsLoadResult, LimitsSaveResult } from '../../src/panel/limits-view.ts'
import type { LoadResult, SaveResult } from '../../src/panel/policy-view.ts'
import type { ThreadsView } from '../../src/panel/threads-view.ts'
import type { Connection } from './protocol'

/** 本插件在 agent-office 仓库的 orca-plugin/ 下，以开发文件夹加载（只在本机模式下用到）。 */
export const REPO = path.resolve(import.meta.dirname, '..', '..')
const CLI = path.join(REPO, 'src', 'panel', 'policy-cli.ts')

type Command = 'get' | 'save' | 'limits-get' | 'limits-save' | 'handbook-get' | 'threads-get'

export const TOKEN_KEY = 'panelToken'
const URL_RE = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/
const TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/

/** 读设置「dev 的地址」：留空返回 null（本机模式）；格式不对抛错，不连。 */
export async function readRemoteUrl(orca: OrcaWorkerApi): Promise<string | null> {
  const v = await orca.settings.get('remoteUrl')
  const url = typeof v === 'string' ? v.trim().replace(/\/+$/, '') : ''
  if (!url) return null
  if (!URL_RE.test(url)) throw new Error(`插件设置不对，没有连接：「dev 的地址」要写成 http://主机:端口，例如 http://100.64.0.4:8792：${JSON.stringify(url)}`)
  return url
}

function viaCli<T>(command: Command, repoRoot: string, input?: unknown): Promise<T> {
  // Orca 的 worker 可能跑在 Electron 的 Node 模式下；去掉 NODE_OPTIONS，免得把宿主的加载钩子带进子进程
  const { NODE_OPTIONS: _, ...env } = process.env
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [CLI, command, repoRoot],
      { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(`policy-cli ${command} 失败：${(stderr || err.message).trim()}`))
        try {
          resolve(JSON.parse(stdout) as T)
        } catch {
          reject(new Error(`policy-cli ${command} 输出不是 JSON：${stdout.slice(0, 200)}`))
        }
      },
    )
    child.stdin?.end(input === undefined ? '' : JSON.stringify(input))
  })
}

async function viaHttp<T>(url: string, token: string | null, command: Command, input?: unknown): Promise<T> {
  if (!token) throw new Error('还没设置连接令牌：在 dev 的终端运行 node ~/workspace/agent-office/src/panel/panel-token.ts new，把打印的令牌粘贴到下面')
  let res: Response
  try {
    res = await fetch(`${url}/api/${command}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: input === undefined ? '' : JSON.stringify(input),
      signal: AbortSignal.timeout(30_000),
    })
  } catch (err) {
    const cause = (err as { cause?: { code?: string; message?: string } }).cause
    throw new Error(`连不上 dev（${url}）：${cause?.code ?? cause?.message ?? (err instanceof Error ? err.message : String(err))}`)
  }
  const text = await res.text()
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error(`dev（${url}）返回的不是 JSON（HTTP ${res.status}）：${text.slice(0, 200)}`)
  }
  if (!res.ok) throw new Error(`dev（${url}）返回 HTTP ${res.status}：${(body as { error?: string }).error ?? text.slice(0, 200)}`)
  return body as T
}

/** 测试传临时仓库；Orca 加载默认导出，指向本插件所在的 agent-office 仓库（只在本机模式下用到）。 */
export function createActivate(repoRoot: string): (orca: OrcaWorkerApi) => void {
  return function activate(orca) {
    const token = async (): Promise<string | null> => (await orca.secrets.get(TOKEN_KEY)) || null
    // 每次请求现读设置与令牌，改了不用重启插件
    const run = async <T>(command: Command, input?: unknown): Promise<T> => {
      const url = await readRemoteUrl(orca)
      return url ? viaHttp<T>(url, await token(), command, input) : viaCli<T>(command, repoRoot, input)
    }
    orca.panels.handle('policy.get', () => run<LoadResult>('get'))
    orca.panels.handle('policy.save', (input) => run<SaveResult>('save', input))
    orca.panels.handle('limits.get', () => run<LimitsLoadResult>('limits-get'))
    orca.panels.handle('limits.save', (input) => run<LimitsSaveResult>('limits-save', input))
    orca.panels.handle('handbook.get', () => run<HandbookView>('handbook-get'))
    orca.panels.handle('threads.get', () => run<ThreadsView>('threads-get'))
    orca.panels.handle('threads.webUrl', async () => {
      const url = await readRemoteUrl(orca)
      if (!url) return { ok: false as const, error: '本机模式没有支线 web 页：它由 dev 上的面板服务提供，先在插件设置里填「dev 的地址」' }
      const t = await token()
      const shown = `${url}/threads`
      return { ok: true as const, url: t ? `${shown}#token=${t}` : shown, shown }
    })
    orca.panels.handle('connection.get', async (): Promise<Connection> => {
      const url = await readRemoteUrl(orca).catch(() => null)
      return url ? { mode: 'remote', url, hasToken: (await token()) !== null } : { mode: 'local' }
    })
    orca.panels.handle('connection.setToken', async (input): Promise<{ ok: true } | { ok: false; error: string }> => {
      const t = input.token.trim()
      if (!TOKEN_RE.test(t)) return { ok: false, error: '令牌格式不对：应是 panel-token.ts 打印的那一行（43 位字母、数字、- 和 _）' }
      await orca.secrets.set(TOKEN_KEY, t)
      return { ok: true }
    })
  }
}

export default createActivate(REPO)
