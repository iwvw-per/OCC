import { describe, expect, it } from 'vitest'
import switchSource from './Switch.tsx?raw'
import indexCssSource from '../../index.css?raw'

function rawText(raw: unknown): string {
  return typeof raw === 'string' ? raw : ''
}

/**
 * 主题色类只能引用 index.css 里真实声明的 --color-* 令牌。
 *
 * Tailwind v4 对不存在的令牌不报错、直接不生成类：此前 Switch 未选中态写了
 * `bg-bg-400`（主题里 bg 只到 --color-bg-300 这一档），轨道底色被整条丢弃、
 * 只剩描边，看起来就是「开关点了没反应」。这里把 Switch 用到的 bg 令牌与
 * index.css 的声明表对齐，缺一个就失败。
 */
describe('Switch 主题色令牌', () => {
  it('uses only declared bg tokens in the switch track', () => {
    const css = rawText(indexCssSource)
    if (css.length === 0) return

    const allowed = new Set<string>()
    const declaredPattern = /--color-(bg-\d{3})\s*:/g
    let declared: RegExpExecArray | null
    while ((declared = declaredPattern.exec(css)) !== null) allowed.add(declared[1])
    expect(allowed.has('bg-300')).toBe(true)

    const switchText = rawText(switchSource)
    expect(switchText.length).toBeGreaterThan(0)

    const used: string[] = []
    const usedPattern = /bg-(bg-\d{3})/g
    let match: RegExpExecArray | null
    while ((match = usedPattern.exec(switchText)) !== null) used.push(match[1])

    expect(used.length).toBeGreaterThan(0)
    for (const token of used) {
      expect(allowed.has(token), `Switch 使用了未声明的 bg 令牌: ${token}`).toBe(true)
    }
  })
})
