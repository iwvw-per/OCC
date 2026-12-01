// ============================================
// AutomationsDialog — 服务端自动化任务管理
// ============================================
//
// 对接 OpenCode v2 的 /api/experimental/automation:
// 任务由服务端调度,关闭页面/客户端也会按时触发(与旧的纯客户端定时任务不同)。
//
// 说明:
// - 服务端没有 automation 总线事件,这里用「打开时拉取 + 可见时低频轮询 +
//   操作后本地更新」保持列表新鲜。
// - 服务端要求 shell / code 动作有创建会话;prompt 缺省也投递到该会话,
//   因此创建前需要一个当前会话。
// - event 触发只能由「本地会话里的自动化工具」创建(HTTP 无法提供工具调用
//   上下文),所以这里不提供 event 编辑器。

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Dialog } from '../../components/ui/Dialog'
import { Button } from '../../components/ui/Button'
import { Input, Textarea } from '../../components/ui/Input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/Select'
import { ClockIcon, PlusIcon, RetryIcon, TrashIcon } from '../../components/Icons'
import { automationStore, useAutomations } from '../../store/automationStore'
import { serverStore } from '../../store/serverStore'
import type {
  AutomationActionInput,
  AutomationInfo,
  AutomationTrigger,
} from '../../types/domain/automation'

interface AutomationsDialogProps {
  isOpen: boolean
  onClose: () => void
  defaultDirectory: string
  defaultSessionId?: string | null
  serverId?: string
}

type TriggerType = 'at' | 'every' | 'cron'
type ActionType = 'prompt' | 'shell' | 'code'
type EveryUnit = 'seconds' | 'minutes' | 'hours' | 'days'

interface AutomationDraft {
  name: string
  triggerType: TriggerType
  /** datetime-local 的值 */
  at: string
  everyAmount: string
  everyUnit: EveryUnit
  cron: string
  actionType: ActionType
  prompt: string
  command: string
  code: string
}

const UNIT_MS: Record<EveryUnit, number> = {
  seconds: 1000,
  minutes: 60_000,
  hours: 3_600_000,
  days: 86_400_000,
}

/** 服务端约束:prompt/shell 最短 1 分钟,code 最短 15 秒。 */
const MIN_INTERVAL_MS = { prompt: 60_000, shell: 60_000, code: 15_000 } as const

const POLL_INTERVAL_MS = 20_000

function emptyDraft(): AutomationDraft {
  return {
    name: '',
    triggerType: 'every',
    at: '',
    everyAmount: '1',
    everyUnit: 'hours',
    cron: '0 9 * * 1-5',
    actionType: 'prompt',
    prompt: '',
    command: '',
    code: '',
  }
}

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

function buildTrigger(draft: AutomationDraft): AutomationTrigger {
  if (draft.triggerType === 'at') {
    return { type: 'at', at: new Date(draft.at).toISOString() }
  }
  if (draft.triggerType === 'every') {
    return { type: 'every', every: `${draft.everyAmount.trim()} ${draft.everyUnit}` }
  }
  return { type: 'cron', cron: draft.cron.trim() }
}

function buildAction(draft: AutomationDraft): AutomationActionInput | null {
  if (draft.actionType === 'prompt') {
    const prompt = draft.prompt.trim()
    return prompt ? { type: 'prompt', prompt } : null
  }
  if (draft.actionType === 'shell') {
    const command = draft.command.trim()
    return command ? { type: 'shell', command } : null
  }
  const code = draft.code.trim()
  return code ? { type: 'code', code } : null
}

function validateDraft(draft: AutomationDraft, sessionId: string | null | undefined): string | null {
  if (!draft.name.trim()) return '请填写名称'
  if (!buildAction(draft)) return '请填写动作内容'
  if (!sessionId) return '请先打开一个会话:自动化需要会话作为创建者与投递目标'

  if (draft.triggerType === 'at') {
    const at = new Date(draft.at).getTime()
    if (!Number.isFinite(at)) return '请选择执行时间'
    if (at <= Date.now()) return '执行时间必须在未来'
  }
  if (draft.triggerType === 'every') {
    const amount = Number(draft.everyAmount)
    if (!Number.isFinite(amount) || amount <= 0) return '间隔必须是正数'
    const ms = amount * UNIT_MS[draft.everyUnit]
    const min = MIN_INTERVAL_MS[draft.actionType]
    if (ms < min) return `间隔太短:${draft.actionType === 'code' ? '至少 15 秒' : '至少 1 分钟'}`
  }
  if (draft.triggerType === 'cron' && !draft.cron.trim()) return '请填写 cron 表达式'
  return null
}

