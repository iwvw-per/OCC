// ============================================
// ChatPane 的展示组件：输入区（含欢迎层与提示气泡）
//
// 从 ChatPane.tsx 抽出。纯展示 + 转发回调，不持有业务状态。
// ============================================

import type { ReactNode, RefObject } from 'react'
import { Trans } from 'react-i18next'
import { InputBox, type InputBoxProps } from './InputBox'
import { WelcomeHero, WelcomeProjectPill } from './welcome/WelcomeHero'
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
   * 输入框上方的附件区(绝对定位于框体上方)。
   *
   * 目前由「排队中」消息条使用;缺省时回退到欢迎态的项目胶囊。
   */
  topAccessory?: ReactNode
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
}: PaneInputDockProps) {
  return (
    <>
      {/* 欢迎语：独立的一整层居中悬浮。
          输入框已改为贴底（见下），问候语脱离输入框、留在原来的居中位置。 */}
      {!showCompactShell && (
        <div
          className="pointer-events-none absolute inset-x-0 top-0 z-40 flex items-center justify-center"
          style={{ height: chatContentHeight > 0 ? chatContentHeight : '100%' }}
        >
          <div className="w-full" style={chatContentMaxWidthStyle}>
            <WelcomeHero active={welcomeHeroActive} disableTransition={hostSlideSwitching} />
          </div>
        </div>
      )}

      <div
        ref={inputBoxWrapperRef}
        className={`absolute left-0 right-0 z-10 pointer-events-none ${
          hostSlideSwitching
            ? 'transition-none'
            : 'transition-[top] duration-500 ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none'
        }`}
        style={{
          // 输入框贴底。旧实现是欢迎态垂直居中：
          //   top = (chatContentHeight - inputBoxHeight) / 2
          // 现在去掉居中，输入框始终停在内容区底部，与有会话时一致。
          // 仍用整数像素 top 定位（避免 bottom:50% + translateY 的半像素发虚）。
          top: showWelcome && chatContentHeight > 0 ? `${chatContentHeight - inputBoxHeight}px` : undefined,
          bottom: !showWelcome || chatContentHeight === 0 ? '0' : undefined,
        }}
      >
      {(showCancelHint || (fullAutoHint && !showCancelHint)) && (
        <div className="absolute bottom-full inset-x-0 flex justify-center pb-2 pointer-events-none z-20">
          <div className="px-3 py-1.5 glass border border-edge rounded-lg shadow-lg text-ui-caption text-text-300 animate-in fade-in slide-in-from-bottom-2 duration-150">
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
          topAccessory={
            // 会话内的上层附件(如「排队中」消息条)优先于欢迎态项目胶囊。
            topAccessory ??
            (!showCompactShell ? (
              <WelcomeProjectPill
                active={welcomeHeroActive}
                directory={welcomeDirectory}
                onSelectProject={onWelcomeSelectProject}
                onClearProject={onWelcomeClearProject}
                onAddProject={onWelcomeAddProject}
              />
            ) : undefined)
          }
        />
      )}
      </div>
    </>
  )
}
