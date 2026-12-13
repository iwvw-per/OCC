import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ApiQuestionRequest } from '../../api'
import { InlineQuestion } from './InlineQuestion'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (key === 'chat:questionDialog.title') return '问题'
      if (key === 'chat:questionDialog.pageOf') return `${opts?.current}/${opts?.total}`
      if (key === 'chat:questionDialog.answeredCount') return `已答 ${opts?.done}/${opts?.total}`
      if (key === 'questionDialog.typeYourAnswer') return '输入你的回答...'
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
