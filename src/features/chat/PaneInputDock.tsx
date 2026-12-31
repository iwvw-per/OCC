// ============================================
// ChatPane 的展示组件：输入区（含欢迎层与提示气泡）
//
// 从 ChatPane.tsx 抽出。纯展示 + 转发回调，不持有业务状态。
// ============================================

import type { ReactNode, RefObject } from 'react'
import { Trans } from 'react-i18next'
import { InputBox, type InputBoxProps } from './InputBox'
import { WelcomeHero, WelcomeProjectPill } from './welcome/WelcomeHero'
import { HarnessPill } from './welcome/HarnessPill'
import { useIsMobile } from '../../hooks/useIsMobile'
import { useInputCapabilities } from '../../hooks/useInputCapabilities'
import { chatContentMaxWidthStyle } from './contentWidth'

export interface PaneInputDockProps {
  inputBoxWrapperRef: RefObject<HTMLDivElement | null>
  hostSlideSwitching: boolean
  showCompactShell: boolean
  /** 欢迎态：输入框贴底，hero 独立居中 */
  showWelcome: boolean
  /**
   * 欢迎语 / 项目 pill 是否可见。默认跟随 showWelcome。
   *
   * 与 showWelcome 分离:输入框位置由 showWelcome 决定,而斜杠命令 / @ 提及
   * 浮层打开时只是让欢迎语退场,输入框仍停在底部,不随之移动。
   */
  welcomeHeroActive?: boolean
  chatContentHeight: number
  inputBoxHeight: number
  showCancelHint: boolean
  fullAutoHint: string | null
  isSubtaskPane: boolean
  inputBoxProps: Omit<InputBoxProps, 'topAccessory' | 'hideFooter'>
  welcomeDirectory: string
  onWelcomeSelectProject: (path: string) => void
  onWelcomeClearProject: () => void
  onWelcomeAddProject: () => void
  /**
   * 输入框上方的紧凑功能条(如 GoalBar / 排队中)，位于托盘文档流内。
   */
  topAccessory?: ReactNode
  /**
   * 向上无缝延伸的停靠浮层(如 QuestionDialog / PermissionDialog)，
   * 采用与 SlashCommandMenu 相同的 `bottom-full` 绝对定位与圆角拼接，
   * 不占用输入框 `composerMaxHeight`，避免把输入框顶出视口。
   */
  dockOverlay?: ReactNode
  /** 停靠浮层是否处于展开态（用于驱动收起动画，延迟卸载） */
  dockOverlayOpen?: boolean
}

export function PaneInputDock({
  inputBoxWrapperRef,
  hostSlideSwitching,
  showCompactShell,
  showWelcome,
  welcomeHeroActive = showWelcome,
  chatContentHeight,
  inputBoxHeight,
  showCancelHint,
  fullAutoHint,
  isSubtaskPane,
  inputBoxProps,
  welcomeDirectory,
  onWelcomeSelectProject,
  onWelcomeClearProject,
  onWelcomeAddProject,
  topAccessory,
  dockOverlay,
  dockOverlayOpen,
}: PaneInputDockProps) {
  const { preferTouchUi } = useInputCapabilities()
  // 与 InputToolbar 的隐藏条件保持一致：移动端/触摸设备的工具栏不显示 harness 图标，
  // 欢迎页改由项目角标右侧的 HarnessPill 提供选择入口。
  const touchUi = useIsMobile() || preferTouchUi
  const showWelcomeProjectPill = !showCompactShell && welcomeHeroActive
  const welcomeHarnessOptions = inputBoxProps.harnessOptions ?? []
  const showWelcomeHarnessPill =
    showWelcomeProjectPill &&
    touchUi &&
    welcomeHarnessOptions.length > 1 &&
    Boolean(inputBoxProps.onHarnessChange)
  const welcomeProjectPill = showWelcomeProjectPill ? (
    <WelcomeProjectPill
      active={welcomeHeroActive}
      directory={welcomeDirectory}
      onSelectProject={onWelcomeSelectProject}
      onClearProject={onWelcomeClearProject}
      onAddProject={onWelcomeAddProject}
    />
  ) : null
  const welcomeHarnessPill = showWelcomeHarnessPill ? (
    <HarnessPill
      active={welcomeHeroActive}
      options={welcomeHarnessOptions}
      value={inputBoxProps.serverId}
      onChange={inputBoxProps.onHarnessChange!}
    />
  ) : null
  const welcomeAccessory = welcomeProjectPill ? (
    <div className="flex min-w-0 max-w-full flex-nowrap items-center gap-1.5">
      {welcomeProjectPill}
      {welcomeHarnessPill}
    </div>
  ) : null
  const accessory =
    topAccessory && welcomeAccessory ? (
      <>
        {topAccessory}
        {welcomeAccessory}
      </>
    ) : (
      (topAccessory ?? welcomeAccessory ?? undefined)
    )

  return (
    <>
      {/* 欢迎语：在输入框上方的画布区域垂直水平居中，保持在底层（z-[1]），绝不盖过设置页、侧栏抽屉或输入框浮层。 */}
      {!showCompactShell && (
        <div
          className="pointer-events-none absolute inset-x-0 top-0 z-[1] flex items-center justify-center"
          style={{
            height:
              chatContentHeight > 0
                ? Math.max(chatContentHeight - inputBoxHeight, 120)
                : 'calc(100% - 140px)',
          }}
        >
          <div className="w-full" style={chatContentMaxWidthStyle}>
            <WelcomeHero active={welcomeHeroActive} disableTransition={hostSlideSwitching} />
          </div>
        </div>
      )}

      <div
        ref={inputBoxWrapperRef}
        className="absolute left-0 right-0 bottom-0 z-10 pointer-events-none"
      >
      {(showCancelHint || (fullAutoHint && !showCancelHint)) && (
        <div className="absolute bottom-full inset-x-0 flex justify-center pb-2 pointer-events-none z-20">
          <div className="px-3 py-1.5 bg-menu border border-popover-border rounded-xl shadow-floating text-ui-caption text-text-300 animate-in fade-in slide-in-from-bottom-2 duration-150">
            {showCancelHint ? (
              <Trans
                i18nKey="chat:hints.pressEscAgain"
                components={{
                  1: (
                    <kbd className="mx-0.5 px-1.5 py-0.5 bg-bg-200 border border-edge rounded text-ui-sm font-mono font-medium text-text-200" />
                  ),
                }}
              />
            ) : (
              fullAutoHint
            )}
          </div>
        </div>
      )}
      {!isSubtaskPane && (
        <InputBox
          {...inputBoxProps}
          hideFooter={showWelcome}
          dockOverlay={dockOverlay}
          dockOverlayOpen={dockOverlayOpen}
          topAccessory={accessory}
        />
      )}
      </div>
    </>
  )
}
