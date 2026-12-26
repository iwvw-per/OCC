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

import { memo, useMemo, useRef, useState, useEffect, useLayoutEffect, useCallback } from 'react'
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { NativeTooltip } from './ui'
import { ChevronLeftIcon, ChevronRightIcon } from './Icons'
import type { Message } from '../types/message'
import { useChatViewport, CHAT_VIEWPORT_MOBILE_BREAKPOINT } from '../features/chat/chatViewport'
import { hapticTap } from '../utils/haptics'
import {
  bucketOutlineEntries,
  buildOutlineSourceEntries,
  computeOutlineMaxBuckets,
  findBiasedVisibleIndex,
  findBucketIndexForEntry,
  truncateOutlineLabel,
  type OutlineBucket,
  type OutlineSourceEntry,
} from './outlineIndexModel'
import type { OutlineFisheyeConfig } from './outlineFisheye'

const EMPTY_MESSAGES: Message[] = []
const OUTLINE_SIDE_STORAGE_KEY = 'occ:outline-side'

type OutlineSide = 'left' | 'right'

function loadOutlineSide(): OutlineSide {
  try {
    return localStorage.getItem(OUTLINE_SIDE_STORAGE_KEY) === 'left' ? 'left' : 'right'
  } catch {
    return 'right'
  }
}

function saveOutlineSide(side: OutlineSide): void {
  try {
    localStorage.setItem(OUTLINE_SIDE_STORAGE_KEY, side)
  } catch {
    // ignore storage errors
  }
}

// ─── Types ──────────────────────────────────

interface OutlineEntry {
  messageId: string
  title: string
  fullTitle: string
  railLabel: string
  overlayLabel: string
  role: 'user' | 'assistant'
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
  buckets: OutlineBucket<OutlineEntry>[]
  totalCount: number
  activeMessageId: string | null
  side: OutlineSide
  onToggleSide: () => void
  onSelect: (messageId: string) => void
  visual: VisualConfig
  /** 当前可见区域所属 user prompt 在 buckets 中的位置。 */
  ownerVisibleIndex: number
}

// ─── Rail Presets (无鱼眼位移，按条吸附) ────

const DESKTOP_FISHEYE: FisheyeConfig = {
  tickWidth: { min: 5.5, max: 12 },
  tickHeight: 12,
  margin: { min: 3, max: 3 },
  labelThreshold: 1,
  css: { strengthRadius: 16, shiftAmp: 0, shiftRadius: 16, ease: 0.14 },
}

const COMPACT_FISHEYE: FisheyeConfig = {
  tickWidth: { min: 4.5, max: 10 },
  tickHeight: 10,
  margin: { min: 2.5, max: 2.5 },
  labelThreshold: 1,
  css: { strengthRadius: 14, shiftAmp: 0, shiftRadius: 14, ease: 0.14 },
}

// ─── Visual Presets ─────────────────────────

const DESKTOP_VISUAL: VisualConfig = {
  rightOffset: 12,
  /**
   * 命中区向左额外扩出的宽度：不改变轨道右对齐位置，让靠近轨道左侧的移动也能稳定吸附。
   */
  hitPadLeft: 14,
  pointerHitWidth: 12,
  zonePadLeft: 200,
  labelClassName:
    'rounded-md border border-popover-border bg-menu px-2.5 py-1 text-ui-sm font-medium leading-none text-text-100 shadow-floating',
  overlayClassName: 'text-ui-lg font-semibold text-text-100',
  fisheye: DESKTOP_FISHEYE,
  railLabelMax: 24,
  overlayLabelMax: 40,
  maxEntries: 30,
}

const COMPACT_VISUAL: VisualConfig = {
  rightOffset: 10,
  // 触摸端同样放宽：手指落点比鼠标更粗，窄命中区不易命中
  hitPadLeft: 12,
  pointerHitWidth: 10,
  zonePadLeft: 140,
  labelClassName:
    'rounded-md border border-popover-border bg-menu px-2 py-0.5 text-ui-sm font-medium leading-none text-text-100 shadow-floating',
  overlayClassName: 'text-ui-base font-semibold text-text-100',
  fisheye: COMPACT_FISHEYE,
  railLabelMax: 14,
  overlayLabelMax: 32,
  maxEntries: 24,
}

