// ============================================
// harnessBrand — harness 品牌解析与展示标签
// ============================================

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
