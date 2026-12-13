import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { hapticTapMock, copyMock } = vi.hoisted(() => ({
  hapticTapMock: vi.fn(),
  copyMock: vi.fn(),
}))

vi.mock('../../utils/haptics', () => ({ hapticTap: hapticTapMock }))
vi.mock('../../utils', () => ({ clipboardErrorHandler: vi.fn(), copyTextToClipboard: copyMock }))
vi.mock('./Tooltip', () => ({ NativeTooltip: ({ children }: { children: unknown }) => children }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import { CopyButton } from './CopyButton'

describe('CopyButton haptic receipt', () => {
  beforeEach(() => {
    hapticTapMock.mockReset()
    copyMock.mockReset()
  })

  it('fires the success haptic and opts out of the global tap on a successful copy', async () => {
    copyMock.mockResolvedValue(undefined)
    render(<CopyButton text="hello" />)
    const button = screen.getByRole('button')

    // 全局点击监听会跳过 data-haptic="none"，回执震由组件自己发，避免双振
    expect(button).toHaveAttribute('data-haptic', 'none')

    button.click()
    await waitFor(() => expect(hapticTapMock).toHaveBeenCalledWith('success'))
  })

  it('does not fire the receipt when the copy fails', async () => {
    copyMock.mockRejectedValue(new Error('denied'))
    render(<CopyButton text="hello" />)

    screen.getByRole('button').click()
    await waitFor(() => expect(copyMock).toHaveBeenCalled())
    expect(hapticTapMock).not.toHaveBeenCalled()
  })
})