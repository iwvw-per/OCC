import { beforeEach, describe, expect, it, vi } from 'vitest'

const nativeGetConfigEntries = vi.fn()
const nativeWriteFile = vi.fn()
const nativeReloadLocations = vi.fn()

vi.mock('./v2NativeConfig', () => ({
  nativeGetConfigEntries: (...args: unknown[]) => nativeGetConfigEntries(...args),
  nativeWriteFile: (...args: unknown[]) => nativeWriteFile(...args),
  nativeReloadLocations: (...args: unknown[]) => nativeReloadLocations(...args),
}))

vi.mock('../store/serverStore', () => ({
  serverStore: {
    getActiveServerId: () => 'local',
  },
}))

const { compactionConfigStateFor, loadCompactionConfig, resetCompactionConfigStoreForTests, saveCompactionBuffer } =
  await import('./compactionConfig')

const DOC = '/home/u/.config/opencode/opencode.json'

function entries(info: Record<string, unknown>) {
  return [
    { type: 'document', path: DOC, info },
    { type: 'directory', path: '/home/u/.config/opencode' },
  ]
}

describe('compactionConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    nativeGetConfigEntries.mockReset()
    nativeWriteFile.mockReset()
    nativeReloadLocations.mockReset()
    resetCompactionConfigStoreForTests()
    nativeGetConfigEntries.mockResolvedValue(entries({ model: 'a/b' }))
    nativeWriteFile.mockResolvedValue(undefined)
    nativeReloadLocations.mockResolvedValue(undefined)
  })

  it('删除整个 compaction 字段后清空旧状态', async () => {
    nativeGetConfigEntries.mockResolvedValue(entries({ compaction: { buffer: '20%', auto: false } }))
    await loadCompactionConfig('local', true)
    expect(compactionConfigStateFor('local').buffer).toBe('20%')
    nativeGetConfigEntries.mockResolvedValue(entries({ model: 'a/b' }))
    await loadCompactionConfig('local', true)
    const state = compactionConfigStateFor('local')
    expect(state.buffer).toBeUndefined()
    expect(state.auto).toBe(true)
    expect(state.background).toBe(true)
    expect(state.keepTokens).toBeUndefined()
  })

  it('写盘后触发 location.reload', async () => {
    await saveCompactionBuffer('20%', 'local')
    expect(nativeReloadLocations).toHaveBeenCalledWith('local')
  })

  it('force 重载以最后一次请求为准', async () => {
    let resolveFirst: ((value: unknown) => void) | undefined
    const first = new Promise(resolve => {
      resolveFirst = resolve
    })
    nativeGetConfigEntries.mockReturnValueOnce(first)
    const load1 = loadCompactionConfig('local', true)
    nativeGetConfigEntries.mockResolvedValueOnce(entries({ compaction: { buffer: '20%' } }))
    const load2 = loadCompactionConfig('local', true)
    resolveFirst?.(entries({ compaction: { buffer: '10%' } }))
    await Promise.all([load1, load2])
    expect(compactionConfigStateFor('local').buffer).toBe('20%')
  })

  it('读取到 legacy reserved 作为 buffer 的别名', async () => {
    nativeGetConfigEntries.mockResolvedValue(entries({ compaction: { reserved: 256_000 } }))
    await loadCompactionConfig('local', true)
    expect(compactionConfigStateFor('local').buffer).toBe(256_000)
  })

  it('读取全局配置里的 compaction 字段', async () => {
    nativeGetConfigEntries.mockResolvedValue(
      entries({ compaction: { buffer: '20%', auto: false, background: false, keep: { tokens: 12000 } } }),
    )
    await loadCompactionConfig('local', true)
    const state = compactionConfigStateFor('local')
    expect(state.loaded).toBe(true)
    expect(state.buffer).toBe('20%')
    expect(state.auto).toBe(false)
    expect(state.background).toBe(false)
    expect(state.keepTokens).toBe(12000)
  })

  it('非法 buffer 视为未设置', async () => {
    nativeGetConfigEntries.mockResolvedValue(entries({ compaction: { buffer: '200%' } }))
    await loadCompactionConfig('local', true)
    expect(compactionConfigStateFor('local').buffer).toBeUndefined()
  })

  it('保存 token 数 buffer 时保留 compaction 其它字段和配置其它键', async () => {
    nativeGetConfigEntries.mockResolvedValue(entries({ model: 'a/b', compaction: { auto: false, background: false } }))
    await saveCompactionBuffer(256_000, 'local')
    expect(nativeWriteFile).toHaveBeenCalledOnce()
    const call = nativeWriteFile.mock.calls[0][1] as { path: string; content: string }
    expect(call.path).toBe(DOC)
    const written = JSON.parse(call.content)
    expect(written.model).toBe('a/b')
    expect(written.compaction).toEqual({ auto: false, background: false, buffer: 256_000 })
    expect(compactionConfigStateFor('local').buffer).toBe(256_000)
  })

  it('保存百分比 buffer', async () => {
    await saveCompactionBuffer('12.5%', 'local')
    const written = JSON.parse(nativeWriteFile.mock.calls[0][1].content)
    expect(written.compaction.buffer).toBe('12.5%')
  })

  it('传 undefined 删除 buffer，恢复默认', async () => {
    nativeGetConfigEntries.mockResolvedValue(entries({ compaction: { auto: true, buffer: '20%' } }))
    await saveCompactionBuffer(undefined, 'local')
    const written = JSON.parse(nativeWriteFile.mock.calls[0][1].content)
    expect(written.compaction).toEqual({ auto: true })
    expect(compactionConfigStateFor('local').buffer).toBeUndefined()
  })

  it('拒绝非法 buffer，不写文件', async () => {
    await expect(saveCompactionBuffer('100%', 'local')).rejects.toThrow('Invalid compaction buffer')
    await expect(saveCompactionBuffer(-5, 'local')).rejects.toThrow('Invalid compaction buffer')
    expect(nativeWriteFile).not.toHaveBeenCalled()
  })

  it('读取失败后再次加载会重试', async () => {
    nativeGetConfigEntries.mockRejectedValueOnce(new Error('offline'))
    await loadCompactionConfig('local')
    expect(compactionConfigStateFor('local').error).toBe('offline')
    nativeGetConfigEntries.mockResolvedValueOnce(entries({ compaction: { buffer: '20%' } }))
    await loadCompactionConfig('local')
    expect(compactionConfigStateFor('local').buffer).toBe('20%')
    expect(compactionConfigStateFor('local').error).toBeNull()
  })

  it('没有配置 buffer 时恢复默认不写文件', async () => {
    await saveCompactionBuffer(undefined, 'local')
    expect(nativeWriteFile).not.toHaveBeenCalled()
    expect(compactionConfigStateFor('local').buffer).toBeUndefined()
  })

  it('没有可写配置文档时报错并记录 error', async () => {
    nativeGetConfigEntries.mockResolvedValue([{ type: 'directory', path: '/only/dir' }])
    await expect(saveCompactionBuffer('20%', 'local')).rejects.toThrow('No writable config document found')
    expect(compactionConfigStateFor('local').error).toContain('No writable config document found')
  })
})
