/**
 * ModelSelector - 统一模型选择器
 *
 * 单一组件同时服务 PC 端(Header)和移动端(InputToolbar)。
 * 通过 props 控制触发按钮样式、弹出方向等差异。
 *
 * 菜单结构(与 ZCode composer 对齐):
 *   端点行(向右展开子菜单)/ 分隔线 / 当前端点的模型列表 / 分隔线 / 思维强度滑动条
 *
 * 搜索、置顶、上下文长度都已移除:菜单是「按端点切换的短列表」,
 * 而不是需要检索的全局目录。
 */

import { useState, useRef, useEffect, useMemo, useCallback, memo, forwardRef, useImperativeHandle } from 'react'
import { useTranslation } from 'react-i18next'
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PackageIcon,
  SpinnerIcon,
} from '../../components/Icons'
import { DropdownMenu } from '../../components/ui'
import type { ModelInfo } from '../../api'
import { useInputCapabilities } from '../../hooks/useInputCapabilities'
import { getModelKey, groupModelsByProvider, recordModelUsage } from '../../utils/modelUtils'
import { getRecentModelKeys, rememberRecentModel } from '../../utils/recentModels'
import { ModelBrandIcon } from './ModelBrandIcon'

function formatContextLimit(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  if (value >= 1_000_000) {
    const millions = value / 1_000_000
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`
  }
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`
  return String(value)
}

// ============================================
// Public types
// ============================================

export interface ModelSelectorHandle {
  openMenu: () => void
}

const HOVER_CLOSE_DELAY_MS = 160

interface ModelSelectorProps {
  models: ModelInfo[]
  selectedModelKey: string | null
  onSelect: (modelKey: string, model: ModelInfo) => void
  isLoading?: boolean
  disabled?: boolean
  /** 弹出方向 */
  position?: 'bottom' | 'top'
  /** 约束菜单边界的容器 ref */
  constrainToRef?: React.RefObject<HTMLElement | null>
  /** 触发按钮的展示风格 */
  trigger?: 'header' | 'toolbar'
  /** 思维强度(模型变体)选项;存在时与模型选择合并到同一菜单 */
  variants?: string[]
  selectedVariant?: string
  onVariantChange?: (variant: string | undefined) => void
  /** 菜单开合变化:供外部在菜单打开期间抑制输入框滚动收起 */
  onMenuOpenChange?: (open: boolean) => void
  /** 菜单打开且当前没有任何模型时触发一次补拉（断网 / 后台回来等场景） */
  onRequestModels?: () => void
}

// ============================================
// ModelSelector — 统一组件
// ============================================

export const ModelSelector = memo(
  forwardRef<ModelSelectorHandle, ModelSelectorProps>(function ModelSelector(
    {
      models,
      selectedModelKey,
      onSelect,
      isLoading = false,
      disabled = false,
      position = 'bottom',
      constrainToRef,
      trigger = 'header',
      variants = [],
      selectedVariant,
      onVariantChange,
      onMenuOpenChange,
      onRequestModels,
    },
    ref,
  ) {
    const { t } = useTranslation('chat')
    const { preferTouchUi, canHover } = useInputCapabilities()
    const [isOpen, setIsOpen] = useState(false)
    const [highlightedIndex, setHighlightedIndex] = useState(0)
    /** 端点(provider)浏览态:null 表示跟随当前选中模型 */
    const [browseProviderId, setBrowseProviderId] = useState<string | null>(null)
    /** 端点子菜单是否展开 */
    const [endpointsOpen, setEndpointsOpen] = useState(false)
    const [recentKeys, setRecentKeys] = useState<string[]>(() => getRecentModelKeys())
    const [hoveredModelKey, setHoveredModelKey] = useState<string | null>(null)

    const containerRef = useRef<HTMLDivElement>(null)
    const triggerRef = useRef<HTMLButtonElement>(null)
    const listRef = useRef<HTMLDivElement>(null)
    const menuRef = useRef<HTMLDivElement>(null)
    const pendingFocusIndexRef = useRef(0)
    const endpointHoverTimerRef = useRef<number | null>(null)

    const idPrefix = trigger === 'header' ? 'ms-item' : 'ms-tb-item'
    const listboxId = `${idPrefix}-listbox`

    // ---- Derived data ----

    const selectedModel = useMemo(() => {
      if (!selectedModelKey) return null
      return models.find(m => getModelKey(m) === selectedModelKey) ?? null
    }, [models, selectedModelKey])

    /** 全量端点分组,用于端点子菜单 */
    const allProviderGroups = useMemo(() => groupModelsByProvider(models), [models])

    /** 当前端点:优先用户显式选择的,其次当前模型所属端点,最后第一个端点 */
    const activeProviderId = useMemo(() => {
      if (browseProviderId && allProviderGroups.some(g => g.providerId === browseProviderId)) {
        return browseProviderId
      }
      const selectedProviderId = selectedModel?.providerId
      if (selectedProviderId && allProviderGroups.some(g => g.providerId === selectedProviderId)) {
        return selectedProviderId
      }
      return allProviderGroups[0]?.providerId ?? ''
    }, [allProviderGroups, browseProviderId, selectedModel?.providerId])

    const activeProviderGroup = allProviderGroups.find(g => g.providerId === activeProviderId)

    /** 当前端点下的模型列表 */
    const visibleModels = useMemo(
      () => models.filter(model => model.providerId === activeProviderId),
      [activeProviderId, models],
    )

    const recentModels = useMemo(() => {
      if (recentKeys.length === 0) return []
      const byKey = new Map(models.map(model => [getModelKey(model), model]))
      return recentKeys
        .map(key => byKey.get(key))
        .filter((model): model is ModelInfo => !!model && model.providerId === activeProviderId)
    }, [activeProviderId, models, recentKeys])

    const hoveredModel = useMemo(() => {
      if (!hoveredModelKey) return null
      return models.find(model => getModelKey(model) === hoveredModelKey) ?? null
    }, [hoveredModelKey, models])

    // ---- 思维强度档位 ----

    const thoughtLevels = useMemo(() => {
      if (variants.length === 0) return []
      return [
        { value: undefined as string | undefined, label: t('inputToolbar.default') },
        ...variants.map(variant => ({
          value: variant as string | undefined,
          label: variant.charAt(0).toUpperCase() + variant.slice(1),
        })),
      ]
    }, [t, variants])

    const thoughtIndex = Math.max(
      0,
      thoughtLevels.findIndex(level => level.value === selectedVariant),
    )
    // 第一档是「默认」(不指定思维强度),此时填充为空。
    const thoughtFilled = thoughtIndex > 0
    const thoughtProgress = thoughtLevels.length > 1 ? (thoughtIndex / (thoughtLevels.length - 1)) * 100 : 0

    // ---- Open / Close ----

    const closeMenu = useCallback((options?: { focusTrigger?: boolean }) => {
      setIsOpen(false)
      setEndpointsOpen(false)
      setHoveredModelKey(null)
      // 下次打开时回到当前模型所属端点,不保留上次临时浏览的端点。
      setBrowseProviderId(null)
      if (options?.focusTrigger !== false) {
        triggerRef.current?.focus()
      }
    }, [])

    const focusToolbarInput = useCallback(() => {
      if (trigger !== 'toolbar') return
      const container = constrainToRef?.current
      const input = container?.querySelector<HTMLElement>(
        'textarea, input:not([type="file"]):not([disabled]), [contenteditable="true"]',
      )
      input?.focus()
    }, [constrainToRef, trigger])

    const focusRelativeToTrigger = useCallback((direction: 1 | -1) => {
      const currentTrigger = triggerRef.current
      if (!currentTrigger) return

      const focusables = Array.from(
        document.body.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([type="file"]):not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter(element => {
        if (element.closest('[aria-hidden="true"]')) return false
        const style = window.getComputedStyle(element)
        return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'
      })
      const currentIndex = focusables.findIndex(item => item === currentTrigger)
      if (currentIndex === -1) return
      focusables[currentIndex + direction]?.focus()
    }, [])

    const openMenu = useCallback(
      (preferredIndex?: number) => {
        if (disabled || isLoading) return
        // 打开时列表为空就顺手补拉一次：很多「未找到模型」只是上一次拉取
        // 失败后放弃了重试（断网、后台回来），用户重开菜单即可自愈。
        if (models.length === 0) onRequestModels?.()
        setRecentKeys(getRecentModelKeys())
        let targetIndex = 0
        if (typeof preferredIndex === 'number') {
          targetIndex = Math.max(0, Math.min(preferredIndex, visibleModels.length - 1))
        } else if (selectedModelKey) {
          const index = visibleModels.findIndex(m => getModelKey(m) === selectedModelKey)
          if (index !== -1) targetIndex = index
        }
        pendingFocusIndexRef.current = targetIndex
        setHighlightedIndex(targetIndex)
        setIsOpen(true)
      },
      [disabled, isLoading, models.length, onRequestModels, selectedModelKey, visibleModels],
    )

    const cancelEndpointHoverClose = useCallback(() => {
      if (endpointHoverTimerRef.current !== null) {
        window.clearTimeout(endpointHoverTimerRef.current)
        endpointHoverTimerRef.current = null
      }
    }, [])

    const scheduleEndpointHoverClose = useCallback(() => {
      cancelEndpointHoverClose()
      endpointHoverTimerRef.current = window.setTimeout(() => {
        endpointHoverTimerRef.current = null
        setEndpointsOpen(false)
      }, HOVER_CLOSE_DELAY_MS)
    }, [cancelEndpointHoverClose])

    useEffect(() => cancelEndpointHoverClose, [cancelEndpointHoverClose])

    const handleEndpointMouseEnter = useCallback(() => {
      if (!canHover || preferTouchUi) return
      cancelEndpointHoverClose()
      setEndpointsOpen(true)
    }, [canHover, cancelEndpointHoverClose, preferTouchUi])

    const handleEndpointMouseLeave = useCallback(() => {
      if (!canHover || preferTouchUi) return
      scheduleEndpointHoverClose()
    }, [canHover, preferTouchUi, scheduleEndpointHoverClose])

    useImperativeHandle(ref, () => ({ openMenu: () => openMenu() }), [openMenu])

    const focusItemAtIndex = useCallback(
      (index: number) => {
        if (visibleModels.length === 0) return
        const clamped = Math.max(0, Math.min(index, visibleModels.length - 1))
        setHighlightedIndex(clamped)
        const target = document.getElementById(`${idPrefix}-${clamped}`) as HTMLElement | null
        target?.focus()
        target?.scrollIntoView({ block: 'nearest' })
      },
      [idPrefix, visibleModels.length],
    )

    // ---- Select ----

    const handleSelect = useCallback(
      (model: ModelInfo) => {
        const key = getModelKey(model)
        recordModelUsage(model)
        setRecentKeys(rememberRecentModel(key))
        onSelect(key, model)
        closeMenu({ focusTrigger: trigger !== 'toolbar' })
        // 触摸端选完模型不抢焦点:聚焦输入框会直接唤起软键盘。
        if (trigger === 'toolbar' && !preferTouchUi) {
          window.setTimeout(() => {
            focusToolbarInput()
          }, 0)
        }
      },
      [closeMenu, focusToolbarInput, onSelect, preferTouchUi, trigger],
    )

    /**
     * 滑动条拖动时实时切换思维强度。
     *
     * 与「点选项」不同,这里不关闭菜单:拖动过程中每一帧都会回调,
     * 关掉菜单就没法连续调档;关闭交给点击外部 / Escape。
     */
    const handleVariantSliderChange = useCallback(
      (variant: string | undefined) => {
        onVariantChange?.(variant)
      },
      [onVariantChange],
    )

    const handleSelectEndpoint = useCallback((providerId: string) => {
      setBrowseProviderId(providerId)
      setEndpointsOpen(false)
      setHighlightedIndex(0)
    }, [])

    // ---- Keyboard navigation ----

    const handleItemKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
        e.stopPropagation()

        switch (e.key) {
          case 'ArrowDown':
            e.preventDefault()
            focusItemAtIndex(index >= visibleModels.length - 1 ? 0 : index + 1)
            break
          case 'ArrowUp':
            e.preventDefault()
            focusItemAtIndex(index <= 0 ? visibleModels.length - 1 : index - 1)
            break
          case 'Home':
            e.preventDefault()
            focusItemAtIndex(0)
            break
          case 'End':
            e.preventDefault()
            focusItemAtIndex(visibleModels.length - 1)
            break
          case 'Escape':
            e.preventDefault()
            closeMenu()
            break
          case 'Tab':
            e.preventDefault()
            closeMenu({ focusTrigger: false })
            window.setTimeout(() => {
              focusRelativeToTrigger(e.shiftKey ? -1 : 1)
            }, 0)
            break
          case 'Enter':
          case ' ':
            e.preventDefault()
            handleSelect(visibleModels[index])
            break
        }
      },
      [closeMenu, focusItemAtIndex, focusRelativeToTrigger, handleSelect, visibleModels],
    )

    // ---- Side effects ----

    useEffect(() => {
      onMenuOpenChange?.(isOpen)
    }, [isOpen, onMenuOpenChange])

    useEffect(() => {
      if (!isOpen) return
      // 触摸端不自动聚焦列表项:避免用户点开菜单就被焦点环和软键盘打断。
      if (preferTouchUi) return
      const timerId = window.setTimeout(() => {
        focusItemAtIndex(pendingFocusIndexRef.current)
      }, 50)
      return () => clearTimeout(timerId)
    }, [isOpen, preferTouchUi, focusItemAtIndex])

    useEffect(() => {
      if (!isOpen) return
      const handleClickOutside = (e: MouseEvent) => {
        const target = e.target as Node
        if (containerRef.current && !containerRef.current.contains(target) && !menuRef.current?.contains(target)) {
          closeMenu()
        }
      }
      document.addEventListener('mousedown', handleClickOutside)
      return () => document.removeEventListener('mousedown', handleClickOutside)
    }, [closeMenu, isOpen])

    useEffect(() => {
      if (!isOpen) return
      const handleEsc = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        e.stopPropagation()
        // 端点子菜单先收起,再按一次才关菜单。
        if (endpointsOpen) {
          setEndpointsOpen(false)
          return
        }
        closeMenu()
      }
      document.addEventListener('keydown', handleEsc, { capture: true })
      return () => document.removeEventListener('keydown', handleEsc, { capture: true })
    }, [closeMenu, endpointsOpen, isOpen])

    useEffect(() => {
      if (!isOpen) return
      requestAnimationFrame(() => {
        document.getElementById(`${idPrefix}-${highlightedIndex}`)?.scrollIntoView({ block: 'nearest' })
      })
    }, [highlightedIndex, idPrefix, isOpen])

    // ---- Trigger button ----

    const placeholderLabel = trigger === 'header' ? t('modelSelector.selectModel') : t('modelSelector.model')
    const displayName = selectedModel?.name || (isLoading ? t('common:loading') : placeholderLabel)
    const labelTone = selectedModel ? 'text-text-200' : 'text-text-400'
    const trailingIndicator = isLoading ? (
      <SpinnerIcon
        size={14}
        data-loading-indicator="true"
        className="pointer-events-none shrink-0 animate-spin text-text-400"
      />
    ) : (
      <span
        className={`pointer-events-none inline-flex shrink-0 text-text-400 transition-transform duration-200 ${
          isOpen ? 'rotate-180' : ''
        }`}
      >
        <ChevronDownIcon size={14} />
      </span>
    )

    const thoughtLabel = thoughtLevels[thoughtIndex]?.label ?? t('inputToolbar.default')

    const triggerDisabledClasses =
      'disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:active:bg-transparent'

    const triggerButton =
      trigger === 'header' ? (
        <button
          ref={triggerRef}
          onClick={() => (isOpen ? closeMenu() : openMenu())}
          onKeyDown={e => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              openMenu()
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              openMenu(visibleModels.length - 1)
            }
          }}
          disabled={disabled || isLoading}
          aria-expanded={isOpen}
          className={`group flex h-7 items-center gap-1 rounded-lg pl-2 pr-1.5 text-ui-base text-text-200 transition-colors duration-150 hover:bg-hover active:bg-selected cursor-default-ui ${triggerDisabledClasses}`}
        >
          <ModelBrandIcon
            model={selectedModel?.id ?? selectedModel?.name}
            providerId={selectedModel?.providerId}
            size={16}
          />
          <span className={`min-w-0 max-w-[240px] truncate font-medium ${labelTone}`}>{displayName}</span>
          {variants.length > 0 && <span className="shrink-0 truncate text-ui-base text-text-500">{thoughtLabel}</span>}
          {trailingIndicator}
        </button>
      ) : (
        <button
          ref={triggerRef}
          onClick={() => (isOpen ? closeMenu() : openMenu())}
          onKeyDown={e => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              openMenu()
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              openMenu(visibleModels.length - 1)
            }
          }}
          disabled={disabled || isLoading}
          aria-expanded={isOpen}
          className={`flex items-center gap-1.5 border px-2 text-ui-caption font-medium transition-[background-color,border-color,color] duration-150 cursor-default-ui min-w-0 overflow-hidden w-full ${
            preferTouchUi ? 'h-9 rounded-composer-control-touch' : 'h-7 rounded-composer-control'
          } ${
            isOpen
              ? 'border-edge-muted/80 bg-selected'
              : 'border-transparent hover:border-edge-muted/65 hover:bg-hover active:bg-selected'
          } ${triggerDisabledClasses}`}
        >
          <ModelBrandIcon
            model={selectedModel?.id ?? selectedModel?.name}
            providerId={selectedModel?.providerId}
            size={15}
          />
          <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
            <span className={`min-w-0 truncate text-ui-caption font-medium ${labelTone}`}>{displayName}</span>
            {variants.length > 0 && (
              // 思考等级与模型名是两种字号，items-center 按各自行盒居中会让基线错开
              // （实测底部差 0.25px、顶部差 0.75px，看上去像「Max」略微上浮）。
              // 包一层 items-baseline 让两者共基线，视觉上才是并排的一行字。
              <span className="shrink-0 truncate text-ui-sm font-normal text-text-400">{thoughtLabel}</span>
            )}
          </span>
          {trailingIndicator}
        </button>
      )

    // ---- Menu pieces ----

    const endpointLabel = t('modelSelector.endpoint')
    const modelsLabel = t('modelSelector.model')

    const endpointOptionButton = (group: { providerId: string; providerName: string; models: ModelInfo[] }) => {
      const isActive = group.providerId === activeProviderId
      return (
        <button
          key={group.providerId}
          type="button"
          role="option"
          aria-selected={isActive}
          onClick={() => handleSelectEndpoint(group.providerId)}
          className={`flex min-h-10 md:min-h-0 md:h-8 items-center gap-2 rounded-md px-2 text-left text-ui-caption transition-colors duration-100 hover:bg-hover active:bg-selected ${
            isActive ? 'bg-selected/70 font-medium text-text-100' : 'text-text-200'
          }`}
        >
          <PackageIcon size={14} className={isActive ? 'shrink-0 text-text-200' : 'shrink-0 text-text-400'} />
          <span className="min-w-0 flex-1 truncate">{group.providerName}</span>
          <span className="shrink-0 text-ui-xs tabular-nums text-text-400">{group.models.length}</span>
          {isActive && <CheckIcon size={14} className="shrink-0 text-accent-main-000" />}
        </button>
      )
    }

    const endpointRow = (
      <div className="relative">
        <button
          type="button"
          data-focus-target="endpoint"
          aria-haspopup="listbox"
          aria-expanded={endpointsOpen}
          aria-label={endpointLabel}
          onClick={() => setEndpointsOpen(open => !open)}
          onMouseEnter={handleEndpointMouseEnter}
          onMouseLeave={handleEndpointMouseLeave}
          className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-ui-caption font-medium transition-colors duration-100 hover:bg-hover active:bg-selected ${
            endpointsOpen ? 'bg-hover text-text-100' : 'text-text-200'
          }`}
        >
          <PackageIcon size={14} className="shrink-0 text-text-400" />
          <span className="min-w-0 truncate text-text-100">{activeProviderGroup?.providerName ?? '—'}</span>
          <ChevronRightIcon
            size={13}
            className={`ml-auto shrink-0 text-text-400 transition-transform duration-150 ${
              endpointsOpen ? 'rotate-90 text-text-200' : ''
            }`}
          />
        </button>
      </div>
    )

    const modelList = (
      <div
        ref={listRef}
        id={listboxId}
        role="list"
        aria-label={modelsLabel}
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto custom-scrollbar p-1.5"
      >
        {visibleModels.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-4 py-8 text-center" role="status" aria-live="polite">
            {isLoading ? (
              <div className="flex items-center justify-center gap-2 text-ui-caption text-text-400">
                <SpinnerIcon size={13} className="animate-spin" />
                {t('modelSelector.loadingModels')}
              </div>
            ) : (
              <>
                <div className="text-ui-caption text-text-400">{t('modelSelector.noModelsFound')}</div>
                {onRequestModels && (
                  <button
                    type="button"
                    onClick={() => onRequestModels()}
                    className="rounded-md px-2.5 py-1 text-ui-caption text-text-200 transition-colors duration-100 hover:bg-hover active:bg-selected"
                  >
                    {t('modelSelector.retryFetch')}
                  </button>
                )}
              </>
            )}
          </div>
        ) : (
          visibleModels.map((model, index) => {
            const itemKey = getModelKey(model)
            const isSelected = selectedModelKey === itemKey
            const isHL = highlightedIndex === index
            return (
              <button
                key={itemKey}
                id={`${idPrefix}-${index}`}
                data-model-key={itemKey}
                data-focus-target="item"
                type="button"
                onClick={() => handleSelect(model)}
                onMouseEnter={() => {
                  setHighlightedIndex(index)
                  setHoveredModelKey(itemKey)
                }}
                onMouseLeave={() => setHoveredModelKey(prev => (prev === itemKey ? null : prev))}
                onFocus={() => setHighlightedIndex(index)}
                onMouseMove={() => setHighlightedIndex(index)}
                onKeyDown={e => handleItemKeyDown(e, index)}
                className={`flex w-full min-h-10 md:min-h-0 md:h-8 items-center gap-2 rounded-md px-2 text-left text-ui-caption transition-colors duration-100 hover:bg-hover active:bg-selected ${
                  isSelected
                    ? 'bg-selected/70 font-medium text-text-100'
                    : isHL
                      ? 'bg-hover text-text-100'
                      : 'text-text-200'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <ModelBrandIcon model={model.id || model.name} providerId={model.providerId} size={14} />
                  <span className="min-w-0 truncate">{model.name}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {model.supportsImages && (
                    <span
                      data-model-capability="vision"
                      className="rounded-sm px-1.5 py-0.5 text-ui-xs font-medium leading-none bg-tint-strong text-text-300"
                    >
                      {t('modelSelector.vision')}
                    </span>
                  )}
                  {model.supportsReasoning && (
                    <span
                      data-model-capability="thinking"
                      className="rounded-sm px-1.5 py-0.5 text-ui-xs font-medium leading-none bg-tint-strong text-text-300"
                    >
                      {t('modelSelector.thinking')}
                    </span>
                  )}
                </span>
                <span className="ml-auto flex w-4 shrink-0 items-center justify-center">
                  {isSelected && <CheckIcon size={14} className="text-accent-main-000" />}
                </span>
              </button>
            )
          })
        )}
      </div>
    )

    const thoughtSection =
      variants.length > 0 ? (
        <div className="px-3 pb-2.5 pt-2">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-ui-xs text-text-400">{t('modelSelector.effort')}</span>
            <span className="min-w-0 truncate text-ui-xs font-medium text-text-100">
              {thoughtLevels[thoughtIndex]?.label ?? '—'}
            </span>
          </div>
          <div className={`thought-slider relative h-5 w-full ${thoughtLevels.length < 2 ? 'opacity-50' : ''}`}>
            <div aria-hidden="true" className="pointer-events-none absolute inset-0">
              <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-track" />
              <div
                className="thought-slider-fill absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-accent-main-100 transition-[width] duration-150"
                style={{
                  width: thoughtFilled ? `calc(6px + (100% - 12px) * ${thoughtProgress / 100})` : 0,
                }}
              />
              <div className="absolute inset-x-[6px] top-1/2 flex -translate-y-1/2 items-center justify-between">
                {thoughtLevels.map((level, index) => (
                  <span
                    key={level.value ?? '__default'}
                    className={`size-1 shrink-0 rounded-full transition-colors duration-150 ${
                      thoughtFilled && index <= thoughtIndex ? 'bg-oncolor-100/80' : 'bg-text-400/50'
                    }`}
                  />
                ))}
              </div>
              <div
                className={`thought-slider-thumb absolute top-1/2 size-3 -translate-y-1/2 rounded-full shadow-sm transition-[left,background-color] duration-150 ${
                  thoughtFilled ? 'bg-bg-000 ring-2 ring-accent-main-100' : 'bg-bg-000 ring-1 ring-text-300'
                }`}
                style={{ left: `calc((100% - 12px) * ${thoughtProgress / 100})` }}
              />
            </div>
            <input
              type="range"
              min={0}
              max={Math.max(0, thoughtLevels.length - 1)}
              step={1}
              value={thoughtIndex}
              disabled={thoughtLevels.length < 2}
              aria-label={t('modelSelector.effort')}
              aria-valuetext={thoughtLevels[thoughtIndex]?.label ?? ''}
              onChange={event => {
                handleVariantSliderChange(thoughtLevels[Number(event.target.value)]?.value)
              }}
              onPointerUp={event => {
                handleVariantSliderChange(thoughtLevels[Number(event.currentTarget.value)]?.value)
              }}
              className="thought-slider-range absolute inset-0 m-0 h-5 w-full cursor-default-ui appearance-none bg-transparent outline-none disabled:cursor-default"
            />
          </div>
          {thoughtLevels.length >= 2 && thoughtLevels.length <= 5 && (
            <div className="mt-1 flex items-center justify-between gap-1">
              {thoughtLevels.map((level, index) => (
                <button
                  key={level.value ?? '__default'}
                  type="button"
                  onClick={() => handleVariantSliderChange(level.value)}
                  className={`-mx-1 rounded-sm px-1 text-ui-xs leading-none transition-colors duration-100 hover:bg-hover active:bg-selected ${
                    index === thoughtIndex ? 'font-medium text-text-100' : 'text-text-400'
                  }`}
                >
                  {level.label}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null

    // ---- Render ----

    return (
      <div
        ref={containerRef}
        className={`relative font-sans ${trigger === 'toolbar' ? 'min-w-0 overflow-hidden' : ''}`}
        data-dropdown-open={isOpen || undefined}
      >
        {triggerButton}

        <DropdownMenu
          triggerRef={triggerRef}
          isOpen={isOpen}
          onClose={() => closeMenu()}
          position={position}
          align="left"
          width="288px"
          minWidth="248px"
          maxWidth="min(288px, calc(100vw - 24px))"
          mobileFullWidth
          constrainToRef={constrainToRef}
          clampToViewport
          className="!p-0 flex flex-col"
        >
          <div ref={menuRef} className="relative flex min-h-0 flex-1 flex-col">
            {preferTouchUi && endpointsOpen ? (
              // 触摸端不做向右浮层(会超出屏宽),退回列表内下钻。
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-1.5">
                <button
                  type="button"
                  onClick={() => setEndpointsOpen(false)}
                  className="flex h-8 items-center gap-1.5 rounded-md px-2 text-ui-caption text-text-200 hover:bg-hover"
                >
                  <ChevronLeftIcon size={14} className="text-text-400" />
                  <span>{t('common:back')}</span>
                </button>
                <div className="mx-1.5 my-1 h-px bg-edge-muted" />
                <div role="listbox" aria-label={endpointLabel} className="flex flex-col gap-0.5">
                  {allProviderGroups.map(endpointOptionButton)}
                </div>
              </div>
            ) : (
              <>
                <div className="p-1.5 pb-1">{endpointRow}</div>
                <div className="h-px bg-edge-muted" />
                {recentModels.length > 0 && (
                  <>
                    <div className="px-1.5 pb-1.5 pt-1.5" data-recent-models>
                      <div className="px-1 pb-1 text-ui-xs text-text-400">{t('modelSelector.recent')}</div>
                      <div className="flex flex-wrap gap-1">
                        {recentModels.map(model => {
                          const key = getModelKey(model)
                          return (
                            <button
                              key={key}
                              type="button"
                              data-recent-model={key}
                              onClick={() => handleSelect(model)}
                              className="inline-flex max-w-full items-center gap-1 rounded-md bg-bg-100 px-1.5 py-0.5 text-ui-xs text-text-200 transition-colors duration-100 hover:bg-hover active:bg-selected"
                            >
                              <ModelBrandIcon model={model.id || model.name} providerId={model.providerId} size={12} />
                              <span className="min-w-0 truncate">{`${model.providerName} · ${model.name}`}</span>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                    <div className="h-px bg-edge-muted" />
                  </>
                )}
                {modelList}
                {thoughtSection && (
                  <>
                    <div className="h-px bg-edge-muted" />
                    {thoughtSection}
                  </>
                )}
              </>
            )}

            {hoveredModel && canHover && !preferTouchUi && !endpointsOpen && (
              <div
                data-model-detail-card
                className="overlay-surface bg-menu absolute -top-px left-full z-30 ml-1.5 flex w-60 flex-col gap-2 rounded-xl border border-popover-border p-3 shadow-floating"
              >
                <div className="flex items-center gap-2">
                  <ModelBrandIcon
                    model={hoveredModel.id || hoveredModel.name}
                    providerId={hoveredModel.providerId}
                    size={16}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-ui-caption font-medium text-text-100">{hoveredModel.name}</div>
                    <div className="truncate text-ui-xs text-text-400">
                      {hoveredModel.providerName || hoveredModel.providerId}
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 text-ui-xs">
                  <span className="text-text-400">{t('modelSelector.context')}</span>
                  <span className="font-medium text-text-200 tabular-nums">
                    {formatContextLimit(hoveredModel.contextLimit)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-ui-xs">
                  <span className="text-text-400">{t('modelSelector.output')}</span>
                  <span className="font-medium text-text-200 tabular-nums">
                    {formatContextLimit(hoveredModel.outputLimit)}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {hoveredModel.supportsReasoning && (
                    <span className="rounded-sm bg-tint-strong px-1.5 py-0.5 text-ui-xs text-text-300">
                      {t('modelSelector.thinking')}
                    </span>
                  )}
                  {hoveredModel.supportsImages && (
                    <span className="rounded-sm bg-tint-strong px-1.5 py-0.5 text-ui-xs text-text-300">
                      {t('modelSelector.vision')}
                    </span>
                  )}
                  {hoveredModel.supportsPdf && (
                    <span className="rounded-sm bg-tint-strong px-1.5 py-0.5 text-ui-xs text-text-300">
                      {t('modelSelector.pdf')}
                    </span>
                  )}
                  {hoveredModel.supportsAudio && (
                    <span className="rounded-sm bg-tint-strong px-1.5 py-0.5 text-ui-xs text-text-300">
                      {t('modelSelector.audio')}
                    </span>
                  )}
                  {hoveredModel.supportsVideo && (
                    <span className="rounded-sm bg-tint-strong px-1.5 py-0.5 text-ui-xs text-text-300">
                      {t('modelSelector.video')}
                    </span>
                  )}
                  {hoveredModel.supportsToolcall && (
                    <span className="rounded-sm bg-tint-strong px-1.5 py-0.5 text-ui-xs text-text-300">
                      {t('modelSelector.tools')}
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* 桌面:端点列表向右展开,顶部与模型菜单对齐,左侧留出空隙;
                圆角/边框/阴影/内边距/动效与主菜单一致。 */}
            {endpointsOpen && !preferTouchUi && (
              <div
                role="listbox"
                aria-label={endpointLabel}
                data-side="right"
                data-overlay-state="open"
                onMouseEnter={handleEndpointMouseEnter}
                onMouseLeave={handleEndpointMouseLeave}
                className="overlay-surface bg-menu absolute -top-px left-full z-20 ml-1.5 flex w-48 flex-col gap-0.5 rounded-xl border border-popover-border p-1.5 shadow-floating"
              >
                {allProviderGroups.map(endpointOptionButton)}
              </div>
            )}
          </div>
        </DropdownMenu>
      </div>
    )
  }),
)
