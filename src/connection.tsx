// 远程模式下读取失败时显示的「连接令牌」输入。令牌由用户在 dev 的终端用 src/panel/panel-token.ts new 生成，
// 粘贴到这里后由 worker 存进本插件的加密存储（secrets:own）；dev 上只存它的 sha256。本机模式不显示。
import { atom, Box, Button, Input, plugin, read, set, Text } from 'orca'
import type { OrcaNode } from 'orca'
import type { Connection } from './protocol'

const connection = atom<Connection | null>(null)
const draft = atom('')
const note = atom<string | null>(null)

export async function loadConnection(): Promise<void> {
  try {
    set(connection, await plugin.request('connection.get'))
  } catch {
    set(connection, null)
  }
}

/** onSaved：令牌存好后重新读取当前页。 */
export function connectionBox(onSaved: () => Promise<void>): OrcaNode {
  const c = read(connection)
  if (!c || c.mode !== 'remote') return null
  const save = async (): Promise<void> => {
    const r = await plugin.request('connection.setToken', { token: read(draft) })
    if (!r.ok) {
      set(note, r.error)
      return
    }
    set(draft, '')
    set(note, '令牌已保存')
    await loadConnection()
    await onSaved()
  }
  const hint = read(note)
  return (
    <Box gap="xs" padding="sm" border radius="md">
      <Text size="sm">{`连接 ${c.url}，令牌${c.hasToken ? '已设置；不对的话粘贴新的覆盖' : '还没设置'}`}</Text>
      <Text size="xs" muted>
        在 dev 的终端运行 node ~/workspace/agent-office/src/panel/panel-token.ts new（会让旧令牌失效），把打印的令牌粘贴到这里。
      </Text>
      <Box direction="row" gap="sm" align="center">
        <Box grow>
          <Input label="连接令牌" labelHidden type="password" value={read(draft)} placeholder="粘贴连接令牌" onChange={(v) => set(draft, v)} onSubmit={save} />
        </Box>
        <Button disabled={!read(draft).trim()} onPress={save}>
          保存令牌
        </Button>
      </Box>
      {hint ? <Text size="xs">{hint}</Text> : null}
    </Box>
  )
}
