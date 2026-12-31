import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { InputBox } from './InputBox'

let selectedFiles: File[] = []

vi.mock('../attachment', () => ({
  AttachmentPreview: ({ attachments }: { attachments: Array<{ id: string }> }) => (
    <div data-testid="attachment-count">{attachments.length}</div>
  ),
}))

vi.mock('./chatViewport', () => ({
  useChatViewport: () => ({
    presentation: { surfaceVariant: 'desktop', isCompact: false },
    interaction: {
      mode: 'pointer',
      touchCapable: false,
      sidebarBehavior: 'docked',
      rightPanelBehavior: 'docked',
      bottomPanelBehavior: 'docked',
      outlineInteraction: 'pointer',
      enableCollapsedInputDock: false,
    },
  }),
}))

vi.mock('../mention', () => ({
  MentionMenu: () => null,
  detectMentionTrigger: () => null,
  normalizePath: (value: string) => value,
  toFileUrl: (value: string) => value,
}))

vi.mock('../slash-command', () => ({
  SlashCommandMenu: ({
    isOpen,
    onUploadAttachment,
  }: {
    isOpen: boolean
    onUploadAttachment?: () => void
  }) =>
    isOpen && onUploadAttachment ? (
      <button type="button" onClick={onUploadAttachment}>
        upload attachment
      </button>
    ) : null,
}))

vi.mock('./input/InputToolbar', () => ({
  InputToolbar: () => null,
}))

vi.mock('./input/InputFooter', () => ({
  InputFooter: () => null,
}))

vi.mock('./input/UndoStatus', () => ({
  UndoStatus: () => null,
}))

vi.mock('../../hooks', () => ({
  useIsMobile: () => false,
  usePresence: (show: boolean) => ({ shouldRender: show, ref: { current: null } }),
}))

vi.mock('../../store/messageStoreHooks', () => ({
  useMessages: () => [],
}))

vi.mock('../../store/keybindingStore', () => ({
  keybindingStore: {
    getKey: () => null,
  },
  matchesKeybinding: () => false,
}))

describe('InputBox attachment handling', () => {
  beforeEach(() => {
    selectedFiles = []
  })

  it('uploads files through the slash menu upload item', async () => {
    selectedFiles = [new File(['image'], 'photo.png')]
    const inputClickSpy = vi.spyOn(HTMLInputElement.prototype, 'click')

    const { container } = render(
      <InputBox
        paneId="pane-test"
        onSend={vi.fn()}
        fileCapabilities={{ image: true, pdf: false, audio: false, video: false }}
      />,
    )

    const textarea = screen.getByTestId('composer-input')
    fireEvent.change(textarea, { target: { value: '/', selectionStart: 1 } })
    fireEvent.click(screen.getByRole('button', { name: 'upload attachment' }))
    expect(inputClickSpy).toHaveBeenCalledTimes(1)
    inputClickSpy.mockRestore()

    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    const file = selectedFiles[0]
    fireEvent.change(input, { target: { files: [file] } })

    await waitFor(() => {
      expect(screen.getByTestId('attachment-count')).toHaveTextContent('1')
    })
  })
})