export function AutomationsDialog({
  isOpen,
  onClose,
  defaultDirectory,
  defaultSessionId,
  serverId,
}: AutomationsDialogProps) {
  const { t, i18n } = useTranslation(['settings', 'common'])
  const typedServerId = serverId ?? serverStore.getActiveServerId()
  const state = useAutomations(typedServerId)
  const [draft, setDraft] = useState<AutomationDraft | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const query = defaultDirectory || undefined

  useEffect(() => {
    if (!isOpen) return
    void automationStore.refresh(typedServerId, { directory: query })
  }, [isOpen, typedServerId, query])

  useEffect(() => {
    if (!isOpen) return
    const timer = window.setInterval(() => {
      void automationStore.refresh(typedServerId, { directory: query })
    }, POLL_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [isOpen, typedServerId, query])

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
    const invalid = validateDraft(draft, defaultSessionId)
    if (invalid || !action || !defaultSessionId) {
      setError(invalid ?? '请填写完整')
      return
    }
    setError(null)
    try {
      await automationStore.create(typedServerId, {
        sessionID: defaultSessionId,
        directory: defaultDirectory || undefined,
        name: draft.name.trim(),
        trigger: buildTrigger(draft),
        action,
      })
      setDraft(null)
    } catch (e) {
      setError(errorText(e))
    }
  }

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={t('automations.title', { defaultValue: '自动化任务' })}
      width={620}
      fullscreenOnMobile
    >
      <div className="flex flex-col gap-4">
        <p className="text-ui-sm text-text-400">
          {t('automations.serverHint', {
            defaultValue: '任务由 OpenCode 服务端调度,关闭页面或客户端后仍会按时触发。该能力为实验性接口。',
          })}
        </p>

        {state.status === 'unsupported' ? (
          <p className="rounded-lg border border-border-200 p-3 text-ui-sm text-text-400">
            {t('automations.unsupported', {
              defaultValue: '当前服务器不支持自动化任务,或该目录已在配置中关闭(automations: false)。',
            })}
          </p>
        ) : null}

        {error ? <p className="text-ui-sm text-danger-100">{error}</p> : null}

        {draft ? (
          <AutomationEditor
            draft={draft}
            sessionId={defaultSessionId}
            directory={defaultDirectory}
            onChange={setDraft}
            onCancel={() => {
              setDraft(null)
              setError(null)
            }}
            onSave={save}
          />
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setError(null)
                  void automationStore.refresh(typedServerId, { directory: query })
                }}
                disabled={state.status === 'loading'}
              >
                <RetryIcon size={14} />
                <span className="ml-1">{t('automations.refresh', { defaultValue: '刷新' })}</span>
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setError(null)
                  setDraft(emptyDraft())
                }}
              >
                <PlusIcon size={14} />
                <span className="ml-1">{t('automations.new', { defaultValue: '新建自动化' })}</span>
              </Button>
            </div>

            {state.items.length === 0 ? (
              <p className="py-6 text-center text-ui-caption text-text-500">
                {state.status === 'loading'
                  ? t('automations.loading', { defaultValue: '加载中…' })
                  : t('automations.empty', { defaultValue: '还没有自动化任务' })}
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {state.items.map(item => {
                  const busy = busyId === item.id
                  return (
                    <div key={item.id} className="flex flex-col gap-2 rounded-lg border border-border-200 p-3">
                      <div className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-ui-caption font-medium text-text-100">
                          {item.name}
                        </span>
                        <span
                          className={
                            item.status === 'active'
                              ? 'text-ui-xs text-success-100'
                              : item.status === 'paused'
                                ? 'text-ui-xs text-warning-100'
                                : 'text-ui-xs text-text-400'
                          }
                        >
                          {t(`automations.status_${item.status}` as const, { defaultValue: item.status })}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-xs text-text-500">
                        <span className="inline-flex items-center gap-1">
                          <ClockIcon size={12} />
                          {triggerLabel(item.trigger, i18n.language)}
                        </span>
                        <span>
                          {t('automations.nextDueAt', { defaultValue: '下次' })}: {formatTime(item.nextDueAt)}
                        </span>
                        <span>
                          {t('automations.runCount', { defaultValue: '已运行' })}: {item.runCount}
                        </span>
                        {item.lastOutcome ? (
                          <span>
                            {t('automations.lastOutcome', { defaultValue: '上次' })}: {item.lastOutcome}
                          </span>
                        ) : null}
                      </div>

                      <div className="truncate text-ui-xs text-text-500">{actionLabel(item.action)}</div>

                      <div className="flex items-center justify-end gap-2">
                        {item.status === 'active' ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            onClick={() => void runAction(item.id, () => automationStore.pause(typedServerId, item.id))}
                          >
                            {t('automations.pause', { defaultValue: '暂停' })}
                          </Button>
                        ) : null}
                        {item.status === 'paused' ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            onClick={() => void runAction(item.id, () => automationStore.resume(typedServerId, item.id))}
                          >
                            {t('automations.resume', { defaultValue: '恢复' })}
                          </Button>
                        ) : null}
                        {confirmingId === item.id ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            onClick={() => {
                              setConfirmingId(null)
                              void runAction(item.id, () => automationStore.remove(typedServerId, item.id))
                            }}
                          >
                            {t('automations.confirmDelete', { defaultValue: '确认删除' })}
                          </Button>
                        ) : (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            onClick={() => setConfirmingId(item.id)}
                          >
                            <TrashIcon size={14} />
                          </Button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}

function AutomationEditor({
  draft,
  sessionId,
  directory,
  onChange,
  onCancel,
  onSave,
}: {
  draft: AutomationDraft
  sessionId?: string | null
  directory: string
  onChange: (draft: AutomationDraft) => void
  onCancel: () => void
  onSave: () => void
}) {
  const { t } = useTranslation(['settings', 'common'])
  const patch = (value: Partial<AutomationDraft>) => onChange({ ...draft, ...value })

  return (
    <div className="flex flex-col gap-3">
      <label className="flex flex-col gap-1">
        <span className="text-ui-sm text-text-400">{t('automations.name', { defaultValue: '名称' })}</span>
        <Input value={draft.name} onChange={e => patch({ name: e.target.value })} />
      </label>

      <div className="flex flex-col gap-2">
        <span className="text-ui-sm text-text-400">{t('automations.trigger', { defaultValue: '触发方式' })}</span>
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
          <div className="flex gap-2">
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
            onChange={e => patch({ cron: e.target.value })}
          />
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-ui-sm text-text-400">{t('automations.action', { defaultValue: '执行动作' })}</span>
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
            rows={3}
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
            onChange={e => patch({ command: e.target.value })}
          />
        ) : null}

        {draft.actionType === 'code' ? (
          <Textarea
            value={draft.code}
            rows={4}
            placeholder={'return { send: { prompt: "..." } }'}
            onChange={e => patch({ code: e.target.value })}
          />
        ) : null}
      </div>

      <div className="flex flex-col gap-1 text-ui-xs text-text-500">
        <span>
          {t('automations.directory', { defaultValue: '运行目录' })}: {directory || '-'}
        </span>
        <span>
          {t('automations.targetSession', { defaultValue: '目标会话' })}: {sessionId || t('automations.noSession', { defaultValue: '未打开会话' })}
        </span>
        {!sessionId ? (
          <span className="text-warning-100">
            {t('automations.sessionRequired', {
              defaultValue: '请先打开一个会话:服务端需要会话作为创建者与投递目标。',
            })}
          </span>
        ) : null}
      </div>

      <div className="flex justify-end gap-2 pt-1">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t('common:cancel', { defaultValue: '取消' })}
        </Button>
        <Button variant="primary" size="sm" onClick={onSave} disabled={!sessionId}>
          {t('common:save', { defaultValue: '保存' })}
        </Button>
      </div>
    </div>
  )
}