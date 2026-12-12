/**
 * SplitContainer — Recursive split tree renderer with draggable dividers.
 *
 * Renders a PaneNode tree: leaves are rendered via `renderLeaf`, splits are
 * rendered as CSS grid containers with a thin draggable divider between them.
 *
 * Performance strategy for drag resize:
 * - Layout uses CSS grid (grid-template-columns / grid-template-rows).
 * - During drag: modify grid-template directly on the DOM element, bypassing
 *   React and the store entirely. rAF throttles writes to one per frame.
 * - On pointerup: clear inline styles and commit the final ratio to the store.
 * - Pane wrappers use `contain: layout style` to isolate internal reflow,
 *   but do NOT use `overflow: hidden` so that ring / box-shadow borders
 *   on child ChatPane components remain visible.
 *
 * Fullscreen mode:
 * - When `fullscreenPaneId` is set, the tree is still rendered to preserve
 *   React state and DOM, but non-fullscreen leaves get `content-visibility: hidden`
 *   and the fullscreen leaf is pulled out of flow via absolute positioning to
 *   cover the entire container. This avoids costly unmount/remount cycles.
 */

import { useCallback, useRef, useState } from 'react'
import type { PaneNode, PaneSplit } from '../../store/paneLayoutStore'
import { paneLayoutStore } from '../../store/paneLayoutStore'

/** Check whether a subtree contains a given leaf id */
function containsLeaf(node: PaneNode, leafId: string): boolean {
  if (node.type === 'leaf') return node.id === leafId
  return containsLeaf(node.first, leafId) || containsLeaf(node.second, leafId)
}

/** Visual gap between panes in px — 1px 细线分割，不保留空白带 */
const SPLIT_GAP = 1
/** Extra invisible hit area on each side of the divider for easier grabbing.
 *  Vertical splits keep a generous 4px extension; horizontal splits use 1px
 *  so the divider's hit area (8px total) does not overlap the OutlineIndex
 *  tick trigger (8px wide, 5px from the pane's right edge). OutlineIndex is
 *  not present on the top/bottom panes of a vertical split, so 4px is safe. */
const HIT_EXTEND_VERTICAL = 4
const HIT_EXTEND_HORIZONTAL = 3
/** 指针位移超过该阈值才视为拖拽，避免单击/双击切割线误改比例 */
const DRAG_THRESHOLD_PX = 3
/** Minimum ratio to prevent a pane from collapsing to zero.
 *  与 paneLayoutStore.setRatio 的钳制范围保持一致，否则拖到边缘预览会被
 *  夹在 0.1/0.9、提交时又被夹到 0.15/0.85，松手瞬间出现跳动。 */
const MIN_RATIO = 0.15
const MAX_RATIO = 0.85

interface SplitContainerProps {
  node: PaneNode
  renderLeaf: (paneId: string, sessionId: string | null) => React.ReactNode
  /** When set, the matching leaf is shown fullscreen and siblings are hidden. */
  fullscreenPaneId?: string | null
}

export function SplitContainer({ node, renderLeaf, fullscreenPaneId }: SplitContainerProps) {
  if (node.type === 'leaf') {
    return <>{renderLeaf(node.id, node.sessionId)}</>
  }

  return <SplitNode split={node} renderLeaf={renderLeaf} fullscreenPaneId={fullscreenPaneId} />
}

// ============================================
// SplitNode — renders a single split with divider
// ============================================

interface SplitNodeProps {
  split: PaneSplit
  renderLeaf: (paneId: string, sessionId: string | null) => React.ReactNode
  fullscreenPaneId?: string | null
}

/** Build a CSS grid-template value like "49.5fr 6px 50.5fr" */
function buildGridTemplate(ratio: number): string {
  const r = Math.max(MIN_RATIO, Math.min(MAX_RATIO, ratio))
  return `${(r * 100).toFixed(4)}fr ${SPLIT_GAP}px ${((1 - r) * 100).toFixed(4)}fr`
}

