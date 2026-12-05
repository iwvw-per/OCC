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

const STATUS_TONE: Record<LiveBackgroundJob['status'], string> = {
  running: 'text-accent-main-100',
  completed: 'text-text-400',
  error: 'text-danger-100',
  cancelled: 'text-text-400',
  unknown: 'text-text-400',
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
      <div className="flex w-full flex-col gap-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 flex-1 text-ui-sm text-text-400">
            {t('settings:surface.backgroundJobsHint', {
              defaultValue: '汇总本主机所有会话的后台任务(Shell 与子代理)。运行中的在最前面,点一行查看详情。',
            })}
            {runningCount > 0 ? (
              <span className="ml-2 text-accent-main-100">
                {t('settings:surface.runningCount', { defaultValue: '{{count}} 个运行中', count: runningCount })}
              </span>
            ) : null}
          </p>
          {settledKeys.size > 0 ? (
            confirmingClear ? (
              <Button variant="ghost" size="sm" onClick={clearSettled}>
                {t('settings:surface.confirmClear', { defaultValue: '确认清除' })}
              </Button>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => setConfirmingClear(true)}>
                {t('settings:surface.clearSettled', { defaultValue: '清除已结束' })}
              </Button>
            )
          ) : null}
        </div>

        {rows.length === 0 ? (
          <p className="py-10 text-center text-ui-caption text-text-500">
            {t('settings:surface.backgroundJobsEmpty', { defaultValue: '还没有后台任务' })}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-edge">
            <table className="w-full min-w-[720px] border-collapse text-left">
              <thead>
                <tr className="border-b border-edge text-ui-xs uppercase tracking-wide text-text-500">
                  <th className="px-3 py-2 font-medium">{t('settings:surface.colProject', { defaultValue: '项目' })}</th>
                  <th className="px-3 py-2 font-medium">{t('settings:surface.colSession', { defaultValue: '会话' })}</th>
                  <th className="px-3 py-2 font-medium">{t('settings:surface.colJob', { defaultValue: '任务' })}</th>
                  <th className="px-3 py-2 font-medium">{t('settings:surface.colStatus', { defaultValue: '状态' })}</th>
                  <th className="px-3 py-2 font-medium">{t('settings:surface.colTime', { defaultValue: '时间' })}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => (
                  <tr
                    key={`${row.key}:${row.job.id}`}
                    className="cursor-pointer border-b border-edge-muted last:border-b-0 hover:bg-hover"
                    onClick={() =>
                      setSelected({
                        key: row.key,
                        jobId: row.job.id,
                        projectLabel: row.projectLabel,
                        sessionLabel: row.sessionLabel,
                      })
                    }
                  >
                    <td className="max-w-[180px] px-3 py-2 text-ui-caption text-text-300">
                      <span className="block truncate" title={row.projectLabel}>{row.projectLabel}</span>
                    </td>
                    <td className="max-w-[220px] px-3 py-2 text-ui-caption text-text-300">
                      <span className="block truncate" title={row.sessionLabel}>{row.sessionLabel}</span>
                    </td>
                    <td className="px-3 py-2 text-ui-caption text-text-200">
                      <span className="flex items-center gap-2">
                        {row.job.status === 'running' ? (
                          <Spinner size="xs" tone="current" variant="ring" />
                        ) : (
                          <span className="inline-block size-1.5 shrink-0 rounded-full bg-text-500/50" />
                        )}
                        <span className="min-w-0 truncate" title={row.job.title || row.job.id}>
                          {row.job.title || row.job.id}
                        </span>
                      </span>
                    </td>
                    <td className={`px-3 py-2 text-ui-caption ${STATUS_TONE[row.job.status]}`}>
                      {t(statusKey(row.job.status))}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap text-ui-caption text-text-500">
                      {formatTime(row.job.at)}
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
    <div className="flex gap-3 text-ui-sm">
      <span className="w-20 shrink-0 text-text-500">{label}</span>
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
      <div className="mx-auto flex w-full max-w-[960px] flex-col gap-4 p-5">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onBack}>
            ← {t('settings:surface.detailBack', { defaultValue: '返回' })}
          </Button>
          <span className="min-w-0 flex-1 truncate text-ui-base font-semibold text-text-100" title={job?.title || jobId || ''}>
            {job?.title || jobId}
          </span>
        </div>

        {!job ? (
          <p className="py-10 text-center text-ui-caption text-text-500">
            {t('settings:surface.jobGone', { defaultValue: '该任务已不在列表中。' })}
          </p>
        ) : (
          <div className="flex flex-col gap-3 rounded-lg border border-edge p-4">
            <div className="flex flex-col gap-1.5">
              <DetailRow label={t('chat:workStatus.backgroundJob.detailKind')}>
                {jobIsShell(job.id)
                  ? t('chat:workStatus.backgroundJob.kindShell')
                  : t('chat:workStatus.backgroundJob.kindSubagent')}
              </DetailRow>
              <DetailRow label={t('chat:workStatus.backgroundJob.detailStatus')}>
                <span className={STATUS_TONE[job.status]}>{t(statusKey(job.status))}</span>
                {job.exit != null ? (
                  <span className="ml-2 text-text-500">
                    {t('chat:workStatus.backgroundJob.detailExit', { code: job.exit })}
                  </span>
                ) : null}
              </DetailRow>
              <DetailRow label={t('settings:surface.colTime')}>{formatTime(job.at)}</DetailRow>
              <DetailRow label={t('settings:surface.colProject')}>{projectLabel}</DetailRow>
              <DetailRow label={t('settings:surface.colSession')}>{sessionLabel}</DetailRow>
              <DetailRow label={t('chat:workStatus.backgroundJob.detailId')}>
                <span className="inline-flex items-center gap-1">
                  <span className="font-mono text-ui-xs">{job.id}</span>
                  <CopyButton text={job.id} position="static" className="shrink-0" />
                </span>
              </DetailRow>
            </div>

            {job.title ? (
              <div className="flex flex-col gap-1">
                <span className="text-ui-sm text-text-500">{t('chat:workStatus.backgroundJob.detailCommand')}</span>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md bg-bg-200/60 p-2 font-mono text-ui-xs text-text-200 custom-scrollbar">
                  {job.title}
                </pre>
              </div>
            ) : null}

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <span className="text-ui-sm text-text-500">{t('chat:workStatus.backgroundJob.detailOutput')}</span>
                {loading ? <Spinner size="xs" tone="muted" /> : null}
              </div>
              <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-all rounded-md bg-bg-200/60 p-2 font-mono text-ui-xs text-text-200 custom-scrollbar">
                {hasOutput ? displayOutput : loading ? '' : t('chat:workStatus.backgroundJob.noOutput')}
              </pre>
              {error ? <span className="text-ui-xs text-text-500">{error}</span> : null}
              {!hasOutput && !loading && jobIsShell(job.id) && job.status !== 'running' ? (
                <span className="text-ui-xs text-text-500">{t('chat:workStatus.backgroundJob.outputExpired')}</span>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-edge pt-2">
              <div className="flex min-w-0 items-center gap-2">
                {job.status === 'running' ? (
                  <Button variant="ghost" size="sm" disabled={cancelling} onClick={() => void handleCancel()}>
                    {cancelling ? <Spinner size="xs" /> : null}
                    {t('settings:surface.stopJob', { defaultValue: '停止任务' })}
                  </Button>
                ) : null}
                {cancelError ? <span className="text-ui-xs text-danger-100">{cancelError}</span> : null}
              </div>
              <Button variant="ghost" size="sm" onClick={onOpenSession}>
                {t('settings:surface.openSession', { defaultValue: '回到会话' })}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}