import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckIcon, PlusIcon, ShieldIcon } from '../../../components/Icons'
import { HintTooltip, NativeTooltip, Popover, PopoverContent, PopoverTrigger } from '../../../components/ui'
import { HarnessIcon } from '../../../components/HarnessIcon'
import { ModelSelector, type ModelSelectorHandle } from '../ModelSelector'
import { ContextUsageRing } from '../ContextUsageRing'
import { TodoListIcon } from '../../../components/Icons'
import { useIsMobile } from '../../../hooks'
import { useInputCapabilities } from '../../../hooks/useInputCapabilities'
import { cn } from '../../../utils/cn'
import { interactive } from '../../../utils/interaction'
import type { ModelInfo } from '../../../api'

interface InputToolbarProps {
  variants?: string[]
  selectedVariant?: string
  onVariantChange?: (variant: string | undefined) => void

  /** 发送中：禁用选择器与入口，避免中途改模型/打开菜单 */
  isSending?: boolean

  // Model selection（工具栏右侧入口，与上下文圆环并排）
  models?: ModelInfo[]
  selectedModelKey?: string | null
  onModelChange?: (modelKey: string, model: ModelInfo) => void
  modelsLoading?: boolean
  modelsError?: string | null
  allModelsHidden?: boolean
  onShowAllModels?: () => void
  // 输入框容器 ref，用于约束菜单边界
  inputContainerRef?: React.RefObject<HTMLDivElement | null>
  modelSelectorRef?: React.RefObject<ModelSelectorHandle | null>
  /** 模型菜单开合:菜单打开时抑制输入框滚动收起 */
  onModelMenuOpenChange?: (open: boolean) => void
  /** 菜单打开且无可用模型时补拉一次 */
  onRequestModels?: () => void | Promise<unknown>
  /** 是否显示上下文占用圆环（会话态显示，欢迎页隐藏） */
  showContextRing?: boolean
  /** 当前模型上下文窗口上限 */
  contextLimit?: number
  /** 当前模型最大输出 token 数（mcode 压缩触发线按它预留） */
  modelOutputLimit?: number
  /** 计划模式开关（仅 mcode 显示） */
  showPlanMode?: boolean
  planMode?: boolean
  planModeArmed?: boolean
  onTogglePlanMode?: () => void
  /** 当前 pane 绑定的服务器 id（压缩阈值按服务器读写配置） */
  serverId?: string
  /** 新建对话时可选的主机 harness 列表 */
  harnessOptions?: Array<{ serverId: string; harness: string; label: string }>
  onHarnessChange?: (serverId: string) => void
  /** 左侧加号入口：打开斜杠命令框 */
  slashMenuOpen?: boolean
  onToggleSlashMenu?: () => void
  /** 触发会话上下文压缩（/compact） */
  onCompact?: () => void
  /** 压缩按钮禁用态（流式生成/禁用输入时） */
  compactDisabled?: boolean
  /** 当前 harness 是否支持权限管理器 */
  showPermissionManager?: boolean
  permissionManagerOpen?: boolean
  permissionMode?: string
  onTogglePermissionManager?: () => void
}

