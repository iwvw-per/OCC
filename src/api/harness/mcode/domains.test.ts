import { beforeEach, describe, expect, it, vi } from 'vitest'

const requestMock = vi.fn()
vi.mock('../../mcodeClient', () => ({
  mcodeRequest: (...args: unknown[]) => requestMock(...args),
  mcodeApi: (path: string) => `/minimax-desktop/api/v1${path}`,
}))

describe('mcode domain endpoints', () => {
  beforeEach(() => {
    requestMock.mockReset().mockResolvedValue({})
  })

  it('forwards GET/POST/DELETE calls to the selected domain', async () => {
    const domains = await import('./domains')
    await domains.nativeListChannels('srv', { limit: 10 })
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/channel?limit=10')

    await domains.nativeListDriveFiles('srv', { path: '/docs' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'srv',
      '/minimax-desktop/api/v1/drive?path=%2Fdocs',
    )

    await domains.nativeCallMcodeDomainEndpoint('srv', 'miniapps', '/launch', { app: 'x' }, 'POST')
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/miniapps/launch', {
      method: 'POST',
      body: { app: 'x' },
    })

    await domains.nativeCallMcodeDomainEndpoint('srv', 'bunny', '/tasks/t1', {}, 'DELETE')
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/bunny/tasks/t1', {
      method: 'DELETE',
      body: {},
    })

    await domains.nativeListModelProviderCandidates('srv')
    expect(requestMock).toHaveBeenLastCalledWith(
      'srv',
      '/minimax-desktop/api/v1/model-provider-candidates/list',
    )
  })
})

describe('mcode domain named wrappers', () => {
  beforeEach(() => {
    requestMock.mockReset().mockResolvedValue({})
  })

  it('covers channel/drive/miniapps/bunny named endpoints', async () => {
    const d = await import('./domains')
    await d.nativeBindTelegramChannel('srv', 'tok', 'mavis')
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/channel/telegram/bind', {
      method: 'POST',
      body: { bot_token: 'tok', agent_name: 'mavis' },
    })
    await d.nativeSetChannelBindingTarget('srv', 'b1', { kind: 'project' })
    expect(requestMock).toHaveBeenLastCalledWith('srv', '/minimax-desktop/api/v1/channel/b1/target', {
      method: 'PUT',
      body: { target: { kind: 'project' } },
    })
    await d.nativeSetDriveWebsiteAlias('srv', 'n1', 'site.example.com')
    expect(requestMock).toHaveBeenLastCalledWith(
      'srv',
      '/minimax-desktop/api/v1/drive/file/n1/website-settings/alias',
      { method: 'PUT', body: { alias: 'site.example.com' } },
    )
    await d.nativeGetDriveFileTraffic('srv', 'n1', 7, '/a.png')
    expect(requestMock).toHaveBeenLastCalledWith(
      'srv',
      '/minimax-desktop/api/v1/drive/file/n1/traffic?days=7&path=%2Fa.png',
    )
    await d.nativeStartMiniappCreation('srv', 'req1', { app: 'x' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'srv',
      '/minimax-desktop/api/v1/miniapps/launchpad/creations/start',
      { method: 'POST', body: { request_id: 'req1', requirements: { app: 'x' } } },
    )
    await d.nativeSetBunnyMessageReaction('srv', { sessionID: 'mvs_1', messageID: 'm1', partID: 'p1' })
    expect(requestMock).toHaveBeenLastCalledWith(
      'srv',
      '/minimax-desktop/api/v1/bunny/message-reactions/set',
      { method: 'POST', body: { session_id: 'mvs_1', message_id: 'm1', part_id: 'p1' } },
    )
    await d.nativeGetBunnyTrace('srv', 'mvs_1', 20)
    expect(requestMock).toHaveBeenLastCalledWith(
      'srv',
      '/minimax-desktop/api/v1/bunny/trace?session_id=mvs_1&limit=20',
    )
  })
})

