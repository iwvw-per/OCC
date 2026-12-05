// ============================================
// useAppDialogs — 应用级弹窗的开合状态
//
// 把 App.tsx 里散落的 useState 收敛成一处：设置、项目、命令面板、
// 关闭服务确认。这样 App 组件只关心「弹窗开关」，不再各写一对 setter。
//
// 注:自动化任务/后台任务已移入覆盖主区的承载页(见 store/surfaceStore),
// 不再是应用级弹窗,因此不在这里维护。
// ============================================

import { useCallback, useMemo, useState } from 'react'
import type { SettingsTab } from '../features/settings/SettingsDialog'
import { useCloseServiceDialog } from './useCloseServiceDialog'

export interface AppDialogsApi {
  settings: {
    open: boolean
    initialTab: SettingsTab
    openTab: (tab: SettingsTab) => void
    openDefault: () => void
    openAbout: () => void
    close: () => void
  }
  project: { open: boolean; show: () => void; close: () => void }
  commandPalette: { open: boolean; show: () => void; close: () => void }
  closeService: ReturnType<typeof useCloseServiceDialog>
}

export function useAppDialogs(): AppDialogsApi {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('servers')
  const [projectOpen, setProjectOpen] = useState(false)
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const closeService = useCloseServiceDialog()

  const openSettingsTab = useCallback((tab: SettingsTab) => {
    setSettingsTab(tab)
    setSettingsOpen(true)
  }, [])
  const closeSettings = useCallback(() => setSettingsOpen(false), [])
  const openDefaultSettings = useCallback(() => openSettingsTab('servers'), [openSettingsTab])
  const openAboutSettings = useCallback(() => openSettingsTab('about'), [openSettingsTab])

  const showProject = useCallback(() => setProjectOpen(true), [])
  const closeProject = useCallback(() => setProjectOpen(false), [])
  const showCommandPalette = useCallback(() => setCommandPaletteOpen(true), [])
  const closeCommandPalette = useCallback(() => setCommandPaletteOpen(false), [])

  return useMemo(
    () => ({
      settings: {
        open: settingsOpen,
        initialTab: settingsTab,
        openTab: openSettingsTab,
        openDefault: openDefaultSettings,
        openAbout: openAboutSettings,
        close: closeSettings,
      },
      project: { open: projectOpen, show: showProject, close: closeProject },
      commandPalette: { open: commandPaletteOpen, show: showCommandPalette, close: closeCommandPalette },
      closeService,
    }),
    [
      settingsOpen,
      settingsTab,
      projectOpen,
      commandPaletteOpen,
      closeService,
      openSettingsTab,
      openDefaultSettings,
      openAboutSettings,
      closeSettings,
      showProject,
      closeProject,
      showCommandPalette,
      closeCommandPalette,
    ],
  )
}
