import { memo, useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BotIcon, ChevronRightIcon, TerminalIcon } from '../../components/Icons'
import { Popover, PopoverContent, PopoverTrigger, Spinner } from '../../components/ui'
import { useSessionNavigation } from '../../contexts/SessionNavigationContext'
import { useReconcileBackgroundJobs } from '../../hooks/useReconcileBackgroundJobs'
import { useLiveBackgroundJobs } from '../../store/backgroundJobStore'
import { useChildSessions, type ChildSessionInfo } from '../../store/childSessionStore'
import { usePaneLayout } from '../../store/paneLayoutStore'
import { cn } from '../../utils/cn'
import { interactive } from '../../utils/interaction'
import { sessionKeyToSessionId } from '../../utils/sessionKey'
import { BackgroundJobDialog } from '../workStatus/BackgroundJobDialog'
import { SubagentDialog } from '../workStatus/SubagentDialog'
import { useWorkStatusPanelVisible } from '../workStatus/workStatusVisibilityStore'
import type { BackgroundJob } from '../workStatus/backgroundJobs'
import { useChatViewport } from './chatViewport'

interface HeaderRunningIndicatorProps {
  sessionId: string | null
  directory?: string
  serverId?: string
  /** 紧凑模式（桌面内嵌顶栏 / 移动端） */
  compact?: boolean
}

/**
 * 顶栏运行指示器：
 *
 * 当右侧工作状态面板收起（或处于移动端视图）且当前会话存在正在运行的
 * 后台命令或子代理时，在对话标题旁展示一个紧凑胶囊指示器；点击展开 Popover
 * 查看运行中的命令与子代理列表，并可进一步打开详情弹窗查看输出/停止/跳转。
 */
