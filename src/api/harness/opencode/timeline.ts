// ============================================
// OpenCode timeline 能力适配器
// ============================================
//
// 继续转发到现有 `opencode.timeline` 插件的 RPC（id=`timeline`），行为不变。

import { callPluginRpc } from '../../pluginRpc'
import type { HarnessTimelineCapability } from '../types'

export const TIMELINE_PLUGIN_RPC_ID = 'timeline'

export const opencodeTimeline: HarnessTimelineCapability = {
  get: (serverId, input) =>
    callPluginRpc(TIMELINE_PLUGIN_RPC_ID, 'get', { sessionID: input.sessionID }, input.directory, serverId),
  configGet: serverId => callPluginRpc(TIMELINE_PLUGIN_RPC_ID, 'configGet', {}, undefined, serverId),
  configSet: (serverId, config) =>
    callPluginRpc(TIMELINE_PLUGIN_RPC_ID, 'configSet', config, undefined, serverId),
  control: (serverId, input) =>
    callPluginRpc(TIMELINE_PLUGIN_RPC_ID, 'control', input, undefined, serverId),
  priority: (serverId, input) =>
    callPluginRpc(TIMELINE_PLUGIN_RPC_ID, 'priority', input, undefined, serverId),
  complete: (serverId, input) =>
    callPluginRpc(TIMELINE_PLUGIN_RPC_ID, 'complete', input, undefined, serverId),
  annotate: (serverId, input) =>
    callPluginRpc(TIMELINE_PLUGIN_RPC_ID, 'annotate', input, undefined, serverId),
}
