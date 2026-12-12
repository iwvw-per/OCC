import { afterEach, describe, expect, it, vi } from 'vitest'

const { isTauriMock, isTauriMobileMock, invokeMock, relaunchMock } = vi.hoisted(() => ({
  isTauriMock: vi.fn(() => true),
  isTauriMobileMock: vi.fn(() => false),
  invokeMock: vi.fn(),
  relaunchMock: vi.fn(),
}))

vi.mock('../utils/tauri', () => ({
  isTauri: () => isTauriMock(),
  isTauriMobile: () => isTauriMobileMock(),
}))

vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {
    onmessage: ((event: unknown) => void) | null = null
  },
  invoke: (...args: unknown[]) => invokeMock(...args),
}))

vi.mock('@tauri-apps/plugin-process', () => ({
  relaunch: relaunchMock,
}))

import { DesktopUpdater, isDesktopUpdaterAvailable } from '../utils/desktopUpdater'

describe('isDesktopUpdaterAvailable', () => {
  afterEach(() => {
    isTauriMock.mockReset()
    isTauriMobileMock.mockReset()
    isTauriMock.mockReturnValue(true)
    isTauriMobileMock.mockReturnValue(false)
  })

  it('is available on desktop Tauri only', () => {
    expect(isDesktopUpdaterAvailable()).toBe(true)

    isTauriMobileMock.mockReturnValue(true)
    expect(isDesktopUpdaterAvailable()).toBe(false)

    isTauriMock.mockReturnValue(false)
    isTauriMobileMock.mockReturnValue(false)
    expect(isDesktopUpdaterAvailable()).toBe(false)
  })
})

describe('DesktopUpdater', () => {
  afterEach(() => {
    invokeMock.mockReset()
    relaunchMock.mockReset()
    isTauriMock.mockReturnValue(true)
    isTauriMobileMock.mockReturnValue(false)
  })

  it('returns to idle when the manifest has no newer version', async () => {
    invokeMock.mockResolvedValue({ installedVersion: null })
    const updater = new DesktopUpdater()

    await updater.installLatest('https://example.com/latest.json')

    expect(updater.getSnapshot().phase).toBe('idle')
    expect(updater.getSnapshot().error).toBeNull()
  })

  it('passes the manifest url to the custom command', async () => {
    invokeMock.mockResolvedValue({ installedVersion: '0.6.125-canary.2' })
    const updater = new DesktopUpdater()

    await updater.installLatest('https://example.com/v0.6.125-canary.2/latest.json')

    expect(invokeMock).toHaveBeenCalledWith(
      'updater_install',
      expect.objectContaining({ manifestUrl: 'https://example.com/v0.6.125-canary.2/latest.json' }),
    )
  })

  it('reports download progress and reaches ready', async () => {
    invokeMock.mockImplementation(async (_cmd: string, args: { onEvent: { onmessage: (event: unknown) => void } }) => {
      args.onEvent.onmessage({ event: 'Started', data: { contentLength: 100 } })
      args.onEvent.onmessage({ event: 'Progress', data: { chunkLength: 40 } })
      args.onEvent.onmessage({ event: 'Progress', data: { chunkLength: 60 } })
      args.onEvent.onmessage({ event: 'Finished' })
      return { installedVersion: '0.6.125' }
    })

    const updater = new DesktopUpdater()
    const phases: string[] = []
    updater.subscribe(progress => phases.push(progress.phase))

    await updater.installLatest('https://example.com/latest.json')

    const final = updater.getSnapshot()
    expect(final.phase).toBe('ready')
    expect(final.downloadedBytes).toBe(100)
    expect(final.totalBytes).toBe(100)
    expect(phases).toContain('downloading')
    expect(phases).toContain('installing')
  })

  it('captures errors without throwing', async () => {
    invokeMock.mockRejectedValue(new Error('network down'))
    const updater = new DesktopUpdater()

    await updater.installLatest('https://example.com/latest.json')

    expect(updater.getSnapshot().phase).toBe('error')
    expect(updater.getSnapshot().error).toBe('network down')
  })

  it('直接把清单地址交给 Rust，不做本地改写', async () => {
    invokeMock.mockResolvedValue({ installedVersion: '2.2.18' })

    const updater = new DesktopUpdater()
    await updater.installLatest('https://github.com/iwvw-per/OCC/releases/download/v2.2.18/latest.json')

    expect(invokeMock).toHaveBeenCalledWith(
      'updater_install',
      expect.objectContaining({
        manifestUrl: 'https://github.com/iwvw-per/OCC/releases/download/v2.2.18/latest.json',
      }),
    )
  })

  it('deduplicates concurrent install requests', async () => {
    let resolveInstall: ((value: { installedVersion: string | null }) => void) | undefined
    invokeMock.mockImplementation(
      () =>
        new Promise<{ installedVersion: string | null }>(resolve => {
          resolveInstall = resolve
        }),
    )

    const updater = new DesktopUpdater()
    const first = updater.installLatest('https://example.com/latest.json')
    const second = updater.installLatest('https://example.com/latest.json')

    // 第二次调用必须复用同一个 in-flight promise，不再发起新的命令调用。
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1))

    resolveInstall?.({ installedVersion: '0.6.125' })
    await Promise.all([first, second])
    expect(invokeMock).toHaveBeenCalledTimes(1)
  })

  it('安装结束后释放 in-flight 锁，下一次点击能真正发起新请求', async () => {
    // 回归：running 只在 finally 里清空。若漏掉，第一次装完就永久卡住，
    // 用户再次点「一键更新」时只会复用已完成的旧 promise，界面毫无反应。
    invokeMock.mockResolvedValue({ installedVersion: '2.2.18' })
    const updater = new DesktopUpdater()

    await updater.installLatest('https://example.com/v2.2.18/latest.json')
    await updater.installLatest('https://example.com/v2.2.19/latest.json')

    expect(invokeMock).toHaveBeenCalledTimes(2)
  })

  it('安装失败后同样释放锁（否则一次失败就再也装不了）', async () => {
    invokeMock.mockRejectedValueOnce(new Error('network down'))
    invokeMock.mockResolvedValueOnce({ installedVersion: '2.2.18' })
    const updater = new DesktopUpdater()

    expect(await updater.installLatest('https://example.com/v2.2.18/latest.json')).toBe(false)
    expect(await updater.installLatest('https://example.com/v2.2.18/latest.json')).toBe(true)

    expect(invokeMock).toHaveBeenCalledTimes(2)
  })
})
