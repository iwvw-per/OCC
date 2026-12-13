// ============================================
// OutlineIndex — 按条吸附索引条
// ============================================
//
// 信息流右侧 absolute 浮动索引条。
//
// 视觉样式与交互模式独立：
//   presentation.isCompact → DESKTOP_VISUAL / COMPACT_VISUAL
//   interaction.outlineInteraction → PointerRail / TouchRail
//
// 无鱼眼缩放与纵向位移：所有刻度保持固定位置，光标/手指在轨道上移动时
// 按最近刻度离散吸附到单条，只展开并高亮当前吸附条及其标题胶囊。
//
// Pointer 版本两层 DOM：
//   外层 zone — 覆盖 label 弹出范围，初始 pointer-events:none
//   内层 tick 列 — 初始只用可见 tick 区域触发，mouseEnter 时激活外层
//   效果：必须从 tick 触发，激活后 zone 内自由滑动不中断
//
// Touch 版本：触摸 tick 列激活吸附，全局跟踪滑动 + 震动 + overlay 居中标题
// ============================================

import { memo, useMemo, useRef, useEffect, useLayoutEffect, useCallback } from 'react'
import type { CSSProperties } from 'react'
import { NativeTooltip } from './ui/Tooltip'
import type { Message } from '../types/message'
import { useChatViewport, CHAT_VIEWPORT_MOBILE_BREAKPOINT } from '../features/chat/chatViewport'
import { hapticTap } from '../utils/haptics'
import { buildOutlineSourceEntries, truncateOutlineLabel, type OutlineSourceEntry } from './outlineIndexModel'
import { nearestIndexFromY, type OutlineFisheyeConfig } from './outlineFisheye'

const EMPTY_MESSAGES: Message[] = []

// ─── Types ──────────────────────────────────

interface OutlineEntry {
  messageId: string
  fullTitle: string
  railLabel: string
  overlayLabel: string
  /** 该轮次的消息是否已在内存中（false 时点击需先补拉） */
  loaded: boolean
}

interface OutlineIndexProps {
  messages?: Message[]
  sourceEntries?: OutlineSourceEntry[]
  ownerByMessageId?: Map<string, string>
  visibleMessageIds?: string[]
  currentHighlightEnabled?: boolean
  onScrollToMessageId: (messageId: string) => void
}

type FisheyeConfig = OutlineFisheyeConfig

interface VisualConfig {
  rightOffset: number
  hitPadLeft: number
  pointerHitWidth: number
  zonePadLeft: number
  labelClassName: string
  overlayClassName: string
  fisheye: FisheyeConfig
  railLabelMax: number
  overlayLabelMax: number
  maxEntries: number
}

interface FisheyeProps {
  entries: OutlineEntry[]
  onSelect: (messageId: string) => void
  visual: VisualConfig
  /** 当前可见区域所属 user prompt 在 entries 中的位置。 */
  ownerVisibleIndex: number
}

// ─── Rail Presets (无鱼眼位移，按条吸附) ────

const DESKTOP_FISHEYE: FisheyeConfig = {
  tickWidth: { min: 8, max: 22 },
  tickHeight: 2.5,
  margin: { min: 4, max: 4 },
  labelThreshold: 1,
  css: { strengthRadius: 16, shiftAmp: 0, shiftRadius: 16, ease: 0.14 },
}

const COMPACT_FISHEYE: FisheyeConfig = {
  tickWidth: { min: 6, max: 18 },
  tickHeight: 2.5,
  margin: { min: 3, max: 3 },
  labelThreshold: 1,
  css: { strengthRadius: 14, shiftAmp: 0, shiftRadius: 14, ease: 0.14 },
}

// ─── Visual Presets ─────────────────────────

const DESKTOP_VISUAL: VisualConfig = {
  rightOffset: 13,
  /**
   * 命中区向左额外扩出的宽度：不改变 tick 右对齐位置，让靠近轨道左侧的移动也能稳定吸附。
   */
  hitPadLeft: 14,
  pointerHitWidth: 8,
  zonePadLeft: 200,
  labelClassName:
    'rounded-md border border-popover-border bg-menu/95 px-2 py-1 text-ui-xs font-medium leading-none text-text-100 shadow-floating backdrop-blur-sm',
  overlayClassName: 'text-ui-lg font-semibold text-text-100',
  fisheye: DESKTOP_FISHEYE,
  railLabelMax: 24,
  overlayLabelMax: 40,
  maxEntries: 40,
}

