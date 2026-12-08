// 面板 <-> worker 的请求，声明一次，两边共用。数据结构在仓库的 src/panel/policy-view.ts、limits-view.ts、handbook-view.ts。
import type { HandbookView } from '../../src/panel/handbook-view.ts'
import type { LimitsLoadResult, LimitsSaveInput, LimitsSaveResult } from '../../src/panel/limits-view.ts'
import type { LoadResult, SaveInput, SaveResult } from '../../src/panel/policy-view.ts'
import type { ThreadsView } from '../../src/panel/threads-view.ts'

/** 面板与 dev 的连接方式：本机子进程，或经 HTTP 连 dev 上的 panel-server.ts（是否已存连接令牌）。 */
export type Connection = { mode: 'local' } | { mode: 'remote'; url: string; hasToken: boolean }

declare module 'orca' {
  interface PluginRequests {
    /** 读权限配置，转成面板视图；配置坏了时给出问题与出错位置。 */
    'policy.get': { output: LoadResult }
    /** 判定核心校验通过才写回配置并 git 提交；不通过时整份拒绝并指出出错位置。 */
    'policy.save': { input: SaveInput; output: SaveResult }
    /** 读运行参数，转成「运行参数」页的视图。 */
    'limits.get': { output: LimitsLoadResult }
    /** 校验通过才写回运行参数并 git 提交；不通过时整份拒绝并指出出错位置。 */
    'limits.save': { input: LimitsSaveInput; output: LimitsSaveResult }
    /** 只读：知识库里的决策手册与否决清单，按领域分节。 */
    'handbook.get': { output: HandbookView }
    /** 只读：支线（跨 bot、跨对话的话题）；dev 上按 Orca 现状推算状态与最近活动后返回。 */
    'threads.get': { output: ThreadsView }
    /** 支线 web 页（dev 上 panel-server 的 /threads）的地址；带连接令牌的 #token= 片段，浏览器第一次打开时存下并抹掉。本机模式没有 web 页。 */
    'threads.webUrl': { output: { ok: true; url: string; shown: string } | { ok: false; error: string } }
    /** 当前连接方式；远程模式下面板读取失败时据此显示「连接令牌」输入框。 */
    'connection.get': { output: Connection }
    /** 把连接令牌存进本插件的加密存储（secrets:own）。 */
    'connection.setToken': { input: { token: string }; output: { ok: true } | { ok: false; error: string } }
  }
}
