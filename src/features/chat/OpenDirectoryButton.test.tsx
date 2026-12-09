import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FolderIcon, TerminalIcon, VscodeMonoIcon } from '../../components/Icons'
import { OpenDirectoryButton } from './OpenDirectoryButton'

/** 渲染单个图标并取回其 svg 标记，用于断言顶栏触发图标与选定打开方式一致。 */
function svgMarkup(element: ReactElement): string {
  return render(element).container.querySelector('svg')?.outerHTML ?? ''
}

const { canOpenMock, openWithMock } = vi.hoisted(() => ({
  canOpenMock: vi.fn(),
  openWithMock: vi.fn(),
}))

vi.mock('../../utils/nativeFileIntegration', () => ({
  canOpenDirectoryNatively: (...args: unknown[]) => canOpenMock(...args),
  openDirectoryWith: (...args: unknown[]) => openWithMock(...args),
}))

const STORAGE_KEY = 'opencode-open-directory-target'

describe('OpenDirectoryButton', () => {
  beforeEach(() => {
    localStorage.clear()
    canOpenMock.mockReset()
    openWithMock.mockReset()
    canOpenMock.mockResolvedValue(true)
    openWithMock.mockResolvedValue(undefined)
  })

  it('opens with the file manager by default when the directory is local', async () => {
    render(<OpenDirectoryButton directory="C:/repo" serverId="local" onOpenInApp={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: /打开项目目录|Open project directory/i }))

    await waitFor(() => {
      expect(openWithMock).toHaveBeenCalledWith('C:/repo', 'file_manager')
    })
  })

  it('falls back to the in-app tree when the directory is not local', async () => {
    canOpenMock.mockResolvedValue(false)
    const onOpenInApp = vi.fn()
    render(<OpenDirectoryButton directory="/srv/app" serverId="aiagent:inst_remote" onOpenInApp={onOpenInApp} />)

    fireEvent.click(screen.getByRole('button', { name: /打开项目目录|Open project directory/i }))

    await waitFor(() => {
      expect(onOpenInApp).toHaveBeenCalledTimes(1)
    })
    expect(openWithMock).not.toHaveBeenCalled()
  })

  it('selecting VS Code from the menu persists the choice and opens with it', async () => {
    render(<OpenDirectoryButton directory="C:/repo" serverId="local" onOpenInApp={vi.fn()} />)

    // 等探测完成、下拉出现
    const chevron = await screen.findByRole('button', { name: /选择打开方式|Choose how to open/i })
    fireEvent.click(chevron)
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'VS Code' }))

    await waitFor(() => {
      expect(openWithMock).toHaveBeenCalledWith('C:/repo', 'vscode')
    })
    expect(localStorage.getItem(STORAGE_KEY)).toBe('vscode')
  })

  it('honours the persisted target on the primary button', async () => {
    localStorage.setItem(STORAGE_KEY, 'terminal')
    render(<OpenDirectoryButton directory="C:/repo" serverId="local" onOpenInApp={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: /打开项目目录|Open project directory/i }))

    await waitFor(() => {
      expect(openWithMock).toHaveBeenCalledWith('C:/repo', 'terminal')
    })
  })

  it('shows the file manager icon on the trigger by default', async () => {
    render(<OpenDirectoryButton directory="C:/repo" serverId="local" onOpenInApp={vi.fn()} />)

    const trigger = screen.getByRole('button', { name: /打开项目目录|Open project directory/i })
    const expected = svgMarkup(<FolderIcon size={15} />)

    await waitFor(() => {
      expect(trigger.querySelector('svg')?.outerHTML).toBe(expected)
    })
  })

  it('shows the VS Code icon on the trigger when VS Code is the selected target', async () => {
    localStorage.setItem(STORAGE_KEY, 'vscode')
    render(<OpenDirectoryButton directory="C:/repo" serverId="local" onOpenInApp={vi.fn()} />)

    const trigger = screen.getByRole('button', { name: /打开项目目录|Open project directory/i })
    const expected = svgMarkup(<VscodeMonoIcon size={15} />)

    await waitFor(() => {
      expect(trigger.querySelector('svg')?.outerHTML).toBe(expected)
    })
  })

  it('shows the terminal icon on the trigger when the terminal is the selected target', async () => {
    localStorage.setItem(STORAGE_KEY, 'terminal')
    render(<OpenDirectoryButton directory="C:/repo" serverId="local" onOpenInApp={vi.fn()} />)

    const trigger = screen.getByRole('button', { name: /打开项目目录|Open project directory/i })
    const expected = svgMarkup(<TerminalIcon size={15} />)

    await waitFor(() => {
      expect(trigger.querySelector('svg')?.outerHTML).toBe(expected)
    })
  })

  it('makes the trigger tooltip follow the selected open target', async () => {
    localStorage.setItem(STORAGE_KEY, 'vscode')
    render(<OpenDirectoryButton directory="C:/repo" serverId="local" onOpenInApp={vi.fn()} />)

    const trigger = screen.getByRole('button', { name: /打开项目目录|Open project directory/i })
    fireEvent.focus(trigger)

    expect(await screen.findByRole('tooltip')).toHaveTextContent(/在 VS Code 中打开|Open in VS Code/)
  })

  it('does not offer the dropdown when the directory is not local', async () => {
    canOpenMock.mockResolvedValue(false)
    render(<OpenDirectoryButton directory="/srv/app" serverId="aiagent:inst_remote" onOpenInApp={vi.fn()} />)

    await waitFor(() => {
      expect(canOpenMock).toHaveBeenCalled()
    })
    expect(screen.queryByRole('button', { name: /选择打开方式|Choose how to open/i })).not.toBeInTheDocument()
  })

  it('closes the menu when clicking outside', async () => {
    render(<OpenDirectoryButton directory="C:/repo" serverId="local" onOpenInApp={vi.fn()} />)

    const chevron = await screen.findByRole('button', { name: /选择打开方式|Choose how to open/i })
    fireEvent.click(chevron)
    expect(await screen.findByRole('menuitemradio', { name: 'VS Code' })).toBeInTheDocument()

    fireEvent.mouseDown(document.body)

    await waitFor(() => {
      expect(screen.queryByRole('menuitemradio', { name: 'VS Code' })).not.toBeInTheDocument()
    })
  })

  it('closes the menu on Escape', async () => {
    render(<OpenDirectoryButton directory="C:/repo" serverId="local" onOpenInApp={vi.fn()} />)

    const chevron = await screen.findByRole('button', { name: /选择打开方式|Choose how to open/i })
    fireEvent.click(chevron)
    expect(await screen.findByRole('menuitemradio', { name: 'VS Code' })).toBeInTheDocument()

    fireEvent.keyDown(document, { key: 'Escape' })

    await waitFor(() => {
      expect(screen.queryByRole('menuitemradio', { name: 'VS Code' })).not.toBeInTheDocument()
    })
  })
})