const COMPACT_VISUAL: VisualConfig = {
  rightOffset: 12,
  // 触摸端同样放宽：手指落点比鼠标更粗，8px 命中区基本不可能命中
  hitPadLeft: 12,
  pointerHitWidth: 6,
  zonePadLeft: 140,
  labelClassName:
    'rounded-md border border-popover-border bg-menu/95 px-2 py-0.5 text-ui-xs font-medium leading-none text-text-100 shadow-floating backdrop-blur-sm',
  overlayClassName: 'text-ui-base font-semibold text-text-100',
  fisheye: COMPACT_FISHEYE,
  railLabelMax: 14,
  overlayLabelMax: 32,
  maxEntries: 30,
}

// ─── Rail Geometry Helpers ──────────────────────────────────────────

function syncRailCenter(rail: HTMLElement | null): number {
  if (!rail) return 0
  const rect = rail.getBoundingClientRect()
  return rect.top + rect.height / 2
}

/** 鱼眼几何与命中判定：纯函数，见 outlineFisheye（与 CSS `--oi-shift` 同一条公式） */

/** 从 entries 中找偏置后的可见索引。
 *  取第二个匹配项（而非第一个），避免 viewport 顶部刚好落在上一条 prompt 尾部时误判。
 *  若只有一条匹配则退化为第一条。 */
function findBiasedVisibleIndex(entries: OutlineEntry[], ownerVisibleIds?: Set<string>): number {
  if (!ownerVisibleIds || ownerVisibleIds.size === 0) return -1
  let last = -1
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (entry && ownerVisibleIds.has(entry.messageId)) {
      last = i
    }
  }
  // When several turns intersect the viewport, the lower one is the one the
  // user is currently reading. This also keeps the final turn highlighted at
  // the bottom of a long conversation.
  return last
}

function formatEntries(entries: OutlineSourceEntry[], visual: VisualConfig): OutlineEntry[] {
  return entries.map(entry => ({
    messageId: entry.messageId,
    fullTitle: entry.title,
    railLabel: truncateOutlineLabel(entry.title, visual.railLabelMax),
    overlayLabel: truncateOutlineLabel(entry.title, visual.overlayLabelMax),
    // 未标注视为已加载：老调用方（消息派生条目）不带这个字段，
    // 而那些条目本来就来自内存里的消息。
    loaded: entry.loaded !== false,
  }))
}

/** 条目超过上限时，取可见区域附近的 N 条 */
function sliceAroundVisible(entries: OutlineEntry[], visibleIds: string[], max: number): OutlineEntry[] {
  if (entries.length <= max) return entries

  const visibleSet = new Set(visibleIds)
  let first = -1
  let last = -1
  for (let i = 0; i < entries.length; i++) {
    if (visibleSet.has(entries[i].messageId)) {
      if (first === -1) first = i
      last = i
    }
  }
  if (first === -1) return entries.slice(-max)

  const center = Math.floor((first + last) / 2)
  let start = center - Math.floor(max / 2)
  let end = start + max
  if (start < 0) {
    start = 0
    end = max
  }
  if (end > entries.length) {
    end = entries.length
    start = Math.max(0, end - max)
  }
  return entries.slice(start, end)
}

// ─── Shared: TickRail ───────────────────────

interface TickRailProps {
  entries: OutlineEntry[]
  visual: VisualConfig
}

const TICK_COLORS = {
  focused: { bg: 'hsl(var(--accent-brand))', shadow: 'none' },
  visible: { bg: 'hsl(var(--text-100))', shadow: 'none' },
  default: { bg: 'hsl(var(--border-300))', shadow: 'none' },
} as const

/** 按条吸附更新所有 tick 与 label：仅在 focusIndex/visibleIndex 变化时执行，
 *  不触发 React 重渲染，所有刻度保持原位无鱼眼变形。 */
function repaintRail(
  ticks: HTMLElement[],
  labels: HTMLElement[],
  focusIndex: number,
  visibleIndex: number,
  fisheye: FisheyeConfig,
) {
  const { min, max } = fisheye.tickWidth
  const defaultScale = min / max
  const visibleScale = Math.min(1, (min + 4) / max)
  for (let i = 0; i < ticks.length; i++) {
    const tick = ticks[i]
    const label = labels[i]
    const isFocused = i === focusIndex
    const isVisible = i === visibleIndex
    const state = isFocused ? 'focused' : isVisible ? 'visible' : 'default'
    if (tick) {
      tick.style.backgroundColor = TICK_COLORS[state].bg
      tick.style.boxShadow = TICK_COLORS[state].shadow
      tick.style.transform = `scaleX(${isFocused ? 1 : isVisible ? visibleScale : defaultScale})`
    }
    if (label) {
      label.style.opacity = isFocused ? '1' : '0'
      label.style.transform = isFocused ? 'translateX(0px)' : 'translateX(6px)'
    }
  }
}

