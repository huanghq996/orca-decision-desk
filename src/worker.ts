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
/** 「支线」标签页打开的文件：agent-office 仓库里提交的一个占位文件，本插件的自定义编辑器（扩展名 .threads）接管它，内容不用。 */
export const THREADS_FILE = 'docs/threads.threads'

export interface WorkspaceRow {
  id: string
  name: string
  project?: string | null
  projectId?: string | null
  path: string
  branch: string | null
  hostId?: string | null
}

export interface ProjectRow {
  id: string
  name: string
  path: string
  hostId?: string | null
}

/** agent-office 在 Orca 里的 repo id（远程主机 100.64.0.4 上的 main 检出）；Orca 的 worktree id 里带 repo id。名称、路径对不上时的兜底。 */
const REPO_ID = 'eb9255bb-71f1-4940-bb17-fd6de472fad2'
const NAME = /agent-office/i

/**
 * 找 agent-office 的工作区。远程主机（ssh / runtime）上的检出，Orca 给的字段不一定齐，所以名称、项目名、路径、id、所属项目（project.list 里
 * 名字或路径带 agent-office 的项目 id）任一对上就算；排序：main 分支在前（占位文件已合入），其次当前聚焦的，最后其余。
 */
export function candidateWorkspaces(all: WorkspaceRow[], focusedId: string | undefined, projects: ProjectRow[] = []): WorkspaceRow[] {
  const projectIds = new Set(projects.filter((p) => NAME.test(p.name) || NAME.test(p.path) || p.id.includes(REPO_ID)).map((p) => p.id))
  const mine = (w: WorkspaceRow): boolean =>
    [w.name, w.project, w.path, w.id, w.projectId].some((x) => typeof x === 'string' && (NAME.test(x) || x.includes(REPO_ID))) || (!!w.projectId && projectIds.has(w.projectId))
  const rank = (w: WorkspaceRow): number => (w.branch === 'main' ? 0 : w.id === focusedId ? 1 : 2)
  return all.filter(mine).sort((a, b) => rank(a) - rank(b))
}

/** 找不到时写进报错：插件看到了哪些工作区与项目（名称、路径、主机），方便排查。 */
export function describeSeen(all: WorkspaceRow[], projects: ProjectRow[], truncated: boolean, focusedId: string | undefined): string {
  const ws = all.slice(0, 20).map((w) => `${w.name}｜${w.path}｜${w.hostId ?? '无主机'}｜项目 ${w.project ?? w.projectId ?? '无'}${w.branch ? `｜${w.branch}` : ''}`)
  const ps = projects.slice(0, 10).map((p) => `${p.name}｜${p.path}｜${p.hostId ?? '无主机'}`)
  return [
    `插件看到 ${all.length} 个工作区${truncated ? '（列表被截断，可能不全）' : ''}${all.length > 20 ? '，前 20 个：' : '：'}`,
    ...ws,
    `项目 ${projects.length} 个${projects.length > 10 ? '，前 10 个' : ''}：${ps.length ? '' : '（无）'}`,
    ...ps,
    `当前聚焦的工作区：${focusedId ?? '无'}`,
  ].join('\n')
}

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
    orca.panels.handle('threads.openTab', async () => {
      const listed = await orca.host.call('workspace.list')
      const projects = await orca.host.call('project.list').then((r) => r.projects, () => [] as ProjectRow[])
      const context = await orca.host.call('workspace.readContext')
      const focused = context?.workspaceId
      let candidates = candidateWorkspaces(listed.workspaces, focused, projects)
      // 列表里没有 agent-office（远程检出可能不在列表里）：最后试当前聚焦的工作区，它不对就是打不开，报错里带上看到的东西
      const fallback = !candidates.length && focused
      if (fallback) candidates = [{ id: focused, name: context?.displayName ?? focused, path: '', branch: context?.branch ?? null }]
      if (!candidates.length) {
        return { ok: false as const, error: `在 Orca 里找不到 agent-office 的工作区（名称、路径、id、所属项目都没对上）。\n${describeSeen(listed.workspaces, projects, listed.truncated, focused)}` }
      }
      const errors: string[] = []
      for (const w of candidates) {
        try {
          await orca.host.call('workspace.open', { workspaceId: w.id })
          await orca.host.call('editor.open', { workspaceId: w.id, path: THREADS_FILE })
          return { ok: true as const, workspace: w.name }
        } catch (err) {
          errors.push(`${w.name}：${err instanceof Error ? err.message : String(err)}`)
        }
      }
      const seen = fallback ? `\n列表里没有 agent-office，试了当前聚焦的工作区。\n${describeSeen(listed.workspaces, projects, listed.truncated, focused)}` : ''
      return { ok: false as const, error: `没能打开 ${THREADS_FILE}（该文件在 agent-office 的 main 分支里，旧工作区可能还没有）：${errors.join('；')}${seen}` }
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