// ─── Rail Geometry Helpers ──────────────────────────────────────────

function syncRailTop(rail: HTMLElement | null): number {
  if (!rail) return 0
  return rail.getBoundingClientRect().top
}

/**
 * 在「线段 + 圆点等间距」轨道上按 clientY 精确求最近刻度下标（零 DOM 读）。
 * 每个元素按自身真实高度（线段 tickHeight / 圆点 tickWidth.min）排布，间距统一为 margin.min * 2。
 */
function nearestBucketFromY(
  buckets: ReadonlyArray<{ isGrouped: boolean }>,
  clientY: number,
  railTop: number,
  fisheye: FisheyeConfig,
): number {
  if (buckets.length === 0) return -1
  const gap = fisheye.margin.min * 2
  const segH = fisheye.tickHeight
  const dotH = fisheye.tickWidth.min
  let cursor = railTop
  let bestIdx = 0
  let bestDist = Infinity
  for (let i = 0; i < buckets.length; i++) {
    const h = buckets[i].isGrouped ? segH : dotH
    const center = cursor + h / 2
    const dist = Math.abs(clientY - center)
    if (dist < bestDist) {
      bestDist = dist
      bestIdx = i
    }
    cursor += h + gap
  }
  return bestIdx
}

/** 计算指定桶中心在整条轨道中的纵向百分比位置（供悬浮卡片对齐）。 */
function bucketCenterPercent(
  buckets: ReadonlyArray<{ isGrouped: boolean }>,
  targetIndex: number,
  fisheye: FisheyeConfig,
): number {
  if (buckets.length <= 1 || targetIndex < 0) return 50
  const gap = fisheye.margin.min * 2
  const segH = fisheye.tickHeight
  const dotH = fisheye.tickWidth.min
  let total = 0
  let targetCenter = 0
  for (let i = 0; i < buckets.length; i++) {
    const h = buckets[i].isGrouped ? segH : dotH
    if (i === targetIndex) targetCenter = total + h / 2
    total += h + (i < buckets.length - 1 ? gap : 0)
  }
  if (total <= 0) return 50
  return Math.max(8, Math.min(92, (targetCenter / total) * 100))
}

/** 鱼眼几何与命中判定：纯函数，见 outlineFisheye（与 CSS `--oi-shift` 同一条公式） */

function formatEntries(entries: OutlineSourceEntry[], visual: VisualConfig): OutlineEntry[] {
  return entries.map(entry => ({
    messageId: entry.messageId,
    title: entry.title,
    fullTitle: entry.title,
    railLabel: truncateOutlineLabel(entry.title, visual.railLabelMax),
    overlayLabel: truncateOutlineLabel(entry.title, visual.overlayLabelMax),
    role: entry.role ?? 'user',
    // 未标注视为已加载：老调用方（消息派生条目）不带这个字段，
    // 而那些条目本来就来自内存里的消息。
    loaded: entry.loaded !== false,
  }))
}

/** 从聚合桶里选一个点击/触摸直达目标：若当前活跃轮次就在桶内则跳它，否则跳桶内首条。 */
function pickBucketTargetId(bucket: OutlineBucket<OutlineEntry>, activeMessageId: string | null): string {
  if (activeMessageId && bucket.items.some(item => item.messageId === activeMessageId)) {
    return activeMessageId
  }
  return bucket.items[0].messageId
}

// ─── Shared: TickRail ───────────────────────

interface TickRailProps {
  buckets: OutlineBucket<OutlineEntry>[]
  visual: VisualConfig
  side: OutlineSide
  /**
   * 悬停标题胶囊的点击回调（仅指针端提供）。
   *
   * 胶囊本身定位在索引点左侧、且默认 pointer-events:none，此前点击会直接穿透，
   * 只有点索引点才跳转。提供回调时胶囊在吸附态变为可点击，点击直达该轮次。
   */
  onLabelSelect?: (messageId: string) => void
}