function SplitNode({ split, renderLeaf, fullscreenPaneId }: SplitNodeProps) {
  const isHorizontal = split.direction === 'horizontal'
  const containerRef = useRef<HTMLDivElement>(null)
  const [isDragging, setIsDragging] = useState(false)
  const isFullscreen = !!fullscreenPaneId

  const applyRatioToDom = useCallback(
    (ratio: number) => {
      const container = containerRef.current
      if (!container) return
      const tpl = buildGridTemplate(ratio)
      if (isHorizontal) {
        container.style.gridTemplateColumns = tpl
      } else {
        container.style.gridTemplateRows = tpl
      }
    },
    [isHorizontal],
  )

  const handleEqualize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      paneLayoutStore.setRatio(split.id, 0.5)
      applyRatioToDom(0.5)
    },
    [split.id, applyRatioToDom],
  )

  const handleDrag = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0 || !e.isPrimary) return
      e.preventDefault()
      const container = containerRef.current
      if (!container) return

      const rect = container.getBoundingClientRect()
      const startX = e.clientX
      const startY = e.clientY
      let hasMoved = false
      let pendingRatio: number | null = null
      let rafId: number | null = null

      const onMove = (ev: PointerEvent) => {
        if (!hasMoved) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return
          hasMoved = true
          setIsDragging(true)
          document.body.style.cursor = isHorizontal ? 'col-resize' : 'row-resize'
          document.body.style.userSelect = 'none'
          window.dispatchEvent(new CustomEvent('panel-resize-start'))
        }

        const raw = isHorizontal ? (ev.clientX - rect.left) / rect.width : (ev.clientY - rect.top) / rect.height
        pendingRatio = Math.max(MIN_RATIO, Math.min(MAX_RATIO, raw))

        // Throttle DOM writes to one per animation frame
        if (rafId === null) {
          rafId = requestAnimationFrame(() => {
            rafId = null
            if (pendingRatio !== null) {
              applyRatioToDom(pendingRatio)
            }
          })
        }
      }

      const onUp = (ev: PointerEvent) => {
        document.removeEventListener('pointermove', onMove)
        document.removeEventListener('pointerup', onUp)
        document.removeEventListener('pointercancel', onUp)
        if (rafId !== null) cancelAnimationFrame(rafId)

        if (!hasMoved) return

        setIsDragging(false)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''

        const raw = isHorizontal ? (ev.clientX - rect.left) / rect.width : (ev.clientY - rect.top) / rect.height
        const committed = Math.max(MIN_RATIO, Math.min(MAX_RATIO, raw))
        paneLayoutStore.setRatio(split.id, committed)
        applyRatioToDom(committed)

        window.dispatchEvent(new CustomEvent('panel-resize-end'))
      }

      document.addEventListener('pointermove', onMove)
      document.addEventListener('pointerup', onUp)
      document.addEventListener('pointercancel', onUp)
    },
    [split.id, isHorizontal, applyRatioToDom],
  )

  // ---- Static layout (React-controlled, used when not dragging) ----
  const gridTemplate = buildGridTemplate(split.ratio)

  const hitExtend = isHorizontal ? HIT_EXTEND_HORIZONTAL : HIT_EXTEND_VERTICAL
  const hitSize = SPLIT_GAP + hitExtend * 2
  const negMargin = -(hitSize + SPLIT_GAP) / 2

  // ---- Fullscreen: bypass grid, use absolute overlay ----
  if (isFullscreen) {
    const firstHasFs = containsLeaf(split.first, fullscreenPaneId!)
    const secondHasFs = containsLeaf(split.second, fullscreenPaneId!)

    const fsStyle: React.CSSProperties = { position: 'absolute', inset: 0, zIndex: 1 }
    const hiddenStyle: React.CSSProperties = {
      position: 'absolute',
      width: 0,
      height: 0,
      overflow: 'hidden',
      contentVisibility: 'hidden',
    }

    return (
      <div ref={containerRef} className="relative w-full h-full">
        {/* The branch containing the fullscreen pane gets absolute positioning to fill the container */}
        <div className="min-w-0 min-h-0" style={firstHasFs ? fsStyle : hiddenStyle}>
          <SplitContainer node={split.first} renderLeaf={renderLeaf} fullscreenPaneId={fullscreenPaneId} />
        </div>
        <div className="min-w-0 min-h-0" style={secondHasFs ? fsStyle : hiddenStyle}>
          <SplitContainer node={split.second} renderLeaf={renderLeaf} fullscreenPaneId={fullscreenPaneId} />
        </div>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      className="grid w-full h-full"
      style={
        isHorizontal
          ? { gridTemplateColumns: gridTemplate, gridTemplateRows: '1fr' }
          : { gridTemplateRows: gridTemplate, gridTemplateColumns: '1fr' }
      }
    >
      {/* First child — contain: layout style isolates reflow without clipping ring borders */}
      <div className="min-w-0 min-h-0 relative" style={{ contain: 'layout style' }}>
        <SplitContainer node={split.first} renderLeaf={renderLeaf} />
      </div>

      {/* Divider — 1px 静态分割线 + 悬停/拖拽 2px 柔和高亮；双击自动 50/50 等分 */}
      <div
        className={`group/split relative z-10 ${isHorizontal ? 'cursor-col-resize' : 'cursor-row-resize'}`}
        style={{
          [isHorizontal ? 'width' : 'height']: hitSize,
          [isHorizontal ? 'marginLeft' : 'marginTop']: negMargin,
          [isHorizontal ? 'marginRight' : 'marginBottom']: negMargin,
        }}
        onPointerDown={handleDrag}
        onDoubleClick={handleEqualize}
      >
        <div
          className="absolute inset-0 flex items-center justify-center"
          style={{ pointerEvents: 'none' }}
        >
          <div className={isHorizontal ? 'w-px h-full bg-edge-muted' : 'h-px w-full bg-edge-muted'} />
          <div
            aria-hidden="true"
            className={`absolute transition-[opacity,background-color] duration-200 ease-out ${
              isHorizontal ? 'top-0 bottom-0 left-1/2 -translate-x-1/2 w-[2px]' : 'left-0 right-0 top-1/2 -translate-y-1/2 h-[2px]'
            } ${
              isDragging
                ? 'opacity-100 bg-text-100/45'
                : 'opacity-0 bg-text-100/32 group-hover/split:opacity-100'
            }`}
          />
        </div>
      </div>

      {/* Second child */}
      <div className="min-w-0 min-h-0 relative" style={{ contain: 'layout style' }}>
        <SplitContainer node={split.second} renderLeaf={renderLeaf} />
      </div>
    </div>
  )
}
