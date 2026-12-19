import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiQuestionRequest } from '../../api'
import { InlineQuestion } from './InlineQuestion'

const { copyMock, hapticTapMock, capabilities } = vi.hoisted(() => ({
  copyMock: vi.fn(),
  hapticTapMock: vi.fn(),
  capabilities: { preferTouchUi: false, canHover: true, hasCoarsePointer: false, hasTouch: false },
}))

vi.mock('../../utils/clipboard', () => ({ copyTextToClipboard: copyMock }))
vi.mock('../../utils/haptics', () => ({ hapticTap: hapticTapMock }))
vi.mock('../../hooks/useInputCapabilities', () => ({ useInputCapabilities: () => capabilities }))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (key === 'chat:questionDialog.title') return '问题'
      if (key === 'chat:questionDialog.pageOf') return `${opts?.current}/${opts?.total}`
      if (key === 'chat:questionDialog.answeredCount') return `已答 ${opts?.done}/${opts?.total}`
      if (key === 'questionDialog.typeYourAnswer') return '输入你的回答...'
      if (key === 'copied') return '已复制!'
      if (key === 'common:previous') return '上一个'
      if (key === 'common:next') return '下一个'
      if (key === 'common:submit') return '提交'
      if (key === 'common:skip') return '跳过'
      return key
    },
  }),
}))

vi.mock('../../hooks/useQuestionAutoSelect', () => ({
  useQuestionAutoSelect: () => null,
}))

function createRequest(): ApiQuestionRequest {
  return {
    id: 'req-1',
    sessionID: 'ses-1',
    questions: [
      {
        header: '当前重心',
        question: '当前重心',
        options: [
          { label: 'OCC 前端功能/修 bug', description: '前端开发' },
          { label: '部署与运维', description: '运维' },
        ],
      },
      {
        header: '补充偏好',
        question: '希望我如何输出？',
        options: [{ label: '简洁直接', description: '简短' }],
      },
    ],
  }
}

describe('InlineQuestion', () => {
  afterEach(() => {
    vi.useRealTimers()
    capabilities.preferTouchUi = false
    copyMock.mockReset()
    hapticTapMock.mockReset()
  })

  it('copies the right-clicked option and its description directly', async () => {
    copyMock.mockResolvedValue(undefined)
    render(<InlineQuestion request={createRequest()} onReply={vi.fn()} onReject={vi.fn()} isReplying={false} />)

    fireEvent.contextMenu(screen.getByRole('button', { name: 'OCC 前端功能/修 bug' }))

    await waitFor(() => expect(copyMock).toHaveBeenCalledWith('OCC 前端功能/修 bug\n前端开发'))
    expect(hapticTapMock).toHaveBeenCalledWith('success')
    expect(await screen.findByRole('status')).toHaveTextContent('已复制!')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('does not copy when right-clicking the question title or custom answer input', () => {
    render(<InlineQuestion request={createRequest()} onReply={vi.fn()} onReject={vi.fn()} isReplying={false} />)

    fireEvent.contextMenu(screen.getAllByText('当前重心')[0])
    fireEvent.contextMenu(screen.getByPlaceholderText('输入你的回答...'))
    expect(copyMock).not.toHaveBeenCalled()
  })

  it('copies the long-pressed option directly on touch and suppresses the trailing click', async () => {
    vi.useFakeTimers()
    capabilities.preferTouchUi = true
    copyMock.mockResolvedValue(undefined)
    render(<InlineQuestion request={createRequest()} onReply={vi.fn()} onReject={vi.fn()} isReplying={false} />)

    const option = screen.getByRole('button', { name: '部署与运维' })
    fireEvent.touchStart(option, { touches: [{ clientX: 30, clientY: 40 }] })
    act(() => {
      vi.advanceTimersByTime(500)
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(copyMock).toHaveBeenCalledWith('部署与运维\n运维')
    expect(hapticTapMock).toHaveBeenCalledWith('success')
    expect(screen.getByRole('status')).toHaveTextContent('已复制!')

    fireEvent.click(option)
    expect(option).toHaveAttribute('aria-pressed', 'false')

    act(() => {
      vi.advanceTimersByTime(1200)
    })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('ignores long press on the question title in touch mode', async () => {
    vi.useFakeTimers()
    capabilities.preferTouchUi = true
    render(<InlineQuestion request={createRequest()} onReply={vi.fn()} onReject={vi.fn()} isReplying={false} />)

    fireEvent.touchStart(screen.getAllByText('当前重心')[0], { touches: [{ clientX: 30, clientY: 40 }] })
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(copyMock).not.toHaveBeenCalled()
  })

  it('suppresses duplicate eyebrow header when header matches question text', () => {
    render(<InlineQuestion request={createRequest()} onReply={vi.fn()} onReject={vi.fn()} isReplying={false} />)
    expect(screen.getAllByText('当前重心')).toHaveLength(1)
  })

  it('marks selected option with aria-pressed and allows jumping via step indicators', () => {
    render(<InlineQuestion request={createRequest()} onReply={vi.fn()} onReject={vi.fn()} isReplying={false} />)

    const opt = screen.getByRole('button', { name: 'OCC 前端功能/修 bug' })
    expect(opt).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(opt)
    expect(opt).toHaveAttribute('aria-pressed', 'true')
    expect(opt.querySelector('svg')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '2/2' }))
    expect(screen.getByText('补充偏好')).toBeInTheDocument()
    expect(screen.getByText('希望我如何输出？')).toBeInTheDocument()
  })

  it('vertically centers option label inside option buttons for mobile touch target height', () => {
    render(<InlineQuestion request={createRequest()} onReply={vi.fn()} onReject={vi.fn()} isReplying={false} />)

    const opt = screen.getByRole('button', { name: '部署与运维' })
    expect(opt.className).toContain('items-center')
    expect(opt.className).not.toContain('items-start')
  })

  it('ignores Escape while replying and disables submit when questions list is empty', () => {
    const onReject = vi.fn()
    render(
      <InlineQuestion
        request={{ id: 'req-empty', sessionID: 'ses-1', questions: [] }}
        onReply={vi.fn()}
        onReject={onReject}
        isReplying={true}
      />,
    )
    const submitBtn = screen.getByRole('button', { name: '提交' })
    expect(submitBtn).toBeDisabled()
    fireEvent.keyDown(submitBtn, { key: 'Escape' })
    expect(onReject).not.toHaveBeenCalled()
  })
})