const TICK_COLORS = {
  focused: { bg: 'hsl(var(--accent-brand))', shadow: 'none' },
  visible: { bg: 'hsl(var(--text-100))', shadow: 'none' },
  default: { bg: 'hsl(var(--border-300))', shadow: 'none' },
} as const

/** 按条吸附更新所有 tick 与 label：仅在 focusIndex/visibleIndex 变化时执行，
 *  不触发 React 重渲染。单对话为圆点，聚合组为竖向线段。 */
function repaintRail(
  ticks: HTMLElement[],
  labels: HTMLElement[],
  focusIndex: number,
  visibleIndex: number,
  _fisheye: FisheyeConfig,
  side: OutlineSide = 'right',
) {
  const hiddenShift = side === 'left' ? '-6px' : '6px'
  for (let i = 0; i < ticks.length; i++) {
    const tick = ticks[i]
    const label = labels[i]
    const isFocused = i === focusIndex
    const isVisible = i === visibleIndex
    const state = isFocused ? 'focused' : isVisible ? 'visible' : 'default'
    if (tick) {
      const isSegment = tick.dataset.oiShape === 'segment'
      tick.style.backgroundColor = TICK_COLORS[state].bg
      tick.style.boxShadow = TICK_COLORS[state].shadow
      tick.style.transform = isSegment
        ? isFocused
          ? 'scale(1.3, 1.1)'
          : isVisible
            ? 'scale(1.2, 1.05)'
            : 'scale(1)'
        : isFocused
          ? 'scale(1.5)'
          : isVisible
            ? 'scale(1.3)'
            : 'scale(1)'
    }
    if (label) {
      label.style.opacity = isFocused ? '1' : '0'
      label.style.transform = isFocused ? 'translateX(0px)' : `translateX(${hiddenShift})`
      // 只有指针端（可点击）且在吸附态才接收点击，其余时刻保持穿透，
      // 否则隐藏的胶囊会挡住下方正文的点击。
      label.style.pointerEvents = isFocused && label.dataset.oiClickable === '1' ? 'auto' : 'none'
    }
  }
}

function buildItemStyle(fisheye: FisheyeConfig, grouped: boolean): CSSProperties {
  return {
    height: grouped ? `${fisheye.tickHeight}px` : `${fisheye.tickWidth.min}px`,
  }
}

/** 刻度基础样式：居中缩放，单对话渲染圆点、聚合组渲染竖向线段。 */
function buildTickStyle(fisheye: FisheyeConfig, grouped: boolean): CSSProperties {
  const segWidth = fisheye.tickWidth.min >= 5 ? 4.5 : 4
  return {
    width: grouped ? `${segWidth}px` : `${fisheye.tickWidth.min}px`,
    height: grouped ? `${fisheye.tickHeight}px` : `${fisheye.tickWidth.min}px`,
    backgroundColor: TICK_COLORS.default.bg,
    transformOrigin: 'center center',
    transform: 'scale(1)',
    transition: `transform ${fisheye.css.ease}s cubic-bezier(0.16, 1, 0.3, 1), background-color 120ms ease-out`,
  }
}

/** label 样式：默认隐藏，仅当前吸附条平滑滑出。 */
function buildLabelStyle(fisheye: FisheyeConfig, side: OutlineSide): CSSProperties {
  const { css } = fisheye
  return {
    opacity: 0,
    transform: `translateX(${side === 'left' ? '-6px' : '6px'})`,
    transition: `opacity 120ms ease-out, transform ${css.ease}s cubic-bezier(0.16, 1, 0.3, 1)`,
    willChange: 'opacity, transform',
  }
}