describe('mcode domain remaining endpoint coverage', () => {
  beforeEach(() => {
    requestMock.mockReset().mockResolvedValue({})
  })

  it('covers remaining channel/drive/miniapps/bunny routes', async () => {
    const d = await import('./domains')
    const expectLast = (path: string, method: string, body?: unknown) => {
      if (method === 'GET') expect(requestMock).toHaveBeenLastCalledWith('srv', `/minimax-desktop/api/v1${path}`)
      else expect(requestMock).toHaveBeenLastCalledWith('srv', `/minimax-desktop/api/v1${path}`, { method, body })
    }
    await d.nativeListChannelConnections('srv', { channel_filter: 'telegram' })
    expectLast('/channel/connections?channel_filter=telegram', 'GET')
    await d.nativeDeleteChannelConnection('srv', 'c1')
    expectLast('/channel/connections/c1', 'DELETE', {})
    await d.nativeCancelChannelAuthorization('srv', 'c1')
    expectLast('/channel/connections/c1/authorization/cancel', 'POST', {})
    await d.nativeDeleteChannelConnectionBinding('srv', 'c1')
    expectLast('/channel/connections/c1/binding', 'DELETE', {})
    await d.nativePrepareChannelConnection('srv', 'telegram', 'mavis')
    expectLast('/channel/connections/prepare', 'POST', { channel: 'telegram', agent_name: 'mavis' })
    await d.nativeBindFeishuChannel('srv', 'app', 'sec')
    expectLast('/channel/feishu/bind', 'POST', { app_id: 'app', app_secret: 'sec' })
    await d.nativePairFeishuChannel('srv', 'c1', 'app')
    expectLast('/channel/feishu/pairing', 'POST', { connection_id: 'c1', app_id: 'app' })
    await d.nativePairQQChannel('srv', 'c1')
    expectLast('/channel/qq/pairing', 'POST', { connection_id: 'c1' })
    await d.nativeBindWechatChannel('srv', { agentName: 'mavis' })
    expectLast('/channel/wechat/bind', 'POST', { agent_name: 'mavis' })
    await d.nativeGetWechatBindStatus('srv', 'mvs_1')
    expectLast('/channel/wechat/bind/status?session_id=mvs_1', 'GET')
    await d.nativeDeleteChannelBinding('srv', 'b1')
    expectLast('/channel/b1', 'DELETE', {})

    await d.nativeGetDriveWebsiteSourceDownloadURL('srv', 'n1')
    expectLast('/drive/file/n1/website-project-source/download-url', 'GET')
    await d.nativeGetDriveWebsiteSettings('srv', 'n1')
    expectLast('/drive/file/n1/website-settings', 'GET')
    await d.nativeCheckDriveWebsiteAlias('srv', 'n1', 'a.com')
    expectLast('/drive/file/n1/website-settings/alias/check', 'POST', { alias: 'a.com' })
    await d.nativeUnbindDriveWebsiteAlias('srv', 'n1')
    expectLast('/drive/file/n1/website-settings/alias/unbind', 'POST', {})
    await d.nativeSetDriveWebsiteName('srv', 'n1', 'My Site')
    expectLast('/drive/file/n1/website-settings/name', 'PUT', { display_name: 'My Site' })
    await d.nativeRepublishDriveWebsite('srv', 'n1')
    expectLast('/drive/file/n1/website-settings/republish', 'POST', {})
    await d.nativeUnpublishDriveWebsite('srv', 'n1')
    expectLast('/drive/file/n1/website-settings/unpublish', 'POST', {})
    await d.nativeSetDriveWebsiteWatermark('srv', 'n1', true)
    expectLast('/drive/file/n1/website-settings/watermark', 'PUT', { watermark_enabled: true })
    await d.nativeListDriveWebsites('srv', 0, 20, 'updated')
    expectLast('/drive/websites?offset=0&limit=20&sort_by=updated', 'GET')

    await d.nativeGetMiniappCreation('srv', { creationID: 'cr1' })
    expectLast('/miniapps/launchpad/creations/get', 'POST', { creation_id: 'cr1' })
    await d.nativeMaintainMiniappCreation('srv', 'p1', true)
    expectLast('/miniapps/launchpad/creations/maintenance', 'POST', { plugin_id: 'p1', recover: true })
    await d.nativeRemoveMiniappCreation('srv', 'cr1', 'acc')
    expectLast('/miniapps/launchpad/creations/remove', 'POST', { creation_id: 'cr1', expected_account_id: 'acc' })
    await d.nativeStopMiniappCreation('srv', 'cr1', 'acc')
    expectLast('/miniapps/launchpad/creations/stop', 'POST', { creation_id: 'cr1', expected_account_id: 'acc' })
    await d.nativeGetMiniappHostSession('srv', 'acc')
    expectLast('/miniapps/launchpad/host-session', 'POST', { expected_account_id: 'acc' })
    await d.nativeGetMiniappIdeas('srv', 'zh', 'acc')
    expectLast('/miniapps/launchpad/ideas', 'POST', { language: 'zh', expected_account_id: 'acc' })
    await d.nativeGetMiniappState('srv', 'acc')
    expectLast('/miniapps/launchpad/state', 'POST', { expected_account_id: 'acc' })
    await d.nativeCancelMiniappSuggestion('srv', 'r1', 'acc')
    expectLast('/miniapps/launchpad/suggestions/cancel', 'POST', { request_id: 'r1', expected_account_id: 'acc' })
    await d.nativeDismissMiniappSuggestion('srv', 'r1', 'acc')
    expectLast('/miniapps/launchpad/suggestions/dismiss', 'POST', { request_id: 'r1', expected_account_id: 'acc' })
    await d.nativeReviewMiniappSuggestion('srv', 'r1', 'mvs_1')
    expectLast('/miniapps/launchpad/suggestions/review', 'POST', { request_id: 'r1', session_id: 'mvs_1' })

    await d.nativeListBunnyAlerts('srv', { status: 'open' })
    expectLast('/bunny/alerts?status=open', 'GET')
    await d.nativeBunnyAlertAction('srv', 'a1', 'ack')
    expectLast('/bunny/alerts/a1/action', 'POST', { action: 'ack' })
    await d.nativeBunnyAssignmentCompletion('srv', 'mvs_1', 'done')
    expectLast('/bunny/assignment/completion', 'POST', { session_id: 'mvs_1', state: 'done' })
    await d.nativeListBunnyBackups('srv')
    expectLast('/bunny/backups', 'GET')
    await d.nativeRestoreBunnyBackup('srv', 'b1')
    expectLast('/bunny/backups/restore', 'POST', { backup_id: 'b1' })
    await d.nativeEnsureBunny('srv')
    expectLast('/bunny/ensure', 'POST', {})
    await d.nativeListBunnyExternalAssistants('srv', true)
    expectLast('/bunny/external-assistants?refresh=true', 'GET')
    await d.nativeManageBunnyExternalAssistant('srv', 'p1', 'enable')
    expectLast('/bunny/external-assistants/manage', 'POST', { plugin_id: 'p1', action: 'enable' })
    await d.nativeGetBunnyMessageReactions('srv', 'mvs_1')
    expectLast('/bunny/message-reactions?session_id=mvs_1', 'GET')
    await d.nativeSetBunnyModelPreset('srv', 'mvs_1', 'preset')
    expectLast('/bunny/model-preset', 'POST', { session_id: 'mvs_1', preset_id: 'preset' })
    await d.nativeSetBunnyPermissionMode('srv', 'auto')
    expectLast('/bunny/permission-mode', 'POST', { mode: 'auto' })
    await d.nativeGetBunnyReadState('srv', 'u1', 'mvs_1')
    expectLast('/bunny/read-state?user_id=u1&session_id=mvs_1', 'GET')
    await d.nativeSaveBunnyReadState('srv', 'u1', 'mvs_1', '{}')
    expectLast('/bunny/read-state/save', 'POST', { user_id: 'u1', session_id: 'mvs_1', state_json: '{}' })
    await d.nativeResetBunny('srv')
    expectLast('/bunny/reset', 'POST', {})
    await d.nativeGetBunnyState('srv')
    expectLast('/bunny/state', 'GET')
    await d.nativeSetBunnyTaskModel('srv', { model_id: 'm1' })
    expectLast('/bunny/task-model', 'POST', { model: { model_id: 'm1' } })
    await d.nativeGetBunnyTaskTelemetry('srv', 10)
    expectLast('/bunny/task-telemetry?limit=10', 'GET')
    await d.nativeAckBunnyTaskTelemetry('srv', ['e1'])
    expectLast('/bunny/task-telemetry/ack', 'POST', { event_ids: ['e1'] })
    await d.nativeSetBunnyViewState('srv', true, 'space1')
    expectLast('/bunny/view-state', 'POST', { panel_open: true, space_id: 'space1' })
    await d.nativeGetBunnyWorkingState('srv', { kind: 'task' })
    expectLast('/bunny/working-state?kind=task', 'GET')
    await d.nativeAddBunnyWorkingState('srv', 'task', 'do', 'local')
    expectLast('/bunny/working-state/add', 'POST', { kind: 'task', text: 'do', scope: 'local' })
    await d.nativeCloseBunnyWorkingState('srv', 'w1', 'done')
    expectLast('/bunny/working-state/close', 'POST', { id: 'w1', reason: 'done' })
    await d.nativeConfirmBunnyWorkingState('srv', 'w1')
    expectLast('/bunny/working-state/confirm', 'POST', { id: 'w1' })
    await d.nativeUpdateBunnyWorkingState('srv', 'w1', 'new', ['old'])
    expectLast('/bunny/working-state/update', 'POST', { id: 'w1', text: 'new', replaces: ['old'] })
  })

  it('propagates mcode request failures', async () => {
    const d = await import('./domains')
    requestMock.mockRejectedValueOnce(new Error('boom'))
    await expect(d.nativeGetBunnyState('srv')).rejects.toThrow('boom')
  })
})