export function InputToolbar({
  variants = [],
  selectedVariant,
  onVariantChange,
  isSending = false,
  models = [],
  selectedModelKey = null,
  onModelChange,
  modelsLoading = false,
  modelsError = null,
  allModelsHidden = false,
  onShowAllModels,
  inputContainerRef,
  modelSelectorRef,
  onModelMenuOpenChange,
  onRequestModels,
  showContextRing = false,
  contextLimit = 0,
  modelOutputLimit = 0,
  showPlanMode = false,
  planMode = false,
  planModeArmed = false,
  onTogglePlanMode,
  serverId,
  harnessOptions,
  onHarnessChange,
  slashMenuOpen = false,
  onToggleSlashMenu,
  onCompact,
  compactDisabled = false,
  showPermissionManager = false,
  permissionManagerOpen = false,
  permissionMode,
  onTogglePermissionManager,
}: InputToolbarProps) {
  const { t } = useTranslation(['chat', 'common'])
  const isMobile = useIsMobile()
  const { preferTouchUi } = useInputCapabilities()
  // 触摸设备（含横屏手机 / 平板）都隐藏 harness 图标，不只按屏幕宽度判断。
  const touchUi = isMobile || preferTouchUi
  const controlsDisabled = isSending
  const [harnessOpen, setHarnessOpen] = useState(false)

  const currentHarness = useMemo(() => {
    if (!harnessOptions || harnessOptions.length === 0) return undefined
    return harnessOptions.find(option => option.serverId === serverId) ?? harnessOptions[0]
  }, [harnessOptions, serverId])
  const showHarnessPicker = Boolean(harnessOptions && harnessOptions.length > 1 && onHarnessChange && currentHarness)
  const harnessTitle = currentHarness?.label ?? t('inputToolbar.harness')

  const handleSelectHarness = useCallback(
    (nextServerId: string) => {
      onHarnessChange?.(nextServerId)
      setHarnessOpen(false)
    },
    [onHarnessChange],
  )

  return (
    // 右侧留出 ChatFab 的位置（FAB 绝对定位在输入框右下角）。用 .input-toolbar
    // 计算留白：right + FAB 尺寸 + 8px 间隙，触屏下 FAB 放大也自动跟随。
    <div className="input-toolbar flex items-center justify-between gap-1 pl-2 pb-2 relative">
      {/* 左侧：模型选择器；桌面端追加 harness 图标（触摸设备隐藏）。 */}
      <div className="flex items-center min-w-0 gap-1">
        {onModelChange && (
          <div className="min-w-0">
            <ModelSelector
              ref={modelSelectorRef}
              models={models}
              selectedModelKey={selectedModelKey}
              onSelect={onModelChange}
              isLoading={modelsLoading}
              position="top"
              trigger="toolbar"
              constrainToRef={inputContainerRef}
              variants={variants}
              selectedVariant={selectedVariant}
              onVariantChange={onVariantChange}
              onMenuOpenChange={onModelMenuOpenChange}
              onRequestModels={onRequestModels}
              fallbackContextLimit={contextLimit}
              error={modelsError}
              allModelsHidden={allModelsHidden}
              onShowAllModels={onShowAllModels}
            />
          </div>
        )}

        {!touchUi &&
          (showHarnessPicker && currentHarness ? (
            <Popover open={harnessOpen} onOpenChange={setHarnessOpen}>
              <HintTooltip title={currentHarness.label} openOnFocus={false}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    data-harness-selector
                    data-icon-button
                    disabled={controlsDisabled}
                    aria-expanded={harnessOpen}
                    aria-label={`${t('inputToolbar.harness')}: ${currentHarness.label}`}
                    className={cn(
                      'flex h-7 w-7 shrink-0 items-center justify-center rounded-composer-control text-text-400 transition-colors hover:bg-hover hover:text-text-100 active:bg-selected disabled:cursor-not-allowed disabled:opacity-50',
                      interactive.subtle,
                    )}
                  >
                    <HarnessIcon harness={currentHarness.harness} size={15} />
                  </button>
                </PopoverTrigger>
              </HintTooltip>
              <PopoverContent
                align="start"
                side="top"
                className="w-56 rounded-xl border border-popover-border bg-menu p-1.5 shadow-floating"
              >
                {harnessOptions?.map(option => {
                  const selected = option.serverId === currentHarness.serverId
                  return (
                    <button
                      key={option.serverId}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => handleSelectHarness(option.serverId)}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-caption text-text-200',
                        interactive.row,
                      )}
                    >
                      <HarnessIcon harness={option.harness} size={14} />
                      <span className="min-w-0 flex-1 truncate">{option.label}</span>
                      {selected && <CheckIcon className="size-3.5 shrink-0 text-success-100" />}
                    </button>
                  )
                })}
              </PopoverContent>
            </Popover>
          ) : (
            <NativeTooltip>
              <span
                data-harness-selector
                data-icon-button
                title={harnessTitle}
                aria-label={harnessTitle}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-composer-control text-text-400"
              >
                <HarnessIcon harness={currentHarness?.harness} serverId={serverId} size={15} />
              </span>
            </NativeTooltip>
          ))}
      </div>

      {/* 右侧：权限 → 上下文圆环 → 附件/命令入口（加号）；发送/停止由最右侧 ChatFab 承担。 */}
      <div className="flex items-center shrink-0 gap-1">
        {showPlanMode && onTogglePlanMode && (
          <NativeTooltip>
            <button
              type="button"
              data-plan-mode-trigger
              data-icon-button
              title={
                planModeArmed
                  ? t('inputToolbar.planModeArmed', { defaultValue: '下一条消息将切换计划模式' })
                  : planMode
                    ? t('inputToolbar.planModeOn', { defaultValue: '计划模式已开启' })
                    : t('inputToolbar.planMode', { defaultValue: '计划模式' })
              }
              aria-label={t('inputToolbar.planMode', { defaultValue: '计划模式' })}
              aria-pressed={planMode}
              onClick={onTogglePlanMode}
              className={cn(
                'flex h-7 w-7 shrink-0 items-center justify-center rounded-composer-control transition-colors',
                planMode
                  ? 'bg-selected text-accent-main-100'
                  : 'text-text-400 hover:bg-hover hover:text-text-100',
                interactive.subtle,
              )}
            >
              <TodoListIcon size={15} />
            </button>
          </NativeTooltip>
        )}

        {showPermissionManager && onTogglePermissionManager && (
          <NativeTooltip>
            <button
              type="button"
              data-permission-manager-trigger
              data-icon-button
              title={t('inputToolbar.permissionManager')}
              aria-label={t('inputToolbar.permissionManager')}
              aria-expanded={permissionManagerOpen}
              onClick={onTogglePermissionManager}
              className={cn(
                'flex h-7 w-7 shrink-0 items-center justify-center rounded-composer-control transition-colors',
                permissionManagerOpen
                  ? 'bg-selected text-text-100'
                  : 'text-text-400 hover:bg-hover hover:text-text-100',
                interactive.subtle,
              )}
            >
              <ShieldIcon size={15} fill={permissionMode === 'allowAll' ? 'currentColor' : 'none'} />
            </button>
          </NativeTooltip>
        )}

        {showContextRing && (
          <ContextUsageRing
            contextLimit={contextLimit}
            modelOutputLimit={modelOutputLimit}
            serverId={serverId}
            onCompact={onCompact}
            compactDisabled={compactDisabled}
          />
        )}

        {onToggleSlashMenu && (
          <NativeTooltip>
            <button
              type="button"
              data-slash-command-trigger
              data-icon-button
              aria-label={t('inputToolbar.openCommands')}
              title={t('inputToolbar.openCommands')}
              aria-expanded={slashMenuOpen}
              disabled={controlsDisabled}
              onClick={onToggleSlashMenu}
              className={cn(
                'flex h-7 w-7 shrink-0 items-center justify-center rounded-composer-control transition-colors disabled:pointer-events-none disabled:opacity-40',
                slashMenuOpen ? 'bg-selected text-text-100' : 'text-text-400 hover:text-text-100',
                interactive.subtle,
              )}
            >
              <PlusIcon size={15} />
            </button>
          </NativeTooltip>
        )}
      </div>
    </div>
  )
}
