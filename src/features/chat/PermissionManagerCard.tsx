import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CloseIcon, PlusIcon, RetryIcon, ShieldIcon, TrashIcon } from '../../components/Icons'
import { NativeTooltip, Spinner, Tooltip } from '../../components/ui'
import { InputDockCard } from './input/InputDockCard'
import { cn } from '../../utils/cn'
import { interactive } from '../../utils/interaction'
import {
  addHarnessPermissionRule,
  getHarnessPermissionPolicy,
  removeHarnessPermissionRule,
  setHarnessPermissionMode,
} from '../../api/permission'
import type {
  HarnessPermissionAction,
  HarnessPermissionPolicy,
  HarnessPermissionRule,
} from '../../api/harness/types'
import { getHarness } from '../../api/harness/registry'

const ACTIONS: HarnessPermissionAction[] = ['allow', 'deny', 'ask']
const MODES = ['ask', 'auto', 'acceptEdits', 'allowAll', 'off'] as const

const ACTION_BADGE_CLASS: Record<HarnessPermissionAction, string> = {
  allow: 'bg-success-100/10 text-success-100',
  deny: 'bg-danger-100/10 text-danger-100',
  ask: 'bg-warning-100/10 text-warning-100',
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface PermissionManagerCardProps {
  serverId?: string
  onClose: () => void
  onPolicyChange?: (policy: HarnessPermissionPolicy | null) => void
}

/**
 * 权限管理器（输入框停靠卡片）。
 *
 * 读写的是 harness 自身的全局权限策略：mcode 为 dataDir/permission.json + config.yaml
 * 的 permissionMode，OpenCode 为全局配置文档的 permission 字段。因此同一 harness 下
 * 已有会话与后续新会话都会立即使用同一套规则。
 */
export function PermissionManagerCard({ serverId, onClose, onPolicyChange }: PermissionManagerCardProps) {
  const { t } = useTranslation(['chat', 'common'])
  const [expanded, setExpanded] = useState(false)
  const [policy, setPolicy] = useState<HarnessPermissionPolicy | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [action, setAction] = useState<HarnessPermissionAction>('allow')
  const [tool, setTool] = useState('')
  const [pattern, setPattern] = useState('')

  const harnessLabel = getHarness(serverId).label

  const load = useCallback(
    async (force = true) => {
      setLoading(true)
      setError(null)
      try {
        const next = await getHarnessPermissionPolicy(serverId, force)
        setPolicy(next)
        onPolicyChange?.(next)
      } catch (err) {
        setError(errorMessage(err))
      } finally {
        setLoading(false)
      }
    },
    [serverId, onPolicyChange],
  )

  useEffect(() => {
    setPolicy(null)
    setError(null)
    setTool('')
    setPattern('')
    setAction('allow')
    void load(true)
  }, [load])

  const handleAdd = async () => {
    const trimmedTool = tool.trim()
    if (!trimmedTool || busy) return
    setBusy('add')
    setError(null)
    try {
      await addHarnessPermissionRule(serverId, {
        action,
        tool: trimmedTool,
        pattern: pattern.trim() || undefined,
      })
      setTool('')
      setPattern('')
      await load(true)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleRemove = async (rule: HarnessPermissionRule) => {
    if (busy) return
    setBusy(rule.id)
    setError(null)
    try {
      await removeHarnessPermissionRule(serverId, rule)
      await load(true)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleMode = async (mode: string) => {
    if (busy || policy?.mode === mode) return
    setBusy(`mode:${mode}`)
    setError(null)
    try {
      await setHarnessPermissionMode(serverId, mode)
      await load(true)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const rules = policy?.rules ?? []

  const renderModeSelector = (className?: string) => {
    if (!policy?.modeEditable) return null
    return (
      <div
        role="group"
        aria-label={t('permissionManager.mode')}
        className={cn('inline-flex items-center rounded-md border border-edge-muted bg-bg-100/60 p-0.5', className)}
        data-permission-manager-modes
      >
        {(policy.modes?.length ? policy.modes : MODES).map(mode => {
          const active = policy.mode === mode
          const pending = busy === `mode:${mode}`
          return (
            <button
              key={mode}
              type="button"
              data-compact
              disabled={Boolean(busy)}
              aria-pressed={active}
              onClick={() => void handleMode(mode)}
              className={cn(
                'inline-flex h-full flex-1 items-center justify-center gap-1 rounded px-1.5 text-ui-xs leading-none transition-colors md:flex-none',
                active ? 'bg-selected text-text-100' : 'text-text-400 hover:text-text-200',
                interactive.disabled,
              )}
            >
              {pending && <Spinner size="xs" />}
              {t(`permissionManager.modes.${mode}`)}
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <InputDockCard
      data-testid="permission-manager"
      rootAttrs={{ 'data-permission-manager': '' }}
      icon={<ShieldIcon size={12} fill={policy?.mode === 'allowAll' ? 'currentColor' : 'none'} />}
      collapsible
      expanded={expanded}
      onToggle={() => setExpanded(prev => !prev)}
      expandLabel={t('permissionManager.expand')}
      collapseLabel={t('permissionManager.collapse')}
      label={
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span className="shrink-0">{t('permissionManager.title')}</span>
          <span className="min-w-0 truncate font-normal text-text-400">
            {t('permissionManager.harnessScope', { harness: harnessLabel })}
          </span>
        </span>
      }
      headerActions={
        <>
          {renderModeSelector('mr-1 hidden h-6 shrink-0 md:inline-flex')}
          <NativeTooltip>
            <button
              type="button"
              onClick={() => void load(true)}
              disabled={loading || Boolean(busy)}
              title={t('permissionManager.refresh')}
              aria-label={t('permissionManager.refresh')}
              className="inline-flex size-6 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-hover hover:text-text-100 active:bg-selected disabled:opacity-40"
            >
              {loading ? <Spinner size="xs" /> : <RetryIcon size={12} />}
            </button>
          </NativeTooltip>
          <NativeTooltip>
            <button
              type="button"
              onClick={onClose}
              title={t('permissionManager.close')}
              aria-label={t('permissionManager.close')}
              className="inline-flex size-6 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-hover hover:text-text-100 active:bg-selected"
            >
              <CloseIcon size={12} />
            </button>
          </NativeTooltip>
        </>
      }
    >
      <div className="flex flex-col gap-2 pt-1" data-permission-manager-body>
        {/* 移动端把模式选块从标题栏挪到内容区，避免窄屏挤压/横向溢出 */}
        {renderModeSelector('flex h-7 w-full md:hidden')}
        {error && (
          <div role="alert" className="rounded-md border border-danger-100/30 bg-danger-bg/50 px-2 py-1.5 text-ui-xs text-danger-100">
            {error}
          </div>
        )}

        <div className="flex max-h-40 flex-col gap-1 overflow-y-auto pr-0.5 custom-scrollbar" data-permission-manager-rules>
          {rules.length === 0 ? (
            <span className="py-1 text-ui-xs text-text-500">{t('permissionManager.empty')}</span>
          ) : (
            rules.map(rule => (
              <div
                key={rule.id}
                className="flex min-w-0 items-center gap-1.5 rounded-md border border-edge-muted/70 bg-bg-100/40 px-1.5 py-1"
              >
                <span
                  className={cn(
                    'shrink-0 rounded px-1 py-0.5 text-ui-xs font-medium leading-none',
                    ACTION_BADGE_CLASS[rule.action],
                  )}
                >
                  {t(`permissionManager.actions.${rule.action}`)}
                </span>
                <span className="shrink-0 max-w-[35%] truncate font-mono text-ui-xs text-text-200">{rule.tool}</span>
                {rule.pattern ? (
                  <Tooltip content={rule.pattern}>
                    <span className="min-w-0 flex-1 truncate font-mono text-ui-xs text-text-400">{rule.pattern}</span>
                  </Tooltip>
                ) : (
                  <span className="min-w-0 flex-1 truncate text-ui-xs text-text-500">
                    {t('permissionManager.wholeTool')}
                  </span>
                )}
                <NativeTooltip>
                  <button
                    type="button"
                    onClick={() => void handleRemove(rule)}
                    disabled={Boolean(busy)}
                    title={t('permissionManager.delete')}
                    aria-label={t('permissionManager.delete')}
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-danger-100/10 hover:text-danger-100 active:bg-selected disabled:opacity-40"
                  >
                    {busy === rule.id ? <Spinner size="xs" /> : <TrashIcon size={12} />}
                  </button>
                </NativeTooltip>
              </div>
            ))
          )}
        </div>

        <div
          className="flex min-w-0 flex-col gap-1.5 border-t border-edge-muted/70 pt-2 md:flex-row md:flex-wrap md:items-center"
          data-permission-manager-add
        >
          <div
            role="group"
            aria-label={t('permissionManager.actionLabel')}
            className="inline-flex h-7 w-full shrink-0 items-center rounded-md border border-edge-muted bg-bg-100/60 p-0.5 md:w-auto"
          >
            {ACTIONS.map(value => (
              <button
                key={value}
                type="button"
                data-compact
                disabled={Boolean(busy)}
                aria-pressed={action === value}
                onClick={() => setAction(value)}
                className={cn(
                  'h-full flex-1 rounded px-1.5 text-ui-xs leading-none transition-colors md:flex-none',
                  action === value
                    ? 'bg-selected text-text-100'
                    : 'text-text-400 hover:text-text-200',
                  interactive.disabled,
                )}
              >
                {t(`permissionManager.actions.${value}`)}
              </button>
            ))}
          </div>
          <input
            value={tool}
            onChange={event => setTool(event.target.value)}
            placeholder={t('permissionManager.toolPlaceholder')}
            disabled={Boolean(busy)}
            className="h-7 w-full min-w-0 rounded-md border border-edge-muted bg-bg-100/60 px-2 font-mono text-ui-xs text-text-200 outline-none placeholder:text-text-500 focus:border-accent-main-100/50 md:w-24 md:flex-1"
          />
          <input
            value={pattern}
            onChange={event => setPattern(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void handleAdd()
              }
            }}
            placeholder={t('permissionManager.patternPlaceholder')}
            disabled={Boolean(busy)}
            className="h-7 w-full min-w-0 rounded-md border border-edge-muted bg-bg-100/60 px-2 font-mono text-ui-xs text-text-200 outline-none placeholder:text-text-500 focus:border-accent-main-100/50 md:min-w-[8rem] md:flex-[2]"
          />
          <button
            type="button"
            onClick={() => void handleAdd()}
            disabled={!tool.trim() || Boolean(busy)}
            className={cn(
              'inline-flex h-7 w-full shrink-0 items-center justify-center gap-1 rounded-md px-2 text-ui-xs font-medium text-accent-main-100 md:w-auto',
              interactive.accent,
              interactive.focusRingCompact,
              interactive.disabled,
            )}
          >
            {busy === 'add' ? <Spinner size="xs" /> : <PlusIcon size={12} />}
            {t('permissionManager.add')}
          </button>
        </div>
      </div>
    </InputDockCard>
  )
}

interface PermissionManagerDockProps {
  open: boolean
  serverId?: string
  onClose: () => void
  onPolicyChange?: (policy: HarnessPermissionPolicy | null) => void
}

/** 权限管理器挂载/卸载时的平滑高度过渡，避免点击工具栏盾牌时托盘高度硬跳。 */
export function PermissionManagerDock({ open, serverId, onClose, onPolicyChange }: PermissionManagerDockProps) {
  const [mounted, setMounted] = useState(open)
  const [visible, setVisible] = useState(open)

  useEffect(() => {
    if (open) {
      let raf2 = 0
      const raf1 = requestAnimationFrame(() => {
        setMounted(true)
        raf2 = requestAnimationFrame(() => setVisible(true))
      })
      return () => {
        cancelAnimationFrame(raf1)
        cancelAnimationFrame(raf2)
      }
    }
    const raf = requestAnimationFrame(() => setVisible(false))
    const timer = window.setTimeout(() => setMounted(false), 220)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [open])

  if (!mounted) return null

  return (
    <div
      className={cn(
        'grid w-full transition-[grid-template-rows] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
        visible ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]',
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <PermissionManagerCard serverId={serverId} onClose={onClose} onPolicyChange={onPolicyChange} />
      </div>
    </div>
  )
}
