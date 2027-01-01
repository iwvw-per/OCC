import { availableParallelism } from 'node:os'
import { env } from 'node:process'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { bundledLanguagesInfo } from 'shiki/langs'

const shikiSupportedLangs = bundledLanguagesInfo.flatMap(info => [info.id, ...(info.aliases ?? [])])

/** 本地开发默认限制 Vitest 并发 worker 数，避免占满全核导致桌面卡顿；CI 下保持默认全速，也支持 VITEST_MAX_WORKERS 覆盖。 */
function resolveMaxWorkers(): number | string | undefined {
  const raw = env.VITEST_MAX_WORKERS?.trim()
  if (raw) return /^\d+$/.test(raw) ? Number(raw) : raw
  if (env.CI) return undefined
  return Math.max(2, Math.min(4, Math.floor(availableParallelism() / 4)))
}

export default defineConfig({
  define: {
    __SHIKI_SUPPORTED_LANGS__: JSON.stringify(shikiSupportedLangs),
  },
  plugins: [react()],
  test: {
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    maxWorkers: resolveMaxWorkers(),
    coverage: {
      reporter: ['text', 'html'],
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts', 'scripts/**/*.test.mjs'],
          environment: 'node',
        },
      },
      {
        extends: true,
        test: {
          name: 'dom',
          include: ['src/**/*.test.tsx'],
          environment: 'jsdom',
        },
      },
    ],
  },
})
