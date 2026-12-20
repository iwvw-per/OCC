import { describe, expect, it } from 'vitest'
import uiBarrelSource from './index.ts?raw'

const ALL_SOURCE_MAP = import.meta.glob<string>(
  ['../../**/*.ts', '../../**/*.tsx', '!../../**/*.test.ts', '!../../**/*.test.tsx'],
  { query: '?raw', import: 'default', eager: true },
)

const UI_PRIMITIVE_FILES = Object.keys(
  import.meta.glob<string>(['./*.tsx', '!./*.test.tsx'], { query: '?raw', import: 'default', eager: true }),
)

const ALL_ENTRIES = Object.entries(ALL_SOURCE_MAP)
const BIZ_ENTRIES = ALL_ENTRIES.filter(([filePath]) => !filePath.startsWith('../../components/ui/'))

function stripLineComments(line: string): string {
  const trimmed = line.trim()
  if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
    return ''
  }
  return line
}

function findViolations(entries: Array<[string, string]>, pattern: RegExp): string[] {
  const hits: string[] = []
  for (const [filePath, content] of entries) {
    const lines = content.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const code = stripLineComments(lines[i])
      if (code && pattern.test(code)) {
        hits.push(`${filePath.replace(/^\.\.\/\.\.\//, 'src/')}:${i + 1}`)
      }
    }
  }
  return hits
}

describe('frontend style guardrails', () => {
  it('exports every UI primitive component from src/components/ui/index.ts', () => {
    const missing = UI_PRIMITIVE_FILES.map(p => p.replace(/^\.\//, '').replace(/\.tsx$/, '')).filter(
      name => !new RegExp(`from\\s+['"]\\./${name}['"]`).test(uiBarrelSource),
    )

    expect(missing).toEqual([])
  })

  it('prevents bypassing the components/ui barrel with direct subpath imports', () => {
    const hits = findViolations(BIZ_ENTRIES, /from\s+['"](?:[^'"]*components\/ui|\.\s*\/ui)\/[A-Z][A-Za-z0-9_]*['"]/)
    expect(hits).toEqual([])
  })

  it('forbids Tailwind built-in text size classes in favor of text-ui-* tokens', () => {
    const hits = findViolations(ALL_ENTRIES, /\btext-(xs|sm|base|lg|xl|2xl)\b/)
    expect(hits).toEqual([])
  })

  it('forbids arbitrary pixel font sizes text-[Npx]', () => {
    const hits = findViolations(ALL_ENTRIES, /\btext-\[\d+px\]/)
    expect(hits).toEqual([])
  })

  it('forbids geometry-changing press animations and hover rings', () => {
    const scaleHits = findViolations(ALL_ENTRIES, /\bactive:(scale|translate|rotate|skew)-/)
    const ringHits = findViolations(ALL_ENTRIES, /\bhover:ring-/)
    expect([...scaleHits, ...ringHits]).toEqual([])
  })

  it('forbids low-contrast accent solid background with hardcoded text-white', () => {
    const hits = findViolations(ALL_ENTRIES, /\bbg-accent-main-100\s+text-white\b/)
    expect(hits).toEqual([])
  })

  it('forbids raw <select> elements outside src/components/ui', () => {
    const hits = findViolations(BIZ_ENTRIES, /<select\b/)
    expect(hits).toEqual([])
  })

  it('forbids nonexistent *-error-* color tokens in favor of *-danger-*', () => {
    const hits = findViolations(ALL_ENTRIES, /\b(?:bg|text|border)-error-\d00\b/)
    expect(hits).toEqual([])
  })

  it('forbids hardcoded Tailwind default palette colors in favor of theme tokens', () => {
    const hits = findViolations(
      ALL_ENTRIES,
      /\b(?:bg|text|border|ring)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/,
    )
    expect(hits).toEqual([])
  })

  it('forbids content-sized rounded-full pills that carry horizontal padding', () => {
    const hits: string[] = []
    for (const [filePath, content] of ALL_ENTRIES) {
      const lines = content.split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        const code = stripLineComments(lines[i])
        if (!code || !/\brounded-full\b/.test(code)) continue
        if (!/\bpx-/.test(code)) continue
        if (/\bsize-|\bw-|\bmin-w-/.test(code)) continue
        hits.push(`${filePath.replace(/^\.\.\/\.\.\//, 'src/')}:${i + 1}`)
      }
    }
    expect(hits).toEqual([])
  })
})
