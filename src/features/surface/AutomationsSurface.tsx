// ============================================
// AutomationsSurface — 服务端自动化任务管理(承载页)
// ============================================
//
// 对接 OpenCode v2 的 /api/experimental/automation:
//   - 任务由服务端调度,关闭页面/客户端也会按时触发;
//   - 任务绑定在一台主机(serverId)上,不同主机互不可见;
//   - 每条任务带 `projectID`(会话所属项目),页面按项目分组/过滤;
//   - shell / code 动作必须有会话;prompt 缺省也投递到该会话。
//
// 服务端不返回项目名(只有 projectID 与任务运行目录 directory),所以项目名
// 从「该项目的会话/任务的 directory」取目录名派生 —— 服务端项目列表在 OCC
// 里并不稳定可用,不能作为命名依据。
//
// 列表用表格呈现:名称、项目、触发、下次、运行次数、状态、操作对齐展示,
// 比一堆卡片更易扫读。

import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../components/ui/Button'
import { IconButton } from '../../components/ui/IconButton'
import { Input, Textarea } from '../../components/ui/Input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/Select'
import { Spinner } from '../../components/ui/Spinner'
import {
  AlertCircleIcon,
  AutomationIcon,
  FolderIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RetryIcon,
  TrashIcon,
} from '../../components/Icons'
import { CopyButton } from '../../components/ui/CopyButton'
import { cn } from '../../utils/cn'
import { useSessions } from '../../hooks/useSessions'
import { automationStore, useAutomations } from '../../store/automationStore'
import { getDirectoryName, isSameDirectory } from '../../utils'
import { sessionKeyToServerId, sessionKeyToSessionId } from '../../utils/sessionKey'
import type { AutomationInfo, AutomationTrigger } from '../../types/domain/automation'
import {
  buildAction,
  buildTrigger,
  canEdit,
  draftFromInfo,
  emptyDraft,
  targetSessionOf,
  validateDraft,
  type ActionType,
  type AutomationDraft,
  type EveryUnit,
  type TriggerType,
} from './automationDraft'

interface AutomationsSurfaceProps {
  serverId: string
  defaultDirectory: string
  defaultSessionId?: string | null
}

const POLL_INTERVAL_MS = 20_000

/** 「全部项目」哨兵:选它则不按 projectID 过滤 */
const ALL_PROJECTS = '__all__'

