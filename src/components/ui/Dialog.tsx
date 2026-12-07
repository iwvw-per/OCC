import { useEffect, useState, useRef, useCallback, useId } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { CloseIcon } from '../Icons'
import { NativeTooltip } from './Tooltip'
import { useDelayedRender } from '../../hooks/useDelayedRender'
import { useBackClose } from '../../hooks/useBackClose'
import { useIsMobile } from '../../hooks/useIsMobile'
import { LAYER_DIALOG } from '../../constants/layers'
import { acquireAppInert } from './appInert'

interface DialogProps {
  isOpen: boolean
  onClose: () => void
  title?: React.ReactNode
  ariaLabel?: string
  children: React.ReactNode
  width?: string | number
  className?: string
  showCloseButton?: boolean
  /** 跳过默认的 header 和 content 包裹，children 直接作为面板内容 */
  rawContent?: boolean
  /** 移动端铺满整个视口（全屏体验），桌面端不受影响 */
  fullscreenOnMobile?: boolean
  /** 允许触摸设备点击遮罩关闭，默认关闭以避免误触 */
  allowTouchBackdropClose?: boolean
}

export function Dialog({
  isOpen,
  onClose,
  title,
  ariaLabel,
  children,
  width = 400,
  className = '',
  showCloseButton = true,
  rawContent = false,
  fullscreenOnMobile = false,
  allowTouchBackdropClose = false,
}: DialogProps) {
  const { t } = useTranslation(['common'])
  const isMobile = useIsMobile()
  const isFullscreen = fullscreenOnMobile && isMobile
  // Animation state
  const [isVisible, setIsVisible] = useState(false)
  const shouldRender = useDelayedRender(isOpen, 200)
  const dialogRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const previousFocusedElementRef = useRef<HTMLElement | null>(null)
  const previousFocusedElementIdRef = useRef<string | null>(null)
  const restoreFocusTimerRef = useRef<number | null>(null)
  const handoffFocusTimerRef = useRef<number | null>(null)

  // 拖拽条区域 ref（从把手开始立即拖拽；从内容区顶部开始也可无缝衔接下滑关闭）
  const dragHandleRef = useRef<HTMLDivElement>(null)
  const dragFromHandleRef = useRef(false)

  // 触摸下滑关闭手势（支持速度甩关 + 向上轻拉阻尼）
  const touchStartY = useRef<number | null>(null)
  const touchStartX = useRef<number | null>(null)
  const lastTouchY = useRef(0)
  const lastTouchTime = useRef(0)
  const velocityY = useRef(0)
  const dragOffsetY = useRef(0)
  const [dragY, setDragY] = useState(0)
  const isDragging = useRef(false)
  const [isDraggingActive, setIsDraggingActive] = useState(false)

  const focusFirstFocusable = useCallback((container: ParentNode) => {
    const focusable = container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )

    const target = focusable[0] ?? (container instanceof HTMLElement ? container : null)
    target?.focus()
  }, [])

  const getTopOpenDialog = useCallback(
    () =>
      Array.from(
        document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"][data-dialog-open="true"]'),
      ).at(-1),
    [],
  )

  const restorePreviousFocus = useCallback(() => {
    const previousFocusedElement = previousFocusedElementRef.current
    if (previousFocusedElement && document.contains(previousFocusedElement)) {
      previousFocusedElement.focus()
      return
    }

    const previousFocusedElementId = previousFocusedElementIdRef.current
    if (!previousFocusedElementId) return

    const replacement = document.getElementById(previousFocusedElementId)
    replacement?.focus()
  }, [])

  const requestClose = useCallback(() => {
    onClose()
    if (handoffFocusTimerRef.current !== null) {
      clearTimeout(handoffFocusTimerRef.current)
    }
    handoffFocusTimerRef.current = window.setTimeout(() => {
      handoffFocusTimerRef.current = null
      const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]'))
      const latestDialog = dialogs.at(-1)
      if (latestDialog && latestDialog !== dialogRef.current) {
        focusFirstFocusable(latestDialog)
      }
    }, 0)
    if (restoreFocusTimerRef.current !== null) {
      clearTimeout(restoreFocusTimerRef.current)
    }
    restoreFocusTimerRef.current = window.setTimeout(() => {
      restoreFocusTimerRef.current = null
      const activeDialog = getTopOpenDialog()
      if (activeDialog) {
        if (activeDialog.contains(previousFocusedElementRef.current)) {
          restorePreviousFocus()
        } else {
          focusFirstFocusable(activeDialog)
        }
        return
      }
      restorePreviousFocus()
    }, 200)
  }, [onClose, restorePreviousFocus, focusFirstFocusable, getTopOpenDialog])

  const hasScrolledAncestor = useCallback((target: EventTarget | null, boundary: HTMLElement | null): boolean => {
    let node = target instanceof HTMLElement ? target : null
    while (node && node !== boundary) {
      if (node.scrollTop > 0) return true
      node = node.parentElement
    }
    return false
  }, [])

  const handleTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (!isMobile || isFullscreen || e.touches.length !== 1) return
      const handle = dragHandleRef.current
      const fromHandle = Boolean(handle && handle.contains(e.target as Node))
      if (!fromHandle && hasScrolledAncestor(e.target, dialogRef.current)) return

      const y = e.touches[0].clientY
      touchStartY.current = y
      touchStartX.current = e.touches[0].clientX
      lastTouchY.current = y
      lastTouchTime.current = performance.now()
      velocityY.current = 0
      dragOffsetY.current = 0
      dragFromHandleRef.current = fromHandle
      isDragging.current = false
      setIsDraggingActive(false)
    },
    [isMobile, isFullscreen, hasScrolledAncestor],
  )

  const handleTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (touchStartY.current === null || touchStartX.current === null || e.touches.length !== 1) return

      const y = e.touches[0].clientY
      const deltaY = y - touchStartY.current
      const deltaX = Math.abs(e.touches[0].clientX - touchStartX.current)

      if (!dragFromHandleRef.current && !isDragging.current) {
        // 从内容区向上滑动或内容区已滚动时，放权给原生滚动
        if (deltaY <= 0 || hasScrolledAncestor(e.target, dialogRef.current)) {
          touchStartY.current = null
          touchStartX.current = null
          return
        }
      }

      const now = performance.now()
      const dt = now - lastTouchTime.current
      if (dt > 0) velocityY.current = (y - lastTouchY.current) / dt
      lastTouchY.current = y
      lastTouchTime.current = now

      if (isDragging.current || (Math.abs(deltaY) > 8 && Math.abs(deltaY) > deltaX)) {
        if (!dragFromHandleRef.current && deltaY < 0) return
        isDragging.current = true
        setIsDraggingActive(true)
        const damped = deltaY >= 0 ? deltaY : Math.max(-18, deltaY * 0.14)
        dragOffsetY.current = damped
        setDragY(damped)
      }
    },
    [hasScrolledAncestor],
  )

  const handleTouchEnd = useCallback(() => {
    if (
      isDragging.current &&
      (dragOffsetY.current >= 72 || (dragOffsetY.current >= 24 && velocityY.current >= 0.45))
    ) {
      requestClose()
    }
    touchStartY.current = null
    touchStartX.current = null
    dragOffsetY.current = 0
    velocityY.current = 0
    dragFromHandleRef.current = false
    isDragging.current = false
    setIsDraggingActive(false)
    setDragY(0)
  }, [requestClose])

  // 防止背景误触：
  // 1. 只有 pointerdown 和 click 都发生在背景上才关闭
  // 2. 触摸设备上不通过背景关闭（避免滚动/滑动时误触）
  const mouseDownOnBackdrop = useRef(false)
  const handleBackdropPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (e.pointerType === 'touch' && !allowTouchBackdropClose) return
      mouseDownOnBackdrop.current = e.target === e.currentTarget
    },
    [allowTouchBackdropClose],
  )
  const handleBackdropClick = useCallback(
    (_e: React.MouseEvent) => {
      if (mouseDownOnBackdrop.current) {
        requestClose()
      }
      mouseDownOnBackdrop.current = false
    },
    [requestClose],
  )

  const focusDialogContent = useCallback(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (dialog.contains(document.activeElement) && document.activeElement !== dialog) return
    focusFirstFocusable(dialog)
  }, [focusFirstFocusable])

  // Focus trap
  const handleFocusTrap = useCallback((e: KeyboardEvent) => {
    if (e.key !== 'Tab' || !dialogRef.current) return

    const focusable = dialogRef.current.querySelectorAll<HTMLElement>(
      'button:not([disabled]):not([tabindex="-1"]), [href]:not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])',
    )
    if (focusable.length === 0) return

    const first = focusable[0]
    const last = focusable[focusable.length - 1]

    if (e.shiftKey) {
      if (document.activeElement === first || !dialogRef.current.contains(document.activeElement)) {
        e.preventDefault()
        last.focus()
      }
    } else {
      if (document.activeElement === last || !dialogRef.current.contains(document.activeElement)) {
        e.preventDefault()
        first.focus()
      }
    }
  }, [])

  useEffect(() => {
    let frameId: number | null = null

    if (shouldRender && isOpen) {
      frameId = requestAnimationFrame(() => {
        setIsVisible(true)
      })
    } else {
      frameId = requestAnimationFrame(() => {
        setIsVisible(false)
      })
    }

    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
    }
  }, [shouldRender, isOpen])

  useEffect(() => {
    if (!isOpen) return

    if (restoreFocusTimerRef.current !== null) {
      clearTimeout(restoreFocusTimerRef.current)
      restoreFocusTimerRef.current = null
    }

    previousFocusedElementRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    previousFocusedElementIdRef.current = previousFocusedElementRef.current?.id || null

    const handleKeyDown = (e: KeyboardEvent) => {
      const topDialog = getTopOpenDialog()
      if (topDialog && topDialog !== dialogRef.current) return

      if (e.key === 'Escape') {
        requestClose()
        return
      }
      handleFocusTrap(e)
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isOpen, requestClose, handleFocusTrap, getTopOpenDialog])

  useBackClose(isOpen, requestClose)

  // 应用根节点在模态打开期间设为 inert：键盘焦点陷阱挡得住 Tab，
  // 挡不住 VoiceOver/TalkBack 的滑动导航；inert 同时移除焦点与无障碍树。
  useEffect(() => {
    if (!isOpen) return
    return acquireAppInert()
  }, [isOpen])

  useEffect(() => {
    if (!isOpen || !isVisible) return

    focusDialogContent()
  }, [isOpen, isVisible, focusDialogContent])

  useEffect(() => {
    if (isOpen || shouldRender) return

    const timerId = window.setTimeout(() => {
      const activeDialog = getTopOpenDialog()
      if (activeDialog) {
        if (activeDialog.contains(previousFocusedElementRef.current)) {
          restorePreviousFocus()
        } else {
          focusFirstFocusable(activeDialog)
        }
        return
      }
      restorePreviousFocus()
    }, 0)

    return () => clearTimeout(timerId)
  }, [isOpen, shouldRender, restorePreviousFocus, focusFirstFocusable, getTopOpenDialog])

  useEffect(() => {
    return () => {
      if (restoreFocusTimerRef.current !== null) {
        clearTimeout(restoreFocusTimerRef.current)
      }
      if (handoffFocusTimerRef.current !== null) {
        clearTimeout(handoffFocusTimerRef.current)
      }
    }
  }, [])

  if (!shouldRender) return null

  return createPortal(
    <div
      className="fixed inset-0"
      style={{
        zIndex: LAYER_DIALOG,
        backgroundColor: isVisible ? 'hsl(var(--always-black) / 0.24)' : 'hsl(var(--always-black) / 0)',
        backdropFilter: isVisible ? 'blur(2px)' : 'blur(0px)',
        transition: isVisible
          ? 'background-color 190ms cubic-bezier(0.16, 1, 0.3, 1), backdrop-filter 190ms cubic-bezier(0.16, 1, 0.3, 1)'
          : 'background-color 120ms cubic-bezier(0.4, 0, 1, 1), backdrop-filter 120ms cubic-bezier(0.4, 0, 1, 1)',
      }}
      onPointerDown={handleBackdropPointerDown}
      onClick={handleBackdropClick}
    >
      <div
        className={`absolute inset-x-0 bottom-0 flex justify-center ${
          isFullscreen
            ? 'dialog-safe-region-fullscreen items-center'
            : isMobile
              ? 'dialog-safe-region-sheet items-end'
              : 'dialog-safe-region items-center p-4'
        }`}
        onPointerDown={e => {
          handleBackdropPointerDown(e)
          e.stopPropagation()
        }}
        onClick={e => {
          handleBackdropClick(e)
          e.stopPropagation()
        }}
      >
        {/* Dialog Panel：移动端非全屏弹窗统一采用原生感底部弹出 Bottom Sheet */}
        <div
          ref={dialogRef}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchEnd}
          className={`
            relative bg-menu border border-popover-border shadow-floating
            flex flex-col overflow-hidden
            ${
              isFullscreen
                ? '!rounded-none border-0'
                : isMobile
                  ? '!w-full rounded-t-2xl rounded-b-none border-x-0 border-b-0 max-h-[85dvh] pb-[env(safe-area-inset-bottom)]'
                  : 'rounded-xl'
            }
            ${className}
          `}
          style={{
            width: isFullscreen || isMobile ? '100%' : typeof width === 'number' ? `${width}px` : width,
            maxWidth: '100%',
            maxHeight: isMobile && !isFullscreen ? '85dvh' : '100%',
            ...(isFullscreen
              ? { paddingTop: 'max(var(--app-safe-top, 0px), var(--safe-area-inset-top, 0px))' }
              : {}),
            opacity: isVisible ? (dragY > 0 ? Math.max(0.3, 1 - dragY / 300) : 1) : isMobile ? 1 : 0,
            transform: isVisible
              ? `scale(1) translateY(${dragY}px)`
              : isMobile && !isFullscreen
                ? 'translateY(100%)'
                : 'scale(0.97) translateY(6px)',
            transition: isDraggingActive
              ? 'none'
              : isVisible
                ? isMobile && !isFullscreen
                  ? 'transform 260ms cubic-bezier(0.32, 0.72, 0, 1)'
                  : 'opacity 190ms cubic-bezier(0.16, 1, 0.3, 1), transform 190ms cubic-bezier(0.16, 1, 0.3, 1)'
                : isMobile && !isFullscreen
                  ? 'transform 200ms cubic-bezier(0.32, 0.72, 0, 1)'
                  : 'opacity 120ms cubic-bezier(0.4, 0, 1, 1), transform 120ms cubic-bezier(0.4, 0, 1, 1)',
          }}
          role="dialog"
          aria-modal="true"
          data-dialog-open={isOpen || undefined}
          aria-labelledby={!rawContent && title ? titleId : undefined}
          aria-label={rawContent ? ariaLabel || (typeof title === 'string' && title ? title : undefined) : ariaLabel}
          tabIndex={-1}
          onClick={e => e.stopPropagation()}
        >
          {/* Drag Handle (mobile) */}
          {!isFullscreen && (
            <div
              ref={dragHandleRef}
              className="md:hidden flex justify-center pt-3 pb-2 shrink-0 cursor-grab active:cursor-grabbing touch-none"
            >
              <div className="w-9 h-1 rounded-full bg-text-400/35" />
            </div>
          )}

          {rawContent ? (
            /* rawContent 模式：children 控制内部布局，wrapper 只提供可滚动高度边界 */
            <div className="flex min-h-0 flex-1 flex-col">{children}</div>
          ) : (
            <>
              {/* Header */}
              {(title || showCloseButton) && (
                <div className="flex items-center justify-between px-5 py-3 border-b border-edge-muted">
                  <div id={title ? titleId : undefined} className="text-ui-base font-semibold text-text-100">
                    {title}
                  </div>
                  {showCloseButton && (
                    <NativeTooltip openOnFocus={false}>
                      <button
                        type="button"
                        onClick={requestClose}
                        aria-label={t('common:close')}
                        className="hidden md:block p-1.5 text-text-400 hover:text-text-200 hover:bg-hover rounded-md transition-colors"
                        title={t('common:close')}
                      >
                        <CloseIcon size={16} />
                      </button>
                    </NativeTooltip>
                  )}
                </div>
              )}

              {/* Content */}
              <div className="p-5 overflow-y-auto custom-scrollbar max-h-[80vh]">{children}</div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
