import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { StopIcon, TerminalIcon } from '../../components/Icons'
import { cancelBackgroundJob } from '../../api/opencodeFeatures'
import { useLiveBackgroundJobs } from '../../store/backgroundJobStore'
import { useChildSessions } from '../../store/childSessionStore'
import { notificationStore } from '../../store/notificationStore'
import { sessionKeyToSessionId } from '../../utils/sessionKey'
import { BackgroundJobDialog } from '../workStatus/BackgroundJobDialog'
import type { BackgroundJob } from '../workStatus/backgroundJobs'
import { NativeTooltip, Tooltip } from '../../components/ui'
import { InputDockCard } from './input/InputDockCard'

interface BackgroundShellsStripProps {
  sessionId: string | null
  directory?: string
  serverId?: string
}

export function BackgroundShellsStrip({ sessionId, directory, serverId }: BackgroundShellsStripProps) {
  const { t } = useTranslation('chat')
  const liveJobs = useLiveBackgroundJobs(sessionId)
  const childSessions = useChildSessions(sessionId)
  const [detailJob, setDetailJob] = useState<BackgroundJob | null>(null)
  const [stoppingIds, setStoppingIds] = useState<Set<string>>(() => new Set())
  const [stoppingAll, setStoppingAll] = useState(false)
  const [expanded, setExpanded] = useState(false)

  const registeredSubagentIds = useMemo(
    () => new Set(childSessions.map(child => sessionKeyToSessionId(child.id))),
    [childSessions],
  )

  const runningJobs = useMemo<BackgroundJob[]>(() => {
    if (liveJobs.size === 0) return []
    const items: BackgroundJob[] = []
    for (const job of liveJobs.values()) {
      if (job.status !== 'running') continue
      if (registeredSubagentIds.has(job.id)) continue
      items.push({
        id: job.id,
        kind: 'shell',
        title: job.title ?? job.id,
        status: 'running',
        messageId: job.messageId ?? '',
        startedAt: job.at,
        output: job.output,
        authoritative: job.authoritative,
        exit: job.exit,
      })
    }
    return items.sort((a, b) => b.startedAt - a.startedAt)
  }, [liveJobs, registeredSubagentIds])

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

  const handleStop = useCallback(
    async (id: string) => {
      setStoppingIds(prev => {
        const next = new Set(prev)
        next.add(id)
        return next
      })
      try {
        await cancelBackgroundJob(id, serverId)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        notificationStore.push(
          'error',
          t('backgroundShells.stopFailed', { defaultValue: '停止后台命令失败' }),
          message,
          sessionId ?? '',
        )
      } finally {
        setStoppingIds(prev => {
          const next = new Set(prev)
          next.delete(id)
          return next
        })
      }
    },
    [serverId, sessionId, t],
  )

  const handleStopAll = useCallback(async () => {
    if (stoppingAll || runningJobs.length === 0) return
    setStoppingAll(true)
    try {
      await Promise.allSettled(runningJobs.map(job => handleStop(job.id)))
    } finally {
      setStoppingAll(false)
    }
  }, [handleStop, runningJobs, stoppingAll])

  if (runningJobs.length === 0 && !activeDetailJob) return null

  return (
    <>
      {runningJobs.length > 0 && (
        <InputDockCard
          rootAttrs={{ 'data-background-shells-strip': '' }}
          icon={<TerminalIcon size={12} />}
          iconTone="terminal"
          collapsible
          expanded={expanded}
          onToggle={() => setExpanded(prev => !prev)}
          expandLabel={t('backgroundShells.expand', { defaultValue: '展开后台命令列表' })}
          collapseLabel={t('backgroundShells.collapse', { defaultValue: '折叠后台命令列表' })}
          label={
            <span className="inline-flex min-w-0 items-center gap-1">
              <span className="shrink-0">
                {t('backgroundShells.title', {
                  count: runningJobs.length,
                  defaultValue: '后台命令 {{count}} 条运行中',
                })}
              </span>
              {!expanded && runningJobs[0]?.title && (
                <span className="min-w-0 truncate font-normal text-text-400">· {runningJobs[0].title}</span>
              )}
            </span>
          }
          headerActions={
            runningJobs.length > 1 ? (
              <button
                type="button"
                onClick={() => void handleStopAll()}
                disabled={stoppingAll}
                className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-ui-xs text-text-400 transition-colors hover:bg-hover hover:text-danger-100 active:bg-selected disabled:opacity-50"
              >
                <StopIcon size={10} />
                {t('backgroundShells.stopAll', { defaultValue: '全部停止' })}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleStop(runningJobs[0].id)}
                disabled={stoppingIds.has(runningJobs[0].id)}
                className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-ui-xs text-text-400 transition-colors hover:bg-hover hover:text-danger-100 active:bg-selected disabled:opacity-50"
              >
                <StopIcon size={10} />
                {t('backgroundShells.stop', { defaultValue: '停止' })}
              </button>
            )
          }
        >
          <div className="flex max-h-24 flex-col gap-0.5 overflow-y-auto custom-scrollbar">
            {runningJobs.map(job => {
              const stopping = stoppingIds.has(job.id)
              return (
                <div key={job.id} className="flex min-w-0 items-center gap-0.5">
                  <Tooltip content={job.title}>
                    <button
                      type="button"
                      onClick={() => setDetailJob(job)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-hover/70 active:bg-selected"
                    >
                      <span className="size-1.5 shrink-0 rounded-full bg-info-100" aria-hidden="true" />
                      <span className="min-w-0 truncate font-mono text-ui-xs text-text-200">{job.title}</span>
                    </button>
                  </Tooltip>
                  <NativeTooltip>
                    <button
                      type="button"
                      onClick={() => void handleStop(job.id)}
                      disabled={stopping}
                      className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-danger-100/12 hover:text-danger-100 active:bg-danger-100/20 disabled:opacity-50"
                      title={t('backgroundShells.stop', { defaultValue: '停止' })}
                      aria-label={t('backgroundShells.stop', { defaultValue: '停止' })}
                    >
                      <StopIcon size={10} />
                    </button>
                  </NativeTooltip>
                </div>
              )
            })}
          </div>
        </InputDockCard>
      )}

      <BackgroundJobDialog
        job={activeDetailJob}
        directory={directory}
        serverId={serverId}
        sessionId={sessionId}
        onClose={() => setDetailJob(null)}
      />
    </>
  )
}