export const HeaderRunningIndicator = memo(function HeaderRunningIndicator({
  sessionId,
  directory,
  serverId,
  compact = false,
}: HeaderRunningIndicatorProps) {
  const { t } = useTranslation('chat')
  const { interaction } = useChatViewport()
  const { focusedPaneId } = usePaneLayout()
  const workStatusPanelVisible = useWorkStatusPanelVisible(focusedPaneId)
  const isMobileLayout = interaction.sidebarBehavior === 'overlay'

  // 工作面板未展开或移动端视图下启用；面板已展开时由面板自身展示，避免重复。
  const isActive = !!sessionId && (isMobileLayout || !workStatusPanelVisible)
  const activeSessionId = isActive ? sessionId : null

  // 面板收起时 WorkStatusBackgroundJobsSection 已卸载，这里接管服务端 Job registry 校正。
  useReconcileBackgroundJobs(activeSessionId, serverId)

  const childSessions = useChildSessions(activeSessionId)
  const liveJobs = useLiveBackgroundJobs(activeSessionId)
  const { navigateToSession, openSessionInSplit } = useSessionNavigation()

  const [open, setOpen] = useState(false)
  const [detailJob, setDetailJob] = useState<BackgroundJob | null>(null)
  const [detailChild, setDetailChild] = useState<ChildSessionInfo | null>(null)

  const runningSubagents = useMemo(
    () => childSessions.filter(child => child.status === 'running'),
    [childSessions],
  )

  const registeredSubagentIds = useMemo(
    () => new Set(childSessions.map(child => sessionKeyToSessionId(child.id))),
    [childSessions],
  )

  const runningCommands = useMemo<BackgroundJob[]>(() => {
    if (liveJobs.size === 0) return []
    const items: BackgroundJob[] = []
    for (const job of liveJobs.values()) {
      if (job.status !== 'running') continue
      if (registeredSubagentIds.has(job.id)) continue
      items.push({
        id: job.id,
        kind: 'shell',
        title: job.title ?? job.id,
        status: job.status,
        messageId: job.messageId ?? '',
        startedAt: job.at,
        output: job.output,
        authoritative: job.authoritative,
        exit: job.exit,
      })
    }
    return items.sort((a, b) => b.startedAt - a.startedAt)
  }, [liveJobs, registeredSubagentIds])

  const totalRunning = runningCommands.length + runningSubagents.length

  const handleOpenSession = useCallback(
    (childId: string) => {
      if (!openSessionInSplit?.(childId, directory)) {
        navigateToSession(childId, directory)
      }
    },
    [directory, navigateToSession, openSessionInSplit],
  )

  // 详情弹窗内容跟随最新状态刷新，避免打开期间任务结束后状态停在旧快照
  const activeDetailJob = useMemo(() => {
    if (!detailJob) return null
    const live = liveJobs.get(detailJob.id)
    if (!live) return detailJob
    return {
      ...detailJob,
      status: live.status,
      title: live.title ?? detailJob.title,
      output: live.output ?? detailJob.output,
      exit: live.exit ?? detailJob.exit,
      authoritative: live.authoritative ?? detailJob.authoritative,
      finishedAt: live.status !== 'running' ? live.at : detailJob.finishedAt,
    }
  }, [detailJob, liveJobs])

  const activeDetailChild = useMemo(() => {
    if (!detailChild) return null
    return childSessions.find(child => child.id === detailChild.id) ?? detailChild
  }, [detailChild, childSessions])

  const showTrigger = isActive && (totalRunning > 0 || open)

  if (!showTrigger && !activeDetailJob && !activeDetailChild) {
    return null
  }

  const triggerLabel = t('header.runningTasks.triggerLabel', {
    defaultValue: '正在运行 {{count}} 项任务',
    count: totalRunning,
  })

  return (
    <>
      {showTrigger && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-compact=""
              data-running-indicator=""
              aria-label={triggerLabel}
              className={cn(
                'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border transition-[background-color,border-color,color,box-shadow] duration-150 select-none',
                open
                  ? 'border-accent-main-100/45 bg-bg-000 text-text-100 shadow-[inset_0_1px_0_hsl(var(--always-white)/0.08),0_0_0_2px_hsl(var(--accent-main-100)/0.12)]'
                  : cn(
                      'border-edge-muted/90 bg-bg-000/90 text-text-200',
                      'shadow-[inset_0_1px_0_hsl(var(--always-white)/0.06),0_1px_2px_hsl(var(--always-black)/0.06)]',
                      'hover:border-edge-strong/80 hover:bg-bg-000 hover:text-text-100 hover:shadow-[inset_0_1px_0_hsl(var(--always-white)/0.08),0_2px_4px_hsl(var(--always-black)/0.08)]',
                      'active:border-edge-strong active:bg-bg-100 active:text-text-100 active:shadow-[inset_0_1px_2px_hsl(var(--always-black)/0.08)]',
                    ),
                interactive.focusRingCompact,
                compact ? 'h-6 px-2 text-ui-xs' : 'h-7 px-2.5 text-ui-xs',
              )}
            >
              <Spinner size="xs" tone="accent" variant="ring" />
              <span className="font-medium tabular-nums leading-none">{totalRunning}</span>
            </button>
          </PopoverTrigger>

          <PopoverContent
            align="start"
            sideOffset={6}
            className="p-0 pb-[max(1rem,env(safe-area-inset-bottom))] md:w-76 md:max-w-[calc(100vw-24px)] md:pb-0 md:overflow-hidden"
          >
            <div className="flex items-center justify-between gap-2 border-b border-edge-muted/60 px-4 pt-1 pb-2.5 md:px-3 md:py-2">
              <span className="text-ui-sm md:text-ui-caption font-medium text-text-100">
                {t('header.runningTasks.title', { defaultValue: '正在运行' })}
              </span>
              <span className="rounded-md bg-bg-200/80 px-1.5 py-0.5 text-ui-xs font-medium text-text-300 tabular-nums leading-none">
                {totalRunning}
              </span>
            </div>

            <div className="max-h-[min(60vh,340px)] overflow-y-auto custom-scrollbar divide-y divide-edge-muted/60">
              {totalRunning === 0 ? (
                <div className="px-4 py-6 md:px-3 md:py-5 text-center text-ui-caption text-text-400">
                  {t('header.runningTasks.empty', { defaultValue: '当前没有正在运行的任务' })}
                </div>
              ) : (
                <>
                  {runningSubagents.length > 0 && (
                    <section className="p-2 md:p-1.5 space-y-1 md:space-y-0.5">
                      <div className="flex items-center justify-between px-2 py-1 text-ui-xs font-medium text-text-400">
                        <span className="inline-flex items-center gap-1.5">
                          <BotIcon size={12} className="text-text-400" />
                          <span>{t('header.runningTasks.subagents', { defaultValue: '运行中的子代理' })}</span>
                        </span>
                        <span className="tabular-nums text-text-500">{runningSubagents.length}</span>
                      </div>
                      <div className="space-y-0.5">
                        {runningSubagents.map(child => (
                          <button
                            key={child.id}
                            type="button"
                            onClick={() => {
                              setOpen(false)
                              setDetailChild(child)
                            }}
                            className={cn(
                              'group flex w-full items-center gap-2.5 md:gap-2 rounded-lg px-2.5 py-2.5 md:px-2 md:py-1.5 text-left transition-colors duration-150',
                              'hover:bg-hover active:bg-selected',
                              interactive.focusRingCompact,
                            )}
                          >
                            <Spinner size="xs" tone="accent" variant="ring" />
                            <span className="min-w-0 flex-1 truncate text-ui-sm md:text-ui-caption text-text-200 group-hover:text-text-100">
                              {child.title}
                            </span>
                            <ChevronRightIcon
                              size={13}
                              className="shrink-0 text-text-500 opacity-50 transition-opacity group-hover:opacity-100"
                            />
                          </button>
                        ))}
                      </div>
                    </section>
                  )}

                  {runningCommands.length > 0 && (
                    <section className="p-2 md:p-1.5 space-y-1 md:space-y-0.5">
                      <div className="flex items-center justify-between px-2 py-1 text-ui-xs font-medium text-text-400">
                        <span className="inline-flex items-center gap-1.5">
                          <TerminalIcon size={12} className="text-text-400" />
                          <span>{t('header.runningTasks.commands', { defaultValue: '运行中的命令' })}</span>
                        </span>
                        <span className="tabular-nums text-text-500">{runningCommands.length}</span>
                      </div>
                      <div className="space-y-0.5">
                        {runningCommands.map(job => (
                          <button
                            key={job.id}
                            type="button"
                            onClick={() => {
                              setOpen(false)
                              setDetailJob(job)
                            }}
                            className={cn(
                              'group flex w-full items-center gap-2.5 md:gap-2 rounded-lg px-2.5 py-2.5 md:px-2 md:py-1.5 text-left transition-colors duration-150',
                              'hover:bg-hover active:bg-selected',
                              interactive.focusRingCompact,
                            )}
                          >
                            <Spinner size="xs" tone="accent" variant="ring" />
                            <span className="min-w-0 flex-1 truncate font-mono text-ui-caption md:text-ui-xs text-text-200 group-hover:text-text-100">
                              {job.title}
                            </span>
                            <ChevronRightIcon
                              size={13}
                              className="shrink-0 text-text-500 opacity-50 transition-opacity group-hover:opacity-100"
                            />
                          </button>
                        ))}
                      </div>
                    </section>
                  )}
                </>
              )}
            </div>
          </PopoverContent>
        </Popover>
      )}

      <BackgroundJobDialog
        job={activeDetailJob}
        directory={directory}
        serverId={serverId}
        onClose={() => setDetailJob(null)}
      />

      <SubagentDialog
        child={activeDetailChild}
        directory={directory}
        serverId={serverId}
        onClose={() => setDetailChild(null)}
        onOpenSession={handleOpenSession}
      />
    </>
  )
})
