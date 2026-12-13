import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getV2ClientMock, listMock } = vi.hoisted(() => ({
  getV2ClientMock: vi.fn(),
  listMock: vi.fn(),
}))

vi.mock('./sdkV2', () => ({ getV2Client: getV2ClientMock }))

import { listRunningShells } from './shell'

describe('listRunningShells', () => {
  beforeEach(() => {
    listMock.mockReset()
    getV2ClientMock.mockReset()
    getV2ClientMock.mockReturnValue({ shell: { list: listMock } })
  })

  it('returns null when the shell endpoint is unavailable, distinct from an empty snapshot', async () => {
    // 旧服务端没有该端点 / 网络失败：必须能被识别为「拿不到快照」，
    // 否则调用方会把「查不到」当成「没有任务在跑」，误标运行中的后台任务为已完成。
    listMock.mockRejectedValue(new Error('404 not found'))
    expect(await listRunningShells('/dir', 'srv')).toBeNull()
  })

  it('returns an empty array when the snapshot is genuinely empty', async () => {
    listMock.mockResolvedValue({ data: [] })
    expect(await listRunningShells('/dir', 'srv')).toEqual([])
  })
})