function buildItemStyle(marginMin: number): CSSProperties {
  return {
    marginTop: `${marginMin}px`,
    marginBottom: `${marginMin}px`,
  }
}

/** tick 样式：base width 设为 tickWidth.max，scaleX 右对齐收缩，无鱼眼波浪。 */
function buildTickStyle(fisheye: FisheyeConfig): CSSProperties {
  const { tickWidth, tickHeight, css } = fisheye
  return {
    width: `${tickWidth.max}px`,
    height: `${tickHeight}px`,
    backgroundColor: TICK_COLORS.default.bg,
    transformOrigin: 'right center',
    transform: `scaleX(${tickWidth.min / tickWidth.max})`,
    transition: `transform ${css.ease}s cubic-bezier(0.16, 1, 0.3, 1), background-color 120ms ease-out`,
    willChange: 'transform',
  }
}

/** label 样式：默认隐藏，仅当前吸附条平滑滑出。 */
function buildLabelStyle(fisheye: FisheyeConfig): CSSProperties {
  const { css } = fisheye
  return {
    opacity: 0,
    transform: 'translateX(6px)',
    transition: `opacity 120ms ease-out, transform ${css.ease}s cubic-bezier(0.16, 1, 0.3, 1)`,
    willChange: 'opacity, transform',
  }
}

function TickRail({ entries, visual }: TickRailProps) {
  const itemStyle = buildItemStyle(visual.fisheye.margin.min)
  const tickStyle = buildTickStyle(visual.fisheye)
  const labelStyle = buildLabelStyle(visual.fisheye)
  return (
    <>
      {entries.map(entry => {
        const isLoaded = entry.loaded !== false
        return (
          <NativeTooltip>
            <div
              key={entry.messageId}
              data-oi-item
              data-oi-loaded={isLoaded ? '1' : '0'}
              className="relative flex items-center justify-end cursor-pointer"
              style={itemStyle}
              title={entry.fullTitle}
            >
              <div
                data-oi-label
                className={`absolute right-full mr-2.5 whitespace-nowrap pointer-events-none ${visual.labelClassName}`}
                style={labelStyle}
              >
                {entry.railLabel}
              </div>
              <div
                data-oi-tick
                data-oi-loaded={isLoaded ? '1' : '0'}
                className="rounded-full shrink-0"
                style={{
                  ...tickStyle,
                  // 未加载：降透明。已加载保持原样（颜色由重着色逻辑接管）。
                  opacity: isLoaded ? 1 : 0.38,
                }}
              />
            </div>
          </NativeTooltip>
        )
      })}
    </>
  )
}

// ─── Entry Point ────────────────────────────

export const OutlineIndex = memo(function OutlineIndex({
  messages = EMPTY_MESSAGES,
  sourceEntries,
  ownerByMessageId,
  visibleMessageIds,
  currentHighlightEnabled = true,
  onScrollToMessageId,
}: OutlineIndexProps) {
  const { interaction, presentation, layout } = useChatViewport()
  const visual = presentation.isCompact ? COMPACT_VISUAL : DESKTOP_VISUAL
  const outlineSourceEntries = useMemo(
    () => sourceEntries ?? buildOutlineSourceEntries(messages),
    [messages, sourceEntries],
  )
  const allEntries = useMemo(() => formatEntries(outlineSourceEntries, visual), [outlineSourceEntries, visual])
  const entries = useMemo(
    () => sliceAroundVisible(allEntries, visibleMessageIds ?? [], visual.maxEntries),
    [allEntries, visibleMessageIds, visual.maxEntries],
  )
  const resolvedOwnerByMessageId = useMemo(() => {
    if (ownerByMessageId) return ownerByMessageId

    let lastUserMsgId: string | null = null
    const ownerMap = new Map<string, string>()
    for (const msg of messages) {
      if (msg.info.role === 'user') lastUserMsgId = msg.info.id
      if (lastUserMsgId) ownerMap.set(msg.info.id, lastUserMsgId)
    }
    return ownerMap
  }, [messages, ownerByMessageId])

  // 构建 territory 映射：每个消息 ID → 所属 user prompt 的 ID
  const ownerVisibleIds = useMemo(() => {
    const set = new Set<string>()
    if (!currentHighlightEnabled || !visibleMessageIds) return set

    for (const vid of visibleMessageIds) {
      const owner = resolvedOwnerByMessageId.get(vid)
      if (owner) set.add(owner)
    }
    return set
  }, [currentHighlightEnabled, resolvedOwnerByMessageId, visibleMessageIds])
  const ownerVisibleIndex = useMemo(() => findBiasedVisibleIndex(entries, ownerVisibleIds), [entries, ownerVisibleIds])

  if (entries.length < 2) return null

  if (layout.viewportWidth < CHAT_VIEWPORT_MOBILE_BREAKPOINT) return null

  return interaction.outlineInteraction === 'touch' ? (
    <TouchFisheye
      entries={entries}
      onSelect={onScrollToMessageId}
      visual={visual}
      ownerVisibleIndex={ownerVisibleIndex}
    />
  ) : (
    <PointerFisheye
      entries={entries}
      onSelect={onScrollToMessageId}
      visual={visual}
      ownerVisibleIndex={ownerVisibleIndex}
    />
  )
})

