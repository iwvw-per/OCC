// ============================================
// BackgroundTasksSurface — 后台任务总览 + 详情(承载页)
// ============================================
//
// 与工作状态面板里的「后台任务」板块同源(backgroundJobStore),但这里是
// 跨会话的总览,并且**按主机隔离**:只看当前 serverId 的会话,不跨主机混显示。
//
// 列表是表格:项目 / 会话 / 任务 / 状态 / 时间一行一条。
// 点一行**进入详情页**(输出、退出码、任务 ID、停止、回到会话),而不是直接
// 跳走会话 —— 让用户在承载页里就能读完任务,想回会话再点按钮。
//
// 数据范围:以 backgroundJobStore 的实时/权威条目为准(SSE 的 shell 事件、
// 完成通知、服务端 Job registry 校正都会写入)。纯历史消息推导出的已结束
// 任务只在对应会话被加载后才会出现在这里。

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { Spinner } from '../../components/ui/Spinner'
import { Button } from '../../components/ui/Button'
import { CopyButton } from '../../components/ui/CopyButton'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  StopIcon,
  TerminalIcon,
} from '../../components/Icons'
import { cn } from '../../utils/cn'
import { backgroundJobStore, type LiveBackgroundJob } from '../../store/backgroundJobStore'
import { useRouter } from '../../hooks/useRouter'
import { useSessions } from '../../hooks/useSessions'
import { getDirectoryName } from '../../utils'
import { sessionKeyToServerId, sessionKeyToSessionId } from '../../utils/sessionKey'
import { messageStore } from '../../store/messageStore'
import { closeSurface } from '../../store/surfaceStore'
import { tryGetShellOutput } from '../../api/shell'
import { cancelBackgroundJob } from '../../api/opencodeFeatures'

/** 一次拉取的输出字节上限:够看一屏多,又不至于把页面拖慢 */
const OUTPUT_PAGE_LIMIT = 16_000

const STATUS_PILL_STYLE: Record<LiveBackgroundJob['status'], { pill: string; dot: string }> = {
  running: { pill: 'bg-accent-main-100/12 text-accent-main-100', dot: 'bg-accent-main-100' },
  completed: { pill: 'bg-success-100/12 text-success-100', dot: 'bg-success-100' },
  error: { pill: 'bg-danger-100/12 text-danger-100', dot: 'bg-danger-100' },
  cancelled: { pill: 'bg-text-100/[0.06] text-text-400', dot: 'bg-text-400' },
  unknown: { pill: 'bg-text-100/[0.06] text-text-400', dot: 'bg-text-400' },
}

function StatusPill({ status, label }: { status: LiveBackgroundJob['status']; label: string }) {
  const style = STATUS_PILL_STYLE[status]
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap',
        style.pill,
      )}
    >
      {status === 'running' ? (
        <Spinner size="xs" tone="current" variant="ring" />
      ) : (
        <span className={cn('size-1.5 rounded-full shrink-0', style.dot)} aria-hidden="true" />
      )}
      {label}
    </span>
  )
}

function statusKey(status: LiveBackgroundJob['status']): string {
  switch (status) {
    case 'running':
      return 'chat:workStatus.backgroundJob.running'
    case 'completed':
      return 'chat:workStatus.backgroundJob.done'
    case 'error':
      return 'chat:workStatus.backgroundJob.failed'
    case 'cancelled':
      return 'chat:workStatus.backgroundJob.cancelled'
    default:
      return 'chat:workStatus.backgroundJob.unknown'
  }
}

function formatTime(value: number): string {
  try {
    return new Date(value).toLocaleString()
  } catch {
    return '-'
  }
}

/** shell 任务的 id 形如 `sh_...`;子代理任务用子会话 id(`ses_...`)。 */
function jobIsShell(jobId: string): boolean {
  return !jobId.startsWith('ses_')
}

interface SelectedJob {
  key: string
  jobId: string
  projectLabel: string
  sessionLabel: string
}

