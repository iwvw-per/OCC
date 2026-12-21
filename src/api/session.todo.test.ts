import { describe, expect, it } from 'vitest'
import { getSessionTodos } from './session'

/**
 * 死路径守护：真实服务端（opencode 1.4.4）没有 todo 查询端点，
 * 并且在 5817 条真实事件里从未推送过 `todo.updated`。
 *
 * 待办的真实来源只有消息流里的 `todowrite` 工具调用，
 * 见 `utils/todoSource.ts` 与 `utils/todoSyncBridge.ts`。
 *
 * 这个用例固定「该函数恒返回空数组」的现状，防止后续有人误以为
 * 它是活路径而写基于它的补拉逻辑。
 */
describe('getSessionTodos', () => {
  it('恒返回空数组，无论会话是否存在', async () => {
    await expect(getSessionTodos('ses_any')).resolves.toEqual([])
    await expect(getSessionTodos('ses_any', '/tmp/project', 'server-a')).resolves.toEqual([])
  })
})