// ─── PointerFisheye ─────────────────────────

const PointerFisheye = memo(function PointerFisheye({ entries, onSelect, visual, ownerVisibleIndex }: FisheyeProps) {
  const zoneRef = useRef<HTMLDivElement>(null)
  const railRef = useRef<HTMLDivElement>(null)
  const hoveringRef = useRef(false)
  const focusIdxRef = useRef(-1)
  // tick 与 label 元素缓存（仅用于焦点/可见态切换时原地更新样式；entries 变化时清空）
  const ticksRef = useRef<HTMLElement[]>([])
  const labelsRef = useRef<HTMLElement[]>([])
  const railCenterRef = useRef(0)
  const entriesRef = useRef(entries)
  const onSelectRef = useRef(onSelect)
  const ownerVisibleIndexRef = useRef(ownerVisibleIndex)
  const fisheyeRef = useRef(visual.fisheye)
  useEffect(() => {
    entriesRef.current = entries
    onSelectRef.current = onSelect
    ownerVisibleIndexRef.current = ownerVisibleIndex
    fisheyeRef.current = visual.fisheye
  })

  useEffect(() => {
    ticksRef.current = []
    labelsRef.current = []
    focusIdxRef.current = -1
  }, [entries])

  useLayoutEffect(() => {
    railCenterRef.current = syncRailCenter(railRef.current)
  }, [entries, visual])

  useEffect(() => {
    const onResize = () => {
      railCenterRef.current = syncRailCenter(railRef.current)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  /** 缓存 tick/label 元素列表（不读 layout，entries 变化时清空）。 */
  const getRailElements = useCallback(() => {
    if (ticksRef.current.length === 0 && railRef.current) {
      ticksRef.current = Array.from(railRef.current.querySelectorAll<HTMLElement>('[data-oi-tick]'))
      labelsRef.current = Array.from(railRef.current.querySelectorAll<HTMLElement>('[data-oi-label]'))
    }
    return { ticks: ticksRef.current, labels: labelsRef.current }
  }, [])

  // visible 高亮：仅在 ownerVisibleIndex 变化且未交互时更新 tick（低频、非热路径）
  useEffect(() => {
    if (hoveringRef.current) return
    const { ticks, labels } = getRailElements()
    repaintRail(ticks, labels, -1, ownerVisibleIndex, fisheyeRef.current)
  }, [ownerVisibleIndex, entries, getRailElements])

  const setZoneActive = useCallback((active: boolean) => {
    const z = zoneRef.current
    if (z) z.style.pointerEvents = active ? 'auto' : 'none'
  }, [])

  const deactivate = useCallback(() => {
    hoveringRef.current = false
    focusIdxRef.current = -1
    setZoneActive(false)
    // 恢复 visible 高亮
    const { ticks, labels } = getRailElements()
    repaintRail(ticks, labels, -1, ownerVisibleIndexRef.current, fisheyeRef.current)
  }, [setZoneActive, getRailElements])

  const onTickEnter = useCallback(
    (e: React.MouseEvent) => {
      hoveringRef.current = true
      setZoneActive(true)
      const rail = railRef.current
      if (!rail) return
      railCenterRef.current = syncRailCenter(rail)
      const { ticks, labels } = getRailElements()
      const next = nearestIndexFromY(entriesRef.current.length, e.clientY, railCenterRef.current, fisheyeRef.current)
      focusIdxRef.current = next
      repaintRail(ticks, labels, next, ownerVisibleIndexRef.current, fisheyeRef.current)
    },
    [setZoneActive, getRailElements],
  )

  const onZoneMove = useCallback(
    (e: React.MouseEvent) => {
      if (!railRef.current) return
      // 按条离散吸附：只在吸附下标变化时更新样式
      const next = nearestIndexFromY(entriesRef.current.length, e.clientY, railCenterRef.current, fisheyeRef.current)
      if (next !== focusIdxRef.current) {
        const { ticks, labels } = getRailElements()
        focusIdxRef.current = next
        repaintRail(ticks, labels, next, ownerVisibleIndexRef.current, fisheyeRef.current)
      }
    },
    [getRailElements],
  )
  const onZoneLeave = useCallback(() => deactivate(), [deactivate])

  /**
   * 点击时按**当前光标位置**重新吸附一次，而不是复用 hover 期间记下的焦点。
   *
   * 两个原因：
   *   1. hover 焦点是在 mousemove 里算的，快速点下时可能还停在进入那一刻的值；
   *   2. 光标刚进入就得点击（触控板轻点）时，某些路径下 mousemove 还没触发过，
   *      `focusIdxRef` 仍是 -1 —— 表现成「点了没反应」。这里兜底再算一次。
   */
  const onZoneClick = useCallback(
    (e: React.MouseEvent) => {
      const cur = entriesRef.current
      if (cur.length === 0) return
      const idx = nearestIndexFromY(cur.length, e.clientY, railCenterRef.current, fisheyeRef.current)
      const target = idx >= 0 ? idx : focusIdxRef.current
      if (target >= 0 && target < cur.length) {
        deactivate()
        onSelectRef.current(cur[target].messageId)
      }
    },
    [deactivate],
  )

  return (
    <div
      ref={zoneRef}
      className="absolute right-0 top-1/2 -translate-y-1/2 z-[5] select-none"
      style={{ pointerEvents: 'none', paddingLeft: `${visual.zonePadLeft}px` }}
      onMouseMove={onZoneMove}
      onMouseLeave={onZoneLeave}
      onClick={onZoneClick}
      data-haptic="light"
    >
      <div
        className="flex justify-end py-1"
        style={{
          pointerEvents: 'auto',
          paddingRight: `${visual.rightOffset}px`,
          paddingLeft: `${visual.hitPadLeft}px`,
          width: `${visual.pointerHitWidth + visual.hitPadLeft + visual.rightOffset}px`,
        }}
        onMouseEnter={onTickEnter}
      >
        <div ref={railRef} className="pointer-events-none flex flex-col items-end">
          <TickRail entries={entries} visual={visual} />
        </div>
      </div>
    </div>
  )
})

// ─── TouchFisheye ───────────────────────────

const TouchFisheye = memo(function TouchFisheye({ entries, onSelect, visual, ownerVisibleIndex }: FisheyeProps) {
  const railRef = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  const touchingRef = useRef(false)
  const prevFocusRef = useRef(-1)
  // tick 与 label 元素缓存（仅用于低频焦点切换；entries 变化时清空）
  const ticksRef = useRef<HTMLElement[]>([])
  const labelsRef = useRef<HTMLElement[]>([])
  const railCenterRef = useRef(0)

  const entriesRef = useRef(entries)
  const onSelectRef = useRef(onSelect)
  const ownerVisibleIndexRef = useRef(ownerVisibleIndex)
  const fisheyeRef = useRef(visual.fisheye)
  useEffect(() => {
    entriesRef.current = entries
    onSelectRef.current = onSelect
    ownerVisibleIndexRef.current = ownerVisibleIndex
    fisheyeRef.current = visual.fisheye
  })

  useEffect(() => {
    ticksRef.current = []
    labelsRef.current = []
    prevFocusRef.current = -1
  }, [entries])

  useLayoutEffect(() => {
    railCenterRef.current = syncRailCenter(railRef.current)
  }, [entries, visual])

  useEffect(() => {
    const onResize = () => {
      railCenterRef.current = syncRailCenter(railRef.current)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const getRailElements = useCallback(() => {
    if (ticksRef.current.length === 0 && railRef.current) {
      ticksRef.current = Array.from(railRef.current.querySelectorAll<HTMLElement>('[data-oi-tick]'))
      labelsRef.current = Array.from(railRef.current.querySelectorAll<HTMLElement>('[data-oi-label]'))
    }
    return { ticks: ticksRef.current, labels: labelsRef.current }
  }, [])

  // visible 高亮：仅在 ownerVisibleIndex 变化且未交互时更新（低频、非热路径）
  useEffect(() => {
    if (touchingRef.current) return
    const { ticks, labels } = getRailElements()
    repaintRail(ticks, labels, -1, ownerVisibleIndex, fisheyeRef.current)
  }, [ownerVisibleIndex, entries, getRailElements])

  const vibrate = useCallback(() => {
    hapticTap('light')
  }, [])

  useEffect(() => {
    const el = railRef.current
    if (!el) return

    const onStart = (e: TouchEvent) => {
      const touch = e.touches[0]
      if (!touch) return
      e.preventDefault()
      touchingRef.current = true
      prevFocusRef.current = -1
      railCenterRef.current = syncRailCenter(el)
      const y = touch.clientY
      getRailElements()
      // 直接用 ref 显示遮罩，不触发 React 重渲染
      if (backdropRef.current) backdropRef.current.style.display = 'flex'
      updateFocus(y)
    }
    const onMove = (e: TouchEvent) => {
      if (!touchingRef.current) return
      const touch = e.touches[0]
      if (!touch) return
      e.preventDefault()
      updateFocus(touch.clientY)
    }
    // 算焦点 + 触觉 + overlay 标题（仅在焦点变化时更新）
    const updateFocus = (y: number) => {
      const next = nearestIndexFromY(entriesRef.current.length, y, railCenterRef.current, fisheyeRef.current)
      if (next === prevFocusRef.current) return
      prevFocusRef.current = next
      const { ticks, labels } = getRailElements()
      repaintRail(ticks, labels, next, ownerVisibleIndexRef.current, fisheyeRef.current)
      const ov = overlayRef.current
      if (next >= 0) {
        vibrate()
        if (ov) {
          ov.textContent = entriesRef.current[next]?.overlayLabel ?? ''
          ov.style.opacity = '1'
          ov.style.transform = 'translateY(0px)'
        }
      } else if (ov) {
        ov.style.opacity = '0'
        ov.style.transform = 'translateY(4px)'
      }
    }
    const onEnd = () => {
      if (!touchingRef.current) return
      const idx = prevFocusRef.current
      const cur = entriesRef.current
      if (idx >= 0 && idx < cur.length) onSelectRef.current(cur[idx].messageId)

      touchingRef.current = false
      prevFocusRef.current = -1
      const title = overlayRef.current
      if (title) {
        title.style.opacity = '0'
        title.style.transform = 'translateY(4px)'
      }
      if (backdropRef.current) backdropRef.current.style.display = 'none'
      const { ticks, labels } = getRailElements()
      repaintRail(ticks, labels, -1, ownerVisibleIndexRef.current, fisheyeRef.current)
    }

    el.addEventListener('touchstart', onStart, { passive: false })
    document.addEventListener('touchmove', onMove, { passive: false })
    document.addEventListener('touchend', onEnd)
    document.addEventListener('touchcancel', onEnd)
    return () => {
      el.removeEventListener('touchstart', onStart)
      document.removeEventListener('touchmove', onMove)
      document.removeEventListener('touchend', onEnd)
      document.removeEventListener('touchcancel', onEnd)
    }
  }, [getRailElements, vibrate])

  return (
    <div>
      <div
        ref={backdropRef}
        className="absolute inset-0 z-[14] bg-bg-100/40 backdrop-blur-sm flex items-start justify-center pointer-events-none"
        style={{ display: 'none', paddingTop: `calc(30% + var(--app-safe-top, 0px))` }}
      >
        <div
          ref={overlayRef}
          className={`px-5 py-2 max-w-[75vw] text-center ${visual.overlayClassName}`}
          style={{
            opacity: 0,
            transform: 'translateY(4px)',
            transition: 'opacity 0.15s ease-out, transform 0.15s ease-out',
          }}
        />
      </div>

      <div
        ref={railRef}
        className="absolute top-1/2 -translate-y-1/2 z-[15] flex flex-col items-end select-none"
        style={{ right: `${visual.rightOffset}px` }}
      >
        <TickRail entries={entries} visual={visual} />
      </div>
    </div>
  )
})