export function BackgroundTasksSurface({ serverId }: { serverId: string }) {
  const { t } = useTranslation(['chat', 'settings'])
  const { restoreWorkspace } = useRouter()
  const [confirmingClear, setConfirmingClear] = useState(false)
  const [selected, setSelected] = useState<SelectedJob | null>(null)

  const sessions = useSessions({ serverId, pageSize: 300 })
  const sessionById = useMemo(() => {
    const map = new Map<string, { id: string; title: string; directory: string; projectID: string }>()
    for (const session of sessions.sessions) {
      map.set(session.id, {
        id: session.id,
        title: session.title,
        directory: session.directory,
        projectID: session.projectID,
      })
    }
    return map
  }, [sessions.sessions])

  const version = useSyncExternalStore(
    backgroundJobStore.subscribe,
    backgroundJobStore.getVersion,
    backgroundJobStore.getVersion,
  )

  const rows = useMemo(() => {
    const list: Array<{ key: string; job: LiveBackgroundJob; projectLabel: string; sessionLabel: string }> = []
    for (const key of backgroundJobStore.sessionKeys()) {
      // 主机隔离:只显示当前主机的会话任务
      if (sessionKeyToServerId(key) !== serverId) continue
      const session = sessionById.get(sessionKeyToSessionId(key))
      const directory = session?.directory || messageStore.getSessionDirectory(key)
      const projectLabel =
        (directory && getDirectoryName(directory)) || (session?.projectID ? session.projectID : t('settings:surface.unknownProject'))
      const sessionLabel =
        session?.title || messageStore.getSessionTitle(key) || (directory && getDirectoryName(directory)) || sessionKeyToSessionId(key)
      for (const job of backgroundJobStore.getSnapshot(key).values()) {
        list.push({ key, job, projectLabel, sessionLabel })
      }
    }
    list.sort((a, b) => {
      const aRunning = a.job.status === 'running' ? 0 : 1
      const bRunning = b.job.status === 'running' ? 0 : 1
      return aRunning - bRunning || b.job.at - a.job.at
    })
    return list
    // version 变化即整表可能变化;其余读取按 version 重新执行
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, serverId, sessionById, t])

  const runningCount = rows.filter(row => row.job.status === 'running').length
  const settledKeys = useMemo(() => {
    const byKey = new Map<string, string[]>()
    for (const row of rows) {
      if (row.job.status === 'running') continue
      const ids = byKey.get(row.key)
      if (ids) ids.push(row.job.id)
      else byKey.set(row.key, [row.job.id])
    }
    return byKey
  }, [rows])

  const clearSettled = () => {
    for (const [key, ids] of settledKeys) backgroundJobStore.clearSettled(key, ids)
    setConfirmingClear(false)
  }

  const sessionDirectory = (key: string): string | undefined =>
    sessionById.get(sessionKeyToSessionId(key))?.directory || messageStore.getSessionDirectory(key) || undefined

  const openSession = (key: string) => {
    restoreWorkspace(sessionKeyToServerId(key), key, sessionDirectory(key))
    closeSurface()
  }

  // ── 详情页 ─────────────────────────────────
  if (selected) {
    const job = backgroundJobStore.getSnapshot(selected.key).get(selected.jobId)
    return (
      <JobDetail
        job={job ?? null}
        projectLabel={selected.projectLabel}
        sessionLabel={selected.sessionLabel}
        directory={sessionDirectory(selected.key)}
        serverId={serverId}
        onBack={() => setSelected(null)}
        onOpenSession={() => openSession(selected.key)}
      />
    )
  }

  return (
    <div className="h-full overflow-y-auto custom-scrollbar">
      <div className="flex w-full flex-col gap-3.5 p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 flex-1 text-ui-xs leading-relaxed text-text-400">
            {t('settings:surface.backgroundJobsHint', {
              defaultValue: '汇总本主机所有会话的后台任务(Shell 与子代理)。运行中的在最前面,点一行查看详情。',
            })}
            {runningCount > 0 ? (
              <span className="ml-2 inline-flex items-center gap-1.5 rounded-full bg-accent-main-100/12 px-2 py-0.5 align-middle text-[11px] font-medium text-accent-main-100">
                <span className="size-1.5 rounded-full bg-accent-main-100 animate-pulse" aria-hidden="true" />
                {t('settings:surface.runningCount', { defaultValue: '{{count}} 个运行中', count: runningCount })}
              </span>
            ) : null}
          </p>
          {settledKeys.size > 0 ? (
            confirmingClear ? (
              <div className="flex items-center gap-1.5">
                <Button variant="ghost" size="md" onClick={() => setConfirmingClear(false)}>
                  {t('common:cancel', { defaultValue: '取消' })}
                </Button>
                <Button variant="danger" size="md" onClick={clearSettled}>
                  {t('settings:surface.confirmClear', { defaultValue: '确认清除' })}
                </Button>
              </div>
            ) : (
              <Button variant="outline" size="md" onClick={() => setConfirmingClear(true)}>
                {t('settings:surface.clearSettled', { defaultValue: '清除已结束' })}
              </Button>
            )
          ) : null}
        </div>

        {rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-edge-muted bg-text-100/[0.015] px-4 py-12">
            <span className="flex size-9 items-center justify-center rounded-lg border border-edge-muted/70 bg-text-100/[0.03] text-text-400">
              <TerminalIcon size={18} />
            </span>
            <p className="text-center text-ui-caption text-text-400">
              {t('settings:surface.backgroundJobsEmpty', { defaultValue: '还没有后台任务' })}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-edge-muted bg-bg-000/35 shadow-[inset_0_1px_0_hsl(var(--always-white)/0.03)] custom-scrollbar">
            <table className="w-full min-w-[720px] border-collapse text-left">
              <thead>
                <tr className="border-b border-edge-muted bg-text-100/[0.025] text-[11px] uppercase tracking-wider text-text-400/90">
                  <th className="px-3.5 py-2.5 font-medium">{t('settings:surface.colProject', { defaultValue: '项目' })}</th>
                  <th className="px-3.5 py-2.5 font-medium">{t('settings:surface.colSession', { defaultValue: '会话' })}</th>
                  <th className="px-3.5 py-2.5 font-medium">{t('settings:surface.colJob', { defaultValue: '任务' })}</th>
                  <th className="px-3.5 py-2.5 font-medium">{t('settings:surface.colStatus', { defaultValue: '状态' })}</th>
                  <th className="px-3.5 py-2.5 font-medium">{t('settings:surface.colTime', { defaultValue: '时间' })}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => (
                  <tr
                    key={`${row.key}:${row.job.id}`}
                    className="group cursor-pointer border-b border-edge-muted/60 last:border-b-0 transition-colors duration-150 hover:bg-hover/70"
                    onClick={() =>
                      setSelected({
                        key: row.key,
                        jobId: row.job.id,
                        projectLabel: row.projectLabel,
                        sessionLabel: row.sessionLabel,
                      })
                    }
                  >
                    <td className="max-w-[180px] px-3.5 py-2.5 text-ui-caption text-text-300">
                      <span className="block truncate" title={row.projectLabel}>{row.projectLabel}</span>
                    </td>
                    <td className="max-w-[220px] px-3.5 py-2.5 text-ui-caption text-text-300">
                      <span className="block truncate" title={row.sessionLabel}>{row.sessionLabel}</span>
                    </td>
                    <td className="px-3.5 py-2.5 text-ui-caption font-medium text-text-100">
                      <span className="flex items-center gap-2">
                        {row.job.status === 'running' ? (
                          <Spinner size="xs" tone="accent" variant="ring" />
                        ) : (
                          <span className="inline-block size-1.5 shrink-0 rounded-full bg-text-500/50" />
                        )}
                        <span className="min-w-0 truncate" title={row.job.title || row.job.id}>
                          {row.job.title || row.job.id}
                        </span>
                      </span>
                    </td>
                    <td className="px-3.5 py-2.5">
                      <StatusPill status={row.job.status} label={t(statusKey(row.job.status))} />
                    </td>
                    <td className="px-3.5 py-2.5 whitespace-nowrap text-ui-caption tabular-nums text-text-400">
                      <div className="flex items-center justify-between gap-2">
                        <span>{formatTime(row.job.at)}</span>
                        <ChevronRightIcon
                          size={13}
                          className="shrink-0 text-text-400 opacity-0 transition-opacity duration-150 group-hover:opacity-100"
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline gap-3 text-ui-caption">
      <span className="w-16 shrink-0 text-text-400">{label}</span>
      <span className="min-w-0 flex-1 break-words text-text-200">{children}</span>
    </div>
  )
}

function JobDetail({
  job,
  projectLabel,
  sessionLabel,
  directory,
  serverId,
  onBack,
  onOpenSession,
}: {
  job: LiveBackgroundJob | null
  projectLabel: string
  sessionLabel: string
  directory?: string
  serverId: string
  onBack: () => void
  onOpenSession: () => void
}) {
  const { t } = useTranslation(['chat', 'settings'])
  const [output, setOutput] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const [cancelError, setCancelError] = useState<string | null>(null)

  const jobId = job?.id ?? null

  useEffect(() => {
    if (!jobId) return
    let cancelled = false
    setLoading(true)
    setError(null)
    void (async () => {
      const chunk = await tryGetShellOutput(jobId, { directory, serverId, limit: OUTPUT_PAGE_LIMIT })
      if (cancelled) return
      setOutput(chunk?.output ?? '')
      if (chunk?.truncated) setError(t('chat:workStatus.backgroundJob.outputTruncated'))
      setLoading(false)
    })()
    return () => {
      cancelled = true
    }
  }, [jobId, directory, serverId, t])

  const handleCancel = async () => {
    if (!jobId) return
    setCancelling(true)
    setCancelError(null)
    try {
      await cancelBackgroundJob(jobId, serverId)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      setCancelError(
        t('chat:workStatus.backgroundJob.cancelFailed', { message, defaultValue: 'Stop failed: {{message}}' }),
      )
    } finally {
      setCancelling(false)
    }
  }

  const displayOutput = output || job?.output || ''
  const hasOutput = displayOutput.length > 0

  return (
    <div className="h-full overflow-y-auto custom-scrollbar">
      <div className="mx-auto flex w-full max-w-[920px] flex-col gap-3.5 p-4 md:p-5">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="md" onClick={onBack}>
            <ChevronLeftIcon size={14} />
            <span>{t('settings:surface.detailBack', { defaultValue: '返回' })}</span>
          </Button>
          <span className="h-3.5 w-px bg-edge-muted shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-ui-sm font-semibold text-text-100" title={job?.title || jobId || ''}>
            {job?.title || jobId}
          </span>
        </div>

        {!job ? (
          <div className="rounded-xl border border-dashed border-edge-muted bg-text-100/[0.015] py-12 text-center text-ui-caption text-text-400">
            {t('settings:surface.jobGone', { defaultValue: '该任务已不在列表中。' })}
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-edge-muted bg-bg-000/35 shadow-[inset_0_1px_0_hsl(var(--always-white)/0.04)]">
            <div className="grid grid-cols-1 gap-x-6 gap-y-2.5 border-b border-edge-muted/70 p-4 sm:grid-cols-2">
              <DetailRow label={t('chat:workStatus.backgroundJob.detailKind')}>
                {jobIsShell(job.id)
                  ? t('chat:workStatus.backgroundJob.kindShell')
                  : t('chat:workStatus.backgroundJob.kindSubagent')}
              </DetailRow>
              <DetailRow label={t('chat:workStatus.backgroundJob.detailStatus')}>
                <span className="inline-flex items-center gap-2">
                  <StatusPill status={job.status} label={t(statusKey(job.status))} />
                  {job.exit != null ? (
                    <span className="rounded bg-text-100/[0.06] px-1.5 py-0.5 font-mono text-[11px] text-text-300">
                      {t('chat:workStatus.backgroundJob.detailExit', { code: job.exit })}
                    </span>
                  ) : null}
                </span>
              </DetailRow>
              <DetailRow label={t('settings:surface.colTime')}>
                <span className="tabular-nums">{formatTime(job.at)}</span>
              </DetailRow>
              <DetailRow label={t('settings:surface.colProject')}>{projectLabel}</DetailRow>
              <DetailRow label={t('settings:surface.colSession')}>{sessionLabel}</DetailRow>
              <DetailRow label={t('chat:workStatus.backgroundJob.detailId')}>
                <span className="inline-flex items-center gap-1">
                  <code className="rounded bg-text-100/[0.06] px-1.5 py-0.5 font-mono text-[11px] text-text-300">
                    {job.id}
                  </code>
                  <CopyButton text={job.id} position="static" className="shrink-0" />
                </span>
              </DetailRow>
            </div>

            <div className="flex flex-col gap-3.5 p-4">
              {job.title ? (
                <div className="flex flex-col gap-1.5">
                  <span className="text-ui-xs font-medium text-text-400">
                    {t('chat:workStatus.backgroundJob.detailCommand')}
                  </span>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-edge-muted/70 bg-bg-000/65 px-3 py-2.5 font-mono text-[12px] leading-relaxed text-text-200 custom-scrollbar">
                    {job.title}
                  </pre>
                </div>
              ) : null}

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ui-xs font-medium text-text-400">
                    {t('chat:workStatus.backgroundJob.detailOutput')}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {loading ? <Spinner size="xs" tone="muted" /> : null}
                    {hasOutput ? <CopyButton text={displayOutput} position="static" /> : null}
                  </div>
                </div>
                <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-all rounded-lg border border-edge-muted/70 bg-bg-000/65 px-3 py-2.5 font-mono text-[12px] leading-relaxed text-text-200 custom-scrollbar">
                  {hasOutput ? displayOutput : loading ? '' : t('chat:workStatus.backgroundJob.noOutput')}
                </pre>
                {error ? <span className="text-ui-xs text-text-400">{error}</span> : null}
                {!hasOutput && !loading && jobIsShell(job.id) && job.status !== 'running' ? (
                  <span className="text-ui-xs text-text-400">{t('chat:workStatus.backgroundJob.outputExpired')}</span>
                ) : null}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-edge-muted bg-text-100/[0.015] px-4 py-3">
              <div className="flex min-w-0 items-center gap-2">
                {job.status === 'running' ? (
                  <Button
                    variant="outline"
                    size="md"
                    className="border-danger-100/30 text-danger-100 hover:bg-danger-100/12 hover:border-danger-100/45 hover:text-danger-100"
                    disabled={cancelling}
                    onClick={() => void handleCancel()}
                  >
                    {cancelling ? <Spinner size="xs" /> : <StopIcon size={12} />}
                    <span>{t('settings:surface.stopJob', { defaultValue: '停止任务' })}</span>
                  </Button>
                ) : null}
                {cancelError ? <span className="text-ui-xs text-danger-100">{cancelError}</span> : null}
              </div>
              <Button variant="secondary" size="md" onClick={onOpenSession}>
                <ExternalLinkIcon size={13} />
                <span>{t('settings:surface.openSession', { defaultValue: '回到会话' })}</span>
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}