function TickRail({ buckets, visual, side, onLabelSelect }: TickRailProps) {
  const dotItemStyle = buildItemStyle(visual.fisheye, false)
  const segItemStyle = buildItemStyle(visual.fisheye, true)
  const dotTickStyle = buildTickStyle(visual.fisheye, false)
  const segmentTickStyle = buildTickStyle(visual.fisheye, true)
  const labelStyle = buildLabelStyle(visual.fisheye, side)
  const labelAnchorClass = side === 'left' ? 'left-full ml-2.5' : 'right-full mr-2.5'
  return (
    <>
      {buckets.map(bucket => {
        const first = bucket.items[0]
        const isLoaded = bucket.items.some(item => item.loaded !== false)
        const grouped = bucket.isGrouped
        return (
          <NativeTooltip key={bucket.id}>
            <div
              data-oi-item
              data-oi-loaded={isLoaded ? '1' : '0'}
              data-oi-grouped={grouped ? '1' : '0'}
              className="relative flex w-3 items-center justify-center cursor-default-ui"
              style={grouped ? segItemStyle : dotItemStyle}
              title={grouped ? undefined : first.fullTitle}
            >
              {/* 单条模式保留轻量胶囊；聚合桶悬停时改由 Group Popover Card 承接完整列表 */}
              <div
                data-oi-label
                data-oi-clickable={onLabelSelect ? '1' : undefined}
                className={
                  grouped
                    ? 'hidden'
                    : `absolute ${labelAnchorClass} whitespace-nowrap pointer-events-none ${visual.labelClassName}`
                }
                style={labelStyle}
                onMouseDown={e => {
                  // 阻止 mousedown 抢焦点导致吸附态提前丢失，让 click 能正常落到胶囊上
                  if (onLabelSelect) e.preventDefault()
                }}
                onClick={
                  onLabelSelect
                    ? e => {
                        e.stopPropagation()
                        onLabelSelect(first.messageId)
                      }
                    : undefined
                }
              >
                {first.railLabel}
              </div>
              <div
                data-oi-tick
                data-oi-shape={grouped ? 'segment' : 'dot'}
                data-oi-loaded={isLoaded ? '1' : '0'}
                className="rounded-full shrink-0"
                style={{
                  ...(grouped ? segmentTickStyle : dotTickStyle),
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
  const [side, setSide] = useState<OutlineSide>(loadOutlineSide)
  const [viewportHeight, setViewportHeight] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight : 800,
  )

  const handleToggleSide = useCallback(() => {
    setSide(prev => {
      const next: OutlineSide = prev === 'right' ? 'left' : 'right'
      saveOutlineSide(next)
      return next
    })
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onResize = () => setViewportHeight(window.innerHeight)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const outlineSourceEntries = useMemo(
    () => sourceEntries ?? buildOutlineSourceEntries(messages),
    [messages, sourceEntries],
  )
  const allEntries = useMemo(() => formatEntries(outlineSourceEntries, visual), [outlineSourceEntries, visual])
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

  const maxBuckets = useMemo(() => {
    const pitch = visual.fisheye.tickHeight + visual.fisheye.margin.min * 2
    return computeOutlineMaxBuckets(viewportHeight, pitch, visual.maxEntries)
  }, [viewportHeight, visual.fisheye.margin.min, visual.fisheye.tickHeight, visual.maxEntries])

  const buckets = useMemo(() => bucketOutlineEntries(allEntries, maxBuckets), [allEntries, maxBuckets])

  const ownerVisibleEntryIndex = useMemo(
    () => findBiasedVisibleIndex(allEntries, ownerVisibleIds),
    [allEntries, ownerVisibleIds],
  )
  const activeMessageId =
    ownerVisibleEntryIndex >= 0 ? (allEntries[ownerVisibleEntryIndex]?.messageId ?? null) : null
  const ownerVisibleIndex = useMemo(
    () => findBucketIndexForEntry(buckets, ownerVisibleEntryIndex),
    [buckets, ownerVisibleEntryIndex],
  )

  if (allEntries.length < 2) return null

  if (layout.viewportWidth < CHAT_VIEWPORT_MOBILE_BREAKPOINT) return null

  return (
    <>
      {allEntries.length < 2 ? null : interaction.outlineInteraction === 'touch' ? (
        <TouchFisheye
          buckets={buckets}
          totalCount={allEntries.length}
          activeMessageId={activeMessageId}
          side={side}
          onToggleSide={handleToggleSide}
          onSelect={onScrollToMessageId}
          visual={visual}
          ownerVisibleIndex={ownerVisibleIndex}
        />
      ) : (
        <PointerFisheye
          buckets={buckets}
          totalCount={allEntries.length}
          activeMessageId={activeMessageId}
          side={side}
          onToggleSide={handleToggleSide}
          onSelect={onScrollToMessageId}
          visual={visual}
          ownerVisibleIndex={ownerVisibleIndex}
        />
      )}
    </>
  )
})

// ─── PointerFisheye ─────────────────────────

const PointerFisheye = memo(function PointerFisheye({
  buckets,
  totalCount,
  activeMessageId,
  side,
  onToggleSide,
  onSelect,
  visual,
  ownerVisibleIndex,
}: FisheyeProps) {
  const { t } = useTranslation('components')
  const zoneRef = useRef<HTMLDivElement>(null)
  const railRef = useRef<HTMLDivElement>(null)
  const hoveringRef = useRef(false)
  const hoveringPopoverRef = useRef(false)
  const focusIdxRef = useRef(-1)
  const [isHoveringRail, setIsHoveringRail] = useState(false)
  const [hoveredGroupIndex, setHoveredGroupIndex] = useState(-1)
  // tick 与 label 元素缓存（仅用于焦点/可见态切换时原地更新样式；buckets 变化时清空）
  const ticksRef = useRef<HTMLElement[]>([])
  const labelsRef = useRef<HTMLElement[]>([])
  const railTopRef = useRef(0)
  const bucketsRef = useRef(buckets)
  const activeMessageIdRef = useRef(activeMessageId)
  const sideRef = useRef(side)
  const onSelectRef = useRef(onSelect)
  const ownerVisibleIndexRef = useRef(ownerVisibleIndex)
  const fisheyeRef = useRef(visual.fisheye)
  useEffect(() => {
    bucketsRef.current = buckets
    activeMessageIdRef.current = activeMessageId
    sideRef.current = side
    onSelectRef.current = onSelect
    ownerVisibleIndexRef.current = ownerVisibleIndex
    fisheyeRef.current = visual.fisheye
  })

  useEffect(() => {
    ticksRef.current = []
    labelsRef.current = []
    focusIdxRef.current = -1
    // eslint-disable-next-line react-hooks/set-state-in-effect -- buckets 重建时重置悬停聚合卡片
    setHoveredGroupIndex(-1)
  }, [buckets, side])

  useLayoutEffect(() => {
    railTopRef.current = syncRailTop(railRef.current)
  }, [buckets, visual, side])

  useEffect(() => {
    const onResize = () => {
      railTopRef.current = syncRailTop(railRef.current)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  /** 缓存 tick/label 元素列表（不读 layout，buckets 变化时清空）。 */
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
    repaintRail(ticks, labels, -1, ownerVisibleIndex, fisheyeRef.current, side)
  }, [ownerVisibleIndex, buckets, side, getRailElements])

  const setZoneActive = useCallback((active: boolean) => {
    const z = zoneRef.current
    if (z) z.style.pointerEvents = active ? 'auto' : 'none'
  }, [])

  const syncHoveredGroup = useCallback((idx: number) => {
    const target = idx >= 0 ? bucketsRef.current[idx] : undefined
    const nextGroup = target?.isGrouped ? idx : -1
    setHoveredGroupIndex(prev => (prev === nextGroup ? prev : nextGroup))
  }, [])

  const deactivate = useCallback(() => {
    hoveringRef.current = false
    hoveringPopoverRef.current = false
    focusIdxRef.current = -1
    setIsHoveringRail(false)
    setHoveredGroupIndex(-1)
    setZoneActive(false)
    // 恢复 visible 高亮
    const { ticks, labels } = getRailElements()
    repaintRail(ticks, labels, -1, ownerVisibleIndexRef.current, fisheyeRef.current, sideRef.current)
  }, [setZoneActive, getRailElements])

  const onTickEnter = useCallback(
    (e: React.MouseEvent) => {
      hoveringRef.current = true
      hoveringPopoverRef.current = false
      setIsHoveringRail(true)
      setZoneActive(true)
      const rail = railRef.current
      if (!rail) return
      railTopRef.current = syncRailTop(rail)
      const { ticks, labels } = getRailElements()
      const next = nearestBucketFromY(bucketsRef.current, e.clientY, railTopRef.current, fisheyeRef.current)
      focusIdxRef.current = next
      repaintRail(ticks, labels, next, ownerVisibleIndexRef.current, fisheyeRef.current, sideRef.current)
      syncHoveredGroup(next)
    },
    [setZoneActive, getRailElements, syncHoveredGroup],
  )

  const onZoneMove = useCallback(
    (e: React.MouseEvent) => {
      if (!railRef.current || hoveringPopoverRef.current) return
      // 按条离散吸附：只在吸附下标变化时更新样式
      const next = nearestBucketFromY(bucketsRef.current, e.clientY, railTopRef.current, fisheyeRef.current)
      if (next !== focusIdxRef.current) {
        const { ticks, labels } = getRailElements()
        focusIdxRef.current = next
        repaintRail(ticks, labels, next, ownerVisibleIndexRef.current, fisheyeRef.current, sideRef.current)
        syncHoveredGroup(next)
      }
    },
    [getRailElements, syncHoveredGroup],
  )
  const onZoneLeave = useCallback(() => deactivate(), [deactivate])

  /**
   * 点击轨道时按当前光标位置重新吸附：单条直接跳转；聚合桶跳到桶内活跃条或首条。
   */
  const onTickClick = useCallback(
    (e: React.MouseEvent) => {
      const cur = bucketsRef.current
      if (cur.length === 0) return
      const idx = nearestBucketFromY(cur, e.clientY, railTopRef.current, fisheyeRef.current)
      const target = idx >= 0 ? idx : focusIdxRef.current
      if (target >= 0 && target < cur.length) {
        const msgId = pickBucketTargetId(cur[target], activeMessageIdRef.current)
        deactivate()
        onSelectRef.current(msgId)
      }
    },
    [deactivate],
  )

  /**
   * 点击悬停胶囊：直达该轮次。
   *
   * 胶囊只覆盖吸附中的那一条，直接用它自己的 messageId 跳转，不再按光标位置
   * 二次吸附（胶囊在索引点左侧，光标坐标与轨道不在同一列）。
   */
  const handleLabelSelect = useCallback(
    (messageId: string) => {
      deactivate()
      onSelectRef.current(messageId)
    },
    [deactivate],
  )

  const isLeft = side === 'left'
  const hoveredBucket = hoveredGroupIndex >= 0 ? buckets[hoveredGroupIndex] : undefined
  const hitColWidth = visual.pointerHitWidth + visual.hitPadLeft + visual.rightOffset
  const popoverOffset = hitColWidth + 4
  const popoverTopPercent = bucketCenterPercent(buckets, hoveredGroupIndex, visual.fisheye)
  const zonePad = hoveredBucket ? Math.max(visual.zonePadLeft, 316) : visual.zonePadLeft
  const toggleHint = isLeft ? t('outlineIndex.moveRight') : t('outlineIndex.moveLeft')

  return (
    <div
      ref={zoneRef}
      className={`absolute top-1/2 -translate-y-1/2 z-[5] select-none ${isLeft ? 'left-0' : 'right-0'}`}
      style={{
        pointerEvents: 'none',
        paddingLeft: isLeft ? undefined : `${zonePad}px`,
        paddingRight: isLeft ? `${zonePad}px` : undefined,
      }}
      onMouseMove={onZoneMove}
      onMouseLeave={onZoneLeave}
      data-haptic="light"
    >
      {/* 聚合桶悬浮展开卡片：完整展示该区间内全部用户轮次，可滚动并点击直达 */}
      {hoveredBucket && hoveredBucket.isGrouped && (
        <div
          data-oi-group-popover
          className="absolute z-[6] w-[296px] -translate-y-1/2 overflow-hidden rounded-xl border border-popover-border bg-menu shadow-floating pointer-events-auto"
          style={{
            left: isLeft ? `${popoverOffset}px` : undefined,
            right: isLeft ? undefined : `${popoverOffset}px`,
            top: `${popoverTopPercent}%`,
          }}
          onMouseEnter={() => {
            hoveringPopoverRef.current = true
          }}
          onMouseLeave={() => {
            hoveringPopoverRef.current = false
          }}
          onClick={e => e.stopPropagation()}
        >
          <div className="flex items-baseline justify-between gap-2 border-b border-edge-muted/60 px-3.5 py-2.5">
            <span className="text-ui-sm font-semibold text-text-100 tabular-nums">
              {t('outlineIndex.groupRange', {
                start: hoveredBucket.startIndex + 1,
                end: hoveredBucket.endIndex + 1,
              })}
            </span>
            <span className="text-ui-xs text-text-400 tabular-nums">
              {t('outlineIndex.groupCount', { count: hoveredBucket.items.length })} ·{' '}
              {t('outlineIndex.totalCount', { total: totalCount })}
            </span>
          </div>
          <div className="max-h-[340px] overflow-y-auto p-1.5 space-y-0.5">
            {hoveredBucket.items.map((item, idx) => {
              const turnNumber = hoveredBucket.startIndex + idx + 1
              const isActive = item.messageId === activeMessageId
              const isLoaded = item.loaded !== false
              return (
                <button
                  key={item.messageId}
                  type="button"
                  onClick={() => {
                    deactivate()
                    onSelectRef.current(item.messageId)
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left transition-colors duration-100 hover:bg-hover active:bg-selected ${
                    isActive ? 'bg-selected/75 text-text-100 font-medium' : 'text-text-200'
                  } ${isLoaded ? '' : 'opacity-60'}`}
                >
                  <span className="w-7 shrink-0 font-mono text-ui-xs text-text-400 tabular-nums">
                    #{turnNumber}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-ui-sm leading-snug">{item.fullTitle}</span>
                  {isActive && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-brand" />}
                </button>
              )
            })}
          </div>
        </div>
      )}

      <div
        className={`flex flex-col py-1 ${isLeft ? 'items-start' : 'items-end'}`}
        style={{
          pointerEvents: 'auto',
          paddingLeft: `${isLeft ? visual.rightOffset : visual.hitPadLeft}px`,
          paddingRight: `${isLeft ? visual.hitPadLeft : visual.rightOffset}px`,
          width: `${hitColWidth}px`,
        }}
        onMouseEnter={onTickEnter}
        onClick={onTickClick}
      >
        <div
          ref={railRef}
          className={`pointer-events-none flex flex-col ${isLeft ? 'items-start' : 'items-end'}`}
          style={{ gap: `${visual.fisheye.margin.min * 2}px` }}
        >
          <TickRail buckets={buckets} visual={visual} side={side} onLabelSelect={handleLabelSelect} />
        </div>

        {/* 底部左右切换箭头：仅悬停轨道时显现 */}
        <NativeTooltip>
          <button
            type="button"
            title={toggleHint}
            aria-label={toggleHint}
            onMouseEnter={() => {
              hoveringPopoverRef.current = true
            }}
            onMouseLeave={() => {
              hoveringPopoverRef.current = false
            }}
            onClick={e => {
              e.stopPropagation()
              deactivate()
              onToggleSide()
            }}
            className={`mt-2 flex h-5 w-5 -mx-1 items-center justify-center rounded-md text-text-400 transition-opacity duration-150 hover:bg-hover hover:text-text-100 active:bg-selected ${
              isHoveringRail ? 'opacity-75 hover:opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
            }`}
          >
            {isLeft ? <ChevronRightIcon size={12} /> : <ChevronLeftIcon size={12} />}
          </button>
        </NativeTooltip>
      </div>
    </div>
  )
})

// ─── TouchFisheye ───────────────────────────

const TouchFisheye = memo(function TouchFisheye({
  buckets,
  activeMessageId,
  side,
  onSelect,
  visual,
  ownerVisibleIndex,
}: FisheyeProps) {
  const railRef = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  const touchingRef = useRef(false)
  const prevFocusRef = useRef(-1)
  // tick 与 label 元素缓存（仅用于低频焦点切换；buckets 变化时清空）
  const ticksRef = useRef<HTMLElement[]>([])
  const labelsRef = useRef<HTMLElement[]>([])
  const railTopRef = useRef(0)

  const bucketsRef = useRef(buckets)
  const activeMessageIdRef = useRef(activeMessageId)
  const onSelectRef = useRef(onSelect)
  const ownerVisibleIndexRef = useRef(ownerVisibleIndex)
  const fisheyeRef = useRef(visual.fisheye)
  useEffect(() => {
    bucketsRef.current = buckets
    activeMessageIdRef.current = activeMessageId
    onSelectRef.current = onSelect
    ownerVisibleIndexRef.current = ownerVisibleIndex
    fisheyeRef.current = visual.fisheye
  })

  useEffect(() => {
    ticksRef.current = []
    labelsRef.current = []
    prevFocusRef.current = -1
  }, [buckets])

  useLayoutEffect(() => {
    railTopRef.current = syncRailTop(railRef.current)
  }, [buckets, visual])

  useEffect(() => {
    const onResize = () => {
      railTopRef.current = syncRailTop(railRef.current)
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
  }, [ownerVisibleIndex, buckets, getRailElements])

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
      railTopRef.current = syncRailTop(el)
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
      const next = nearestBucketFromY(bucketsRef.current, y, railTopRef.current, fisheyeRef.current)
      if (next === prevFocusRef.current) return
      prevFocusRef.current = next
      const { ticks, labels } = getRailElements()
      repaintRail(ticks, labels, next, ownerVisibleIndexRef.current, fisheyeRef.current)
      const ov = overlayRef.current
      if (next >= 0) {
        vibrate()
        if (ov) {
          const bucket = bucketsRef.current[next]
          const firstLabel = bucket?.items[0]?.overlayLabel ?? ''
          ov.textContent = bucket?.isGrouped
            ? `#${bucket.startIndex + 1}–${bucket.endIndex + 1} · ${firstLabel}`
            : firstLabel
          ov.style.opacity = '1'
          ov.style.transform = 'translateY(0px)'
        }
      } else if (ov) {
        ov.style.opacity = '0'
        ov.style.transform = 'translateY(4px)'
      }
    }
    const finishTouch = (commit: boolean) => {
      if (!touchingRef.current) return
      const idx = prevFocusRef.current
      const cur = bucketsRef.current
      if (commit && idx >= 0 && idx < cur.length) {
        onSelectRef.current(pickBucketTargetId(cur[idx], activeMessageIdRef.current))
      }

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
    const onEnd = () => finishTouch(true)
    const onCancel = () => finishTouch(false)

    el.addEventListener('touchstart', onStart, { passive: false })
    document.addEventListener('touchmove', onMove, { passive: false })
    document.addEventListener('touchend', onEnd)
    document.addEventListener('touchcancel', onCancel)
    return () => {
      el.removeEventListener('touchstart', onStart)
      document.removeEventListener('touchmove', onMove)
      document.removeEventListener('touchend', onEnd)
      document.removeEventListener('touchcancel', onCancel)
    }
  }, [getRailElements, vibrate])

  return (
    <div>
      <div
        ref={backdropRef}
        className="absolute inset-0 z-[14] bg-bg-100/40 flex items-start justify-center pointer-events-none"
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
        className={`absolute top-1/2 -translate-y-1/2 z-[15] flex flex-col select-none ${side === 'left' ? 'items-start' : 'items-end'}`}
        style={{
          left: side === 'left' ? `${visual.rightOffset}px` : undefined,
          right: side === 'left' ? undefined : `${visual.rightOffset}px`,
          gap: `${visual.fisheye.margin.min * 2}px`,
        }}
      >
        <TickRail buckets={buckets} visual={visual} side={side} />
      </div>
    </div>
  )
})
