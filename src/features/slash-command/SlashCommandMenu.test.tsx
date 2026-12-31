import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SlashCommandMenu } from './SlashCommandMenu'

const mocks = vi.hoisted(() => ({
  getCommands: vi.fn(),
  getCachedCommands: vi.fn(),
}))

vi.mock('../../api/command', () => ({
  getCommands: mocks.getCommands,
  getCachedCommands: mocks.getCachedCommands,
}))

describe('SlashCommandMenu', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb =>
      window.setTimeout(() => cb(performance.now()), 16),
    )
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => {
      clearTimeout(id)
    })
    mocks.getCachedCommands.mockReturnValue(null)
    mocks.getCommands.mockResolvedValue([
      { name: 'compact', description: 'Compact session', source: 'frontend' },
      { name: 'explain', description: 'Explain code', source: 'api' },
    ])
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('loads and filters commands based on query', async () => {
    render(
      <div>
        <SlashCommandMenu
          isOpen={true}
          query="comp"
          onSelect={vi.fn()}
          onClose={vi.fn()}
          rootPath="/workspace/project"
        />
      </div>,
    )

    await act(async () => {
      vi.advanceTimersByTime(32)
      await Promise.resolve()
    })

    expect(screen.getByText('compact')).toBeInTheDocument()
    expect(screen.queryByText('explain')).not.toBeInTheDocument()
  })

  it('命中缓存时立刻渲染且不显示加载中', async () => {
    // 缓存里有上一次的结果；网络请求故意挂起，模拟慢网
    mocks.getCachedCommands.mockReturnValue([
      { name: 'goal', description: 'Goal', source: 'api' },
    ])
    mocks.getCommands.mockReturnValue(new Promise(() => {}))

    render(
      <div>
        <SlashCommandMenu isOpen={true} query="" onSelect={vi.fn()} onClose={vi.fn()} rootPath="/workspace/project" />
      </div>,
    )

    // 首帧就应看到缓存内容，不需要等任何定时器
    expect(screen.getByText('goal')).toBeInTheDocument()
    expect(screen.queryByText('loading')).not.toBeInTheDocument()
  })

  it('把上传附件放在列表第一项并支持点击', async () => {
    const onUploadAttachment = vi.fn()
    render(
      <div>
        <SlashCommandMenu
          isOpen={true}
          query=""
          onSelect={vi.fn()}
          onClose={vi.fn()}
          rootPath="/workspace/project"
          showUploadAttachment
          onUploadAttachment={onUploadAttachment}
        />
      </div>,
    )

    await act(async () => {
      vi.advanceTimersByTime(32)
      await Promise.resolve()
    })

    const upload = screen.getByRole('button', { name: /upload attachment/i })
    const compact = screen.getByRole('button', { name: /compact/i })
    expect(upload.compareDocumentPosition(compact) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    upload.click()
    expect(onUploadAttachment).toHaveBeenCalledTimes(1)
  })

  it('按当前 serverId 读取命令，避免不同 harness 的命令缓存串台', async () => {
    render(
      <div>
        <SlashCommandMenu
          isOpen={true}
          query=""
          onSelect={vi.fn()}
          onClose={vi.fn()}
          rootPath="/workspace/project"
          serverId="mcode-server"
        />
      </div>,
    )

    await act(async () => {
      vi.advanceTimersByTime(32)
      await Promise.resolve()
    })

    expect(mocks.getCachedCommands).toHaveBeenCalledWith('/workspace/project', 'mcode-server')
    expect(mocks.getCommands).toHaveBeenCalledWith('/workspace/project', 'mcode-server')
  })

  it('刷新失败时保留缓存内容而不是清空列表', async () => {
    mocks.getCachedCommands.mockReturnValue([
      { name: 'goal', description: 'Goal', source: 'api' },
    ])
    mocks.getCommands.mockRejectedValue(new Error('network down'))

    render(
      <div>
        <SlashCommandMenu isOpen={true} query="" onSelect={vi.fn()} onClose={vi.fn()} rootPath="/workspace/project" />
      </div>,
    )

    await act(async () => {
      vi.advanceTimersByTime(32)
      await Promise.resolve()
    })

    expect(screen.getByText('goal')).toBeInTheDocument()
  })
})
