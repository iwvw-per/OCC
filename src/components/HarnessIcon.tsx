// ============================================
// HarnessIcon — 用各 harness 的软件图标区分 OpenCode / MiniMax Code / PI
// ============================================

import { memo } from 'react'
import { Minimax, OpenCode, Pi } from '@lobehub/icons'
import { getHarnessId } from '../api/harness/registry'
import { cn } from '../utils/cn'

export type HarnessBrand = 'opencode' | 'mcode' | 'pi'

/** 把 AI Agent 实例的 provider 映射到展示用 harness 品牌。 */
export function harnessFromProvider(provider?: string | null): HarnessBrand {
  return resolveHarnessBrand(provider)
}

export function resolveHarnessBrand(value?: string | null): HarnessBrand {
  const normalized = (value ?? '').toLowerCase()
  if (normalized.includes('mcode') || normalized.includes('minimax')) return 'mcode'
  if (normalized === 'pi' || normalized === 'acp' || normalized.startsWith('pi-')) return 'pi'
  return 'opencode'
}

export function harnessLabel(brand: HarnessBrand): string {
  switch (brand) {
    case 'mcode':
      return 'MiniMax Code'
    case 'pi':
      return 'PI'
    default:
      return 'OpenCode'
  }
}

interface HarnessIconProps {
  /** 直接指定 harness 标识（opencode / mcode / acp / pi） */
  harness?: string | null
  /** 或通过 serverId 解析当前连接对应的 harness */
  serverId?: string
  size?: number
  className?: string
  /** 是否在图标旁显示文字标签，缺省只显示图标 */
  showLabel?: boolean
}

export const HarnessIcon = memo(function HarnessIcon({
  harness,
  serverId,
  size = 14,
  className,
  showLabel = false,
}: HarnessIconProps) {
  const raw = harness ?? (serverId !== undefined ? getHarnessId(serverId) : getHarnessId())
  const brand = resolveHarnessBrand(raw)
  const label = harnessLabel(brand)

  return (
    <span
      className={cn('inline-flex shrink-0 items-center gap-1', className)}
      title={label}
      aria-label={label}
      role="img"
      data-harness-brand={brand}
    >
      {brand === 'mcode' ? (
        <Minimax.Color size={size} />
      ) : brand === 'pi' ? (
        <Pi size={size} />
      ) : (
        <OpenCode size={size} />
      )}
      {showLabel && <span className="truncate text-ui-xs text-text-400">{label}</span>}
    </span>
  )
})