describe('mcode domain availability probe', () => {
  beforeEach(() => {
    requestMock.mockReset()
  })

  it('classifies 404, 502 and auth failures into structured degradation states', async () => {
    const d = await import('./domains')
    requestMock.mockRejectedValueOnce(Object.assign(new Error('route not found'), { status: 404 }))
    await expect(d.probeMcodeDomainAvailability('srv', 'channel', '', {})).resolves.toMatchObject({
      domain: 'channel',
      available: false,
      status: 404,
      reason: 'RUNTIME_UNSUPPORTED',
    })
    requestMock.mockRejectedValueOnce(Object.assign(new Error('bad gateway'), { status: 502 }))
    await expect(d.probeMcodeDomainAvailability('srv', 'drive', '/websites', { offset: 0, limit: 1 })).resolves.toMatchObject({
      domain: 'drive',
      available: false,
      status: 502,
      reason: 'ERROR',
    })
    requestMock.mockRejectedValueOnce(Object.assign(new Error('login required'), { status: 401 }))
    await expect(d.probeMcodeDomainAvailability('srv', 'drive', '/websites', { offset: 0, limit: 1 })).resolves.toMatchObject({
      domain: 'drive',
      available: false,
      status: 401,
      reason: 'AUTH_REQUIRED',
    })
    requestMock.mockResolvedValueOnce({ enabled: false })
    await expect(d.probeMcodeDomainAvailability('srv', 'bunny', '/state')).resolves.toEqual({
      domain: 'bunny',
      available: true,
    })
  })
})
