import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { AttachmentItem } from './AttachmentItem'
import type { Attachment } from './types'
import { FullscreenProvider } from '../../contexts'

const imageAttachment: Attachment = {
  id: 'img-1',
  type: 'file',
  displayName: 'image.png',
  mime: 'image/png',
  url: 'data:image/png;base64,AAAA',
}

function renderItem(attachment: Attachment = imageAttachment, onRemove = vi.fn()) {
  render(
    <FullscreenProvider>
      <AttachmentItem attachment={attachment} onRemove={onRemove} />
    </FullscreenProvider>,
  )
  return { onRemove }
}

describe('AttachmentItem image preview', () => {
  it('shows a larger thumbnail without the file name and a floating remove button', () => {
    const { onRemove } = renderItem()

    const thumbnail = screen.getByAltText('image.png')
    expect(thumbnail).toHaveAttribute('src', 'data:image/png;base64,AAAA')
    expect(thumbnail).toHaveAttribute('data-attachment-thumbnail')
    expect(screen.queryByText('image.png')).toBeNull()

    const removeButton = screen.getByRole('button', { name: /remove/i })
    expect(removeButton.className).toContain('absolute')
    expect(removeButton.className).toContain('right-1')
    expect(removeButton.className).toContain('top-1')
    fireEvent.click(removeButton)
    expect(onRemove).toHaveBeenCalledWith('img-1')
  })

  it('opens the full preview modal when clicking the image', () => {
    renderItem()

    fireEvent.click(screen.getByRole('button', { name: 'image.png' }))
    expect(screen.getByText('image.png')).toBeInTheDocument()
    // 缩略图 + 详情弹窗里的预览图都在 DOM 中
    expect(screen.getAllByAltText('image.png').length).toBeGreaterThan(1)
  })

  it('falls back to the file chip when the image fails to load', () => {
    renderItem()
    fireEvent.error(screen.getByAltText('image.png'))
    expect(screen.queryByAltText('image.png')).toBeNull()
    expect(screen.getByText('image.png')).toBeInTheDocument()
  })
})