function formatTime(value: number | undefined): string {
  if (!value) return '-'
  try {
    return new Date(value).toLocaleString()
  } catch {
    return '-'
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function triggerLabel(trigger: AutomationTrigger, locale: string | undefined): string {
  switch (trigger.type) {
    case 'at':
      return new Date(trigger.at).toLocaleString(locale)
    case 'every':
      return `every ${trigger.every}`
    case 'cron':
      return `cron: ${trigger.cron}`
    case 'event':
      return `event: ${trigger.server}/${trigger.event}`
  }
}

function actionLabel(action: AutomationInfo['action']): string {
  switch (action.type) {
    case 'prompt':
      return `prompt → ${action.to.session ?? action.to.subagent}`
    case 'shell':
      return `shell: ${action.command}`
    case 'code':
      return 'code'
  }
}

export function AutomationsSurface({ serverId, defaultDirectory, defaultSessionId }: AutomationsSurfaceProps) {
  const { t, i18n } = useTranslation(['settings', 'common'])
  const state = useAutomations(serverId)
  const [draft, setDraft] = useState<AutomationDraft | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pickedSessionId, setPickedSessionId] = useState<string | null>(null)
  const [pickedProjectId, setPickedProjectId] = useState<string | null>(null)

  // 焦点会话若属于别的主机,不能拿它的目录/会话当缺省值
  const focusOnThisHost = !defaultSessionId || sessionKeyToServerId(defaultSessionId) === serverId
  const focusDirectory = focusOnThisHost ? defaultDirectory : ''

  const sessions = useSessions({ serverId, pageSize: 200 })

  /** projectID → 该项目的一个目录(用于派生项目名与运行目录) */
  const projectDirectoryById = useMemo(() => {
    const map = new Map<string, string>()
    for (const session of sessions.sessions) {
      if (session.projectID && session.directory && !map.has(session.projectID)) {
        map.set(session.projectID, session.directory)
      }
    }
    for (const item of state.items) {
      if (item.projectID && item.directory && !map.has(item.projectID)) {
        map.set(item.projectID, item.directory)
      }
    }
    return map
  }, [sessions.sessions, state.items])

  const projectLabel = useMemo(() => {
    return (id: string): string => {
      if (!id) return t('automations.unknownProject')
      const directory = projectDirectoryById.get(id)
      return (directory && getDirectoryName(directory)) || id
    }
  }, [projectDirectoryById, t])

  /** 项目选项:主机上的会话项目 ∪ 任务里出现过的项目 */
  const projectOptions = useMemo(() => {
    const ids = new Set<string>()
    for (const session of sessions.sessions) if (session.projectID) ids.add(session.projectID)
    for (const item of state.items) if (item.projectID) ids.add(item.projectID)
    return [...ids]
  }, [sessions.sessions, state.items])

  /** 缺省项目:焦点目录的所属项目 → 第一个可用项目 → 全部项目 */
  const defaultProjectId = useMemo(() => {
    if (focusDirectory) {
      const byDir = sessions.sessions.find(session => isSameDirectory(session.directory, focusDirectory))
      if (byDir?.projectID) return byDir.projectID
    }
    return projectOptions[0] ?? ALL_PROJECTS
  }, [focusDirectory, sessions.sessions, projectOptions])

  const selectedProjectId = pickedProjectId ?? defaultProjectId
  const projectDirectory =
    selectedProjectId === ALL_PROJECTS ? focusDirectory : projectDirectoryById.get(selectedProjectId) ?? focusDirectory

  const visibleItems = useMemo(
    () =>
      selectedProjectId === ALL_PROJECTS
        ? state.items
        : state.items.filter(item => item.projectID === selectedProjectId),
    [state.items, selectedProjectId],
  )

  useEffect(() => {
    void automationStore.refresh(serverId, {})
  }, [serverId])

  useEffect(() => {
    const timer = window.setInterval(() => {
      void automationStore.refresh(serverId, {})
    }, POLL_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [serverId])

  /** 可选目标会话:选定项目下该主机的会话;全部项目下用全部会话 */
  const projectSessions = useMemo(() => {
    if (selectedProjectId === ALL_PROJECTS) return sessions.sessions
    return sessions.sessions.filter(session => session.projectID === selectedProjectId)
  }, [sessions.sessions, selectedProjectId])

  const targetSessionId = useMemo(() => {
    if (pickedSessionId && projectSessions.some(session => session.id === pickedSessionId)) {
      return pickedSessionId
    }
    const fromFocus = focusOnThisHost && defaultSessionId ? sessionKeyToSessionId(defaultSessionId) : ''
    if (fromFocus && projectSessions.some(session => session.id === fromFocus)) return fromFocus
    return projectSessions[0]?.id ?? ''
  }, [pickedSessionId, projectSessions, focusOnThisHost, defaultSessionId])

  const targetSession = projectSessions.find(session => session.id === targetSessionId)
  const runDirectory = (targetSession?.directory ?? projectDirectory) || undefined

  const runAction = async (id: string, action: () => Promise<unknown>) => {
    setError(null)
    setBusyId(id)
    try {
      await action()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusyId(null)
    }
  }

  const save = async () => {
    if (!draft) return
    const action = buildAction(draft)
    const invalid = validateDraft(draft, targetSessionId)
    if (invalid || !action) {
      setError(invalid ?? '请填写完整')
      return
    }
    setError(null)
    const input = {
      sessionID: targetSessionId || undefined,
      directory: runDirectory,
      name: draft.name.trim(),
      trigger: buildTrigger(draft),
      action,
    }
    try {
      /**
       * 服务端没有「更新」接口,编辑只能「新建一条 + 删除旧的」。
       * 先建后删:建失败时旧任务原样保留,不会丢。
       */
      const previousId = draft.editId
      await automationStore.create(serverId, input)
      if (previousId) {
        try {
          await automationStore.remove(serverId, previousId)
        } catch (e) {
          setError(errorText(e))
          return
        }
      }
      setDraft(null)
    } catch (e) {
      setError(errorText(e))
    }
  }

  const openEdit = (item: AutomationInfo) => {
    const next = draftFromInfo(item)
    if (!next) return
    setError(null)
    if (item.projectID) setPickedProjectId(item.projectID)
    setPickedSessionId(targetSessionOf(item))
    setDraft(next)
  }

  const statusLabel = (status: AutomationInfo['status']) =>
    t(`automations.status_${status}` as const, { defaultValue: status })

  const showProjectColumn = selectedProjectId === ALL_PROJECTS

  return (
    <div className="h-full overflow-y-auto custom-scrollbar">
      <div className="flex w-full flex-col gap-3.5 p-4 md:p-5">
        <p className="text-ui-xs leading-relaxed text-text-400">
          {t('automations.serverHint', {
            defaultValue: '任务由 OpenCode 服务端调度,关闭页面或客户端后仍会按时触发。该能力为实验性接口。',
          })}
        </p>

        {state.status === 'unsupported' ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-edge-muted bg-text-100/[0.025] px-3.5 py-2.5 text-ui-caption text-text-300">
            <AlertCircleIcon size={15} className="mt-0.5 shrink-0 text-text-400" />
            <span>
              {t('automations.unsupported', {
                defaultValue: '当前服务器不支持自动化任务,或该目录已在配置中关闭(automations: false)。',
              })}
            </span>
          </div>
        ) : null}

        {error ? (
          <div className="flex items-start gap-2 rounded-xl border border-danger-100/25 bg-danger-100/[0.07] px-3.5 py-2.5 text-ui-caption text-danger-100">
            <AlertCircleIcon size={15} className="mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}

        {draft ? (
          <AutomationEditor
            draft={draft}
            sessions={projectSessions}
            targetSessionId={targetSessionId}
            directory={runDirectory ?? ''}
            projectLabel={selectedProjectId === ALL_PROJECTS ? t('automations.allProjects') : projectLabel(selectedProjectId)}
            onChange={setDraft}
            onSessionChange={setPickedSessionId}
            onCancel={() => {
              setDraft(null)
              setError(null)
            }}
            onSave={save}
          />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                {projectOptions.length > 0 ? (
                  <Select value={selectedProjectId} onValueChange={setPickedProjectId}>
                    <SelectTrigger className="h-7 w-[220px] max-w-full px-2.5 text-ui-xs">
                      <span className="flex min-w-0 items-center gap-1.5 truncate">
                        <FolderIcon size={13} className="shrink-0 text-text-400" />
                        <SelectValue />
                      </span>
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectItem value={ALL_PROJECTS}>{t('automations.allProjects')}</SelectItem>
                      {projectOptions.map(id => (
                        <SelectItem key={id} value={id}>
                          {projectLabel(id)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
                <Button
                  variant="outline"
                  size="md"
                  onClick={() => {
                    setError(null)
                    void automationStore.refresh(serverId, {})
                  }}
                  disabled={state.status === 'loading'}
                >
                  <RetryIcon size={13} className={state.status === 'loading' ? 'animate-spin' : undefined} />
                  <span>{t('automations.refresh', { defaultValue: '刷新' })}</span>
                </Button>
              </div>
              <Button
                variant="primary"
                size="md"
                onClick={() => {
                  setError(null)
                  setDraft(emptyDraft())
                }}
              >
                <PlusIcon size={13} />
                <span>{t('automations.new', { defaultValue: '新建自动化' })}</span>
              </Button>
            </div>

            {visibleItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-edge-muted bg-text-100/[0.015] px-4 py-12">
                {state.status === 'loading' ? (
                  <Spinner size="sm" tone="muted" />
                ) : (
                  <span className="flex size-9 items-center justify-center rounded-lg border border-edge-muted/70 bg-text-100/[0.03] text-text-400">
                    <AutomationIcon size={18} />
                  </span>
                )}
                <p className="text-center text-ui-caption text-text-400">
                  {state.status === 'loading'
                    ? t('automations.loading', { defaultValue: '加载中…' })
                    : t('automations.empty', { defaultValue: '还没有自动化任务' })}
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-edge-muted bg-bg-000/35 shadow-[inset_0_1px_0_hsl(var(--always-white)/0.03)] custom-scrollbar">
                <table className="w-full min-w-[900px] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-edge-muted bg-text-100/[0.025] text-[11px] uppercase tracking-wider text-text-400/90">
                      <th className="px-3.5 py-2.5 font-medium">{t('automations.name', { defaultValue: '名称' })}</th>
                      <th className="px-3.5 py-2.5 font-medium">{t('automations.id', { defaultValue: 'ID' })}</th>
                      {showProjectColumn ? (
                        <th className="px-3.5 py-2.5 font-medium">{t('automations.project', { defaultValue: '项目' })}</th>
                      ) : null}
                      <th className="px-3.5 py-2.5 font-medium">{t('automations.trigger', { defaultValue: '触发' })}</th>
                      <th className="px-3.5 py-2.5 font-medium">{t('automations.nextDueAt', { defaultValue: '下次' })}</th>
                      <th className="px-3.5 py-2.5 font-medium">{t('automations.runCount', { defaultValue: '已运行' })}</th>
                      <th className="px-3.5 py-2.5 font-medium">{t('automations.status', { defaultValue: '状态' })}</th>
                      <th className="px-3.5 py-2.5 text-right font-medium">{t('automations.actions', { defaultValue: '操作' })}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleItems.map(item => {
                      const busy = busyId === item.id
                      const statusPillClass =
                        item.status === 'active'
                          ? 'bg-success-100/12 text-success-100'
                          : item.status === 'paused'
                            ? 'bg-warning-100/12 text-warning-100'
                            : 'bg-text-100/[0.06] text-text-400'
                      const statusDotClass =
                        item.status === 'active'
                          ? 'bg-success-100'
                          : item.status === 'paused'
                            ? 'bg-warning-100'
                            : 'bg-text-400'
                      return (
                        <tr
                          key={item.id}
                          className="border-b border-edge-muted/60 last:border-b-0 transition-colors duration-150 hover:bg-hover/70"
                        >
                          <td className="max-w-[260px] px-3.5 py-2.5 align-middle">
                            <div className="truncate text-ui-caption font-medium text-text-100" title={item.name}>
                              {item.name}
                            </div>
                            <div
                              className="mt-0.5 truncate font-mono text-[11px] text-text-400"
                              title={actionLabel(item.action)}
                            >
                              {actionLabel(item.action)}
                            </div>
                          </td>
                          <td className="px-3.5 py-2.5 align-middle">
                            <div className="flex items-center gap-1">
                              <code
                                className="min-w-0 max-w-[180px] truncate rounded-md bg-text-100/[0.045] px-1.5 py-0.5 font-mono text-[11px] text-text-400"
                                title={item.id}
                              >
                                {item.id}
                              </code>
                              <CopyButton text={item.id} position="static" className="shrink-0" />
                            </div>
                          </td>
                          {showProjectColumn ? (
                            <td className="px-3.5 py-2.5 align-middle text-ui-caption text-text-300">
                              {projectLabel(item.projectID)}
                            </td>
                          ) : null}
                          <td className="px-3.5 py-2.5 align-middle font-mono text-ui-xs text-text-300">
                            {triggerLabel(item.trigger, i18n.language)}
                          </td>
                          <td className="px-3.5 py-2.5 align-middle whitespace-nowrap tabular-nums text-ui-caption text-text-300">
                            {formatTime(item.nextDueAt)}
                          </td>
                          <td className="px-3.5 py-2.5 align-middle tabular-nums text-ui-caption text-text-300">
                            <div>{item.runCount}</div>
                            {item.lastOutcome ? (
                              <div className="text-[11px] text-text-400">
                                {t('automations.lastOutcome', { defaultValue: '上次' })}: {item.lastOutcome}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-3.5 py-2.5 align-middle">
                            <span
                              className={cn(
                                'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap',
                                statusPillClass,
                              )}
                            >
                              <span className={cn('size-1.5 rounded-full shrink-0', statusDotClass)} aria-hidden="true" />
                              {statusLabel(item.status)}
                            </span>
                          </td>
                          <td className="px-3.5 py-2.5 align-middle">
                            <div className="flex items-center justify-end gap-1">
                              {item.status === 'active' ? (
                                <IconButton
                                  size="sm"
                                  className="rounded-md"
                                  disabled={busy}
                                  aria-label={t('automations.pause', { defaultValue: '暂停' })}
                                  title={t('automations.pause', { defaultValue: '暂停' })}
                                  onClick={() => void runAction(item.id, () => automationStore.pause(serverId, item.id))}
                                >
                                  <PauseIcon size={13} />
                                </IconButton>
                              ) : null}
                              {item.status === 'paused' ? (
                                <IconButton
                                  size="sm"
                                  className="rounded-md"
                                  disabled={busy}
                                  aria-label={t('automations.resume', { defaultValue: '恢复' })}
                                  title={t('automations.resume', { defaultValue: '恢复' })}
                                  onClick={() => void runAction(item.id, () => automationStore.resume(serverId, item.id))}
                                >
                                  <PlayIcon size={13} />
                                </IconButton>
                              ) : null}
                              {canEdit(item) ? (
                                <IconButton
                                  size="sm"
                                  className="rounded-md"
                                  disabled={busy}
                                  aria-label={t('automations.edit', { defaultValue: '编辑' })}
                                  title={t('automations.edit', { defaultValue: '编辑' })}
                                  onClick={() => openEdit(item)}
                                >
                                  <PencilIcon size={13} />
                                </IconButton>
                              ) : null}
                              {confirmingId === item.id ? (
                                <>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    disabled={busy}
                                    onClick={() => setConfirmingId(null)}
                                  >
                                    {t('common:cancel', { defaultValue: '取消' })}
                                  </Button>
                                  <Button
                                    variant="danger"
                                    size="sm"
                                    disabled={busy}
                                    onClick={() => {
                                      setConfirmingId(null)
                                      void runAction(item.id, () => automationStore.remove(serverId, item.id))
                                    }}
                                  >
                                    {t('automations.confirmDelete', { defaultValue: '确认删除' })}
                                  </Button>
                                </>
                              ) : (
                                <IconButton
                                  size="sm"
                                  variant="danger"
                                  className="rounded-md"
                                  disabled={busy}
                                  aria-label={t('common:delete', { defaultValue: '删除' })}
                                  title={t('common:delete', { defaultValue: '删除' })}
                                  onClick={() => setConfirmingId(item.id)}
                                >
                                  <TrashIcon size={13} />
                                </IconButton>
                              )}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function AutomationEditor({
  draft,
  sessions,
  targetSessionId,
  directory,
  projectLabel,
  onChange,
  onSessionChange,
  onCancel,
  onSave,
}: {
  draft: AutomationDraft
  sessions: Array<{ id: string; title?: string }>
  targetSessionId: string
  directory: string
  projectLabel: string
  onChange: (draft: AutomationDraft) => void
  onSessionChange: (sessionId: string) => void
  onCancel: () => void
  onSave: () => void
}) {
  const { t } = useTranslation(['settings', 'common'])
  const patch = (value: Partial<AutomationDraft>) => onChange({ ...draft, ...value })

  return (
    <div className="mx-auto flex w-full max-w-[680px] flex-col overflow-hidden rounded-xl border border-edge-muted bg-bg-000/35 shadow-[inset_0_1px_0_hsl(var(--always-white)/0.04)]">
      <div className="flex items-center justify-between gap-2 border-b border-edge-muted bg-text-100/[0.02] px-4 py-3">
        <h3 className="text-ui-sm font-semibold text-text-100">
          {draft.editId ? t('automations.edit', { defaultValue: '编辑' }) : t('automations.new', { defaultValue: '新建自动化' })}
        </h3>
        <span className="inline-flex max-w-[220px] items-center gap-1 rounded-md bg-text-100/[0.05] px-2 py-0.5 text-[11px] font-medium text-text-300">
          <FolderIcon size={12} className="shrink-0 text-text-400" />
          <span className="truncate">{projectLabel}</span>
        </span>
      </div>

      <div className="flex flex-col gap-4 p-4">
        <label className="flex flex-col gap-1.5">
          <span className="text-ui-xs font-medium text-text-300">{t('automations.name', { defaultValue: '名称' })}</span>
          <Input value={draft.name} onChange={e => patch({ name: e.target.value })} />
        </label>

        <div className="flex flex-col gap-1.5">
          <span className="text-ui-xs font-medium text-text-300">
            {t('automations.targetSession', { defaultValue: '目标会话' })}
          </span>
          {sessions.length === 0 ? (
            <div className="rounded-lg border border-warning-100/25 bg-warning-100/[0.07] px-3 py-2 text-ui-xs text-warning-100">
              {t('automations.noSessions', {
                defaultValue: '该目录下还没有会话:请先打开或新建一个会话,再创建自动化。',
              })}
            </div>
          ) : (
            <Select value={targetSessionId} onValueChange={onSessionChange}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {sessions.map(session => (
                  <SelectItem key={session.id} value={session.id}>
                    {session.title || session.id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-ui-xs font-medium text-text-300">{t('automations.trigger', { defaultValue: '触发方式' })}</span>
          <Select value={draft.triggerType} onValueChange={value => patch({ triggerType: value as TriggerType })}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="at">{t('automations.triggerAt', { defaultValue: '指定时间(一次)' })}</SelectItem>
              <SelectItem value="every">{t('automations.triggerEvery', { defaultValue: '固定间隔' })}</SelectItem>
              <SelectItem value="cron">{t('automations.triggerCron', { defaultValue: 'Cron 表达式' })}</SelectItem>
            </SelectContent>
          </Select>

          {draft.triggerType === 'at' ? (
            <Input type="datetime-local" value={draft.at} onChange={e => patch({ at: e.target.value })} />
          ) : null}

          {draft.triggerType === 'every' ? (
            <div className="grid grid-cols-[1fr_120px] gap-2">
              <Input
                type="number"
                min={1}
                value={draft.everyAmount}
                onChange={e => patch({ everyAmount: e.target.value })}
              />
              <Select value={draft.everyUnit} onValueChange={value => patch({ everyUnit: value as EveryUnit })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="seconds">{t('automations.unitSeconds', { defaultValue: '秒' })}</SelectItem>
                  <SelectItem value="minutes">{t('automations.unitMinutes', { defaultValue: '分钟' })}</SelectItem>
                  <SelectItem value="hours">{t('automations.unitHours', { defaultValue: '小时' })}</SelectItem>
                  <SelectItem value="days">{t('automations.unitDays', { defaultValue: '天' })}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          ) : null}

          {draft.triggerType === 'cron' ? (
            <Input
              value={draft.cron}
              placeholder="0 9 * * 1-5"
              className="font-mono"
              onChange={e => patch({ cron: e.target.value })}
            />
          ) : null}
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-ui-xs font-medium text-text-300">{t('automations.action', { defaultValue: '执行动作' })}</span>
          <Select value={draft.actionType} onValueChange={value => patch({ actionType: value as ActionType })}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="prompt">{t('automations.actionPrompt', { defaultValue: '发送 Prompt' })}</SelectItem>
              <SelectItem value="shell">{t('automations.actionShell', { defaultValue: '执行 Shell 命令' })}</SelectItem>
              <SelectItem value="code">{t('automations.actionCode', { defaultValue: '运行 Code Mode 脚本' })}</SelectItem>
            </SelectContent>
          </Select>

          {draft.actionType === 'prompt' ? (
            <Textarea
              value={draft.prompt}
              rows={4}
              placeholder={t('automations.promptPlaceholder', {
                defaultValue: '给目标会话的完整指令,不依赖当前对话上下文',
              })}
              onChange={e => patch({ prompt: e.target.value })}
            />
          ) : null}

          {draft.actionType === 'shell' ? (
            <Input
              value={draft.command}
              placeholder="npm run build"
              className="font-mono"
              onChange={e => patch({ command: e.target.value })}
            />
          ) : null}

          {draft.actionType === 'code' ? (
            <Textarea
              value={draft.code}
              rows={5}
              placeholder={'return { send: { prompt: "..." } }'}
              className="font-mono"
              onChange={e => patch({ code: e.target.value })}
            />
          ) : null}
        </div>

        <div className="flex flex-col gap-1 rounded-lg border border-edge-muted/60 bg-text-100/[0.025] px-3 py-2 text-ui-xs text-text-400">
          <span>
            {t('automations.project', { defaultValue: '项目' })}: <span className="text-text-300">{projectLabel}</span>
          </span>
          <span className="truncate" title={directory || undefined}>
            {t('automations.directory', { defaultValue: '运行目录' })}:{' '}
            <span className="font-mono text-text-300">{directory || '-'}</span>
          </span>
        </div>

        {!targetSessionId ? (
          <div className="rounded-lg border border-warning-100/25 bg-warning-100/[0.07] px-3 py-2 text-ui-xs text-warning-100">
            {t('automations.sessionRequired', {
              defaultValue: '请选择目标会话:服务端需要会话作为创建者与投递目标。',
            })}
          </div>
        ) : null}

        {draft.editId ? (
          <div className="rounded-lg border border-warning-100/25 bg-warning-100/[0.07] px-3 py-2 text-ui-xs text-warning-100">
            {t('automations.editHint', {
              defaultValue: '服务端不支持原地更新,保存会用新任务替换旧任务(运行次数会重置)。',
            })}
          </div>
        ) : null}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-edge-muted bg-text-100/[0.015] px-4 py-3">
        <Button variant="ghost" size="md" onClick={onCancel}>
          {t('common:cancel', { defaultValue: '取消' })}
        </Button>
        <Button variant="primary" size="md" onClick={onSave} disabled={!targetSessionId}>
          {t('common:save', { defaultValue: '保存' })}
        </Button>
      </div>
    </div>
  )
}
