// ============================================
// mcode timeline 能力适配器
// ============================================
//
// 转发到 mcode bridge 的 timeline 路由（bridge 持有共享核心与文件存储），
// 不碰 OpenCode 的 `/api/rpc/*`。

import { mcodeApi, mcodeRequest } from '../../mcodeClient'
import type { HarnessTimelineCapability } from '../types'

function timelinePath(suffix: string): string {
  return mcodeApi(`/timeline${suffix}`)
}

export const mcodeTimeline: HarnessTimelineCapability = {
  get: (serverId, input) =>
    mcodeRequest(
      serverId,
      timelinePath(`/get?session_id=${encodeURIComponent(input.sessionID)}`),
    ),
  configGet: serverId => mcodeRequest(serverId, timelinePath('/config')),
  configSet: (serverId, config) =>
    mcodeRequest(serverId, timelinePath('/config'), { method: 'PUT', body: config }),
  control: (serverId, input) =>
    mcodeRequest(serverId, timelinePath('/control'), { method: 'POST', body: input }),
  priority: (serverId, input) =>
    mcodeRequest(serverId, timelinePath('/priority'), { method: 'POST', body: input }),
  complete: (serverId, input) =>
    mcodeRequest(serverId, timelinePath('/complete'), { method: 'POST', body: input }),
  annotate: (serverId, input) =>
    mcodeRequest(serverId, timelinePath('/annotate'), { method: 'POST', body: input }),
  cleanup: async (serverId, input) => {
    await mcodeRequest(serverId, timelinePath(`/cleanup?session_id=${encodeURIComponent(input.sessionID)}`), {
      method: 'DELETE',
    })
  },
}
